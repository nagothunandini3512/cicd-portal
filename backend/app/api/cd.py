import csv
import hashlib
import hmac
import io
import json
import os
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import quote

import httpx
import yaml
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import get_db
from app.models.build_reports import BuildExecutionSnapshot, BuildSonarQubeReport, BuildTrivyReport
from app.models.gitops import (
    AuditLog,
    CDApprovalDecision,
    CDApprovalRequest,
    CDContainerRegistry,
    CDDeploymentEvent,
    CDDeploymentTemplate,
    CDDeploymentWindow,
    CDEnvironmentPolicy,
    CDOperation,
    CDProjectRBACBinding,
    CDRelease,
    CDReleasePromotion,
    CDWebhookEvent,
    CDNotificationConfig,
    CDNotificationDelivery,
    GitOpsApplicationRecord,
    GitOpsApplicationSetRecord,
    GitOpsCiToCdLink,
    GitOpsClusterRecord,
    GitOpsDeploymentHistory,
    GitOpsEnvironmentRecord,
    GitOpsProject,
    GitOpsRepositoryRecord,
)
from app.models.pipeline import Pipeline, PipelineExecutionRecord, PublishedArtifactRecord
from app.models.subscription import Subscription, ToolInstance
from app.models.user import User
from app.schemas.cd import (
    CDApplicationSetPreviewRequest,
    CDApplicationUpdate,
    CDApprovalCreateRequest,
    CDApprovalDecisionRequest,
    CDBulkAppActionRequest,
    CDClusterKubeconfigParseRequest,
    CDClusterRotateCredentials,
    CDClusterUpsert,
    CDContainerRegistryUpsert,
    CDCopilotAnalyzeRequest,
    CDDeploymentWindowUpsert,
    CDEnvironmentPolicyUpsert,
    CDManifestCommitRequest,
    CDManifestGenerateRequest,
    CDNotificationConfigUpsert,
    CDProjectRBACBindingUpsert,
    CDReleaseCreateRequest,
    CDReleasePromoteRequest,
    CDRepositoryDiscoverRequest,
    CDRepositoryRotateSecret,
    CDRepositoryUpsert,
    CDRollbackRequest,
    CDRolloutActionRequest,
    CDSyncRequest,
    CDTemplateRenderRequest,
    CDTemplateUpsert,
)
from app.schemas.gitops import CiToCdLinkUpsert, GitOpsApplicationSetCreate
from app.security import (
    get_current_user,
    require_active_subscription,
    sanitize_log_line,
    validate_external_url,
)
from app.services.ai.build_analyzer import analyze_argocd, serialize_analysis
from app.services.argocd_service import (
    add_audit_log,
    get_tenant_argocd_client,
    sanitize_manifest_secrets,
)
from app.services.cd_git_service import (
    commit_files_to_git,
    detect_git_provider,
    discover_repository,
    fetch_git_file,
    update_git_yaml_key,
)
from app.services.cd_kubernetes_service import (
    fetch_cluster_live_details,
    parse_kubeconfig_yaml,
    query_prometheus_metrics,
    validate_kubernetes_cluster,
)
from app.services.cd_manifest_service import (
    detect_multisource_conflicts,
    generate_manifest_bundle,
    is_valid_dns_label,
    normalize_argo_source,
    normalize_argo_sync_policy,
)
from app.services.cd_notification_service import (
    deliver_single_notification,
    dispatch_cd_event,
    retry_notification_delivery,
)
from app.services.cd_policy_service import (
    create_approval_request,
    evaluate_environment_policy,
    get_or_default_environment_policy,
    invalidate_stale_approvals,
    require_cd_permission,
    resolve_user_cd_role,
    submit_approval_decision,
    validate_project_isolation,
)
from app.services.cd_template_service import (
    ensure_builtin_templates_seeded,
    render_template_preview,
)
from app.services.credential_service import retrieve_secret, store_secret
from app.services.instance_resolver import resolve_argocd_instance
from app.workers.cd_worker import cd_sync_application_task, execute_cd_sync_operation

settings = get_settings()
router = APIRouter(prefix="/api/cd", tags=["Enterprise GitOps CD"])


def _serialize_policy(p: Optional[CDEnvironmentPolicy]) -> Dict[str, Any]:
    if not p:
        return {
            "syncMode": "Manual",
            "requireManualApproval": False,
            "minApprovals": 1,
            "authorizedApproverRoles": [],
            "authorizedApproverUserIds": [],
            "preventSelfApproval": True,
            "allowedCiBranches": [],
            "allowedVersionPatterns": [],
            "requireSonarQubeQG": False,
            "trivyMaxCritical": None,
            "trivyMaxHigh": None,
            "blockOnTrivySecrets": True,
            "allowedRegistries": [],
            "requireImmutableDigests": False,
            "autoPrune": False,
            "selfHeal": False,
            "enforceDeploymentWindows": False,
            "rollbackPolicy": {},
        }
    return {
        "id": p.id,
        "environmentId": p.environment_id,
        "syncMode": p.sync_mode,
        "requireManualApproval": p.require_manual_approval,
        "minApprovals": p.min_approvals,
        "authorizedApproverRoles": p.authorized_approver_roles_json or [],
        "authorizedApproverUserIds": p.authorized_approver_user_ids_json or [],
        "preventSelfApproval": p.prevent_self_approval,
        "allowedCiBranches": p.allowed_ci_branches_json or [],
        "allowedVersionPatterns": p.allowed_version_patterns_json or [],
        "requireSonarQubeQG": p.require_sonarqube_qg,
        "trivyMaxCritical": p.trivy_max_critical,
        "trivyMaxHigh": p.trivy_max_high,
        "blockOnTrivySecrets": p.block_on_trivy_secrets,
        "allowedRegistries": p.allowed_registries_json or [],
        "requireImmutableDigests": p.require_immutable_digests,
        "autoPrune": p.auto_prune,
        "selfHeal": p.self_heal,
        "enforceDeploymentWindows": p.enforce_deployment_windows,
        "rollbackPolicy": p.rollback_policy_json or {},
    }


def _serialize_app(a: GitOpsApplicationRecord) -> Dict[str, Any]:
    cfg = a.config_json or {}
    sources = cfg.get("sources") or []
    primary_repo = a.repo_url or (sources[0].get("repoUrl") if sources and isinstance(sources[0], dict) else "")
    return {
        "id": a.id,
        "name": a.name,
        "projectId": a.project_id,
        "environmentId": a.environment_id,
        "clusterId": a.cluster_id,
        "namespace": a.namespace,
        "sourceType": a.source_type,
        "repoUrl": primary_repo,
        "targetRevision": a.target_revision or cfg.get("targetRevision") or "HEAD",
        "currentRevision": a.current_revision,
        "healthStatus": a.health_status,
        "syncStatus": a.sync_status,
        "applicationSetId": a.applicationset_id,
        "syncPolicy": a.sync_policy_json or cfg.get("syncPolicy") or {},
        "ignoreDifferences": a.ignore_differences_json or [],
        "managedNamespaces": a.managed_namespaces_json or [],
        "lastSyncedAt": a.last_synced_at.isoformat() if a.last_synced_at else None,
        "lastRefreshedAt": a.last_refreshed_at.isoformat() if a.last_refreshed_at else None,
        "createdAt": a.created_at.isoformat(),
        **cfg,
    }


def _serialize_approval(db: Session, a: CDApprovalRequest) -> Dict[str, Any]:
    decisions = (
        db.query(CDApprovalDecision)
        .filter(CDApprovalDecision.approval_request_id == a.id)
        .order_by(CDApprovalDecision.created_at.asc())
        .all()
    )
    return {
        "id": a.id,
        "projectId": a.project_id,
        "environmentId": a.environment_id,
        "applicationId": a.application_id,
        "releaseId": a.release_id,
        "promotionId": a.promotion_id,
        "requestedByUserId": a.requested_by_user_id,
        "requestedByUsername": a.requested_by_username,
        "actionType": a.action_type,
        "targetDigest": a.target_digest,
        "manifestHash": a.manifest_hash,
        "minApprovals": a.min_approvals,
        "approvedCount": a.approved_count,
        "status": a.status,
        "reason": a.reason,
        "policySnapshot": a.policy_snapshot_json or {},
        "expiresAt": a.expires_at.isoformat() if a.expires_at else None,
        "createdAt": a.created_at.isoformat(),
        "decisions": [
            {
                "id": d.id,
                "reviewerUserId": d.reviewer_user_id,
                "reviewerUsername": d.reviewer_username,
                "decision": d.decision,
                "comment": d.comment,
                "createdAt": d.created_at.isoformat(),
            }
            for d in decisions
        ],
    }


def _dispatch_sync(
    db: Session,
    *,
    subscription_id: str,
    application: GitOpsApplicationRecord,
    actor: str,
    prune: bool = False,
    dry_run: bool = False,
    revision: Optional[str] = None,
    resources: Optional[List[Dict[str, Any]]] = None,
    sync_options: Optional[List[str]] = None,
    async_mode: bool = False,
    idempotency_key: Optional[str] = None,
    trigger_source: str = "ManualSync",
) -> Dict[str, Any]:
    if idempotency_key:
        existing_op = (
            db.query(CDOperation)
            .filter(
                CDOperation.subscription_id == subscription_id,
                CDOperation.idempotency_key == idempotency_key,
            )
            .first()
        )
        if existing_op:
            return {"status": existing_op.status.lower(), "operationId": existing_op.id, "deduplicated": True}

    op = CDOperation(
        subscription_id=subscription_id,
        application_id=application.id,
        environment_id=application.environment_id,
        operation_type=trigger_source,
        idempotency_key=idempotency_key,
        status="Queued",
        requested_by=actor,
        payload_json={"prune": prune, "dryRun": dry_run, "revision": revision},
    )
    db.add(op)
    db.commit()
    db.refresh(op)

    if async_mode and os.getenv("CD_FORCE_SYNC_INLINE", "false").lower() != "true":
        try:
            task = cd_sync_application_task.delay(
                op.id,
                subscription_id,
                application.id,
                actor,
                prune,
                dry_run,
                revision,
                resources,
                sync_options,
                trigger_source,
            )
            op.celery_task_id = task.id
            db.commit()
            return {"status": "queued", "operationId": op.id, "taskId": task.id}
        except Exception:
            pass

    result = execute_cd_sync_operation(
        db,
        operation_id=op.id,
        subscription_id=subscription_id,
        application_id=application.id,
        actor=actor,
        prune=prune,
        dry_run=dry_run,
        revision=revision,
        resources=resources,
        sync_options=sync_options,
        trigger_source=trigger_source,
    )
    result["operationId"] = op.id
    return result


# ---------------------------------------------------------------------------
# 1. Overview & Onboarding State
# ---------------------------------------------------------------------------

