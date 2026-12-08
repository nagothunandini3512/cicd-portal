import fnmatch
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models.build_reports import BuildSonarQubeReport, BuildTrivyReport
from app.models.gitops import (
    CDApprovalDecision,
    CDApprovalRequest,
    CDDeploymentWindow,
    CDEnvironmentPolicy,
    CDProjectRBACBinding,
    GitOpsApplicationRecord,
    GitOpsClusterRecord,
    GitOpsEnvironmentRecord,
    GitOpsProject,
    GitOpsRepositoryRecord,
)
from app.models.subscription import Subscription
from app.models.user import User

CD_ROLE_PERMISSIONS: Dict[str, set[str]] = {
    "CDViewer": {"view"},
    "CDDeveloper": {"view", "create_app", "sync_dev", "logs", "manifest_build"},
    "CDOperator": {"view", "create_app", "sync", "sync_dev", "refresh", "terminate", "rollback", "logs", "manifest_build"},
    "CDReleaseManager": {"view", "create_app", "sync", "sync_dev", "refresh", "terminate", "rollback", "approve", "promote", "logs", "manifest_build"},
    "CDProjectAdmin": {"view", "create_app", "sync", "sync_dev", "refresh", "terminate", "rollback", "approve", "promote", "delete", "manage_infra", "manage_governance", "logs", "manifest_build"},
    "PlatformAdmin": {"*"},
}

CONTROL_PLANE_NAMESPACES = {"argocd", "kube-system", "kube-public", "kube-node-lease"}


def resolve_user_cd_role(
    db: Session,
    subscription_id: str,
    user: User,
    project_id: Optional[str] = None,
) -> str:
    if user.role == "admin":
        return "PlatformAdmin"

    bindings = (
        db.query(CDProjectRBACBinding)
        .filter(CDProjectRBACBinding.subscription_id == subscription_id)
        .all()
    )
    user_bindings = [
        b
        for b in bindings
        if (b.user_id == user.id or b.username == user.username)
        and (not project_id or b.project_id in (project_id, "*", "default"))
    ]
    if user_bindings:
        # Exact project binding takes precedence over wildcard
        exact = [b for b in user_bindings if project_id and b.project_id == project_id]
        chosen = exact[0] if exact else user_bindings[0]
        return chosen.role

    # Subscription owner defaults to CDProjectAdmin when no explicit restricted binding exists
    sub = db.query(Subscription).filter(Subscription.id == subscription_id).first()
    if sub and sub.user_id == user.id:
        return "CDProjectAdmin"

    # If user is not subscription owner and has no binding, minimal viewer/denied
    return "CDViewer"


def require_cd_permission(
    db: Session,
    subscription_id: str,
    user: User,
    permission: str,
    project_id: Optional[str] = None,
    environment_type: Optional[str] = None,
) -> str:
    role = resolve_user_cd_role(db, subscription_id, user, project_id=project_id)
    perms = CD_ROLE_PERMISSIONS.get(role, {"view"})
    if "*" in perms or permission in perms:
        return role
    if permission == "sync" and "sync_dev" in perms and (environment_type or "").lower() in ("development", "dev", "sandbox"):
        return role
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail=f"CD RBAC permission denied: role '{role}' cannot perform '{permission}'.",
    )


def validate_project_isolation(
    db: Session,
    subscription_id: str,
    project_id: str,
    *,
    cluster: GitOpsClusterRecord,
    namespace: str,
    repo_urls: Optional[List[str]] = None,
) -> None:
    proj = (
        db.query(GitOpsProject)
        .filter(
            GitOpsProject.subscription_id == subscription_id,
            (GitOpsProject.id == project_id) | (GitOpsProject.name == project_id),
        )
        .first()
    )

    enforce_isolation = proj.enforce_tenant_isolation if proj else True
    if enforce_isolation:
        lower_ns = (namespace or "").strip().lower()
        if lower_ns in CONTROL_PLANE_NAMESPACES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Tenant isolation blocks deploying into control-plane namespace '{namespace}'.",
            )
        lower_ep = (cluster.api_endpoint or "").lower()
        if "kubernetes.default.svc" in lower_ep and cluster.name.lower() == "in-cluster":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Tenant isolation blocks deploying directly to the shared control-plane cluster.",
            )

    if not proj:
        return

    cfg = proj.config_json or {}
    if not cfg.get("allowAllProjectRepos", True) and repo_urls:
        allowed_repo_ids = set(cfg.get("allowedRepoIds") or [])
        repos = (
            db.query(GitOpsRepositoryRecord)
            .filter(GitOpsRepositoryRecord.subscription_id == subscription_id)
            .all()
        )
        allowed_urls = {r.url.rstrip("/") for r in repos if r.id in allowed_repo_ids or r.url in allowed_repo_ids}
        for rurl in repo_urls:
            clean = (rurl or "").strip().rstrip("/")
            if clean and clean not in allowed_urls:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=f"Repository '{rurl}' is not in AppProject '{proj.name}' allowed repository allowlist.",
                )

    allowed_dests = cfg.get("allowedDestinations") or []
    if allowed_dests:
        matched = False
        for d in allowed_dests:
            srv = str(d.get("server") or "*")
            ns_pat = str(d.get("namespace") or "*")
            if (srv == "*" or srv.rstrip("/") == cluster.api_endpoint.rstrip("/") or srv == cluster.name) and fnmatch.fnmatch(namespace, ns_pat):
                matched = True
                break
        if not matched:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Destination cluster '{cluster.name}' / namespace '{namespace}' is not permitted by AppProject '{proj.name}'.",
            )


