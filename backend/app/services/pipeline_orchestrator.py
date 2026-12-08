import json
import secrets
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.gitops import AuditLog
from app.models.pipeline import (
    GitHubConnection,
    Pipeline,
    PipelineCreationTask,
    WebhookMapping,
)
from app.models.subscription import Subscription, ToolInstance
from app.models.user import User
from app.schemas.pipeline import (
    PipelineCreateAcceptedResponse,
    PipelineCreationStepView,
    PipelineCreationTaskResponse,
    PipelineResponse,
    PipelineUpsertRequest,
)
from app.security import sanitize_log_line
from app.services.credential_service import retrieve_secret, store_secret
from app.services.github_service import (
    commit_jenkinsfile_or_open_pr,
    derive_jenkinsfile_path,
    normalize_application_directory,
    normalize_jenkinsfile_path,
    parse_github_owner_repo,
    register_or_ensure_webhook,
    test_github_repo_access,
)
from app.services.instance_resolver import resolve_jenkins_instance
from app.services.jenkins_job_generator import (
    generate_multibranch_job_xml,
    generate_single_branch_job_xml,
)
from app.services.jenkins_service import JenkinsClient
from app.services.jenkinsfile_generator import (
    generate_jenkinsfile_for_branch,
    resolve_agent_provisioning_mode,
    validate_pipeline_containers,
)
from app.services.notification_connector_service import sync_pipeline_approval_resources
from app.services.python_runtime_service import validate_and_collect_pipeline_python_runtimes

settings = get_settings()

PIPELINE_CREATION_STEPS = [
    ("validating_subscription", "Validating Subscription"),
    ("resolving_jenkins", "Resolving Tenant Jenkins Instance"),
    ("validating_github", "Verifying GitHub Repository Access"),
    ("generating_jenkinsfile", "Generating Jenkinsfile"),
    ("pushing_jenkinsfile", "Committing Jenkinsfile to GitHub"),
    ("configuring_credentials", "Configuring Jenkins SCM Credentials"),
    ("creating_jenkins_job", "Provisioning Jenkins Job"),
    ("configuring_webhook", "Registering GitHub Webhook"),
    ("finalizing_pipeline", "Finalizing Pipeline State"),
]


def build_initial_pipeline_steps() -> List[Dict[str, Any]]:
    return [
        {"key": k, "label": label, "status": "PENDING", "message": None}
        for k, label in PIPELINE_CREATION_STEPS
    ]


def publish_pipeline_task_event(task: PipelineCreationTask) -> None:
    try:
        import redis

        r = redis.from_url(settings.REDIS_URL, socket_connect_timeout=1)
        payload = {
            "task_id": task.id,
            "pipeline_id": task.pipeline_id,
            "status": task.status,
            "current_step": task.current_step,
            "steps": task.steps_json,
            "metadata": task.metadata_json,
            "error": task.error,
        }
        r.publish(f"pipeline_task:{task.id}", json.dumps(payload))
    except Exception:
        pass


def _update_step(
    db: Session,
    task: PipelineCreationTask,
    step_key: str,
    step_status: str,
    message: Optional[str] = None,
) -> None:
    steps = list(task.steps_json or build_initial_pipeline_steps())
    for st in steps:
        if st["key"] == step_key:
            st["status"] = step_status
            if message:
                st["message"] = message
    task.steps_json = steps
    task.current_step = step_key
    db.commit()
    publish_pipeline_task_event(task)


def to_pipeline_response(pipeline: Pipeline, latest_task_id: Optional[str] = None) -> PipelineResponse:
    return PipelineResponse(
        id=pipeline.id,
        subscription_id=pipeline.subscription_id,
        jenkins_instance_id=pipeline.jenkins_instance_id,
        pipeline_name=pipeline.pipeline_name,
        identifier=pipeline.identifier,
        pipeline_type=pipeline.pipeline_type,
        repository_url=pipeline.repository_url,
        branch_configuration=pipeline.branch_configuration,
        jenkinsfile_path=pipeline.jenkinsfile_path,
        jenkins_job_path=pipeline.jenkins_job_path,
        github_connection_id=pipeline.github_connection_id,
        trigger_configuration=pipeline.trigger_configuration,
        pipeline_configuration=pipeline.pipeline_configuration,
        status=pipeline.status,
        pull_request_url=pipeline.pull_request_url,
        latest_task_id=latest_task_id,
        created_at=pipeline.created_at,
        updated_at=pipeline.updated_at,
    )