@router.get("/overview")
def cd_overview(
    projectId: Optional[str] = Query(None),
    environmentId: Optional[str] = Query(None),
    clusterId: Optional[str] = Query(None),
    health: Optional[str] = Query(None),
    sync: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    argo_instance_info: Dict[str, Any] = {"provisioned": False}
    try:
        cfg = resolve_argocd_instance(db, sub.id, require_active=False)
        argo_instance_info = {
            "provisioned": True,
            "instanceId": cfg.instance_id,
            "namespace": cfg.namespace,
            "serviceUrl": cfg.service_url,
            "status": "Active",
        }
        try:
            client, _ = get_tenant_argocd_client(db, sub.id)
            ver = client.get_version()
            argo_instance_info["version"] = ver.get("Version") or ver.get("version") or "argocd"
        except Exception as exc:
            argo_instance_info["liveReachable"] = False
            argo_instance_info["liveError"] = str(getattr(exc, "detail", exc))
        else:
            argo_instance_info["liveReachable"] = True
    except HTTPException:
        argo_instance_info = {"provisioned": False}

    repos = db.query(GitOpsRepositoryRecord).filter(GitOpsRepositoryRecord.subscription_id == sub.id).all()
    clusters = db.query(GitOpsClusterRecord).filter(GitOpsClusterRecord.subscription_id == sub.id).all()
    envs = db.query(GitOpsEnvironmentRecord).filter(GitOpsEnvironmentRecord.subscription_id == sub.id).all()
    apps_q = db.query(GitOpsApplicationRecord).filter(GitOpsApplicationRecord.subscription_id == sub.id)
    if projectId:
        apps_q = apps_q.filter(GitOpsApplicationRecord.project_id == projectId)
    if environmentId:
        apps_q = apps_q.filter(GitOpsApplicationRecord.environment_id == environmentId)
    if clusterId:
        apps_q = apps_q.filter(GitOpsApplicationRecord.cluster_id == clusterId)
    if health:
        apps_q = apps_q.filter(GitOpsApplicationRecord.health_status == health)
    if sync:
        apps_q = apps_q.filter(GitOpsApplicationRecord.sync_status == sync)
    apps = apps_q.all()

    pending_approvals = (
        db.query(CDApprovalRequest)
        .filter(CDApprovalRequest.subscription_id == sub.id, CDApprovalRequest.status == "Pending")
        .count()
    )
    active_freezes = (
        db.query(CDDeploymentWindow)
        .filter(
            CDDeploymentWindow.subscription_id == sub.id,
            CDDeploymentWindow.is_active.is_(True),
            CDDeploymentWindow.window_type == "freeze",
        )
        .count()
    )
    recent_history = (
        db.query(GitOpsDeploymentHistory)
        .filter(GitOpsDeploymentHistory.subscription_id == sub.id)
        .order_by(GitOpsDeploymentHistory.started_at.desc())
        .limit(12)
        .all()
    )

    onboarding = {
        "instanceProvisioned": bool(argo_instance_info.get("provisioned")),
        "repositoryConnected": len(repos) > 0,
        "clusterRegistered": len(clusters) > 0,
        "environmentConfigured": len(envs) > 0,
        "applicationDeployed": len(apps) > 0,
    }
    onboarding["completedSteps"] = sum(1 for v in onboarding.values() if v is True)
    onboarding["totalSteps"] = 5
    onboarding["isOperational"] = onboarding["completedSteps"] == 5

    return {
        "role": resolve_user_cd_role(db, sub.id, user, project_id=projectId),
        "argoInstance": argo_instance_info,
        "onboarding": onboarding,
        "metrics": {
            "totalRepositories": len(repos),
            "totalClusters": len(clusters),
            "totalEnvironments": len(envs),
            "totalApplications": len(apps),
            "healthyApps": sum(1 for a in apps if a.health_status == "Healthy"),
            "degradedApps": sum(1 for a in apps if a.health_status == "Degraded"),
            "progressingApps": sum(1 for a in apps if a.health_status == "Progressing"),
            "syncedApps": sum(1 for a in apps if a.sync_status == "Synced"),
            "outOfSyncApps": sum(1 for a in apps if a.sync_status == "OutOfSync"),
            "pendingApprovals": pending_approvals,
            "activeFreezeWindows": active_freezes,
            "failedDeployments": sum(1 for h in recent_history if h.status == "Failed"),
        },
        "applications": [_serialize_app(a) for a in apps],
        "recentDeployments": [
            {
                "id": h.id,
                "applicationId": h.application_id,
                "applicationName": h.application_name,
                "environmentId": h.environment_id,
                "environmentName": h.environment_name,
                "clusterName": h.cluster_name,
                "namespace": h.namespace,
                "revision": h.revision,
                "status": h.status,
                "triggerSource": h.trigger_source,
                "actor": h.actor,
                "isExternalDrift": h.is_external_drift,
                "failureSummary": h.failure_summary,
                "startedAt": h.started_at.isoformat(),
            }
            for h in recent_history
        ],
    }


# ---------------------------------------------------------------------------
# 2. Repositories & Auto-Discovery
# ---------------------------------------------------------------------------

@router.get("/repositories")
def list_cd_repositories(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(GitOpsRepositoryRecord)
        .filter(GitOpsRepositoryRecord.subscription_id == sub.id)
        .order_by(GitOpsRepositoryRecord.created_at.desc())
        .all()
    )
    apps = db.query(GitOpsApplicationRecord).filter(GitOpsApplicationRecord.subscription_id == sub.id).all()
    return [
        {
            "id": r.id,
            "name": r.name,
            "type": r.repo_type,
            "provider": r.provider or detect_git_provider(r.url),
            "url": r.url,
            "authMethod": r.auth_method,
            "associatedProjectId": r.associated_project_id,
            "description": r.description,
            "credentialStatus": "Configured" if r.credential_reference else "Public",
            "connectionStatus": r.connection_status,
            "lastCheckMessage": r.last_check_message,
            "lastCheckedAt": r.last_checked_at.isoformat() if r.last_checked_at else None,
            "discoverySummary": r.discovery_cache_json or {},
            "inUseCount": sum(
                1
                for a in apps
                if any(s.get("repoId") == r.id or s.get("repoUrl") == r.url for s in ((a.config_json or {}).get("sources") or []))
            ),
            "createdAt": r.created_at.isoformat(),
            **(r.config_json or {}),
        }
        for r in rows
    ]


@router.post("/repositories", status_code=status.HTTP_201_CREATED)
def upsert_cd_repository(
    req: CDRepositoryUpsert,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_cd_permission(db, sub.id, user, "manage_infra", project_id=req.associatedProjectId)
    if req.type != "OCI" and not req.url.startswith("oci://"):
        validate_external_url(req.url, allow_http=True, allow_private=False)
    else:
        validate_external_url("https://" + req.url.removeprefix("oci://"), allow_http=False, allow_private=False)
    if req.proxyUrl:
        validate_external_url(req.proxyUrl, allow_http=True, allow_private=False)

    argo_client, instance_id = get_tenant_argocd_client(db, sub.id)
    argo_payload: Dict[str, Any] = {
        "repo": req.url,
        "name": req.name,
        "type": req.type.lower(),
        "project": req.associatedProjectId or "default",
        "insecure": req.tlsSkipVerify,
    }
    if req.proxyUrl:
        argo_payload["proxy"] = req.proxyUrl

    cred_ref = None
    if req.rawSecretInput:
        cred_ref = store_secret(
            db,
            sub.id,
            "gitops_repo",
            {"secret": req.rawSecretInput, "username": req.username or ""},
            metadata={"repo_url": req.url, "auth_method": req.authMethod},
        )
        if req.authMethod == "SSH":
            argo_payload["sshPrivateKey"] = req.rawSecretInput
        else:
            argo_payload["username"] = req.username or "git"
            argo_payload["password"] = req.rawSecretInput

    ca_ref = None
    if req.customCaPem:
        ca_ref = store_secret(db, sub.id, "gitops_repo_ca", {"ca_pem": req.customCaPem})

    argo_res = argo_client.register_repository(argo_payload)
    conn_state = (argo_res.get("connectionState") or {}).get("status") or "Connected"
    conn_msg = (argo_res.get("connectionState") or {}).get("message") or "Registered in tenant Argo CD."
    provider = req.provider or detect_git_provider(req.url)

    rec = None
    if req.id:
        rec = (
            db.query(GitOpsRepositoryRecord)
            .filter(GitOpsRepositoryRecord.id == req.id, GitOpsRepositoryRecord.subscription_id == sub.id)
            .first()
        )
    if rec is None:
        rec = GitOpsRepositoryRecord(
            subscription_id=sub.id,
            argocd_instance_id=instance_id,
            name=req.name,
            repo_type=req.type,
            provider=provider,
            url=req.url,
            auth_method=req.authMethod,
            associated_project_id=req.associatedProjectId,
            description=req.description,
            credential_reference=cred_ref,
            custom_ca_ref=ca_ref,
            ssh_known_hosts=req.sshKnownHosts,
            proxy_url=req.proxyUrl,
            connection_status=conn_state,
            last_check_message=conn_msg,
            last_checked_at=datetime.now(timezone.utc),
            config_json={"tlsSkipVerify": req.tlsSkipVerify},
        )
        db.add(rec)
    else:
        rec.name = req.name
        rec.repo_type = req.type
        rec.provider = provider
        rec.url = req.url
        rec.auth_method = req.authMethod
        rec.associated_project_id = req.associatedProjectId
        rec.description = req.description
        if cred_ref:
            rec.credential_reference = cred_ref
        if ca_ref:
            rec.custom_ca_ref = ca_ref
        rec.ssh_known_hosts = req.sshKnownHosts
        rec.proxy_url = req.proxyUrl
        rec.connection_status = conn_state
        rec.last_check_message = conn_msg
        rec.last_checked_at = datetime.now(timezone.utc)
        rec.config_json = {"tlsSkipVerify": req.tlsSkipVerify}

    add_audit_log(db, sub.id, user.id, user.username, "Repository", f"Saved {req.type} repository '{req.name}'", req.url, project_id=req.associatedProjectId)
    db.commit()
    db.refresh(rec)
    return {
        "id": rec.id,
        "name": rec.name,
        "type": rec.repo_type,
        "provider": rec.provider,
        "url": rec.url,
        "authMethod": rec.auth_method,
        "associatedProjectId": rec.associated_project_id,
        "credentialStatus": "Configured" if rec.credential_reference else "Public",
        "connectionStatus": rec.connection_status,
        "lastCheckMessage": rec.last_check_message,
        "createdAt": rec.created_at.isoformat(),
    }


@router.post("/repositories/{repo_id}/rotate")
def rotate_repository_credentials(
    repo_id: str,
    req: CDRepositoryRotateSecret,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(GitOpsRepositoryRecord)
        .filter(GitOpsRepositoryRecord.id == repo_id, GitOpsRepositoryRecord.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Repository not found.")
    require_cd_permission(db, sub.id, user, "manage_infra", project_id=rec.associated_project_id)

    auth_method = req.authMethod or rec.auth_method
    rec.credential_reference = store_secret(
        db,
        sub.id,
        "gitops_repo",
        {"secret": req.rawSecretInput, "username": req.username or "git"},
        existing_reference=rec.credential_reference,
    )
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    argo_payload: Dict[str, Any] = {"repo": rec.url, "name": rec.name, "type": rec.repo_type.lower()}
    if auth_method == "SSH":
        argo_payload["sshPrivateKey"] = req.rawSecretInput
    else:
        argo_payload["username"] = req.username or "git"
        argo_payload["password"] = req.rawSecretInput
    argo_client.register_repository(argo_payload)
    rec.auth_method = auth_method
    rec.last_checked_at = datetime.now(timezone.utc)
    add_audit_log(db, sub.id, user.id, user.username, "Repository", f"Rotated credentials for '{rec.name}'", rec.url)
    db.commit()
    return {"status": "rotated", "id": rec.id}


@router.post("/repositories/{repo_id}/test")
def test_saved_repository(
    repo_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(GitOpsRepositoryRecord)
        .filter(GitOpsRepositoryRecord.id == repo_id, GitOpsRepositoryRecord.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Repository not found.")
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    payload: Dict[str, Any] = {"repo": rec.url, "type": rec.repo_type.lower(), "insecure": bool((rec.config_json or {}).get("tlsSkipVerify", False))}
    if rec.credential_reference:
        sec = retrieve_secret(db, sub.id, rec.credential_reference)
        if rec.auth_method == "SSH":
            payload["sshPrivateKey"] = sec.get("secret", "")
        else:
            payload["username"] = sec.get("username") or "git"
            payload["password"] = sec.get("secret") or ""
    res = argo_client.validate_repository(payload)
    rec.connection_status = "Connected" if res.get("ok", True) else "Failed"
    rec.last_checked_at = datetime.now(timezone.utc)
    db.commit()
    return {"ok": True, "details": res}


@router.post("/repositories/{repo_id}/discover")
def discover_saved_repository(
    repo_id: str,
    req: CDRepositoryDiscoverRequest,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(GitOpsRepositoryRecord)
        .filter(GitOpsRepositoryRecord.id == repo_id, GitOpsRepositoryRecord.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Repository not found.")

    token = None
    username = None
    if rec.credential_reference:
        try:
            sec = retrieve_secret(db, sub.id, rec.credential_reference)
            token = sec.get("secret") or None
            username = sec.get("username") or None
        except Exception:
            pass

    discovery = discover_repository(
        repo_url=rec.url,
        repo_type=rec.repo_type,
        auth_method=rec.auth_method,
        token=token,
        username=username,
        ref=req.ref,
        path_prefix=req.pathPrefix,
    )
    rec.discovery_cache_json = {
        "defaultBranch": discovery.get("default_branch"),
        "detected": discovery.get("detected"),
        "branchCount": len(discovery.get("branches") or []),
        "discoveredAt": datetime.now(timezone.utc).isoformat(),
    }
    db.commit()
    return discovery


@router.get("/repositories/{repo_id}/file")
def preview_repository_file(
    repo_id: str,
    path: str = Query(...),
    ref: str = Query("main"),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(GitOpsRepositoryRecord)
        .filter(GitOpsRepositoryRecord.id == repo_id, GitOpsRepositoryRecord.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Repository not found.")
    token = None
    if rec.credential_reference:
        try:
            sec = retrieve_secret(db, sub.id, rec.credential_reference)
            token = sec.get("secret")
        except Exception:
            pass
    file_data = fetch_git_file(repo_url=rec.url, file_path=path, ref=ref, token=token)
    file_data["content"] = sanitize_manifest_secrets(file_data["content"])
    return file_data


@router.delete("/repositories/{repo_id}")
def delete_cd_repository(
    repo_id: str,
    force: bool = Query(False),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(GitOpsRepositoryRecord)
        .filter(GitOpsRepositoryRecord.id == repo_id, GitOpsRepositoryRecord.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Repository not found.")
    require_cd_permission(db, sub.id, user, "delete", project_id=rec.associated_project_id)

    apps = db.query(GitOpsApplicationRecord).filter(GitOpsApplicationRecord.subscription_id == sub.id).all()
    using_apps = [
        a.name
        for a in apps
        if a.repo_url == rec.url or any(s.get("repoId") == rec.id or s.get("repoUrl") == rec.url for s in ((a.config_json or {}).get("sources") or []))
    ]
    if using_apps and not force:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Repository is referenced by active application(s): {', '.join(using_apps)}. Pass force=true to override.",
        )

    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    argo_client.delete_repository(rec.url)
    add_audit_log(db, sub.id, user.id, user.username, "Repository", f"Deleted repository '{rec.name}'", rec.url)
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": repo_id}


# ---------------------------------------------------------------------------
# 3. Clusters & Cluster Details
# ---------------------------------------------------------------------------

@router.post("/clusters/parse-kubeconfig")
def parse_cd_kubeconfig(
    req: CDClusterKubeconfigParseRequest,
    sub: Subscription = Depends(require_active_subscription),
):
    parsed = parse_kubeconfig_yaml(req.kubeconfigYaml, selected_context=req.selectedContext)
    # Never echo raw bearer token or client key back unnecessarily
    return {
        "contexts": parsed["contexts"],
        "selectedContext": parsed["selected_context"],
        "server": parsed["server"],
        "defaultNamespace": parsed["default_namespace"],
        "tlsVerify": parsed["tls_verify"],
        "caFingerprint": parsed["ca_fingerprint"],
        "authMode": parsed["auth_mode"],
        "hasToken": bool(parsed["bearer_token"]),
    }


@router.get("/clusters")
def list_cd_clusters(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(GitOpsClusterRecord)
        .filter(GitOpsClusterRecord.subscription_id == sub.id)
        .order_by(GitOpsClusterRecord.created_at.desc())
        .all()
    )
    apps = db.query(GitOpsApplicationRecord).filter(GitOpsApplicationRecord.subscription_id == sub.id).all()
    return [
        {
            "id": c.id,
            "name": c.name,
            "distribution": c.distribution,
            "apiEndpoint": c.api_endpoint,
            "k8sVersion": c.k8s_version,
            "connectionMethod": c.connection_method,
            "connectionStatus": c.connection_status,
            "lastCheckedAt": c.last_checked_at.isoformat() if c.last_checked_at else None,
            "validationChecks": c.validation_checks_json or {},
            "labels": c.labels_json or {},
            "capabilities": c.capabilities_json or {},
            "appCount": sum(1 for a in apps if a.cluster_id == c.id),
            "createdAt": c.created_at.isoformat(),
            **(c.config_json or {}),
        }
        for c in rows
    ]


@router.post("/clusters", status_code=status.HTTP_201_CREATED)
def upsert_cd_cluster(
    req: CDClusterUpsert,
    validate_live: bool = Query(False),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_cd_permission(db, sub.id, user, "manage_infra")

    endpoint = req.apiEndpoint
    bearer_token = req.bearerToken
    ca_cert = req.caCertificate
    tls_verify = req.tlsVerify

    if req.kubeconfigYaml and req.connectionMethod == "Kubeconfig":
        parsed = parse_kubeconfig_yaml(req.kubeconfigYaml, selected_context=req.selectedContext)
        endpoint = parsed["server"]
        bearer_token = parsed["bearer_token"] or bearer_token
        ca_cert = parsed["ca_data_b64"] or ca_cert
        tls_verify = parsed["tls_verify"]

    validate_external_url(endpoint, allow_http=True, allow_private=False)
    if req.prometheusUrl:
        validate_external_url(req.prometheusUrl, allow_http=True, allow_private=False)

    argo_client, instance_id = get_tenant_argocd_client(db, sub.id)
    cred_ref = store_secret(
        db,
        sub.id,
        "gitops_cluster",
        {
            "bearer_token": bearer_token or "",
            "kubeconfig": req.kubeconfigYaml or "",
            "ca_cert": ca_cert or "",
        },
        metadata={"cluster": req.name},
    )

    argo_cluster_payload = {
        "name": req.name,
        "server": endpoint,
        "namespaces": req.allowedNamespaces,
        "labels": req.labels,
        "config": {
            "bearerToken": bearer_token,
            "tlsClientConfig": {"insecure": not tls_verify, "caData": ca_cert},
        },
    }
    argo_res = argo_client.register_cluster(argo_cluster_payload)
    conn_state = ((argo_res.get("info") or {}).get("connectionState") or {}).get("status") or "Connected"
    k8s_version = ((argo_res.get("info") or {}).get("serverVersion")) or None
    val_checks: Dict[str, Any] = {}
    caps: Dict[str, Any] = {"prometheus_configured": bool(req.prometheusUrl)}

    if validate_live and bearer_token:
        live_val = validate_kubernetes_cluster(
            api_endpoint=endpoint,
            bearer_token=bearer_token,
            tls_verify=tls_verify,
            allowed_namespaces=req.allowedNamespaces,
        )
        conn_state = live_val["connection_status"]
        k8s_version = live_val["k8s_version"]
        val_checks = live_val["validation_checks"]
        caps = {**live_val["capabilities"], "prometheus_configured": bool(req.prometheusUrl)}

    rec = None
    if req.id:
        rec = db.query(GitOpsClusterRecord).filter(GitOpsClusterRecord.id == req.id, GitOpsClusterRecord.subscription_id == sub.id).first()

    cfg = {
        "description": req.description,
        "allowedNamespaces": req.allowedNamespaces,
        "tlsVerify": tls_verify,
        "leastPrivilegeServiceAccount": req.leastPrivilegeServiceAccount,
        "prometheusUrl": req.prometheusUrl,
        **req.config,
    }
    if rec is None:
        rec = GitOpsClusterRecord(
            subscription_id=sub.id,
            argocd_instance_id=instance_id,
            name=req.name,
            distribution=req.distribution,
            api_endpoint=endpoint,
            k8s_version=k8s_version,
            connection_method=req.connectionMethod,
            credential_reference=cred_ref,
            connection_status=conn_state,
            last_checked_at=datetime.now(timezone.utc),
            validation_checks_json=val_checks,
            labels_json=req.labels,
            capabilities_json=caps,
            config_json=cfg,
        )
        db.add(rec)
    else:
        rec.name = req.name
        rec.distribution = req.distribution
        rec.api_endpoint = endpoint
        rec.k8s_version = k8s_version or rec.k8s_version
        rec.connection_method = req.connectionMethod
        rec.credential_reference = cred_ref
        rec.connection_status = conn_state
        rec.last_checked_at = datetime.now(timezone.utc)
        if val_checks:
            rec.validation_checks_json = val_checks
        rec.labels_json = req.labels
        rec.capabilities_json = caps
        rec.config_json = cfg

    add_audit_log(db, sub.id, user.id, user.username, "Cluster", f"Saved cluster '{req.name}'", endpoint)
    db.commit()
    db.refresh(rec)
    return {
        "id": rec.id,
        "name": rec.name,
        "distribution": rec.distribution,
        "apiEndpoint": rec.api_endpoint,
        "k8sVersion": rec.k8s_version,
        "connectionStatus": rec.connection_status,
        "validationChecks": rec.validation_checks_json,
        "capabilities": rec.capabilities_json,
        "createdAt": rec.created_at.isoformat(),
        **(rec.config_json or {}),
    }


@router.post("/clusters/{cluster_id}/rotate")
def rotate_cluster_credentials(
    cluster_id: str,
    req: CDClusterRotateCredentials,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    c = db.query(GitOpsClusterRecord).filter(GitOpsClusterRecord.id == cluster_id, GitOpsClusterRecord.subscription_id == sub.id).first()
    if not c:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cluster not found.")
    require_cd_permission(db, sub.id, user, "manage_infra")

    token = req.bearerToken
    ca_cert = req.caCertificate
    if req.kubeconfigYaml:
        parsed = parse_kubeconfig_yaml(req.kubeconfigYaml)
        token = parsed["bearer_token"] or token
        ca_cert = parsed["ca_data_b64"] or ca_cert

    c.credential_reference = store_secret(
        db,
        sub.id,
        "gitops_cluster",
        {"bearer_token": token or "", "kubeconfig": req.kubeconfigYaml or "", "ca_cert": ca_cert or ""},
        existing_reference=c.credential_reference,
    )
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    argo_client.register_cluster(
        {
            "name": c.name,
            "server": c.api_endpoint,
            "config": {
                "bearerToken": token,
                "tlsClientConfig": {"insecure": not bool((c.config_json or {}).get("tlsVerify", True)), "caData": ca_cert},
            },
        }
    )
    add_audit_log(db, sub.id, user.id, user.username, "Cluster", f"Rotated credentials for cluster '{c.name}'", c.api_endpoint)
    db.commit()
    return {"status": "rotated", "id": c.id}


@router.post("/clusters/{cluster_id}/validate")
def validate_saved_cluster(
    cluster_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    c = db.query(GitOpsClusterRecord).filter(GitOpsClusterRecord.id == cluster_id, GitOpsClusterRecord.subscription_id == sub.id).first()
    if not c:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cluster not found.")

    bearer_token = None
    if c.credential_reference:
        sec = retrieve_secret(db, sub.id, c.credential_reference)
        bearer_token = sec.get("bearer_token") or None

    res = validate_kubernetes_cluster(
        api_endpoint=c.api_endpoint,
        bearer_token=bearer_token,
        tls_verify=bool((c.config_json or {}).get("tlsVerify", True)),
        allowed_namespaces=(c.config_json or {}).get("allowedNamespaces") or [],
    )
    c.connection_status = res["connection_status"]
    c.k8s_version = res["k8s_version"]
    c.validation_checks_json = res["validation_checks"]
    c.capabilities_json = {**(c.capabilities_json or {}), **res["capabilities"]}
    c.last_checked_at = datetime.now(timezone.utc)
    db.commit()
    return res


@router.get("/clusters/{cluster_id}/details")
def get_cluster_live_details(
    cluster_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    c = db.query(GitOpsClusterRecord).filter(GitOpsClusterRecord.id == cluster_id, GitOpsClusterRecord.subscription_id == sub.id).first()
    if not c:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cluster not found.")

    bearer_token = None
    if c.credential_reference:
        try:
            sec = retrieve_secret(db, sub.id, c.credential_reference)
            bearer_token = sec.get("bearer_token") or None
        except Exception:
            pass

    live_details: Dict[str, Any] = {"namespaces": [], "nodes": [], "storage_classes": [], "events": [], "errors": []}
    if bearer_token:
        try:
            live_details = fetch_cluster_live_details(
                api_endpoint=c.api_endpoint,
                bearer_token=bearer_token,
                tls_verify=bool((c.config_json or {}).get("tlsVerify", True)),
                allowed_namespaces=(c.config_json or {}).get("allowedNamespaces") or [],
            )
        except Exception as exc:
            live_details["errors"] = [str(exc)]

    apps = (
        db.query(GitOpsApplicationRecord)
        .filter(GitOpsApplicationRecord.subscription_id == sub.id, GitOpsApplicationRecord.cluster_id == c.id)
        .all()
    )
    return {
        "cluster": {
            "id": c.id,
            "name": c.name,
            "distribution": c.distribution,
            "apiEndpoint": c.api_endpoint,
            "k8sVersion": c.k8s_version,
            "connectionStatus": c.connection_status,
            "validationChecks": c.validation_checks_json or {},
            "capabilities": c.capabilities_json or {},
            "labels": c.labels_json or {},
            **(c.config_json or {}),
        },
        "live": live_details,
        "applications": [_serialize_app(a) for a in apps],
    }


@router.delete("/clusters/{cluster_id}")
def delete_cd_cluster(
    cluster_id: str,
    force: bool = Query(False),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    c = db.query(GitOpsClusterRecord).filter(GitOpsClusterRecord.id == cluster_id, GitOpsClusterRecord.subscription_id == sub.id).first()
    if not c:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cluster not found.")
    require_cd_permission(db, sub.id, user, "delete")

    in_use = db.query(GitOpsApplicationRecord).filter(GitOpsApplicationRecord.subscription_id == sub.id, GitOpsApplicationRecord.cluster_id == cluster_id).all()
    if in_use and not force:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cluster has active deployed application(s): {', '.join(a.name for a in in_use)}. Pass force=true to override.",
        )

    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    argo_client.delete_cluster(c.api_endpoint)
    add_audit_log(db, sub.id, user.id, user.username, "Cluster", f"Removed cluster '{c.name}'", c.api_endpoint)
    db.delete(c)
    db.commit()
    return {"status": "deleted", "id": cluster_id}


# ---------------------------------------------------------------------------
# 4. Environments & Backend-Enforced Policies
# ---------------------------------------------------------------------------

@router.get("/environments")
def list_cd_environments(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    envs = db.query(GitOpsEnvironmentRecord).filter(GitOpsEnvironmentRecord.subscription_id == sub.id).all()
    policies = {
        p.environment_id: _serialize_policy(p)
        for p in db.query(CDEnvironmentPolicy).filter(CDEnvironmentPolicy.subscription_id == sub.id).all()
    }
    return [
        {
            "id": e.id,
            "name": e.name,
            "type": e.env_type,
            "projectId": e.project_id,
            "policy": policies.get(e.id) or _serialize_policy(None),
            **(e.config_json or {}),
        }
        for e in envs
    ]


@router.get("/environments/{env_id}/policy")
def get_environment_policy(
    env_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    env = db.query(GitOpsEnvironmentRecord).filter(GitOpsEnvironmentRecord.id == env_id, GitOpsEnvironmentRecord.subscription_id == sub.id).first()
    if not env:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Environment not found.")
    return _serialize_policy(get_or_default_environment_policy(db, sub.id, env_id))


@router.put("/environments/{env_id}/policy")
def upsert_environment_policy(
    env_id: str,
    req: CDEnvironmentPolicyUpsert,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    env = db.query(GitOpsEnvironmentRecord).filter(GitOpsEnvironmentRecord.id == env_id, GitOpsEnvironmentRecord.subscription_id == sub.id).first()
    if not env:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Environment not found.")
    require_cd_permission(db, sub.id, user, "manage_governance", project_id=env.project_id)

    p = get_or_default_environment_policy(db, sub.id, env_id)
    if p is None:
        p = CDEnvironmentPolicy(subscription_id=sub.id, environment_id=env_id)
        db.add(p)

    p.sync_mode = req.syncMode
    p.require_manual_approval = req.requireManualApproval
    p.min_approvals = req.minApprovals
    p.authorized_approver_roles_json = req.authorizedApproverRoles
    p.authorized_approver_user_ids_json = req.authorizedApproverUserIds
    p.prevent_self_approval = req.preventSelfApproval
    p.allowed_ci_branches_json = req.allowedCiBranches
    p.allowed_version_patterns_json = req.allowedVersionPatterns
    p.require_sonarqube_qg = req.requireSonarQubeQG
    p.trivy_max_critical = req.trivyMaxCritical
    p.trivy_max_high = req.trivyMaxHigh
    p.block_on_trivy_secrets = req.blockOnTrivySecrets
    p.allowed_registries_json = req.allowedRegistries
    p.require_immutable_digests = req.requireImmutableDigests
    p.auto_prune = req.autoPrune
    p.self_heal = req.selfHeal
    p.enforce_deployment_windows = req.enforceDeploymentWindows
    p.rollback_policy_json = req.rollbackPolicy

    env.policy_json = _serialize_policy(p)
    add_audit_log(db, sub.id, user.id, user.username, "EnvironmentPolicy", f"Updated CD policy for environment '{env.name}'", env.id, project_id=env.project_id)
    db.commit()
    db.refresh(p)
    return _serialize_policy(p)


@router.delete("/environments/{env_id}")
def delete_cd_environment(
    env_id: str,
    force: bool = Query(False),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    env = db.query(GitOpsEnvironmentRecord).filter(GitOpsEnvironmentRecord.id == env_id, GitOpsEnvironmentRecord.subscription_id == sub.id).first()
    if not env:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Environment not found.")
    require_cd_permission(db, sub.id, user, "delete", project_id=env.project_id)

    in_use = db.query(GitOpsApplicationRecord).filter(GitOpsApplicationRecord.subscription_id == sub.id, GitOpsApplicationRecord.environment_id == env_id).all()
    if in_use and not force:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Environment has active application(s): {', '.join(a.name for a in in_use)}. Pass force=true to override.",
        )

    add_audit_log(db, sub.id, user.id, user.username, "Environment", f"Deleted environment '{env.name}'", env_id, project_id=env.project_id)
    db.delete(env)
    db.commit()
    return {"status": "deleted", "id": env_id}


# ---------------------------------------------------------------------------
# 5. Applications, Operations, Logs, Diff, Manifests, Metrics, Rollouts
# ---------------------------------------------------------------------------

@router.get("/applications")
def list_cd_applications(
    projectId: Optional[str] = Query(None),
    environmentId: Optional[str] = Query(None),
    clusterId: Optional[str] = Query(None),
    health: Optional[str] = Query(None),
    sync: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    q = db.query(GitOpsApplicationRecord).filter(GitOpsApplicationRecord.subscription_id == sub.id)
    if projectId:
        q = q.filter(GitOpsApplicationRecord.project_id == projectId)
    if environmentId:
        q = q.filter(GitOpsApplicationRecord.environment_id == environmentId)
    if clusterId:
        q = q.filter(GitOpsApplicationRecord.cluster_id == clusterId)
    if health:
        q = q.filter(GitOpsApplicationRecord.health_status == health)
    if sync:
        q = q.filter(GitOpsApplicationRecord.sync_status == sync)
    rows = q.order_by(GitOpsApplicationRecord.updated_at.desc()).all()
    if search:
        s_low = search.strip().lower()
        rows = [a for a in rows if s_low in a.name.lower() or s_low in a.namespace.lower()]
    return [_serialize_app(a) for a in rows]


def _build_argo_app_payload(
    *,
    name: str,
    project_id: str,
    cluster_server: str,
    namespace: str,
    sources: List[Dict[str, Any]],
    sync_policy: Dict[str, Any],
    ignore_differences: Optional[List[Dict[str, Any]]] = None,
    target_revision: str = "HEAD",
) -> Dict[str, Any]:
    argo_sync_policy = normalize_argo_sync_policy(sync_policy)
    spec: Dict[str, Any] = {
        "project": project_id or "default",
        "destination": {"server": cluster_server, "namespace": namespace},
        "syncPolicy": argo_sync_policy,
    }
    if ignore_differences:
        spec["ignoreDifferences"] = ignore_differences
    if len(sources) > 1:
        spec["sources"] = [normalize_argo_source(s, target_revision or "HEAD") for s in sources]
    else:
        primary = sources[0] if sources else {}
        spec["source"] = normalize_argo_source(primary, target_revision or "HEAD")
    return {"metadata": {"name": name, "namespace": "argocd"}, "spec": spec}


@router.post("/applications", status_code=status.HTTP_201_CREATED)
def create_cd_application(
    req: Dict[str, Any],
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    app_name = str(req.get("name") or "").strip()
    if not is_valid_dns_label(app_name):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Application name must be a valid DNS-1123 lowercase label.",
        )

    project_id = str(req.get("projectId") or "default")
    environment_id = str(req.get("environmentId") or "")
    cluster_id = str(req.get("clusterId") or "")
    namespace = str(req.get("namespace") or "default")
    require_cd_permission(db, sub.id, user, "create_app", project_id=project_id)

    cluster = db.query(GitOpsClusterRecord).filter(GitOpsClusterRecord.id == cluster_id, GitOpsClusterRecord.subscription_id == sub.id).first()
    if not cluster:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target cluster not found.")

    sources = req.get("sources") or []
    conflicts = detect_multisource_conflicts(sources)
    if conflicts:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="; ".join(conflicts))

    validate_project_isolation(
        db,
        sub.id,
        project_id,
        cluster=cluster,
        namespace=namespace,
        repo_urls=[str(s.get("repoUrl") or "") for s in sources],
    )

    sync_policy = dict(req.get("syncPolicy") or {})
    env_policy = get_or_default_environment_policy(db, sub.id, environment_id)
    if env_policy and env_policy.sync_mode == "Manual" and "automated" in sync_policy:
        # Environment policy enforces Manual sync mode
        sync_policy.pop("automated", None)

    argo_client, instance_id = get_tenant_argocd_client(db, sub.id)
    argo_payload = _build_argo_app_payload(
        name=app_name,
        project_id=project_id,
        cluster_server=cluster.api_endpoint,
        namespace=namespace,
        sources=sources,
        sync_policy=sync_policy,
        ignore_differences=req.get("ignoreDifferences") or [],
        target_revision=str(req.get("targetRevision") or "HEAD"),
    )
    argo_res = argo_client.create_or_update_application(argo_payload)
    argo_status = argo_res.get("status") or {}
    primary_repo = str((sources[0] if sources else {}).get("repoUrl") or "")
    target_rev = str(req.get("targetRevision") or (sources[0] if sources else {}).get("targetRevision") or "HEAD")

    rec = GitOpsApplicationRecord(
        subscription_id=sub.id,
        argocd_instance_id=instance_id,
        name=app_name,
        project_id=project_id,
        environment_id=environment_id,
        cluster_id=cluster_id,
        namespace=namespace,
        source_type=str(req.get("sourceType") or "KubernetesYAML"),
        repo_url=primary_repo,
        target_revision=target_rev,
        current_revision=((argo_status.get("sync") or {}).get("revision")) or target_rev,
        health_status=((argo_status.get("health") or {}).get("status")) or "Unknown",
        sync_status=((argo_status.get("sync") or {}).get("status")) or "OutOfSync",
        sync_policy_json=sync_policy,
        ignore_differences_json=req.get("ignoreDifferences") or [],
        managed_namespaces_json=req.get("managedNamespaces") or [],
        config_json={
            "microserviceGroup": req.get("microserviceGroup") or "",
            "description": req.get("description") or "",
            "labels": req.get("labels") or [],
            "annotations": req.get("annotations") or [],
            "sources": sources,
            "generatedSpec": req.get("generatedSpec"),
            "syncPolicy": sync_policy,
            "targetRevision": target_rev,
        },
    )
    db.add(rec)
    add_audit_log(db, sub.id, user.id, user.username, "Application", f"Created Argo CD application '{app_name}'", app_name, project_id=project_id)
    db.commit()
    db.refresh(rec)
    return _serialize_app(rec)


def _cd_get_app(db: Session, sub_id: str, app_id: str) -> GitOpsApplicationRecord:
    rec = db.query(GitOpsApplicationRecord).filter(GitOpsApplicationRecord.id == app_id, GitOpsApplicationRecord.subscription_id == sub_id).first()
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="GitOps application not found.")
    return rec


@router.put("/applications/{app_id}")
def update_cd_application(
    app_id: str,
    req: CDApplicationUpdate,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, app_id)
    require_cd_permission(db, sub.id, user, "create_app", project_id=req.projectId or a.project_id)

    if req.sources is not None:
        conflicts = detect_multisource_conflicts(req.sources)
        if conflicts:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="; ".join(conflicts))

    target_cluster_id = req.clusterId or a.cluster_id
    cluster = db.query(GitOpsClusterRecord).filter(GitOpsClusterRecord.id == target_cluster_id, GitOpsClusterRecord.subscription_id == sub.id).first()
    if not cluster:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target cluster not found.")

    target_ns = req.namespace or a.namespace
    target_project = req.projectId or a.project_id
    cfg = dict(a.config_json or {})
    sources = req.sources if req.sources is not None else (cfg.get("sources") or [])
    validate_project_isolation(
        db,
        sub.id,
        target_project,
        cluster=cluster,
        namespace=target_ns,
        repo_urls=[str(s.get("repoUrl") or "") for s in sources],
    )

    sync_policy = req.syncPolicy if req.syncPolicy is not None else (a.sync_policy_json or cfg.get("syncPolicy") or {})
    ignore_diffs = req.ignoreDifferences if req.ignoreDifferences is not None else (a.ignore_differences_json or [])
    target_rev = req.targetRevision or a.target_revision or "HEAD"

    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    argo_payload = _build_argo_app_payload(
        name=a.name,
        project_id=target_project,
        cluster_server=cluster.api_endpoint,
        namespace=target_ns,
        sources=sources,
        sync_policy=sync_policy,
        ignore_differences=ignore_diffs,
        target_revision=target_rev,
    )
    argo_client.update_application(a.name, argo_payload)

    a.project_id = target_project
    if req.environmentId:
        a.environment_id = req.environmentId
    a.cluster_id = target_cluster_id
    a.namespace = target_ns
    if req.sourceType:
        a.source_type = req.sourceType
    a.target_revision = target_rev
    if sources:
        a.repo_url = str(sources[0].get("repoUrl") or a.repo_url or "")
    a.sync_policy_json = sync_policy
    a.ignore_differences_json = ignore_diffs
    if req.managedNamespaces is not None:
        a.managed_namespaces_json = req.managedNamespaces
    cfg["sources"] = sources
    cfg["syncPolicy"] = sync_policy
    cfg["targetRevision"] = target_rev
    if req.description is not None:
        cfg["description"] = req.description
    if req.labels is not None:
        cfg["labels"] = req.labels
    if req.annotations is not None:
        cfg["annotations"] = req.annotations
    a.config_json = cfg

    # Invalidate pending approvals because app spec changed
    cfg_hash = hashlib.sha256(json.dumps(cfg, sort_keys=True).encode("utf-8")).hexdigest()[:16]
    invalidate_stale_approvals(db, subscription_id=sub.id, application_id=a.id, new_manifest_hash=cfg_hash)

    add_audit_log(db, sub.id, user.id, user.username, "Application", f"Updated application '{a.name}'", a.name, project_id=a.project_id)
    db.commit()
    db.refresh(a)
    return _serialize_app(a)


@router.post("/applications/bulk")
def bulk_application_action(
    req: CDBulkAppActionRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    results: List[Dict[str, Any]] = []
    for app_id in req.applicationIds:
        try:
            a = _cd_get_app(db, sub.id, app_id)
            env = db.query(GitOpsEnvironmentRecord).filter(GitOpsEnvironmentRecord.id == a.environment_id).first()
            env_type = env.env_type if env else None
            if req.action == "delete":
                require_cd_permission(db, sub.id, user, "delete", project_id=a.project_id)
                argo_client.delete_application(a.name, cascade=req.cascade)
                db.delete(a)
                db.commit()
                results.append({"id": app_id, "name": a.name, "status": "deleted"})
            elif req.action == "refresh":
                require_cd_permission(db, sub.id, user, "refresh", project_id=a.project_id)
                live = argo_client.get_application(a.name, refresh_mode="normal")
                st = live.get("status") or {}
                a.health_status = (st.get("health") or {}).get("status") or a.health_status
                a.sync_status = (st.get("sync") or {}).get("status") or a.sync_status
                db.commit()
                results.append({"id": app_id, "name": a.name, "status": "refreshed"})
            else:
                require_cd_permission(db, sub.id, user, "sync", project_id=a.project_id, environment_type=env_type)
                res = _dispatch_sync(db, subscription_id=sub.id, application=a, actor=user.username, prune=req.prune)
                results.append({"id": app_id, "name": a.name, **res})
        except HTTPException as exc:
            results.append({"id": app_id, "status": "failed", "error": exc.detail})
        except Exception as exc:
            results.append({"id": app_id, "status": "failed", "error": str(exc)})
    return {"results": results}


@router.post("/applications/{app_id}/sync")
def sync_cd_application(
    app_id: str,
    req: CDSyncRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, app_id)
    env = db.query(GitOpsEnvironmentRecord).filter(GitOpsEnvironmentRecord.id == a.environment_id).first()
    require_cd_permission(db, sub.id, user, "sync", project_id=a.project_id, environment_type=env.env_type if env else None)

    approved_req = None
    if req.approvalRequestId:
        approved_req = (
            db.query(CDApprovalRequest)
            .filter(
                CDApprovalRequest.id == req.approvalRequestId,
                CDApprovalRequest.subscription_id == sub.id,
            )
            .first()
        )
    else:
        # Check if there is an active Approved request for this app/env
        approved_req = (
            db.query(CDApprovalRequest)
            .filter(
                CDApprovalRequest.subscription_id == sub.id,
                CDApprovalRequest.application_id == a.id,
                CDApprovalRequest.environment_id == a.environment_id,
                CDApprovalRequest.status == "Approved",
            )
            .order_by(CDApprovalRequest.updated_at.desc())
            .first()
        )

    policy_eval = evaluate_environment_policy(
        db,
        subscription_id=sub.id,
        environment_id=a.environment_id,
        project_id=a.project_id,
        app_name=a.name,
        namespace=a.namespace,
        version_tag=req.revision or a.target_revision,
        is_manual_sync=True,
        approved_request=approved_req,
    )
    if not policy_eval["allowed"]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="; ".join(policy_eval["violations"]),
        )
    if policy_eval["requiresApproval"] and not (approved_req and approved_req.status == "Approved") and not req.dryRun:
        approval = create_approval_request(
            db,
            subscription_id=sub.id,
            project_id=a.project_id,
            environment_id=a.environment_id,
            user=user,
            application_id=a.id,
            action_type="Sync",
            reason=f"Environment '{env.name if env else a.environment_id}' requires manual approval before syncing '{a.name}'.",
            policy_snapshot=policy_eval,
        )
        db.commit()
        dispatch_cd_event(
            db,
            subscription_id=sub.id,
            event_type="approval.requested",
            target_resource=a.name,
            summary=f"Manual approval requested by {user.username} to sync '{a.name}'.",
            payload={"approvalId": approval.id, "applicationId": a.id},
            project_id=a.project_id,
        )
        return {
            "status": "approval_required",
            "approvalRequest": _serialize_approval(db, approval),
        }

    return _dispatch_sync(
        db,
        subscription_id=sub.id,
        application=a,
        actor=user.username,
        prune=req.prune,
        dry_run=req.dryRun,
        revision=req.revision,
        resources=req.resources,
        sync_options=req.syncOptions,
        async_mode=req.asyncMode,
        idempotency_key=req.idempotencyKey,
        trigger_source="ManualSync" if not req.dryRun else "DryRunSync",
    )


@router.post("/applications/{app_id}/refresh")
def refresh_cd_application(
    app_id: str,
    hard: bool = Query(False),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, app_id)
    require_cd_permission(db, sub.id, user, "refresh", project_id=a.project_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    live = argo_client.get_application(a.name, refresh_mode="hard" if hard else "normal")
    st = live.get("status") or {}
    a.health_status = (st.get("health") or {}).get("status") or a.health_status
    a.sync_status = (st.get("sync") or {}).get("status") or a.sync_status
    a.current_revision = (st.get("sync") or {}).get("revision") or a.current_revision
    a.last_refreshed_at = datetime.now(timezone.utc)
    db.commit()
    return {"healthStatus": a.health_status, "syncStatus": a.sync_status, "currentRevision": a.current_revision, "live": live}


@router.post("/applications/{app_id}/terminate")
def terminate_cd_operation(
    app_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, app_id)
    require_cd_permission(db, sub.id, user, "terminate", project_id=a.project_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    res = argo_client.terminate_operation(a.name)
    running_ops = (
        db.query(CDOperation)
        .filter(
            CDOperation.subscription_id == sub.id,
            CDOperation.application_id == a.id,
            CDOperation.status.in_(["Queued", "Running"]),
        )
        .all()
    )
    for op in running_ops:
        op.status = "Terminated"
        op.finished_at = datetime.now(timezone.utc)
    add_audit_log(db, sub.id, user.id, user.username, "Application", f"Terminated active sync operation for '{a.name}'", a.name, project_id=a.project_id)
    db.commit()
    return {"status": "terminated", "result": res}


@router.post("/applications/{app_id}/rollback")
def rollback_cd_application(
    app_id: str,
    req: CDRollbackRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, app_id)
    require_cd_permission(db, sub.id, user, "rollback", project_id=a.project_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)

    has_auto_sync = bool((a.sync_policy_json or {}).get("automated") or ((a.config_json or {}).get("syncPolicy") or {}).get("automated"))
    paused_auto_sync = False

    if req.mode == "GitRevert" and req.gitRepoId and req.targetRevision:
        # True GitOps rollback: pin targetRevision or commit revert metadata cleanly
        repo = (
            db.query(GitOpsRepositoryRecord)
            .filter(GitOpsRepositoryRecord.id == req.gitRepoId, GitOpsRepositoryRecord.subscription_id == sub.id)
            .first()
        )
        if not repo:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Git repository not found for Git rollback.")
        a.target_revision = req.targetRevision
        cfg = dict(a.config_json or {})
        cfg["targetRevision"] = req.targetRevision
        if cfg.get("sources"):
            cfg["sources"][0]["targetRevision"] = req.targetRevision
        a.config_json = cfg
        res = argo_client.sync_application(a.name, revision=req.targetRevision)
        strategy_used = "GitRevisionPin"
    else:
        # Argo CD history rollback requires pausing auto-sync if enabled so Argo doesn't immediately re-sync HEAD
        if has_auto_sync and req.pauseAutoSync:
            cfg = dict(a.config_json or {})
            sp = dict(a.sync_policy_json or cfg.get("syncPolicy") or {})
            sp.pop("automated", None)
            a.sync_policy_json = sp
            cfg["syncPolicy"] = sp
            a.config_json = cfg
            cluster = db.query(GitOpsClusterRecord).filter(GitOpsClusterRecord.id == a.cluster_id).first()
            if cluster:
                argo_client.update_application(
                    a.name,
                    _build_argo_app_payload(
                        name=a.name,
                        project_id=a.project_id,
                        cluster_server=cluster.api_endpoint,
                        namespace=a.namespace,
                        sources=cfg.get("sources") or [],
                        sync_policy=sp,
                        target_revision=a.target_revision,
                    ),
                )
            paused_auto_sync = True

        rev_int = int(req.revisionId) if req.revisionId and str(req.revisionId).isdigit() else 0
        res = argo_client.rollback_application(a.name, rev_int)
        strategy_used = "ArgoHistoryRollback"

    db.add(
        GitOpsDeploymentHistory(
            subscription_id=sub.id,
            application_id=a.id,
            application_name=a.name,
            project_id=a.project_id,
            environment_id=a.environment_id,
            environment_name=a.environment_id,
            cluster_id=a.cluster_id,
            cluster_name=a.cluster_id,
            namespace=a.namespace,
            revision=str(req.targetRevision or req.revisionId or "0"),
            previous_revision=a.current_revision,
            trigger_source="Rollback",
            actor=user.username,
            status="Succeeded",
            message=f"Rollback executed ({strategy_used}, pausedAutoSync={paused_auto_sync}).",
            started_at=datetime.now(timezone.utc),
            finished_at=datetime.now(timezone.utc),
        )
    )
    add_audit_log(
        db,
        sub.id,
        user.id,
        user.username,
        "Rollback",
        f"Rolled back '{a.name}' ({strategy_used})",
        a.name,
        project_id=a.project_id,
        metadata={"pausedAutoSync": paused_auto_sync, "revision": req.targetRevision or req.revisionId},
    )
    db.commit()
    dispatch_cd_event(
        db,
        subscription_id=sub.id,
        event_type="rollback.executed",
        target_resource=a.name,
        summary=f"Application '{a.name}' rolled back by {user.username} ({strategy_used}).",
        payload={"pausedAutoSync": paused_auto_sync},
        project_id=a.project_id,
    )
    return {
        "status": "rolled_back",
        "strategy": strategy_used,
        "pausedAutoSync": paused_auto_sync,
        "result": res,
    }


@router.get("/applications/{app_id}/delete-preview")
def delete_preview(
    app_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, app_id)
    resources: List[Dict[str, Any]] = []
    try:
        argo_client, _ = get_tenant_argocd_client(db, sub.id)
        tree = argo_client.get_resource_tree(a.name)
        resources = [
            {"kind": n.get("kind"), "name": n.get("name"), "namespace": n.get("namespace")}
            for n in (tree.get("nodes") or [])
        ]
    except Exception:
        pass
    return {
        "applicationId": a.id,
        "applicationName": a.name,
        "managedByApplicationSet": a.applicationset_id is not None,
        "resourceCount": len(resources),
        "resources": resources[:50],
    }


@router.delete("/applications/{app_id}")
def delete_cd_application(
    app_id: str,
    cascade: bool = Query(True),
    propagationPolicy: str = Query("foreground"),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, app_id)
    require_cd_permission(db, sub.id, user, "delete", project_id=a.project_id)
    if a.applicationset_id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Application '{a.name}' is managed by ApplicationSet '{a.applicationset_id}'. Delete or update the parent ApplicationSet instead.",
        )

    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    argo_client.delete_application(a.name, cascade=cascade, propagation_policy=propagationPolicy)
    add_audit_log(
        db,
        sub.id,
        user.id,
        user.username,
        "Application",
        f"Deleted application '{a.name}' (cascade={cascade})",
        a.name,
        project_id=a.project_id,
    )
    db.delete(a)
    db.commit()
    return {"status": "deleted", "id": app_id, "cascade": cascade}


@router.get("/applications/{app_id}/tree")
def get_cd_tree(app_id: str, sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    a = _cd_get_app(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    return argo_client.get_resource_tree(a.name)


@router.get("/applications/{app_id}/resources")
def get_cd_resources(app_id: str, sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    a = _cd_get_app(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    return argo_client.get_managed_resources(a.name)


@router.get("/applications/{app_id}/manifests")
def get_cd_manifests(
    app_id: str,
    revision: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    return argo_client.get_application_manifests(a.name, revision=revision)


@router.get("/applications/{app_id}/diff")
def get_cd_diff(
    app_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    mr = argo_client.get_managed_resources(a.name)
    diffs: List[Dict[str, Any]] = []
    for item in mr.get("items") or []:
        target = item.get("targetState") or item.get("predictedLiveState") or ""
        live = item.get("liveState") or item.get("normalizedLiveState") or ""
        if str(item.get("kind") or "").lower() == "secret":
            target = sanitize_manifest_secrets(target)
            live = sanitize_manifest_secrets(live)
        diffs.append(
            {
                "kind": item.get("kind"),
                "name": item.get("name"),
                "namespace": item.get("namespace"),
                "group": item.get("group") or "",
                "modified": bool(item.get("modified", target != live)),
                "desired": target,
                "live": live,
            }
        )
    return {"applicationId": a.id, "applicationName": a.name, "resources": diffs}


@router.get("/applications/{app_id}/logs")
def get_cd_logs(
    app_id: str,
    pod_name: str = Query(...),
    container: Optional[str] = Query(None),
    namespace: Optional[str] = Query(None),
    tail_lines: int = Query(200, ge=1, le=5000),
    previous: bool = Query(False),
    since_seconds: Optional[int] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, app_id)
    require_cd_permission(db, sub.id, user, "logs", project_id=a.project_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    raw = argo_client.get_pod_logs(
        a.name,
        pod_name=pod_name,
        container=container,
        namespace=namespace or a.namespace,
        tail_lines=tail_lines,
        previous=previous,
        since_seconds=since_seconds,
    )
    cleaned_lines = [sanitize_log_line(line) for line in raw.splitlines()]
    return {"logs": "\n".join(cleaned_lines)}


@router.get("/applications/{app_id}/logs/stream")
def stream_cd_logs(
    app_id: str,
    pod_name: str = Query(...),
    container: Optional[str] = Query(None),
    namespace: Optional[str] = Query(None),
    tail_lines: int = Query(100, ge=1, le=2000),
    previous: bool = Query(False),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, app_id)
    require_cd_permission(db, sub.id, user, "logs", project_id=a.project_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)

    def _event_gen():
        try:
            for line in argo_client.stream_pod_logs(
                a.name,
                pod_name=pod_name,
                container=container,
                namespace=namespace or a.namespace,
                tail_lines=tail_lines,
                follow=True,
                previous=previous,
            ):
                safe = sanitize_log_line(line)
                yield f"data: {json.dumps({'line': safe})}\n\n"
            yield f"data: {json.dumps({'eof': True})}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'error': str(getattr(exc, 'detail', exc))})}\n\n"

    return StreamingResponse(_event_gen(), media_type="text/event-stream")


@router.get("/applications/{app_id}/events")
def get_cd_events(app_id: str, sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    a = _cd_get_app(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    return argo_client.get_events(a.name)


@router.get("/applications/{app_id}/metrics")
def get_cd_metrics(app_id: str, sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    a = _cd_get_app(db, sub.id, app_id)
    cluster = db.query(GitOpsClusterRecord).filter(GitOpsClusterRecord.id == a.cluster_id, GitOpsClusterRecord.subscription_id == sub.id).first()
    prom_url = ((cluster.config_json or {}).get("prometheusUrl") if cluster else None) or os.getenv("PROMETHEUS_URL")
    return query_prometheus_metrics(prom_url, namespace=a.namespace, app_name=a.name)


@router.post("/applications/{app_id}/rollout/action")
def rollout_action(
    app_id: str,
    req: CDRolloutActionRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, app_id)
    require_cd_permission(db, sub.id, user, "sync", project_id=a.project_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    res = argo_client.run_resource_action(
        a.name,
        namespace=req.namespace or a.namespace,
        resource_name=req.resourceName,
        group=req.group,
        kind=req.kind,
        version=req.version,
        action_name=req.actionName,
    )
    add_audit_log(db, sub.id, user.id, user.username, "Rollout", f"Executed '{req.actionName}' on Rollout '{req.resourceName}'", a.name, project_id=a.project_id)
    db.commit()
    return {"status": "ok", "action": req.actionName, "result": res}


@router.get("/applications/{app_id}/operations")
def list_app_operations(app_id: str, sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    a = _cd_get_app(db, sub.id, app_id)
    ops = (
        db.query(CDOperation)
        .filter(CDOperation.subscription_id == sub.id, CDOperation.application_id == a.id)
        .order_by(CDOperation.created_at.desc())
        .limit(30)
        .all()
    )
    return [
        {
            "id": o.id,
            "operationType": o.operation_type,
            "status": o.status,
            "requestedBy": o.requested_by,
            "errorMessage": o.error_message,
            "result": o.result_json or {},
            "createdAt": o.created_at.isoformat(),
            "finishedAt": o.finished_at.isoformat() if o.finished_at else None,
        }
        for o in ops
    ]


# ---------------------------------------------------------------------------
# 6. Visual Manifest Builder & 14 CD Templates
# ---------------------------------------------------------------------------

@router.post("/manifests/generate")
def generate_cd_manifests(
    req: CDManifestGenerateRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_cd_permission(db, sub.id, user, "manifest_build")
    return generate_manifest_bundle(req.spec, output_format=req.outputFormat, base_path=req.basePath)


@router.post("/manifests/commit")
def commit_cd_manifests(
    req: CDManifestCommitRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_cd_permission(db, sub.id, user, "manifest_build")
    repo = db.query(GitOpsRepositoryRecord).filter(GitOpsRepositoryRecord.id == req.repositoryId, GitOpsRepositoryRecord.subscription_id == sub.id).first()
    if not repo:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Repository not found.")
    if not repo.credential_reference:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Repository has no write token configured for Git commits.")
    sec = retrieve_secret(db, sub.id, repo.credential_reference)
    token = str(sec.get("secret") or "")
    if not token:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Repository credential secret is empty.")

    bundle = generate_manifest_bundle(req.spec, output_format=req.outputFormat, base_path=req.basePath)
    commit_res = commit_files_to_git(
        repo_url=repo.url,
        branch=req.branch,
        files=bundle["files"],
        commit_message=req.commitMessage or f"chore(gitops): publish {req.outputFormat} manifests for {req.spec.get('name', 'app')}",
        token=token,
        commit_mode=req.commitMode,
        pr_title=req.prTitle,
    )
    add_audit_log(
        db,
        sub.id,
        user.id,
        user.username,
        "ManifestCommit",
        f"Committed {len(bundle['files'])} {req.outputFormat} file(s) ({commit_res['mode']})",
        repo.url,
        metadata=commit_res,
    )
    db.commit()
    return {"bundle": bundle, "git": commit_res}


@router.get("/templates")
def list_cd_templates(
    projectId: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rows = ensure_builtin_templates_seeded(db, sub.id)
    out = []
    for t in rows:
        allowed_projects = t.allowed_project_ids_json or []
        if projectId and not t.is_shared and allowed_projects and projectId not in allowed_projects:
            continue
        out.append(
            {
                "id": t.id,
                "slug": t.slug,
                "name": t.name,
                "category": t.category,
                "workloadType": t.workload_type,
                "description": t.description,
                "version": t.version,
                "isBuiltin": t.is_builtin,
                "isShared": t.is_shared,
                "allowedProjectIds": allowed_projects,
                "spec": t.spec_json or {},
                "variables": t.variables_json or [],
                "createdBy": t.created_by,
                "updatedAt": t.updated_at.isoformat(),
            }
        )
    return out


@router.post("/templates", status_code=status.HTTP_201_CREATED)
def upsert_cd_template(
    req: CDTemplateUpsert,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_cd_permission(db, sub.id, user, "manifest_build")
    rec = None
    if req.id:
        rec = db.query(CDDeploymentTemplate).filter(CDDeploymentTemplate.id == req.id, CDDeploymentTemplate.subscription_id == sub.id).first()
        if rec and rec.is_builtin:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Built-in CD templates cannot be overwritten; clone the template instead.")

    slug = (req.slug or re.sub(r"[^a-z0-9-]+", "-", req.name.lower()).strip("-")) or f"tpl-{uuid.uuid4().hex[:6]}"
    if rec is None:
        rec = CDDeploymentTemplate(
            subscription_id=sub.id,
            slug=slug,
            name=req.name,
            category=req.category,
            workload_type=req.workloadType,
            description=req.description,
            version=req.version,
            is_builtin=False,
            is_shared=req.isShared,
            allowed_project_ids_json=req.allowedProjectIds,
            spec_json=req.spec,
            variables_json=req.variables,
            created_by=user.username,
        )
        db.add(rec)
    else:
        rec.name = req.name
        rec.slug = slug
        rec.category = req.category
        rec.workload_type = req.workloadType
        rec.description = req.description
        rec.version = req.version
        rec.is_shared = req.isShared
        rec.allowed_project_ids_json = req.allowedProjectIds
        rec.spec_json = req.spec
        rec.variables_json = req.variables
    db.commit()
    db.refresh(rec)
    return {"id": rec.id, "slug": rec.slug, "name": rec.name, "version": rec.version, "spec": rec.spec_json}


@router.post("/templates/{tpl_id}/clone", status_code=status.HTTP_201_CREATED)
def clone_cd_template(
    tpl_id: str,
    name: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ensure_builtin_templates_seeded(db, sub.id)
    src = db.query(CDDeploymentTemplate).filter(CDDeploymentTemplate.id == tpl_id, CDDeploymentTemplate.subscription_id == sub.id).first()
    if not src:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="CD template not found.")
    clone = CDDeploymentTemplate(
        subscription_id=sub.id,
        slug=f"{src.slug}-custom-{uuid.uuid4().hex[:4]}",
        name=name or f"{src.name} (Copy)",
        category=src.category,
        workload_type=src.workload_type,
        description=src.description,
        version="1.0.0",
        is_builtin=False,
        is_shared=src.is_shared,
        allowed_project_ids_json=list(src.allowed_project_ids_json or []),
        spec_json=dict(src.spec_json or {}),
        variables_json=list(src.variables_json or []),
        created_by=user.username,
    )
    db.add(clone)
    db.commit()
    db.refresh(clone)
    return {"id": clone.id, "slug": clone.slug, "name": clone.name, "spec": clone.spec_json}


@router.post("/templates/{tpl_id}/render")
def render_cd_template(
    tpl_id: str,
    req: CDTemplateRenderRequest,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    ensure_builtin_templates_seeded(db, sub.id)
    tpl = db.query(CDDeploymentTemplate).filter(CDDeploymentTemplate.id == tpl_id, CDDeploymentTemplate.subscription_id == sub.id).first()
    if not tpl:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="CD template not found.")
    return render_template_preview(
        tpl,
        app_name=req.appName,
        namespace=req.namespace,
        overrides=req.overrides,
        output_format=req.outputFormat,
    )


@router.delete("/templates/{tpl_id}")
def delete_cd_template(
    tpl_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    tpl = db.query(CDDeploymentTemplate).filter(CDDeploymentTemplate.id == tpl_id, CDDeploymentTemplate.subscription_id == sub.id).first()
    if not tpl:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="CD template not found.")
    if tpl.is_builtin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Built-in platform templates cannot be deleted.")
    require_cd_permission(db, sub.id, user, "delete")
    db.delete(tpl)
    db.commit()
    return {"status": "deleted", "id": tpl_id}


# ---------------------------------------------------------------------------
# 7. ApplicationSets & Preview Impact
# ---------------------------------------------------------------------------

def _expand_applicationset_preview(db: Session, sub_id: str, req: CDApplicationSetPreviewRequest) -> List[Dict[str, Any]]:
    generated: List[Dict[str, Any]] = []
    gtype = req.generatorType
    if gtype == "List":
        for idx, el in enumerate(req.listElements):
            env_name = str(el.get("env") or el.get("name") or f"target-{idx}")
            generated.append(
                {
                    "appName": f"{req.name}-{env_name}",
                    "cluster": el.get("cluster") or el.get("url") or "default",
                    "namespace": el.get("namespace") or env_name,
                    "parameters": el,
                }
            )
    elif gtype in ("Cluster", "Clusters"):
        clusters = db.query(GitOpsClusterRecord).filter(GitOpsClusterRecord.subscription_id == sub_id).all()
        for c in clusters:
            labels = c.labels_json or {}
            if req.clusterSelectorLabels:
                if not all(labels.get(sel.get("key", "")) == sel.get("value", "") for sel in req.clusterSelectorLabels):
                    continue
            generated.append(
                {
                    "appName": f"{req.name}-{c.name}",
                    "cluster": c.api_endpoint,
                    "namespace": req.name,
                    "parameters": {"name": c.name, "server": c.api_endpoint},
                }
            )
    elif gtype == "Matrix" and req.matrixConfig:
        left = (req.matrixConfig.get("clusters") or ["cluster-a"])
        right = (req.matrixConfig.get("services") or ["service-1"])
        for cl in left:
            for svc in right:
                generated.append(
                    {
                        "appName": f"{req.name}-{svc}-{cl}",
                        "cluster": cl,
                        "namespace": f"{svc}",
                        "parameters": {"cluster": cl, "service": svc},
                    }
                )
    else:
        gcfg = req.gitGeneratorConfig or {}
        paths = gcfg.get("paths") or [req.templatePathOrChart or "apps/service"]
        for p in paths:
            slug = str(p).rstrip("/").rsplit("/", 1)[-1] or "app"
            generated.append(
                {
                    "appName": f"{req.name}-{slug}",
                    "cluster": "target-cluster",
                    "namespace": slug,
                    "parameters": {"path": p, "path.basename": slug},
                }
            )
    return generated


@router.post("/applicationsets/preview")
def preview_applicationset(
    req: CDApplicationSetPreviewRequest,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    items = _expand_applicationset_preview(db, sub.id, req)
    return {"count": len(items), "generatedApplications": items}


@router.post("/applicationsets", status_code=status.HTTP_201_CREATED)
def create_cd_applicationset(
    req: GitOpsApplicationSetCreate,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_cd_permission(db, sub.id, user, "create_app", project_id=req.projectId)
    argo_client, instance_id = get_tenant_argocd_client(db, sub.id)
    preview_items = _expand_applicationset_preview(
        db,
        sub.id,
        CDApplicationSetPreviewRequest(
            name=req.name,
            projectId=req.projectId,
            generatorType=req.generatorType,
            listElements=req.listElements,
            clusterSelectorLabels=req.clusterSelectorLabels or [],
            gitGeneratorConfig=req.gitGeneratorConfig,
            matrixConfig=req.matrixConfig,
            templateRepoId=req.templateRepoId,
            templateRevision=req.templateRevision,
            templatePathOrChart=req.templatePathOrChart,
        ),
    )

    repo = db.query(GitOpsRepositoryRecord).filter(GitOpsRepositoryRecord.id == req.templateRepoId, GitOpsRepositoryRecord.subscription_id == sub.id).first()
    argo_payload = {
        "metadata": {"name": req.name, "namespace": "argocd"},
        "spec": {
            "generators": [{"list": {"elements": req.listElements}}] if req.generatorType == "List" else [{"clusters": {}}],
            "template": {
                "metadata": {"name": "{{name}}" if req.generatorType != "List" else f"{req.name}-{{{{env}}}}"},
                "spec": {
                    "project": req.projectId or "default",
                    "source": {
                        "repoURL": repo.url if repo else req.templateRepoId,
                        "targetRevision": req.templateRevision,
                        "path": req.templatePathOrChart or ".",
                    },
                    "syncPolicy": req.syncPolicy,
                },
            },
        },
    }
    try:
        argo_client.upsert_applicationset(argo_payload)
    except HTTPException:
        # Preserve DB record if older Argo CD build doesn't expose ApplicationSet REST endpoint
        pass

    rec = GitOpsApplicationSetRecord(
        subscription_id=sub.id,
        argocd_instance_id=instance_id,
        name=req.name,
        project_id=req.projectId,
        generator_type=req.generatorType,
        status="Active",
        template_json=argo_payload.get("spec", {}).get("template", {}),
        preview_json={"generatedApplications": preview_items},
        config_json=req.model_dump(),
    )
    db.add(rec)
    add_audit_log(db, sub.id, user.id, user.username, "ApplicationSet", f"Created ApplicationSet '{req.name}'", req.name, project_id=req.projectId)
    db.commit()
    db.refresh(rec)
    return {
        "id": rec.id,
        "name": rec.name,
        "projectId": rec.project_id,
        "generatorType": rec.generator_type,
        "status": rec.status,
        "preview": rec.preview_json,
        **(rec.config_json or {}),
    }


@router.delete("/applicationsets/{aset_id}")
def delete_cd_applicationset(
    aset_id: str,
    cascade: bool = Query(True),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = db.query(GitOpsApplicationSetRecord).filter(GitOpsApplicationSetRecord.id == aset_id, GitOpsApplicationSetRecord.subscription_id == sub.id).first()
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="ApplicationSet not found.")
    require_cd_permission(db, sub.id, user, "delete", project_id=rec.project_id)

    try:
        argo_client, _ = get_tenant_argocd_client(db, sub.id)
        argo_client.delete_applicationset(rec.name)
    except Exception:
        pass

    child_apps = (
        db.query(GitOpsApplicationRecord)
        .filter(GitOpsApplicationRecord.subscription_id == sub.id, GitOpsApplicationRecord.applicationset_id == aset_id)
        .all()
    )
    for ca in child_apps:
        if cascade:
            db.delete(ca)
        else:
            ca.applicationset_id = None

    add_audit_log(db, sub.id, user.id, user.username, "ApplicationSet", f"Deleted ApplicationSet '{rec.name}' (cascade={cascade})", rec.name, project_id=rec.project_id)
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": aset_id, "cascade": cascade}


# ---------------------------------------------------------------------------
# 8. Registries (Harbor / Nexus / OCI) & CI/CD Integration + Webhooks
# ---------------------------------------------------------------------------

@router.get("/registries")
def list_cd_registries(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = db.query(CDContainerRegistry).filter(CDContainerRegistry.subscription_id == sub.id).all()
    provisioned = (
        db.query(ToolInstance)
        .filter(
            ToolInstance.subscription_id == sub.id,
            ToolInstance.tool_type.in_(["harbor", "nexus"]),
        )
        .all()
    )
    existing_urls = {r.registry_url.rstrip("/") for r in rows}
    items = [
        {
            "id": r.id,
            "name": r.name,
            "registryType": r.registry_type,
            "registryUrl": r.registry_url,
            "projectId": r.project_id,
            "imagePullSecretName": r.image_pull_secret_name,
            "authType": r.auth_type,
            "status": r.status,
            "reusedFromPlatform": bool(r.reused_connector_id),
            "lastVerifiedAt": r.last_verified_at.isoformat() if r.last_verified_at else None,
            "createdAt": r.created_at.isoformat(),
        }
        for r in rows
    ]
    # Expose provisioned platform Harbor/Nexus instances cleanly for one-click reuse
    for inst in provisioned:
        if inst.service_url and inst.service_url.rstrip("/") not in existing_urls:
            items.append(
                {
                    "id": f"platform-{inst.id}",
                    "name": f"{inst.tool_type.title()} ({inst.instance_name})",
                    "registryType": inst.tool_type,
                    "registryUrl": inst.service_url.rstrip("/"),
                    "projectId": "default",
                    "imagePullSecretName": f"{inst.tool_type}-pull-secret",
                    "authType": "PlatformConnector",
                    "status": inst.status or "ACTIVE",
                    "reusedFromPlatform": True,
                    "toolInstanceId": inst.id,
                }
            )
    return items


@router.post("/registries", status_code=status.HTTP_201_CREATED)
def upsert_cd_registry(
    req: CDContainerRegistryUpsert,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_cd_permission(db, sub.id, user, "manage_infra", project_id=req.projectId)
    validate_external_url(req.registryUrl, allow_http=True, allow_private=False)
    cred_ref = None
    if req.passwordOrToken:
        cred_ref = store_secret(
            db,
            sub.id,
            "cd_registry",
            {"username": req.username or "", "secret": req.passwordOrToken},
        )
    rec = None
    if req.id:
        rec = db.query(CDContainerRegistry).filter(CDContainerRegistry.id == req.id, CDContainerRegistry.subscription_id == sub.id).first()
    if rec is None:
        rec = CDContainerRegistry(
            subscription_id=sub.id,
            name=req.name,
            registry_type=req.registryType,
            registry_url=req.registryUrl.rstrip("/"),
            project_id=req.projectId,
            image_pull_secret_name=req.imagePullSecretName,
            auth_type=req.authType,
            reused_connector_id=req.reusedConnectorId,
            credential_reference=cred_ref,
            username_preview=req.username,
            status="Configured" if cred_ref else "Unverified",
            config_json={"tlsVerify": req.tlsVerify},
        )
        db.add(rec)
    else:
        rec.name = req.name
        rec.registry_type = req.registryType
        rec.registry_url = req.registryUrl.rstrip("/")
        rec.project_id = req.projectId
        rec.image_pull_secret_name = req.imagePullSecretName
        rec.auth_type = req.authType
        if cred_ref:
            rec.credential_reference = cred_ref
        rec.config_json = {"tlsVerify": req.tlsVerify}
    db.commit()
    db.refresh(rec)
    return {"id": rec.id, "name": rec.name, "registryType": rec.registry_type, "registryUrl": rec.registry_url, "status": rec.status}


@router.get("/registries/{reg_id}/tags")
def inspect_registry_tags(
    reg_id: str,
    repository: str = Query(...),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    if reg_id.startswith("platform-"):
        inst_id = reg_id.removeprefix("platform-")
        inst = db.query(ToolInstance).filter(ToolInstance.id == inst_id, ToolInstance.subscription_id == sub.id).first()
        if not inst:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Platform registry not found.")
        reg_url = inst.service_url.rstrip("/")
        reg_type = inst.tool_type
        cred_ref = inst.credential_reference
    else:
        r = db.query(CDContainerRegistry).filter(CDContainerRegistry.id == reg_id, CDContainerRegistry.subscription_id == sub.id).first()
        if not r:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Registry not found.")
        reg_url = r.registry_url.rstrip("/")
        reg_type = r.registry_type
        cred_ref = r.credential_reference

    auth = None
    if cred_ref:
        try:
            sec = retrieve_secret(db, sub.id, cred_ref)
            u = sec.get("username") or ""
            p = sec.get("secret") or sec.get("password") or sec.get("api_token") or ""
            if p:
                auth = (u, p)
        except Exception:
            pass

    if reg_type == "harbor" and "/" in repository:
        proj, repo_name = repository.split("/", 1)
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{reg_url}/api/v2.0/projects/{quote(proj, safe='')}/repositories/{quote(repo_name, safe='')}/artifacts",
                params={"with_scan_overview": "true", "page_size": 25},
                auth=auth,
            )
            if resp.status_code >= 400:
                raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Harbor tags query failed (HTTP {resp.status_code}).")
            items = [
                {
                    "digest": a.get("digest"),
                    "tags": [t.get("name") for t in (a.get("tags") or [])],
                    "pushTime": a.get("push_time"),
                    "scanOverview": a.get("scan_overview"),
                }
                for a in (resp.json() or [])
            ]
            return {"registryUrl": reg_url, "repository": repository, "artifacts": items}

    # Standard OCI Distribution API fallback
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(f"{reg_url}/v2/{repository.strip('/')}/tags/list", auth=auth)
        if resp.status_code >= 400:
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"OCI tags query failed (HTTP {resp.status_code}).")
        data = resp.json() or {}
        return {"registryUrl": reg_url, "repository": repository, "tags": data.get("tags") or []}


@router.delete("/registries/{reg_id}")
def delete_cd_registry(
    reg_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    r = db.query(CDContainerRegistry).filter(CDContainerRegistry.id == reg_id, CDContainerRegistry.subscription_id == sub.id).first()
    if not r:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Registry not found.")
    require_cd_permission(db, sub.id, user, "delete", project_id=r.project_id)
    db.delete(r)
    db.commit()
    return {"status": "deleted", "id": reg_id}


@router.get("/ci-pipelines")
def list_cd_ci_pipelines(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    pipes = db.query(Pipeline).filter(Pipeline.subscription_id == sub.id).order_by(Pipeline.updated_at.desc()).all()
    out = []
    for p in pipes:
        latest_exec = (
            db.query(PipelineExecutionRecord)
            .filter(PipelineExecutionRecord.subscription_id == sub.id, PipelineExecutionRecord.pipeline_id == p.id)
            .order_by(PipelineExecutionRecord.started_at.desc())
            .first()
        )
        sq = (
            db.query(BuildSonarQubeReport)
            .filter(BuildSonarQubeReport.subscription_id == sub.id, BuildSonarQubeReport.pipeline_id == p.id)
            .order_by(BuildSonarQubeReport.build_number.desc())
            .first()
        )
        tv = (
            db.query(BuildTrivyReport)
            .filter(BuildTrivyReport.subscription_id == sub.id, BuildTrivyReport.pipeline_id == p.id)
            .order_by(BuildTrivyReport.build_number.desc())
            .first()
        )
        out.append(
            {
                "id": p.id,
                "name": p.pipeline_name,
                "pipelineType": p.pipeline_type,
                "repositoryUrl": p.repository_url,
                "status": p.status,
                "latestBuild": {
                    "buildNumber": latest_exec.build_number if latest_exec else None,
                    "branch": latest_exec.branch if latest_exec else None,
                    "status": latest_exec.status if latest_exec else None,
                    "sonarqubeQG": sq.qg_status if sq else None,
                    "trivySummary": tv.summary_json if tv else None,
                },
            }
        )
    return out


@router.delete("/ci-cd-links/{link_id}")
def delete_ci_cd_link(
    link_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = db.query(GitOpsCiToCdLink).filter(GitOpsCiToCdLink.id == link_id, GitOpsCiToCdLink.subscription_id == sub.id).first()
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="CI-to-CD link not found.")
    require_cd_permission(db, sub.id, user, "delete")
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": link_id}


@router.post("/webhooks/ci-build")
async def receive_ci_build_webhook(
    request: Request,
    x_delivery_id: Optional[str] = Header(None),
    x_cd_signature: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """
    HMAC/token-authenticated webhook endpoint invoked when a linked CI pipeline succeeds
    (pushing a new image tag/digest). Validates security gates, mutates GitOps manifest/values YAML,
    and optionally triggers Argo CD sync cleanly with delivery idempotency.
    """
    raw_body = await request.body()
    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid JSON webhook payload.") from exc

    pipeline_id = str(payload.get("pipelineId") or "").strip()
    link_id = str(payload.get("linkId") or "").strip()
    if not pipeline_id and not link_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="pipelineId or linkId is required.")

    q = db.query(GitOpsCiToCdLink)
    if link_id:
        q = q.filter(GitOpsCiToCdLink.id == link_id)
    else:
        q = q.filter(GitOpsCiToCdLink.ci_pipeline_id == pipeline_id)
    link = q.first()
    if not link:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Matching CI-to-CD link not found.")

    # Verify secret if configured on the link
    if link.secret_ref:
        sec = retrieve_secret(db, link.subscription_id, link.secret_ref)
        secret_val = str(sec.get("secret") or "")
        verified = False
        if x_cd_signature and secret_val:
            expected = hmac.new(secret_val.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
            provided = x_cd_signature.removeprefix("sha256=").strip()
            verified = hmac.compare_digest(expected, provided)
        elif authorization and secret_val:
            verified = hmac.compare_digest(authorization.removeprefix("Bearer ").strip(), secret_val)
        if not verified:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid CI webhook signature or bearer token.")

    delivery_key = x_delivery_id or f"{link.id}:{payload.get('buildNumber', '')}:{payload.get('commitSha', '')}"
    existing_wh = (
        db.query(CDWebhookEvent)
        .filter(CDWebhookEvent.subscription_id == link.subscription_id, CDWebhookEvent.delivery_key == delivery_key)
        .first()
    )
    if existing_wh:
        return {"status": "duplicate_ignored", "deliveryKey": delivery_key}

    p_hash = hashlib.sha256(raw_body).hexdigest()[:32]
    db.add(
        CDWebhookEvent(
            subscription_id=link.subscription_id,
            ci_cd_link_id=link.id,
            delivery_key=delivery_key,
            event_source="ci-build",
            payload_hash=p_hash,
            status="Processed",
        )
    )

    cfg = link.config_json or {}
    if not cfg.get("enabled", True):
        db.commit()
        return {"status": "disabled", "deliveryKey": delivery_key}

    app = (
        db.query(GitOpsApplicationRecord)
        .filter(
            GitOpsApplicationRecord.subscription_id == link.subscription_id,
            GitOpsApplicationRecord.id == link.gitops_application_id,
        )
        .first()
    )
    if not app:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Linked GitOps application not found.")

    branch = str(payload.get("branch") or cfg.get("gitopsBranch") or "main")
    build_num = payload.get("buildNumber")
    image_tag = str(payload.get("imageTag") or payload.get("commitSha") or (f"build-{build_num}" if build_num else "latest"))
    image_digest = payload.get("imageDigest")

    policy_eval = evaluate_environment_policy(
        db,
        subscription_id=link.subscription_id,
        environment_id=app.environment_id,
        project_id=app.project_id,
        app_name=app.name,
        namespace=app.namespace,
        branch=branch,
        version_tag=image_tag,
        image_repository=cfg.get("imageRepository"),
        image_digest=image_digest,
        pipeline_id=link.ci_pipeline_id,
        build_number=int(build_num) if build_num is not None else None,
        is_manual_sync=False,
    )
    if not policy_eval["allowed"]:
        add_audit_log(
            db,
            link.subscription_id,
            "webhook",
            "ci-webhook",
            "WebhookPolicyBlocked",
            f"CI build #{build_num} blocked for '{app.name}'",
            app.name,
            outcome="Denied",
            details="; ".join(policy_eval["violations"]),
        )
        db.commit()
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="; ".join(policy_eval["violations"]))

    git_result = None
    gitops_repo_id = cfg.get("gitopsRepoId")
    if gitops_repo_id and cfg.get("targetFilePath"):
        repo = (
            db.query(GitOpsRepositoryRecord)
            .filter(GitOpsRepositoryRecord.id == gitops_repo_id, GitOpsRepositoryRecord.subscription_id == link.subscription_id)
            .first()
        )
        if repo and repo.credential_reference and detect_git_provider(repo.url) == "github":
            sec = retrieve_secret(db, link.subscription_id, repo.credential_reference)
            token = str(sec.get("secret") or "")
            if token:
                target_branch = str(cfg.get("gitopsBranch") or "main")
                target_path = str(cfg.get("targetFilePath"))
                current_file = fetch_git_file(repo_url=repo.url, file_path=target_path, ref=target_branch, token=token)
                updated_yaml = update_git_yaml_key(
                    current_file["content"],
                    str(cfg.get("manifestOrValuesKey") or "image.tag"),
                    image_digest or image_tag,
                )
                git_result = commit_files_to_git(
                    repo_url=repo.url,
                    branch=target_branch,
                    files=[{"path": target_path, "content": updated_yaml}],
                    commit_message=f"cd: update {app.name} to {image_tag}",
                    token=token,
                    commit_mode=str(cfg.get("updateMethod") or "DirectCommit"),
                )

    link.last_build_number = int(build_num) if build_num is not None else link.last_build_number
    link.last_commit_sha = payload.get("commitSha") or link.last_commit_sha
    link.last_triggered_at = datetime.now(timezone.utc)
    db.commit()

    sync_result = None
    if cfg.get("autoSyncAfterUpdate") and not policy_eval["requiresApproval"]:
        sync_result = _dispatch_sync(
            db,
            subscription_id=link.subscription_id,
            application=app,
            actor="ci-webhook",
            trigger_source="CIWebhook",
        )

    return {
        "status": "processed",
        "deliveryKey": delivery_key,
        "imageTag": image_tag,
        "git": git_result,
        "sync": sync_result,
    }


# ---------------------------------------------------------------------------
# 9. Releases, Promotions & Approvals
# ---------------------------------------------------------------------------

@router.get("/releases")
def list_cd_releases(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = db.query(CDRelease).filter(CDRelease.subscription_id == sub.id).order_by(CDRelease.created_at.desc()).limit(100).all()
    return [
        {
            "id": r.id,
            "name": r.name,
            "versionTag": r.version_tag,
            "projectId": r.project_id,
            "applicationId": r.application_id,
            "pipelineId": r.pipeline_id,
            "pipelineName": r.pipeline_name,
            "buildNumber": r.build_number,
            "imageRepository": r.image_repository,
            "imageTag": r.image_tag,
            "imageDigest": r.image_digest,
            "gitRepoUrl": r.git_repo_url,
            "gitBranch": r.git_branch,
            "gitCommitSha": r.git_commit_sha,
            "sonarqubeStatus": r.sonarqube_status,
            "sonarqubeSummary": r.sonarqube_summary_json or {},
            "trivySummary": r.trivy_summary_json or {},
            "manifestHash": r.manifest_hash,
            "createdBy": r.created_by,
            "createdAt": r.created_at.isoformat(),
        }
        for r in rows
    ]


@router.post("/releases", status_code=status.HTTP_201_CREATED)
def create_cd_release(
    req: CDReleaseCreateRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_cd_permission(db, sub.id, user, "create_app", project_id=req.projectId)
    sq_status = None
    sq_summary: Dict[str, Any] = {}
    tv_summary: Dict[str, Any] = {}
    pipe_name = None

    if req.pipelineId:
        pipe = db.query(Pipeline).filter(Pipeline.id == req.pipelineId, Pipeline.subscription_id == sub.id).first()
        pipe_name = pipe.pipeline_name if pipe else None
        sq_q = db.query(BuildSonarQubeReport).filter(BuildSonarQubeReport.subscription_id == sub.id, BuildSonarQubeReport.pipeline_id == req.pipelineId)
        if req.buildNumber is not None:
            sq_q = sq_q.filter(BuildSonarQubeReport.build_number == req.buildNumber)
        sq = sq_q.order_by(BuildSonarQubeReport.build_number.desc()).first()
        if sq:
            sq_status = sq.qg_status
            sq_summary = {"qgStatus": sq.qg_status, "buildNumber": sq.build_number, "overview": sq.overview_json or {}}

        tv_q = db.query(BuildTrivyReport).filter(BuildTrivyReport.subscription_id == sub.id, BuildTrivyReport.pipeline_id == req.pipelineId)
        if req.buildNumber is not None:
            tv_q = tv_q.filter(BuildTrivyReport.build_number == req.buildNumber)
        tv = tv_q.order_by(BuildTrivyReport.build_number.desc()).first()
        if tv:
            tv_summary = tv.summary_json or {}

    m_hash = hashlib.sha256(json.dumps(req.configSnapshot or {"tag": req.versionTag, "digest": req.imageDigest}, sort_keys=True).encode("utf-8")).hexdigest()[:16]
    rec = CDRelease(
        subscription_id=sub.id,
        project_id=req.projectId,
        application_id=req.applicationId,
        name=req.name,
        version_tag=req.versionTag,
        image_repository=req.imageRepository,
        image_tag=req.imageTag or req.versionTag,
        image_digest=req.imageDigest,
        git_repo_url=req.gitRepoUrl,
        git_branch=req.branch,
        git_commit_sha=req.gitCommitSha,
        pipeline_id=req.pipelineId,
        pipeline_name=pipe_name,
        build_number=req.buildNumber,
        sonarqube_status=sq_status,
        sonarqube_summary_json=sq_summary,
        trivy_summary_json=tv_summary,
        manifest_hash=m_hash,
        config_snapshot_json=req.configSnapshot,
        created_by=user.username,
    )
    db.add(rec)
    db.flush()
    add_audit_log(db, sub.id, user.id, user.username, "Release", f"Created release '{rec.name}' ({rec.version_tag})", rec.id, project_id=rec.project_id)
    db.commit()
    db.refresh(rec)
    return {"id": rec.id, "name": rec.name, "versionTag": rec.version_tag, "manifestHash": rec.manifest_hash, "sonarqubeStatus": rec.sonarqube_status}


@router.get("/releases/compare")
def compare_releases(
    fromId: str = Query(...),
    toId: str = Query(...),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    a = db.query(CDRelease).filter(CDRelease.id == fromId, CDRelease.subscription_id == sub.id).first()
    b = db.query(CDRelease).filter(CDRelease.id == toId, CDRelease.subscription_id == sub.id).first()
    if not a or not b:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="One or both releases not found.")
    return {
        "from": {"id": a.id, "versionTag": a.version_tag, "imageTag": a.image_tag, "imageDigest": a.image_digest, "gitCommitSha": a.git_commit_sha, "manifestHash": a.manifest_hash},
        "to": {"id": b.id, "versionTag": b.version_tag, "imageTag": b.image_tag, "imageDigest": b.image_digest, "gitCommitSha": b.git_commit_sha, "manifestHash": b.manifest_hash},
        "digestChanged": a.image_digest != b.image_digest,
        "manifestHashChanged": a.manifest_hash != b.manifest_hash,
        "configDiff": {
            "from": a.config_snapshot_json or {},
            "to": b.config_snapshot_json or {},
        },
    }


@router.get("/promotions")
def list_promotions(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = db.query(CDReleasePromotion).filter(CDReleasePromotion.subscription_id == sub.id).order_by(CDReleasePromotion.created_at.desc()).limit(100).all()
    return [
        {
            "id": p.id,
            "releaseId": p.release_id,
            "sourceEnvironmentId": p.source_environment_id,
            "targetEnvironmentId": p.target_environment_id,
            "targetApplicationId": p.target_application_id,
            "status": p.status,
            "approvalRequestId": p.approval_request_id,
            "policyEvaluation": p.policy_evaluation_json or {},
            "prUrl": p.pr_url,
            "commitSha": p.commit_sha,
            "triggeredBy": p.triggered_by,
            "createdAt": p.created_at.isoformat(),
            "completedAt": p.completed_at.isoformat() if p.completed_at else None,
        }
        for p in rows
    ]


@router.post("/releases/{release_id}/promote")
def promote_release(
    release_id: str,
    req: CDReleasePromoteRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rel = db.query(CDRelease).filter(CDRelease.id == release_id, CDRelease.subscription_id == sub.id).first()
    if not rel:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Release not found.")
    require_cd_permission(db, sub.id, user, "promote", project_id=rel.project_id)

    target_env = db.query(GitOpsEnvironmentRecord).filter(GitOpsEnvironmentRecord.id == req.targetEnvironmentId, GitOpsEnvironmentRecord.subscription_id == sub.id).first()
    if not target_env:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target environment not found.")

    approved_req = None
    if req.approvalRequestId:
        approved_req = db.query(CDApprovalRequest).filter(CDApprovalRequest.id == req.approvalRequestId, CDApprovalRequest.subscription_id == sub.id).first()
        if approved_req and (
            (approved_req.target_digest and rel.image_digest and approved_req.target_digest != rel.image_digest)
            or (approved_req.manifest_hash and rel.manifest_hash and approved_req.manifest_hash != rel.manifest_hash)
        ):
            approved_req.status = "Invalidated"
            db.commit()
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Approval invalidated: target image digest or manifest hash changed.")

    target_app = None
    if req.targetApplicationId:
        target_app = _cd_get_app(db, sub.id, req.targetApplicationId)

    policy_eval = evaluate_environment_policy(
        db,
        subscription_id=sub.id,
        environment_id=target_env.id,
        project_id=rel.project_id,
        app_name=target_app.name if target_app else rel.name,
        namespace=target_app.namespace if target_app else "default",
        branch=rel.git_branch,
        version_tag=rel.version_tag,
        image_repository=rel.image_repository,
        image_digest=rel.image_digest,
        pipeline_id=rel.pipeline_id,
        build_number=rel.build_number,
        is_manual_sync=True,
        approved_request=approved_req,
    )
    if not policy_eval["allowed"]:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="; ".join(policy_eval["violations"]))

    promo = CDReleasePromotion(
        subscription_id=sub.id,
        release_id=rel.id,
        source_environment_id=req.sourceEnvironmentId,
        target_environment_id=target_env.id,
        target_application_id=req.targetApplicationId,
        status="PendingApproval" if (policy_eval["requiresApproval"] and not (approved_req and approved_req.status == "Approved")) else "Promoted",
        policy_evaluation_json=policy_eval,
        approval_request_id=approved_req.id if approved_req else None,
        triggered_by=user.username,
    )
    db.add(promo)
    db.flush()

    if promo.status == "PendingApproval":
        approval = create_approval_request(
            db,
            subscription_id=sub.id,
            project_id=rel.project_id,
            environment_id=target_env.id,
            user=user,
            application_id=req.targetApplicationId,
            release_id=rel.id,
            promotion_id=promo.id,
            action_type="Promote",
            target_digest=rel.image_digest,
            manifest_hash=rel.manifest_hash,
            reason=f"Promotion of {rel.name}:{rel.version_tag} to {target_env.name}",
            policy_snapshot=policy_eval,
        )
        promo.approval_request_id = approval.id
        db.commit()
        dispatch_cd_event(
            db,
            subscription_id=sub.id,
            event_type="approval.requested",
            target_resource=f"{rel.name}:{rel.version_tag}",
            summary=f"Promotion to '{target_env.name}' awaiting manual approval.",
            payload={"promotionId": promo.id, "approvalId": approval.id},
            project_id=rel.project_id,
        )
        return {"status": "approval_required", "promotionId": promo.id, "approvalRequest": _serialize_approval(db, approval)}

    if req.updateGit and req.repositoryId:
        repo = db.query(GitOpsRepositoryRecord).filter(GitOpsRepositoryRecord.id == req.repositoryId, GitOpsRepositoryRecord.subscription_id == sub.id).first()
        if repo and repo.credential_reference and detect_git_provider(repo.url) == "github":
            sec = retrieve_secret(db, sub.id, repo.credential_reference)
            token = str(sec.get("secret") or "")
            if token:
                cur_file = fetch_git_file(repo_url=repo.url, file_path=req.targetFilePath, ref=req.targetBranch, token=token)
                new_yaml = update_git_yaml_key(cur_file["content"], req.manifestOrValuesKey, rel.image_digest or rel.image_tag or rel.version_tag)
                git_res = commit_files_to_git(
                    repo_url=repo.url,
                    branch=req.targetBranch,
                    files=[{"path": req.targetFilePath, "content": new_yaml}],
                    commit_message=f"cd(promote): promote {rel.name} {rel.version_tag} to {target_env.name}",
                    token=token,
                    commit_mode=req.commitMode,
                )
                promo.pr_url = git_res.get("pr_url")
                promo.commit_sha = git_res.get("commit_sha")

    promo.completed_at = datetime.now(timezone.utc)
    add_audit_log(db, sub.id, user.id, user.username, "Promotion", f"Promoted '{rel.name}:{rel.version_tag}' to '{target_env.name}'", promo.id, project_id=rel.project_id)
    db.commit()
    dispatch_cd_event(
        db,
        subscription_id=sub.id,
        event_type="release.promoted",
        target_resource=f"{rel.name}:{rel.version_tag}",
        summary=f"Promoted {rel.name}:{rel.version_tag} to '{target_env.name}'.",
        payload={"promotionId": promo.id, "environment": target_env.name},
        project_id=rel.project_id,
    )
    return {"status": "promoted", "promotionId": promo.id, "prUrl": promo.pr_url, "commitSha": promo.commit_sha}


@router.get("/approvals")
def list_approvals(
    status_filter: Optional[str] = Query(None, alias="status"),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    q = db.query(CDApprovalRequest).filter(CDApprovalRequest.subscription_id == sub.id)
    if status_filter:
        q = q.filter(CDApprovalRequest.status == status_filter)
    rows = q.order_by(CDApprovalRequest.created_at.desc()).limit(100).all()
    return [_serialize_approval(db, a) for a in rows]


@router.post("/approvals", status_code=status.HTTP_201_CREATED)
def create_manual_approval(
    req: CDApprovalCreateRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    approval = create_approval_request(
        db,
        subscription_id=sub.id,
        project_id=req.projectId,
        environment_id=req.environmentId,
        user=user,
        application_id=req.applicationId,
        release_id=req.releaseId,
        promotion_id=req.promotionId,
        action_type=req.actionType,
        target_digest=req.targetDigest,
        manifest_hash=req.manifestHash,
        reason=req.reason,
    )
    db.commit()
    db.refresh(approval)
    return _serialize_approval(db, approval)


@router.post("/approvals/{approval_id}/decide")
def decide_approval(
    approval_id: str,
    req: CDApprovalDecisionRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    updated = submit_approval_decision(
        db,
        subscription_id=sub.id,
        approval_id=approval_id,
        reviewer=user,
        decision=req.decision,
        comment=req.comment,
    )
    add_audit_log(
        db,
        sub.id,
        user.id,
        user.username,
        "Approval",
        f"Approval '{approval_id}' decision: {updated.status}",
        approval_id,
        project_id=updated.project_id,
        metadata={"comment": req.comment},
    )
    db.commit()
    dispatch_cd_event(
        db,
        subscription_id=sub.id,
        event_type="approval.decided",
        target_resource=approval_id,
        summary=f"Approval '{approval_id}' updated to {updated.status} by {user.username}.",
        payload={"status": updated.status},
        project_id=updated.project_id,
    )
    return _serialize_approval(db, updated)


@router.post("/approvals/{approval_id}/cancel")
def cancel_approval(
    approval_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    req = db.query(CDApprovalRequest).filter(CDApprovalRequest.id == approval_id, CDApprovalRequest.subscription_id == sub.id).first()
    if not req:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Approval request not found.")
    if req.requested_by_user_id != user.id:
        require_cd_permission(db, sub.id, user, "approve", project_id=req.project_id)
    req.status = "Cancelled"
    db.commit()
    return _serialize_approval(db, req)


# ---------------------------------------------------------------------------
# 10. Governance, RBAC, Deployment Windows, History, Audit Logs, Notifications, Copilot
# ---------------------------------------------------------------------------

@router.delete("/projects/{project_id}")
def delete_cd_project(
    project_id: str,
    force: bool = Query(False),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    proj = db.query(GitOpsProject).filter(GitOpsProject.id == project_id, GitOpsProject.subscription_id == sub.id).first()
    if not proj:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AppProject not found.")
    require_cd_permission(db, sub.id, user, "delete", project_id=proj.id)
    if proj.name == "default":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Default AppProject cannot be deleted.")

    apps = (
        db.query(GitOpsApplicationRecord)
        .filter(GitOpsApplicationRecord.subscription_id == sub.id, GitOpsApplicationRecord.project_id.in_([proj.id, proj.name]))
        .all()
    )
    if apps and not force:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"AppProject '{proj.name}' is referenced by active application(s): {', '.join(a.name for a in apps)}.",
        )
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    argo_client.delete_project(proj.name)
    add_audit_log(db, sub.id, user.id, user.username, "AppProject", f"Deleted AppProject '{proj.name}'", proj.name)
    db.delete(proj)
    db.commit()
    return {"status": "deleted", "id": project_id}


@router.get("/rbac-bindings")
def list_rbac_bindings(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = db.query(CDProjectRBACBinding).filter(CDProjectRBACBinding.subscription_id == sub.id).all()
    return [
        {
            "id": r.id,
            "projectId": r.project_id,
            "userId": r.user_id,
            "username": r.username,
            "groupName": r.group_name,
            "role": r.role,
            "createdBy": r.created_by,
            "createdAt": r.created_at.isoformat(),
        }
        for r in rows
    ]


@router.post("/rbac-bindings", status_code=status.HTTP_201_CREATED)
def upsert_rbac_binding(
    req: CDProjectRBACBindingUpsert,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_cd_permission(db, sub.id, user, "manage_governance", project_id=req.projectId)
    rec = None
    if req.id:
        rec = db.query(CDProjectRBACBinding).filter(CDProjectRBACBinding.id == req.id, CDProjectRBACBinding.subscription_id == sub.id).first()
    if rec is None:
        rec = CDProjectRBACBinding(
            subscription_id=sub.id,
            project_id=req.projectId,
            user_id=req.userId,
            username=req.username,
            group_name=req.groupName,
            role=req.role,
            created_by=user.username,
        )
        db.add(rec)
    else:
        rec.project_id = req.projectId
        rec.user_id = req.userId
        rec.username = req.username
        rec.group_name = req.groupName
        rec.role = req.role
    add_audit_log(db, sub.id, user.id, user.username, "RBAC", f"Assigned CD role '{req.role}' on project '{req.projectId}'", req.username or req.userId or req.groupName or "")
    db.commit()
    db.refresh(rec)
    return {"id": rec.id, "projectId": rec.project_id, "userId": rec.user_id, "username": rec.username, "role": rec.role}


@router.delete("/rbac-bindings/{binding_id}")
def delete_rbac_binding(
    binding_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = db.query(CDProjectRBACBinding).filter(CDProjectRBACBinding.id == binding_id, CDProjectRBACBinding.subscription_id == sub.id).first()
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="RBAC binding not found.")
    require_cd_permission(db, sub.id, user, "manage_governance", project_id=rec.project_id)
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": binding_id}


@router.get("/windows")
def list_deployment_windows(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = db.query(CDDeploymentWindow).filter(CDDeploymentWindow.subscription_id == sub.id).order_by(CDDeploymentWindow.created_at.desc()).all()
    return [
        {
            "id": w.id,
            "projectId": w.project_id,
            "environmentId": w.environment_id,
            "name": w.name,
            "windowType": w.window_type,
            "cronSchedule": w.cron_schedule,
            "duration": w.duration,
            "timezoneName": w.timezone_name,
            "applicationsPattern": w.applications_pattern,
            "namespaces": w.namespaces_json or [],
            "manualSyncOverride": w.manual_sync_override,
            "isActive": w.is_active,
            "reason": w.reason,
            "createdBy": w.created_by,
        }
        for w in rows
    ]


@router.post("/windows", status_code=status.HTTP_201_CREATED)
def upsert_deployment_window(
    req: CDDeploymentWindowUpsert,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_cd_permission(db, sub.id, user, "manage_governance", project_id=req.projectId)
    rec = None
    if req.id:
        rec = db.query(CDDeploymentWindow).filter(CDDeploymentWindow.id == req.id, CDDeploymentWindow.subscription_id == sub.id).first()
    if rec is None:
        rec = CDDeploymentWindow(
            subscription_id=sub.id,
            project_id=req.projectId,
            environment_id=req.environmentId,
            name=req.name,
            window_type=req.windowType,
            cron_schedule=req.cronSchedule,
            duration=req.duration,
            timezone_name=req.timezoneName,
            applications_pattern=req.applicationsPattern,
            namespaces_json=req.namespaces,
            manual_sync_override=req.manualSyncOverride,
            is_active=req.isActive,
            reason=req.reason,
            created_by=user.username,
        )
        db.add(rec)
    else:
        rec.project_id = req.projectId
        rec.environment_id = req.environmentId
        rec.name = req.name
        rec.window_type = req.windowType
        rec.cron_schedule = req.cronSchedule
        rec.duration = req.duration
        rec.timezone_name = req.timezoneName
        rec.applications_pattern = req.applicationsPattern
        rec.namespaces_json = req.namespaces
        rec.manual_sync_override = req.manualSyncOverride
        rec.is_active = req.isActive
        rec.reason = req.reason
    add_audit_log(db, sub.id, user.id, user.username, "DeploymentWindow", f"Saved {req.windowType} window '{req.name}'", req.name, project_id=req.projectId)
    db.commit()
    db.refresh(rec)
    return {"id": rec.id, "name": rec.name, "windowType": rec.window_type, "isActive": rec.is_active}


@router.delete("/windows/{window_id}")
def delete_deployment_window(
    window_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = db.query(CDDeploymentWindow).filter(CDDeploymentWindow.id == window_id, CDDeploymentWindow.subscription_id == sub.id).first()
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Deployment window not found.")
    require_cd_permission(db, sub.id, user, "manage_governance", project_id=rec.project_id)
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": window_id}


@router.get("/history")
def list_cd_history(
    applicationId: Optional[str] = Query(None),
    environmentId: Optional[str] = Query(None),
    status_filter: Optional[str] = Query(None, alias="status"),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    q = db.query(GitOpsDeploymentHistory).filter(GitOpsDeploymentHistory.subscription_id == sub.id)
    if applicationId:
        q = q.filter(GitOpsDeploymentHistory.application_id == applicationId)
    if environmentId:
        q = q.filter(GitOpsDeploymentHistory.environment_id == environmentId)
    if status_filter:
        q = q.filter(GitOpsDeploymentHistory.status == status_filter)
    rows = q.order_by(GitOpsDeploymentHistory.started_at.desc()).limit(150).all()
    return [
        {
            "id": h.id,
            "applicationId": h.application_id,
            "applicationName": h.application_name,
            "projectId": h.project_id,
            "environmentId": h.environment_id,
            "environmentName": h.environment_name,
            "clusterId": h.cluster_id,
            "clusterName": h.cluster_name,
            "namespace": h.namespace,
            "revision": h.revision,
            "previousRevision": h.previous_revision,
            "imageTag": h.image_tag,
            "imageDigest": h.image_digest,
            "triggerSource": h.trigger_source,
            "actor": h.actor,
            "status": h.status,
            "message": h.message,
            "failureSummary": h.failure_summary,
            "operationId": h.operation_id,
            "isExternalDrift": h.is_external_drift,
            "durationMs": h.duration_ms,
            "startedAt": h.started_at.isoformat(),
            "finishedAt": h.finished_at.isoformat() if h.finished_at else None,
        }
        for h in rows
    ]


@router.get("/history/{history_id}/events")
def list_history_events(history_id: str, sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = (
        db.query(CDDeploymentEvent)
        .filter(CDDeploymentEvent.subscription_id == sub.id, CDDeploymentEvent.deployment_history_id == history_id)
        .order_by(CDDeploymentEvent.created_at.asc())
        .all()
    )
    return [
        {"id": e.id, "phase": e.phase, "status": e.status, "message": e.message, "details": e.details_json or {}, "createdAt": e.created_at.isoformat()}
        for e in rows
    ]


@router.get("/audit-logs")
def list_cd_audit_logs(
    category: Optional[str] = Query(None),
    actor: Optional[str] = Query(None),
    outcome: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    q = db.query(AuditLog).filter(AuditLog.subscription_id == sub.id)
    if category:
        q = q.filter(AuditLog.category == category)
    if actor:
        q = q.filter(AuditLog.actor == actor)
    if outcome:
        q = q.filter(AuditLog.outcome == outcome)
    rows = q.order_by(AuditLog.timestamp.desc()).limit(300).all()
    return [
        {
            "id": a.id,
            "actor": a.actor,
            "category": a.category,
            "action": a.action,
            "target": a.target,
            "projectId": a.project_id,
            "outcome": a.outcome,
            "details": a.details,
            "metadata": a.metadata_json or {},
            "timestamp": a.timestamp.isoformat(),
        }
        for a in rows
    ]


@router.get("/audit-logs/export")
def export_cd_audit_logs(
    format: str = Query("json", pattern=r"^(json|csv)$"),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rows = db.query(AuditLog).filter(AuditLog.subscription_id == sub.id).order_by(AuditLog.timestamp.desc()).limit(1000).all()
    if format == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["timestamp", "actor", "category", "action", "target", "project_id", "outcome", "details"])
        for a in rows:
            writer.writerow([a.timestamp.isoformat(), a.actor, a.category, a.action, a.target, a.project_id or "", a.outcome, a.details])
        return Response(
            content=buf.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=cd-audit-logs.csv"},
        )
    return [
        {
            "timestamp": a.timestamp.isoformat(),
            "actor": a.actor,
            "category": a.category,
            "action": a.action,
            "target": a.target,
            "projectId": a.project_id,
            "outcome": a.outcome,
            "details": a.details,
        }
        for a in rows
    ]


@router.get("/notifications")
def list_notifications(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = db.query(CDNotificationConfig).filter(CDNotificationConfig.subscription_id == sub.id).order_by(CDNotificationConfig.created_at.desc()).all()
    return [
        {
            "id": c.id,
            "projectId": c.project_id,
            "name": c.name,
            "channelType": c.channel_type,
            "endpointOrRecipients": c.endpoint_or_recipients,
            "events": c.events_json or [],
            "enabled": c.enabled,
            "hasSecret": bool(c.credential_reference),
            "createdAt": c.created_at.isoformat(),
        }
        for c in rows
    ]


@router.post("/notifications", status_code=status.HTTP_201_CREATED)
def upsert_notification(
    req: CDNotificationConfigUpsert,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_cd_permission(db, sub.id, user, "manage_governance", project_id=req.projectId)
    if req.channelType != "Email":
        validate_external_url(req.endpointOrRecipients, allow_http=True, allow_private=False)

    cred_ref = None
    if req.signingSecretOrToken:
        cred_ref = store_secret(db, sub.id, "cd_notification", {"secret": req.signingSecretOrToken})

    rec = None
    if req.id:
        rec = db.query(CDNotificationConfig).filter(CDNotificationConfig.id == req.id, CDNotificationConfig.subscription_id == sub.id).first()
    if rec is None:
        rec = CDNotificationConfig(
            subscription_id=sub.id,
            project_id=req.projectId,
            name=req.name,
            channel_type=req.channelType,
            endpoint_or_recipients=req.endpointOrRecipients,
            credential_reference=cred_ref,
            events_json=req.events,
            enabled=req.enabled,
        )
        db.add(rec)
    else:
        rec.project_id = req.projectId
        rec.name = req.name
        rec.channel_type = req.channelType
        rec.endpoint_or_recipients = req.endpointOrRecipients
        if cred_ref:
            rec.credential_reference = cred_ref
        rec.events_json = req.events
        rec.enabled = req.enabled
    db.commit()
    db.refresh(rec)
    return {"id": rec.id, "name": rec.name, "channelType": rec.channel_type, "enabled": rec.enabled}


@router.delete("/notifications/{config_id}")
def delete_notification(
    config_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = db.query(CDNotificationConfig).filter(CDNotificationConfig.id == config_id, CDNotificationConfig.subscription_id == sub.id).first()
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification channel not found.")
    require_cd_permission(db, sub.id, user, "manage_governance", project_id=rec.project_id)
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": config_id}


@router.post("/notifications/{config_id}/test")
def test_notification_channel(
    config_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    cfg = db.query(CDNotificationConfig).filter(CDNotificationConfig.id == config_id, CDNotificationConfig.subscription_id == sub.id).first()
    if not cfg:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification channel not found.")
    require_cd_permission(db, sub.id, user, "manage_governance", project_id=cfg.project_id)
    delivery = deliver_single_notification(
        db,
        cfg,
        event_type="notification.test",
        target_resource=cfg.name,
        summary=f"Test notification triggered by {user.username}",
        payload={"channel": cfg.channel_type, "subscriptionId": sub.id},
    )
    return {
        "id": delivery.id,
        "status": delivery.status,
        "httpStatus": delivery.http_status,
        "errorMessage": delivery.error_message,
    }


@router.get("/notifications/deliveries")
def list_notification_deliveries(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = db.query(CDNotificationDelivery).filter(CDNotificationDelivery.subscription_id == sub.id).order_by(CDNotificationDelivery.created_at.desc()).limit(100).all()
    return [
        {
            "id": d.id,
            "configId": d.config_id,
            "eventType": d.event_type,
            "targetResource": d.target_resource,
            "status": d.status,
            "httpStatus": d.http_status,
            "attempts": d.attempts,
            "errorMessage": d.error_message,
            "lastAttemptAt": d.last_attempt_at.isoformat(),
        }
        for d in rows
    ]


@router.post("/notifications/deliveries/{delivery_id}/retry")
def retry_failed_notification(
    delivery_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_cd_permission(db, sub.id, user, "manage_governance")
    d = retry_notification_delivery(db, sub.id, delivery_id)
    return {"id": d.id, "status": d.status, "attempts": d.attempts, "errorMessage": d.error_message}


@router.post("/copilot/analyze")
async def cd_copilot_analyze(
    req: CDCopilotAnalyzeRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _cd_get_app(db, sub.id, req.applicationId)
    prompt_map = {
        "diagnose": f"Diagnose why Argo CD application '{a.name}' (sync={a.sync_status}, health={a.health_status}) is unhealthy or failing to sync and provide exact Kubernetes/GitOps remediation steps.",
        "explain_diff": f"Explain the live vs desired Git diff for '{a.name}', highlight risky changes, and recommend safe sync options.",
        "propose_fix": f"Propose a concrete GitOps YAML/Helm/Kustomize patch to remediate issues in '{a.name}'. Human approval is required before committing.",
        "summarize_promotion": f"Summarize deployment readiness, SonarQube/Trivy security risk, and change delta for promoting '{a.name}'.",
        "generate_manifests": f"Suggest production-hardened Kubernetes manifests (probes, limits, PDB, securityContext) for '{a.name}'.",
    }
    effective_question = req.question or prompt_map.get(req.action, prompt_map["diagnose"])
    analysis = await analyze_argocd(
        db=db,
        sub=sub,
        user=user,
        application_id=a.id,
        application_name=a.name,
        question=effective_question,
    )
    return {"analysis": serialize_analysis(analysis), "requiresHumanConfirmation": True}