def get_or_default_environment_policy(
    db: Session, subscription_id: str, environment_id: str
) -> Optional[CDEnvironmentPolicy]:
    return (
        db.query(CDEnvironmentPolicy)
        .filter(
            CDEnvironmentPolicy.subscription_id == subscription_id,
            CDEnvironmentPolicy.environment_id == environment_id,
        )
        .first()
    )


def _cron_matches_now(cron_expr: str, now: datetime) -> bool:
    """
    Lightweight standard 5-field cron matcher for deployment window evaluation.
    Supports `*`, `*/n`, single values, ranges `a-b`, and comma lists.
    """
    parts = (cron_expr or "* * * * *").strip().split()
    if len(parts) != 5:
        return True
    fields = [now.minute, now.hour, now.day, now.month, (now.weekday() + 1) % 7]
    for pat, val in zip(parts, fields):
        if pat == "*":
            continue
        matched = False
        for token in pat.split(","):
            if token.startswith("*/"):
                step = max(1, int(token[2:]))
                if val % step == 0:
                    matched = True
            elif "-" in token:
                lo, hi = token.split("-", 1)
                if int(lo) <= val <= int(hi):
                    matched = True
            elif token.isdigit() and int(token) == val:
                matched = True
        if not matched:
            return False
    return True


def check_deployment_windows(
    db: Session,
    *,
    subscription_id: str,
    project_id: str,
    environment_id: str,
    app_name: str,
    namespace: str,
    is_manual_sync: bool = True,
) -> Dict[str, Any]:
    windows = (
        db.query(CDDeploymentWindow)
        .filter(
            CDDeploymentWindow.subscription_id == subscription_id,
            CDDeploymentWindow.is_active.is_(True),
        )
        .all()
    )
    now = datetime.now(timezone.utc)
    active_freezes: List[Dict[str, Any]] = []
    active_allows: List[Dict[str, Any]] = []

    for w in windows:
        if w.project_id not in ("*", "default", project_id) and w.project_id != project_id:
            continue
        if w.environment_id and w.environment_id != environment_id:
            continue
        if not fnmatch.fnmatch(app_name, w.applications_pattern or "*"):
            continue
        if w.namespaces_json and not any(fnmatch.fnmatch(namespace, p) for p in w.namespaces_json):
            continue
        if not _cron_matches_now(w.cron_schedule, now):
            continue
        entry = {
            "id": w.id,
            "name": w.name,
            "windowType": w.window_type,
            "reason": w.reason,
            "manualSyncOverride": w.manual_sync_override,
        }
        if w.window_type == "freeze":
            active_freezes.append(entry)
        else:
            active_allows.append(entry)

    blocked = False
    reason = ""
    for fr in active_freezes:
        if is_manual_sync and fr.get("manualSyncOverride"):
            continue
        blocked = True
        reason = f"Deployment freeze window '{fr['name']}' is active{': ' + fr['reason'] if fr['reason'] else '.'}"
        break

    return {
        "allowed": not blocked,
        "reason": reason,
        "activeFreezes": active_freezes,
        "activeAllows": active_allows,
    }