def to_task_response(task: PipelineCreationTask) -> PipelineCreationTaskResponse:
    return PipelineCreationTaskResponse(
        id=task.id,
        pipeline_id=task.pipeline_id,
        status=task.status,
        current_step=task.current_step,
        steps=[PipelineCreationStepView(**s) for s in (task.steps_json or [])],
        metadata=task.metadata_json or {},
        error=task.error,
        created_at=task.created_at,
        updated_at=task.updated_at,
    )


def _normalize_repo_id(repo_url: str) -> str:
    try:
        owner, repo = parse_github_owner_repo(repo_url)
        return f"{owner.lower()}/{repo.lower()}"
    except Exception:
        return (repo_url or "").strip().lower().rstrip("/").removesuffix(".git")


def _extract_pipeline_targets(
    pipeline_type: str,
    branch_cfg: Dict[str, Any],
    pipeline_cfg: Dict[str, Any],
    default_jf_path: str,
) -> List[tuple[str, str]]:
    bcfg = branch_cfg or {}
    pcfg = pipeline_cfg or {}
    mb = pcfg.get("multibranchConfig") or {}
    app_dir = (
        pcfg.get("applicationDirectory")
        or mb.get("applicationDirectory")
        or (pcfg.get("singleBranchRepo") or {}).get("applicationDirectory")
        or "./"
    )
    fallback_jf = normalize_jenkinsfile_path(default_jf_path or derive_jenkinsfile_path(app_dir), app_dir)
    if pipeline_type == "Multibranch":
        selected = list(bcfg.get("selectedBranches") or mb.get("selectedBranches") or ["main"])
        bmap = bcfg.get("branchConfigs") or mb.get("branchConfigs") or {}
        targets: List[tuple[str, str]] = []
        for br in selected:
            br_str = str(br or "").strip()
            if not br_str:
                continue
            br_entry = bmap.get(br_str) if isinstance(bmap, dict) else {}
            br_jf = (br_entry or {}).get("jenkinsfilePath") if isinstance(br_entry, dict) else None
            targets.append((br_str, normalize_jenkinsfile_path(br_jf or fallback_jf, app_dir)))
        return targets
    single_branch = str(bcfg.get("branch") or pcfg.get("singleBranch") or (pcfg.get("singleBranchRepo") or {}).get("branch") or "main").strip() or "main"
    return [(single_branch, fallback_jf)]


def _assert_no_cross_pipeline_conflict(
    db: Session,
    sub_id: str,
    repo_url: str,
    pipeline_type: str,
    branch_cfg: Dict[str, Any],
    pipeline_cfg: Dict[str, Any],
    default_jf_path: str,
    exclude_pipeline_id: Optional[str] = None,
) -> None:
    target_repo = _normalize_repo_id(repo_url)
    candidate_targets = _extract_pipeline_targets(pipeline_type, branch_cfg, pipeline_cfg, default_jf_path)
    if not target_repo or not candidate_targets:
        return
    existing_rows = db.query(Pipeline).filter(Pipeline.subscription_id == sub_id).all()
    for other in existing_rows:
        if exclude_pipeline_id and other.id == exclude_pipeline_id:
            continue
        if _normalize_repo_id(other.repository_url) != target_repo:
            continue
        other_targets = _extract_pipeline_targets(
            other.pipeline_type,
            other.branch_configuration or {},
            other.pipeline_configuration or {},
            other.jenkinsfile_path or "Jenkinsfile",
        )
        other_set = {(br.lower(), jf.lower()): (br, jf) for br, jf in other_targets}
        for br, jf in candidate_targets:
            match = other_set.get((br.lower(), jf.lower()))
            if match:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Jenkinsfile path '{jf}' on branch '{br}' conflicts with existing pipeline "
                        f"'{other.pipeline_name}'. Choose a different Application Directory, Jenkinsfile path, or branch."
                    ),
                )


