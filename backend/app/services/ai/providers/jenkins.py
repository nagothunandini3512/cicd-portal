from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from app.models.build_reports import BuildExecutionSnapshot
from app.models.pipeline import Pipeline, PipelineExecutionRecord
from app.models.subscription import Subscription
from app.services.ai.sanitizer import mask_secrets, sanitize_dict
from app.services.ai.token_manager import extract_jenkins_failure_context
from app.services.artifact_mapping_service import extract_commit_sha
from app.services.instance_resolver import resolve_jenkins_instance
from app.services.jenkins_service import JenkinsClient
from app.services.jenkinsfile_generator import generate_jenkinsfile_for_branch


def fetch_jenkins_context(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    build_number: Optional[int] = None,
    stage_name: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Retrieves real build details, wfapi stages, stage/console logs (masked & failure-extracted),
    non-sensitive build parameters, archived artifacts index, Jenkinsfile, and prior failure history.
    """
    is_mb = pipeline.pipeline_type == "Multibranch"
    snapshot = None
    if build_number is not None:
        snapshot = (
            db.query(BuildExecutionSnapshot)
            .filter(
                BuildExecutionSnapshot.subscription_id == sub.id,
                BuildExecutionSnapshot.pipeline_id == pipeline.id,
                BuildExecutionSnapshot.branch == branch,
                BuildExecutionSnapshot.build_number == build_number,
            )
            .first()
        )

    build_details: Dict[str, Any] = {}
    console_text = ""
    stage_log = ""
    jenkins_error: Optional[str] = None

    try:
        j_cfg = resolve_jenkins_instance(
            db, sub.id, expected_instance_id=pipeline.jenkins_instance_id, require_active=False
        )
        client = JenkinsClient(j_cfg)
        if build_number is None:
            builds = client.get_builds(pipeline.jenkins_job_path, branch=branch, is_multibranch=is_mb)
            if builds:
                build_number = int(builds[0].get("number") or 0) or None

        if build_number is not None:
            build_details = client.get_build_details(
                pipeline.jenkins_job_path, build_number, branch=branch, is_multibranch=is_mb
            )
            try:
                console_text = client.get_build_console(
                    pipeline.jenkins_job_path, build_number, branch=branch, is_multibranch=is_mb, start=0
                ).get("text") or ""
            except Exception as exc:
                jenkins_error = f"Console log unavailable: {exc}"

            if stage_name:
                for st in build_details.get("wfapi_stages") or []:
                    if str(st.get("name") or "").lower() == stage_name.lower() and st.get("id"):
                        stage_log = client.get_wfapi_node_log(
                            pipeline.jenkins_job_path,
                            build_number,
                            str(st["id"]),
                            branch=branch,
                            is_multibranch=is_mb,
                        )
                        break
    except Exception as exc:
        jenkins_error = f"Jenkins API unavailable: {exc}"
        if snapshot:
            build_details = {
                "number": snapshot.build_number,
                "result": "SUCCESS" if snapshot.status == "Success" else snapshot.status.upper(),
                "duration": snapshot.duration_ms,
                "url": snapshot.jenkins_build_url,
                "commit_id": snapshot.commit_id,
                "wfapi_stages": snapshot.wfapi_stages_json or [],
                "artifacts": snapshot.artifacts_index_json or [],
            }

    wfapi_stages = build_details.get("wfapi_stages") or []
    commit_id = (
        build_details.get("commit_id")
        or (snapshot.commit_id if snapshot else None)
        or extract_commit_sha(build_details, console_text)
    )

    # Extract non-sensitive parameters only
    params_safe: List[Dict[str, str]] = []
    for act in build_details.get("actions") or []:
        if isinstance(act, dict) and isinstance(act.get("parameters"), list):
            for p in act["parameters"]:
                if not isinstance(p, dict):
                    continue
                pname = str(p.get("name") or "")
                pclass = str(p.get("_class") or "")
                if "Password" in pclass or any(tok in pname.lower() for tok in ("pass", "secret", "token", "key")):
                    params_safe.append({"name": pname, "value": "[REDACTED]"})
                else:
                    params_safe.append({"name": pname, "value": mask_secrets(str(p.get("value") or ""))})

    failure_ctx = extract_jenkins_failure_context(
        stage_log or console_text,
        wfapi_stages=wfapi_stages,
        stage_name=stage_name,
        max_tokens=3200,
    )

    # Jenkinsfile for branch
    jenkinsfile_preview = ""
    try:
        jenkinsfile_preview = mask_secrets(generate_jenkinsfile_for_branch(pipeline.pipeline_configuration or {}, branch))
    except Exception:
        jenkinsfile_preview = ""

    # Previous failure references on same pipeline/branch
    prev_failures = [
        {
            "build_number": r.build_number,
            "status": r.status,
            "duration_ms": r.duration_ms,
            "started_at": r.started_at.isoformat() if r.started_at else None,
        }
        for r in (
            db.query(PipelineExecutionRecord)
            .filter(
                PipelineExecutionRecord.subscription_id == sub.id,
                PipelineExecutionRecord.pipeline_id == pipeline.id,
                PipelineExecutionRecord.branch == branch,
                PipelineExecutionRecord.status == "Failed",
            )
            .order_by(PipelineExecutionRecord.started_at.desc())
            .limit(5)
            .all()
        )
        if r.build_number != build_number
    ]

    artifacts = [
        {
            "fileName": a.get("fileName"),
            "relativePath": a.get("relativePath"),
        }
        for a in (build_details.get("artifacts") or [])
    ]

    return sanitize_dict(
        {
            "available": bool(build_details or console_text),
            "error": jenkins_error,
            "pipeline_id": pipeline.id,
            "pipeline_name": pipeline.pipeline_name,
            "branch": branch,
            "build_number": build_number,
            "result": build_details.get("result") or (snapshot.status if snapshot else None),
            "building": bool(build_details.get("building", False)),
            "duration_ms": build_details.get("duration") or (snapshot.duration_ms if snapshot else 0),
            "commit_id": commit_id,
            "failed_stage": failure_ctx.get("failed_stage"),
            "stages": [
                {
                    "id": s.get("id"),
                    "name": s.get("name"),
                    "status": s.get("status"),
                    "durationMillis": s.get("durationMillis"),
                }
                for s in wfapi_stages
            ],
            "parameters": params_safe,
            "artifacts": artifacts,
            "log_summary": {
                "total_log_lines": failure_ctx.get("total_log_lines", 0),
                "error_matches_found": failure_ctx.get("error_matches_found", 0),
                "truncated": failure_ctx.get("truncated", False),
            },
            "log_excerpt": failure_ctx.get("excerpt", ""),
            "jenkinsfile": jenkinsfile_preview[:4000],
            "previous_failures": prev_failures,
        }
    )