def evaluate_environment_policy(
    db: Session,
    *,
    subscription_id: str,
    environment_id: str,
    project_id: str,
    app_name: str,
    namespace: str,
    branch: Optional[str] = None,
    version_tag: Optional[str] = None,
    image_repository: Optional[str] = None,
    image_digest: Optional[str] = None,
    pipeline_id: Optional[str] = None,
    build_number: Optional[int] = None,
    is_manual_sync: bool = True,
    approved_request: Optional[CDApprovalRequest] = None,
) -> Dict[str, Any]:
    policy = get_or_default_environment_policy(db, subscription_id, environment_id)
    violations: List[str] = []
    warnings: List[str] = []
    checks: Dict[str, Any] = {}

    win_res = check_deployment_windows(
        db,
        subscription_id=subscription_id,
        project_id=project_id,
        environment_id=environment_id,
        app_name=app_name,
        namespace=namespace,
        is_manual_sync=is_manual_sync,
    )
    checks["deploymentWindow"] = win_res
    if not win_res["allowed"]:
        violations.append(win_res["reason"])

    if not policy:
        return {
            "allowed": len(violations) == 0,
            "requiresApproval": False,
            "violations": violations,
            "warnings": warnings,
            "checks": checks,
        }

    # Branch / version checks
    if policy.allowed_ci_branches_json and branch:
        if not any(fnmatch.fnmatch(branch, pat) for pat in policy.allowed_ci_branches_json):
            violations.append(f"Branch '{branch}' is not permitted for this environment (allowed: {policy.allowed_ci_branches_json}).")

    if policy.allowed_version_patterns_json and version_tag:
        matched_ver = False
        for pat in policy.allowed_version_patterns_json:
            try:
                if re.match(pat, version_tag) or fnmatch.fnmatch(version_tag, pat):
                    matched_ver = True
                    break
            except re.error:
                if fnmatch.fnmatch(version_tag, pat):
                    matched_ver = True
                    break
        if not matched_ver:
            violations.append(f"Version '{version_tag}' does not match allowed version patterns.")

    # Allowed container registries & digest requirement
    if policy.allowed_registries_json and image_repository:
        if not any(image_repository.startswith(reg.rstrip("/")) for reg in policy.allowed_registries_json):
            violations.append(f"Image '{image_repository}' is not from an allowed container registry.")

    if policy.require_immutable_digests:
        if not image_digest or "sha256:" not in image_digest:
            violations.append("Environment policy requires an immutable image digest (@sha256:...).")

    # SonarQube quality gate check
    if policy.require_sonarqube_qg and pipeline_id:
        sq_q = db.query(BuildSonarQubeReport).filter(
            BuildSonarQubeReport.subscription_id == subscription_id,
            BuildSonarQubeReport.pipeline_id == pipeline_id,
        )
        if build_number is not None:
            sq_q = sq_q.filter(BuildSonarQubeReport.build_number == build_number)
        sq = sq_q.order_by(BuildSonarQubeReport.build_number.desc()).first()
        qg_status = (sq.qg_status if sq else "MISSING").upper()
        checks["sonarqube"] = {"qgStatus": qg_status, "buildNumber": sq.build_number if sq else None}
        if qg_status not in ("OK", "PASSED"):
            violations.append(f"SonarQube Quality Gate status is '{qg_status}' (must pass before deploying).")

    # Trivy CVE & secrets check
    if (policy.trivy_max_critical is not None or policy.trivy_max_high is not None or policy.block_on_trivy_secrets) and pipeline_id:
        tv_q = db.query(BuildTrivyReport).filter(
            BuildTrivyReport.subscription_id == subscription_id,
            BuildTrivyReport.pipeline_id == pipeline_id,
        )
        if build_number is not None:
            tv_q = tv_q.filter(BuildTrivyReport.build_number == build_number)
        trivy_rows = tv_q.all()
        crit = 0
        high = 0
        for r in trivy_rows:
            s_json = r.summary_json or {}
            sev_map = s_json.get("severity_counts") or {}
            crit += int(sev_map.get("CRITICAL") or s_json.get("critical") or 0)
            high += int(sev_map.get("HIGH") or s_json.get("high") or 0)
        secrets_count = sum(len(r.secrets_redacted_json or []) for r in trivy_rows)
        checks["trivy"] = {"critical": crit, "high": high, "secrets": secrets_count, "reportsFound": len(trivy_rows)}
        if policy.trivy_max_critical is not None and crit > policy.trivy_max_critical:
            violations.append(f"Trivy found {crit} critical CVEs (max allowed: {policy.trivy_max_critical}).")
        if policy.trivy_max_high is not None and high > policy.trivy_max_high:
            violations.append(f"Trivy found {high} high CVEs (max allowed: {policy.trivy_max_high}).")
        if policy.block_on_trivy_secrets and secrets_count > 0:
            violations.append(f"Trivy detected {secrets_count} secret(s) in artifact/source.")

    requires_approval = bool(policy.require_manual_approval)
    if requires_approval:
        if approved_request and approved_request.status == "Approved":
            checks["approval"] = {"status": "Approved", "requestId": approved_request.id}
        else:
            checks["approval"] = {"status": "Required", "minApprovals": policy.min_approvals}

    return {
        "allowed": len(violations) == 0,
        "requiresApproval": requires_approval,
        "minApprovals": policy.min_approvals,
        "violations": violations,
        "warnings": warnings,
        "checks": checks,
    }