def create_or_update_pipeline_and_enqueue(
    db: Session,
    sub: Subscription,
    user: User,
    req: PipelineUpsertRequest,
    existing_pipeline: Optional[Pipeline] = None,
) -> PipelineCreateAcceptedResponse:
    jenkins_cfg = resolve_jenkins_instance(db, sub.id)

    is_multibranch = req.pipeline_type == "Multibranch"
    jenkins_job_name = f"mb-{req.identifier}" if is_multibranch else req.identifier

    p_cfg = dict(req.pipeline_configuration or {})
    mb_cfg = dict(p_cfg.get("multibranchConfig") or {}) if isinstance(p_cfg.get("multibranchConfig"), dict) else {}
    sb_cfg = dict(p_cfg.get("singleBranchRepo") or {}) if isinstance(p_cfg.get("singleBranchRepo"), dict) else {}
    raw_app_dir = (
        p_cfg.get("applicationDirectory")
        or mb_cfg.get("applicationDirectory")
        or sb_cfg.get("applicationDirectory")
        or "./"
    )
    norm_app_dir = normalize_application_directory(raw_app_dir)
    normalized_jf_path = normalize_jenkinsfile_path(req.jenkinsfile_path or derive_jenkinsfile_path(norm_app_dir), norm_app_dir)

    _assert_no_cross_pipeline_conflict(
        db=db,
        sub_id=sub.id,
        repo_url=req.repository_url,
        pipeline_type=req.pipeline_type,
        branch_cfg=req.branch_configuration or {},
        pipeline_cfg=p_cfg,
        default_jf_path=normalized_jf_path,
        exclude_pipeline_id=existing_pipeline.id if existing_pipeline else None,
    )

    previously_owned_paths: Dict[str, str] = {}
    if existing_pipeline is not None:
        if _normalize_repo_id(existing_pipeline.repository_url) == _normalize_repo_id(req.repository_url):
            prev_targets = _extract_pipeline_targets(
                existing_pipeline.pipeline_type,
                existing_pipeline.branch_configuration or {},
                existing_pipeline.pipeline_configuration or {},
                existing_pipeline.jenkinsfile_path or "Jenkinsfile",
            )
            previously_owned_paths = {br: jf for br, jf in prev_targets}

    if existing_pipeline is None:
        dup = (
            db.query(Pipeline)
            .filter(Pipeline.subscription_id == sub.id, Pipeline.identifier == req.identifier)
            .first()
        )
        if dup:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"A pipeline with identifier '{req.identifier}' already exists in your workspace.",
            )
        pipeline = Pipeline(
            subscription_id=sub.id,
            jenkins_instance_id=jenkins_cfg.instance_id,
            pipeline_name=req.pipeline_name,
            identifier=req.identifier,
            pipeline_type=req.pipeline_type,
            repository_url=req.repository_url,
            branch_configuration=req.branch_configuration,
            jenkinsfile_path=normalized_jf_path,
            jenkins_job_path=jenkins_job_name,
            github_connection_id=req.github_connection_id,
            trigger_configuration=req.trigger_configuration,
            pipeline_configuration=req.pipeline_configuration,
            status="PROVISIONING",
        )
        db.add(pipeline)
        db.flush()
    else:
        pipeline = existing_pipeline
        pipeline.pipeline_name = req.pipeline_name
        pipeline.pipeline_type = req.pipeline_type
        pipeline.repository_url = req.repository_url
        pipeline.branch_configuration = req.branch_configuration
        pipeline.jenkinsfile_path = normalized_jf_path
        pipeline.jenkins_job_path = jenkins_job_name
        pipeline.github_connection_id = req.github_connection_id
        pipeline.trigger_configuration = req.trigger_configuration
        pipeline.pipeline_configuration = req.pipeline_configuration
        pipeline.status = "PROVISIONING"

    task = PipelineCreationTask(
        subscription_id=sub.id,
        pipeline_id=pipeline.id,
        status="PENDING",
        current_step="validating_subscription",
        steps_json=build_initial_pipeline_steps(),
        metadata_json={
            "confirmed_overwrite_branches": req.confirmed_overwrite_branches,
            "previously_owned_paths": previously_owned_paths,
            "use_pull_request_for_protected": req.use_pull_request_for_protected,
            "commit_message": req.commit_message or f"ci: configure {normalized_jf_path} via DevForge",
            "target_branch": req.target_branch,
            "actor": user.username,
        },
    )
    db.add(task)
    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="Pipeline",
            action=f"{'Updated' if existing_pipeline else 'Initiated'} pipeline '{req.pipeline_name}'",
            target=pipeline.identifier,
            outcome="Allowed",
            details=f"Type={req.pipeline_type}, Repo={req.repository_url}",
        )
    )
    db.commit()
    db.refresh(pipeline)
    db.refresh(task)

    from app.workers.pipeline_worker import run_pipeline_creation_task

    try:
        async_res = run_pipeline_creation_task.apply_async(args=[task.id], queue="pipelines")
        task.celery_task_id = async_res.id
        db.commit()
    except Exception as exc:
        err = f"Failed to enqueue pipeline creation worker: {exc}"
        task.status = "FAILED"
        task.error = err
        pipeline.status = "FAILED"
        db.commit()
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=err)

    return PipelineCreateAcceptedResponse(
        pipeline=to_pipeline_response(pipeline, latest_task_id=task.id),
        task=to_task_response(task),
    )


def execute_pipeline_creation(db: Session, task_id: str) -> None:
    task = db.query(PipelineCreationTask).filter(PipelineCreationTask.id == task_id).first()
    if not task:
        return
    pipeline = db.query(Pipeline).filter(Pipeline.id == task.pipeline_id).first()
    sub = db.query(Subscription).filter(Subscription.id == task.subscription_id).first()
    if not pipeline or not sub:
        task.status = "FAILED"
        task.error = "Pipeline or subscription record not found."
        db.commit()
        return

    task.status = "RUNNING"
    task.error = None
    db.commit()
    publish_pipeline_task_event(task)

    meta = dict(task.metadata_json or {})
    confirmed_overwrite = set(meta.get("confirmed_overwrite_branches") or [])
    previously_owned_paths = dict(meta.get("previously_owned_paths") or {})
    legacy_auto_overwrite = bool(meta.get("auto_overwrite", False)) and not previously_owned_paths
    use_pr_for_protected = bool(meta.get("use_pull_request_for_protected", True))
    commit_message = meta.get("commit_message") or "ci: add automated Jenkinsfile"
    target_branch_only = meta.get("target_branch")

    try:
        # 1. Validate subscription
        _update_step(db, task, "validating_subscription", "RUNNING", "Checking active SaaS subscription")
        if sub.status != "ACTIVE":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Subscription {sub.id} is {sub.status}; must be ACTIVE.",
            )
        _update_step(db, task, "validating_subscription", "COMPLETED", f"Subscription {sub.id} active")

        # 2. Resolve tenant Jenkins
        _update_step(db, task, "resolving_jenkins", "RUNNING", "Resolving dedicated tenant Jenkins instance")
        jenkins_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=pipeline.jenkins_instance_id)
        jenkins_client = JenkinsClient(jenkins_cfg)
        jenkins_client.ping()
        _update_step(db, task, "resolving_jenkins", "COMPLETED", f"Connected to {jenkins_cfg.instance_id}")

        # 3. Validate GitHub repository & connection
        _update_step(db, task, "validating_github", "RUNNING", "Validating GitHub token and write permissions")
        if not pipeline.github_connection_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A GitHub connection is required to push Jenkinsfiles and configure webhooks.",
            )
        gh_conn = (
            db.query(GitHubConnection)
            .filter(
                GitHubConnection.id == pipeline.github_connection_id,
                GitHubConnection.subscription_id == sub.id,
            )
            .first()
        )
        if not gh_conn:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Selected GitHub connection not found for this subscription.",
            )
        gh_secret = retrieve_secret(db, sub.id, gh_conn.credential_reference)
        gh_token = gh_secret.get("access_token") or gh_secret.get("token") or ""
        if not gh_token:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="GitHub token missing.")

        owner, repo = parse_github_owner_repo(pipeline.repository_url)
        test_github_repo_access(gh_token, pipeline.repository_url)
        _update_step(db, task, "validating_github", "COMPLETED", f"Verified write access to {owner}/{repo}")

        # 4. Validate Python runtimes & Generate Jenkinsfiles
        _update_step(db, task, "generating_jenkinsfile", "RUNNING", "Validating runtimes & generating declarative Jenkinsfile")
        is_multibranch = pipeline.pipeline_type == "Multibranch"
        branch_cfg = pipeline.branch_configuration or {}
        try:
            validate_pipeline_containers(
                pipeline.pipeline_configuration or {},
                branch_cfg,
                pipeline_type=pipeline.pipeline_type,
                target_branch=target_branch_only,
            )
        except ValueError as container_exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(container_exc),
            )
        validated_python_runtimes = validate_and_collect_pipeline_python_runtimes(
            pipeline.pipeline_configuration or {},
            branch_cfg,
            pipeline_type=pipeline.pipeline_type,
            target_branch=target_branch_only,
            verify_registry=True,
        )
        if is_multibranch:
            selected_branches = branch_cfg.get("selectedBranches") or ["main"]
            if target_branch_only and target_branch_only in selected_branches:
                branches_to_push = [target_branch_only]
            else:
                branches_to_push = list(selected_branches)
        else:
            single_branch = branch_cfg.get("branch") or "main"
            branches_to_push = [single_branch]

        nexus_inst = (
            db.query(ToolInstance)
            .filter(ToolInstance.subscription_id == sub.id, ToolInstance.tool_type == "nexus")
            .first()
        )
        nexus_base_url = ""
        if sub.namespace:
            nexus_ns = f"{sub.namespace.lower().replace('_', '-')}-nexus"
            nexus_base_url = f"http://nexus.{nexus_ns}.svc:8081"
        if nexus_inst and nexus_inst.service_url and ".svc" in nexus_inst.service_url:
            nexus_base_url = nexus_inst.service_url.rstrip("/")
        elif not nexus_base_url and nexus_inst and nexus_inst.service_url:
            if "127.0.0.1" not in nexus_inst.service_url and "localhost" not in nexus_inst.service_url:
                nexus_base_url = nexus_inst.service_url.rstrip("/")

        generated_contents: Dict[str, Dict[str, str]] = {}
        for br in branches_to_push:
            raw_br_jf = (
                ((branch_cfg.get("branchConfigs") or {}).get(br) or {}).get("jenkinsfilePath")
                or pipeline.jenkinsfile_path
                or "Jenkinsfile"
            )
            br_jf_path = normalize_jenkinsfile_path(raw_br_jf)
            content = generate_jenkinsfile_for_branch(
                pipeline.pipeline_configuration or {},
                br,
                nexus_base_url=nexus_base_url,
                pipeline_id=pipeline.id,
            )
            generated_contents[br] = {"path": br_jf_path, "content": content}
        _update_step(db, task, "generating_jenkinsfile", "COMPLETED", f"Generated {len(generated_contents)} Jenkinsfile(s)")

        # 5. Push Jenkinsfile to GitHub (idempotent: records pushed branches in metadata)
        _update_step(db, task, "pushing_jenkinsfile", "RUNNING", "Pushing Jenkinsfile via GitHub Contents API")
        pushed_branches = dict(meta.get("pushed_branches") or {})
        conflicts: List[Dict[str, str]] = []
        pr_urls: List[str] = list(meta.get("pr_urls") or [])

        for br, info in generated_contents.items():
            norm_path = normalize_jenkinsfile_path(info["path"])
            is_owned = previously_owned_paths.get(br) == norm_path
            should_overwrite = (br in confirmed_overwrite) or is_owned or legacy_auto_overwrite
            if br in pushed_branches and not should_overwrite:
                continue
            res = commit_jenkinsfile_or_open_pr(
                token=gh_token,
                owner=owner,
                repo=repo,
                branch=br,
                file_path=info["path"],
                content=info["content"],
                commit_message=commit_message,
                overwrite=should_overwrite,
                use_pr_if_protected=use_pr_for_protected,
            )
            if res["mode"] == "conflict":
                conflicts.append({"branch": br, "jenkinsfile_path": info["path"]})
            elif res["mode"] == "pr":
                pushed_branches[br] = res.get("commit_sha") or "pr-created"
                if res.get("pr_url"):
                    pr_urls.append(res["pr_url"])
            else:
                pushed_branches[br] = res.get("commit_sha") or "committed"

        meta["pushed_branches"] = pushed_branches
        meta["pr_urls"] = pr_urls
        task.metadata_json = meta
        db.commit()

        if conflicts:
            meta["conflicts"] = conflicts
            meta["conflict_branches"] = [c["branch"] for c in conflicts]
            task.metadata_json = meta
            task.status = "CONFLICT"
            task.error = (
                f"Existing Jenkinsfile detected on branch(es): {', '.join(c['branch'] for c in conflicts)}. "
                "Confirm overwrite or provide an alternate Jenkinsfile path and retry."
            )
            pipeline.status = "CONFLICT"
            _update_step(db, task, "pushing_jenkinsfile", "FAILED", task.error)
            return

        push_msg = f"Pushed {len(pushed_branches)} branch(es)"
        if pr_urls:
            push_msg += f" ({len(pr_urls)} PR opened for protected branch)"
            pipeline.pull_request_url = pr_urls[0]
        _update_step(db, task, "pushing_jenkinsfile", "COMPLETED", push_msg)

        # 6. Configure Jenkins credentials & approval notification resources
        _update_step(db, task, "configuring_credentials", "RUNNING", "Syncing Jenkins SCM, notification, approver, and AWS credentials")
        jenkins_cred_id = f"gh-{sub.id}-{gh_conn.id}"[:64]
        jenkins_client.ensure_username_password_credential(
            credential_id=jenkins_cred_id,
            username=gh_conn.github_username or "x-access-token",
            secret=gh_token,
            description=f"GitHub SCM credential for {owner}/{repo}",
        )
        pipe_cfg = pipeline.pipeline_configuration or {}
        infra_defs = pipe_cfg.get("infraAwsDefaults") or (branch_cfg.get("infraAwsDefaults") if isinstance(branch_cfg, dict) else {}) or {}
        aws_secret_ref = infra_defs.get("awsSecretRef")
        aws_auth_mode_default = infra_defs.get("awsAuthMode") or "jenkins_aws_credentials"
        cred_summary = f"Credential '{jenkins_cred_id}' synced"
        try:
            actor_user = db.query(User).filter(User.username == meta.get("actor")).first() or sub.user
            if actor_user:
                appr_res = sync_pipeline_approval_resources(db, sub, actor_user, pipeline, jenkins_client=jenkins_client)
                if appr_res.get("synced_connectors") or appr_res.get("synced_approvers"):
                    cred_summary += f" | Approval connectors={len(appr_res.get('synced_connectors', []))}, approvers={len(appr_res.get('synced_approvers', []))}"
        except Exception as appr_exc:
            cred_summary += f" | Approval sync note: {sanitize_log_line(str(getattr(appr_exc, 'detail', appr_exc)))[:120]}"
        mb_branch_configs = (branch_cfg.get("branchConfigs") or {}) if isinstance(branch_cfg, dict) else {}
        for rt in validated_python_runtimes:
            rt_branch = rt.get("branch") or ""
            rt_branch_cfg = mb_branch_configs.get(rt_branch) or {}
            if resolve_agent_provisioning_mode(pipe_cfg, rt_branch_cfg) == "predefined":
                pod_res = jenkins_client.ensure_python_pod_template(rt["version"])
                cred_summary += f" | Python pod '{pod_res['agent_label']}' ({pod_res['image']})"
            else:
                cred_summary += f" | Dynamic K8s pod python:{rt['version']}-slim"

        required_aws_cred_ids: List[str] = []
        if aws_auth_mode_default != "iam_instance_role" and infra_defs.get("awsCredentialsId"):
            cid = str(infra_defs.get("awsCredentialsId")).strip()
            if cid and cid not in required_aws_cred_ids:
                required_aws_cred_ids.append(cid)

        step_containers = [pipe_cfg.get("stages") or []]
        if isinstance(branch_cfg, dict):
            for _bname, _bval in (branch_cfg.get("branchConfigs") or {}).items():
                if isinstance(_bval, dict):
                    step_containers.append(_bval.get("stages") or [])
        for st_list in step_containers:
            for st_obj in st_list:
                for st_step in (st_obj.get("steps") or []):
                    if st_step.get("enabled") is False:
                        continue
                    stype = st_step.get("type") or ""
                    if stype in (
                        "TerraformInit", "TerraformPlan", "TerraformApply", "TerraformDestroy",
                        "CloudFormationValidate", "CloudFormationPackage", "CloudFormationChangeSet",
                        "CloudFormationDeploy", "CloudFormationDelete",
                    ):
                        sc = st_step.get("config") or {}
                        smode = sc.get("awsAuthMode") or aws_auth_mode_default
                        if smode == "iam_instance_role":
                            continue
                        scred = str(sc.get("awsCredentialsId") or infra_defs.get("awsCredentialsId") or "").strip()
                        scred = scred.replace('<+secrets.getValue("', "").replace('")>', "").strip()
                        if scred and scred not in required_aws_cred_ids:
                            required_aws_cred_ids.append(scred)

        vault_aws_rows = (
            db.query(EncryptedSecret)
            .filter(
                EncryptedSecret.subscription_id == sub.id,
                EncryptedSecret.secret_type == "aws_iam_credentials",
            )
            .order_by(EncryptedSecret.updated_at.desc())
            .all()
        )
        for aws_cred_id in required_aws_cred_ids:
            resolved_ref = (
                aws_secret_ref
                if aws_secret_ref and aws_cred_id == str(infra_defs.get("awsCredentialsId") or "").strip()
                else None
            )
            if not resolved_ref:
                for vrow in vault_aws_rows:
                    if (vrow.metadata_json or {}).get("credentials_id") == aws_cred_id:
                        resolved_ref = vrow.credential_reference
                        break
            if not resolved_ref:
                for vrow in vault_aws_rows:
                    try:
                        vsec = retrieve_secret(db, sub.id, vrow.credential_reference)
                        if (vsec.get("credentials_id") or "").strip() == aws_cred_id:
                            resolved_ref = vrow.credential_reference
                            break
                    except Exception:
                        continue
            synced_from_vault = False
            if resolved_ref:
                try:
                    aws_sec = retrieve_secret(db, sub.id, resolved_ref)
                    ak = (aws_sec.get("access_key_id") or "").strip()
                    sk = (aws_sec.get("secret_access_key") or "").strip()
                    if ak and sk:
                        jenkins_client.ensure_aws_credentials(
                            credential_id=aws_cred_id,
                            access_key=ak,
                            secret_key=sk,
                            description=f"AWS IAM credentials for {pipeline.pipeline_name}",
                        )
                        cred_summary += f" + AWS credential '{aws_cred_id}' synced"
                        synced_from_vault = True
                except HTTPException:
                    raise
                except Exception as exc:
                    raise HTTPException(
                        status_code=status.HTTP_502_BAD_GATEWAY,
                        detail=f"Failed to sync AWS credential '{aws_cred_id}' from vault to Jenkins: {exc}",
                    )
            if not synced_from_vault and not jenkins_client.credential_exists(aws_cred_id):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=(
                        f"AWS credential '{aws_cred_id}' was not found in Jenkins or Encrypted Vault. "
                        "Open a Terraform/CloudFormation step in Pipeline Studio and click 'Create / Update AWS Access Keys in Jenkins' "
                        "(or configure an AWS Connector) before pushing."
                    ),
                )
        _update_step(db, task, "configuring_credentials", "COMPLETED", cred_summary)

        # 7. Create/Update Jenkins job
        _update_step(db, task, "creating_jenkins_job", "RUNNING", f"Creating Jenkins job '{pipeline.jenkins_job_path}'")
        if is_multibranch:
            job_xml = generate_multibranch_job_xml(
                owner=owner,
                repo=repo,
                credentials_id=jenkins_cred_id,
                jenkinsfile_path=pipeline.jenkinsfile_path,
                include_pattern=branch_cfg.get("includePattern") or "*",
                exclude_pattern=branch_cfg.get("excludePattern") or "",
                description=f"Managed Multibranch pipeline {pipeline.pipeline_name}",
            )
            action = jenkins_client.create_or_update_job(pipeline.jenkins_job_path, job_xml)
            jenkins_client.trigger_multibranch_scan(pipeline.jenkins_job_path)
        else:
            single_branch = branch_cfg.get("branch") or "main"
            job_xml = generate_single_branch_job_xml(
                repo_url=pipeline.repository_url,
                branch=single_branch,
                credentials_id=jenkins_cred_id,
                jenkinsfile_path=pipeline.jenkinsfile_path,
                description=f"Managed pipeline {pipeline.pipeline_name}",
            )
            action = jenkins_client.create_or_update_job(pipeline.jenkins_job_path, job_xml)
        _update_step(db, task, "creating_jenkins_job", "COMPLETED", f"Jenkins job {action} ({pipeline.jenkins_job_path})")

        # 8. Configure Webhook
        _update_step(db, task, "configuring_webhook", "RUNNING", "Ensuring GitHub webhook mapping")
        repo_full = f"{owner}/{repo}"
        existing_wh = (
            db.query(WebhookMapping)
            .filter(
                WebhookMapping.subscription_id == sub.id,
                WebhookMapping.pipeline_id == pipeline.id,
            )
            .first()
        )
        if not existing_wh:
            wh_secret = secrets.token_hex(24)
            wh_id = f"wh_{secrets.token_hex(8)}"
            wh_sec_ref = store_secret(
             db=db,
             subscription_id=sub.id,
             secret_type="webhook",
             payload={"secret": wh_secret},
             metadata={"webhook_id": wh_id, "repository": repo_full},
            )
           # wh_sec_ref = store_secret(
            #    db,
             #   sub.id,
              #  f"webhook/{wh_id}",
               # {"secret": wh_secret},
                #secret_type="webhook",
           # )
            existing_wh = WebhookMapping(
                id=wh_id,
                subscription_id=sub.id,
                repository_id=repo_full,
                pipeline_id=pipeline.id,
                webhook_secret_reference=wh_sec_ref,
                jenkins_instance_id=jenkins_cfg.instance_id,
                events_json=["push", "pull_request"],
                status="ACTIVE",
            )
            db.add(existing_wh)
            db.flush()
        else:
            wh_sec = retrieve_secret(db, sub.id, existing_wh.webhook_secret_reference)
            wh_secret = wh_sec.get("secret", "")

        webhook_url = f"{settings.PUBLIC_BASE_URL.rstrip('/')}/api/webhooks/github/{existing_wh.id}"
        try:
            gh_hook_id = register_or_ensure_webhook(
                token=gh_token,
                owner=owner,
                repo=repo,
                webhook_url=webhook_url,
                webhook_secret=wh_secret,
                events=["push", "pull_request"],
            )
            existing_wh.github_webhook_id = gh_hook_id
            db.commit()
            _update_step(db, task, "configuring_webhook", "COMPLETED", f"Webhook active ({gh_hook_id})")
        except HTTPException as wh_exc:
            # If PUBLIC_BASE_URL is localhost (dev), don't fail public webhook registration fatally unless unreachable
            if "localhost" in settings.PUBLIC_BASE_URL or "127.0.0.1" in settings.PUBLIC_BASE_URL:
                _update_step(
                    db,
                    task,
                    "configuring_webhook",
                    "COMPLETED",
                    f"Webhook mapping saved ({existing_wh.id}); configure public PUBLIC_BASE_URL to register externally on GitHub.",
                )
            else:
                raise wh_exc

        # 9. Finalize
        _update_step(db, task, "finalizing_pipeline", "RUNNING", "Persisting pipeline active state")
        final_status = "PENDING_PR" if pr_urls else "READY"
        pipeline.status = final_status
        task.status = "PENDING_PR" if pr_urls else "COMPLETED"
        _update_step(
            db,
            task,
            "finalizing_pipeline",
            "COMPLETED",
            f"Pipeline {pipeline.pipeline_name} is {final_status}.",
        )
    except HTTPException as exc:
        err = sanitize_log_line(str(exc.detail))
        task.status = "FAILED"
        task.error = err
        pipeline.status = "FAILED"
        _update_step(db, task, task.current_step, "FAILED", err)
    except Exception as exc:
        err = sanitize_log_line(str(exc))
        task.status = "FAILED"
        task.error = err
        pipeline.status = "FAILED"
        _update_step(db, task, task.current_step, "FAILED", err)