def create_approval_request(
    db: Session,
    *,
    subscription_id: str,
    project_id: str,
    environment_id: str,
    user: User,
    application_id: Optional[str] = None,
    release_id: Optional[str] = None,
    promotion_id: Optional[str] = None,
    action_type: str = "Promote",
    target_digest: Optional[str] = None,
    manifest_hash: str = "",
    reason: str = "",
    policy_snapshot: Optional[Dict[str, Any]] = None,
    ttl_hours: int = 72,
) -> CDApprovalRequest:
    policy = get_or_default_environment_policy(db, subscription_id, environment_id)
    min_app = policy.min_approvals if policy else 1
    req = CDApprovalRequest(
        subscription_id=subscription_id,
        project_id=project_id,
        environment_id=environment_id,
        application_id=application_id,
        release_id=release_id,
        promotion_id=promotion_id,
        requested_by_user_id=user.id,
        requested_by_username=user.username,
        action_type=action_type,
        target_digest=target_digest,
        manifest_hash=manifest_hash,
        min_approvals=max(1, min_app),
        approved_count=0,
        status="Pending",
        reason=reason,
        policy_snapshot_json=policy_snapshot or {},
        expires_at=datetime.now(timezone.utc) + timedelta(hours=ttl_hours),
    )
    db.add(req)
    db.flush()
    return req


def submit_approval_decision(
    db: Session,
    *,
    subscription_id: str,
    approval_id: str,
    reviewer: User,
    decision: str,  # Approved | Rejected
    comment: str = "",
) -> CDApprovalRequest:
    req = (
        db.query(CDApprovalRequest)
        .filter(
            CDApprovalRequest.id == approval_id,
            CDApprovalRequest.subscription_id == subscription_id,
        )
        .first()
    )
    if not req:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Approval request not found.")

    if req.status in ("Rejected", "Cancelled", "Invalidated", "Expired"):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Approval request is in terminal status '{req.status}'.",
        )
    if req.expires_at:
        exp = req.expires_at if req.expires_at.tzinfo else req.expires_at.replace(tzinfo=timezone.utc)
        if exp < datetime.now(timezone.utc):
            req.status = "Expired"
            db.commit()
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Approval request has expired.")

    policy = get_or_default_environment_policy(db, subscription_id, req.environment_id)
    prevent_self = policy.prevent_self_approval if policy else True
    if prevent_self and reviewer.id == req.requested_by_user_id and decision == "Approved":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Separation of duties violation: requester cannot approve their own deployment or promotion.",
        )

    role = resolve_user_cd_role(db, subscription_id, reviewer, project_id=req.project_id)
    if policy:
        if policy.authorized_approver_user_ids_json and reviewer.id not in policy.authorized_approver_user_ids_json:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You are not listed as an authorized approver for this environment.",
            )
        if policy.authorized_approver_roles_json and role not in policy.authorized_approver_roles_json and role != "PlatformAdmin":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role '{role}' is not authorized to approve for this environment.",
            )
    else:
        require_cd_permission(db, subscription_id, reviewer, "approve", project_id=req.project_id)

    existing = (
        db.query(CDApprovalDecision)
        .filter(
            CDApprovalDecision.approval_request_id == req.id,
            CDApprovalDecision.reviewer_user_id == reviewer.id,
        )
        .first()
    )
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="You have already submitted a decision for this approval request.",
        )

    norm_dec = "Approved" if decision.lower().startswith("approv") else "Rejected"
    db.add(
        CDApprovalDecision(
            subscription_id=subscription_id,
            approval_request_id=req.id,
            reviewer_user_id=reviewer.id,
            reviewer_username=reviewer.username,
            decision=norm_dec,
            comment=comment,
        )
    )
    db.flush()

    if norm_dec == "Rejected":
        req.status = "Rejected"
    else:
        req.approved_count = (req.approved_count or 0) + 1
        if req.approved_count >= req.min_approvals:
            req.status = "Approved"
    db.commit()
    db.refresh(req)
    return req


def invalidate_stale_approvals(
    db: Session,
    *,
    subscription_id: str,
    application_id: Optional[str] = None,
    environment_id: Optional[str] = None,
    new_digest: Optional[str] = None,
    new_manifest_hash: Optional[str] = None,
) -> int:
    q = db.query(CDApprovalRequest).filter(
        CDApprovalRequest.subscription_id == subscription_id,
        CDApprovalRequest.status.in_(["Pending", "Approved"]),
    )
    if application_id:
        q = q.filter(CDApprovalRequest.application_id == application_id)
    if environment_id:
        q = q.filter(CDApprovalRequest.environment_id == environment_id)

    invalidated = 0
    for req in q.all():
        digest_changed = bool(new_digest and req.target_digest and req.target_digest != new_digest)
        hash_changed = bool(new_manifest_hash and req.manifest_hash and req.manifest_hash != new_manifest_hash)
        if digest_changed or hash_changed:
            req.status = "Invalidated"
            invalidated += 1
    if invalidated:
        db.flush()
    return invalidated