def retry_pipeline_task(
    db: Session,
    sub: Subscription,
    user: User,
    task_id: str,
    confirmed_overwrite_branches: Optional[List[str]] = None,
) -> PipelineCreationTaskResponse:
    task = (
        db.query(PipelineCreationTask)
        .filter(
            PipelineCreationTask.id == task_id,
            PipelineCreationTask.subscription_id == sub.id,
        )
        .first()
    )
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline creation task not found.")

    if task.status not in ("FAILED", "CONFLICT"):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only FAILED or CONFLICT pipeline tasks can be retried.",
        )

    meta = dict(task.metadata_json or {})
    if confirmed_overwrite_branches:
        existing = set(meta.get("confirmed_overwrite_branches") or [])
        existing.update(confirmed_overwrite_branches)
        meta["confirmed_overwrite_branches"] = list(existing)
    task.metadata_json = meta
    task.status = "PENDING"
    task.error = None
    steps = list(task.steps_json or build_initial_pipeline_steps())
    for st in steps:
        if st["status"] == "FAILED":
            st["status"] = "PENDING"
            st["message"] = None
    task.steps_json = steps

    pipeline = db.query(Pipeline).filter(Pipeline.id == task.pipeline_id).first()
    if pipeline:
        pipeline.status = "PROVISIONING"

    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="Pipeline",
            action="Retried pipeline creation task",
            target=task.id,
            outcome="Allowed",
            details=f"Confirmed overwrites: {confirmed_overwrite_branches or []}",
        )
    )
    db.commit()

    from app.workers.pipeline_worker import run_pipeline_creation_task

    async_res = run_pipeline_creation_task.apply_async(args=[task.id], queue="pipelines")
    task.celery_task_id = async_res.id
    db.commit()
    return to_task_response(task)

