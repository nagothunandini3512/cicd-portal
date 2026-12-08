from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from app.models.build_reports import BuildSonarQubeReport, BuildTrivyReport
from app.models.gitops import (
    CDOperation,
    GitOpsApplicationRecord,
    GitOpsCiToCdLink,
    GitOpsClusterRecord,
    GitOpsDeploymentHistory,
)
from app.models.subscription import Subscription
from app.services.ai.sanitizer import sanitize_dict
from app.services.argocd_service import get_tenant_argocd_client, sanitize_manifest_secrets


def fetch_argocd_context(
    db: Session,
    sub: Subscription,
    application_id_or_name: Optional[str] = None,
) -> Dict[str, Any]:
    app_rec: Optional[GitOpsApplicationRecord] = None
    if application_id_or_name:
        app_rec = (
            db.query(GitOpsApplicationRecord)
            .filter(
                GitOpsApplicationRecord.subscription_id == sub.id,
                (GitOpsApplicationRecord.id == application_id_or_name)
                | (GitOpsApplicationRecord.name == application_id_or_name),
            )
            .first()
        )
    else:
        app_rec = (
            db.query(GitOpsApplicationRecord)
            .filter(GitOpsApplicationRecord.subscription_id == sub.id)
            .order_by(GitOpsApplicationRecord.updated_at.desc())
            .first()
        )

    if not app_rec:
        return {
            "available": False,
            "message": "No matching ArgoCD application found for this subscription.",
        }

    cfg = app_rec.config_json or {}
    sources = cfg.get("sources") or []
    primary_src = sources[0] if sources and isinstance(sources[0], dict) else {}
    resolved_repo_url = app_rec.repo_url or primary_src.get("repoUrl") or ""
    resolved_path = primary_src.get("path") or primary_src.get("chart") or "."

    cluster = (
        db.query(GitOpsClusterRecord)
        .filter(
            GitOpsClusterRecord.subscription_id == sub.id,
            GitOpsClusterRecord.id == app_rec.cluster_id,
        )
        .first()
    )
    cluster_name = cluster.name if cluster else app_rec.cluster_id

    live_app: Dict[str, Any] = {}
    resource_tree: Dict[str, Any] = {}
    managed_resources: List[Dict[str, Any]] = []
    manifests_sample: List[str] = []
    events: List[Dict[str, Any]] = []
    pod_logs_sample: Optional[str] = None
    argo_error: Optional[str] = None

    try:
        client, _ = get_tenant_argocd_client(db, sub.id)
        live_app = client.get_application(app_rec.name)
        try:
            resource_tree = client.get_resource_tree(app_rec.name)
        except Exception:
            resource_tree = {}
        try:
            ev_resp = client.get_events(app_rec.name)
            events = (ev_resp.get("items") or [])[:25]
        except Exception:
            events = []
        try:
            mr = client.get_managed_resources(app_rec.name)
            managed_resources = (mr.get("items") or [])[:12]
        except Exception:
            managed_resources = []
        try:
            man = client.get_application_manifests(app_rec.name)
            manifests_sample = [str(sanitize_manifest_secrets(m))[:1200] for m in (man.get("manifests") or [])[:5]]
        except Exception:
            manifests_sample = []

        # If degraded/out-of-sync, try fetching logs from first unhealthy pod when authorized
        nodes = resource_tree.get("nodes") or []
        unhealthy_pod = next(
            (
                n for n in nodes
                if n.get("kind") == "Pod"
                and str((n.get("health") or {}).get("status") or "") in ("Degraded", "Missing", "Unknown", "Progressing")
            ),
            None,
        )
        if unhealthy_pod and unhealthy_pod.get("name"):
            try:
                pod_logs_sample = client.get_pod_logs(
                    app_rec.name,
                    pod_name=str(unhealthy_pod["name"]),
                    namespace=unhealthy_pod.get("namespace") or app_rec.namespace,
                )[:3500]
            except Exception:
                pod_logs_sample = None
    except Exception as exc:
        argo_error = f"ArgoCD API unavailable: {exc}"

    live_status = live_app.get("status") or {}
    live_sync = (live_status.get("sync") or {}).get("status") or app_rec.sync_status
    live_health = (live_status.get("health") or {}).get("status") or app_rec.health_status
    op_state = live_status.get("operationState") or {}
    conditions = live_status.get("conditions") or []
    resources = [
        {
            "kind": r.get("kind"),
            "name": r.get("name"),
            "namespace": r.get("namespace"),
            "status": r.get("status"),
            "health": (r.get("health") or {}).get("status"),
            "message": (r.get("health") or {}).get("message"),
        }
        for r in (live_status.get("resources") or [])[:30]
    ]

    # Recent deployment history & CI provenance
    recent_history = [
        {
            "revision": h.revision,
            "status": h.status,
            "triggerSource": h.trigger_source,
            "failureSummary": h.failure_summary,
            "startedAt": h.started_at.isoformat() if h.started_at else None,
        }
        for h in db.query(GitOpsDeploymentHistory)
        .filter(
            GitOpsDeploymentHistory.subscription_id == sub.id,
            GitOpsDeploymentHistory.application_id == app_rec.id,
        )
        .order_by(GitOpsDeploymentHistory.started_at.desc())
        .limit(5)
        .all()
    ]

    recent_ops = [
        {"id": o.id, "type": o.operation_type, "status": o.status, "error": o.error_message}
        for o in db.query(CDOperation)
        .filter(CDOperation.subscription_id == sub.id, CDOperation.application_id == app_rec.id)
        .order_by(CDOperation.created_at.desc())
        .limit(5)
        .all()
    ]

    ci_links = (
        db.query(GitOpsCiToCdLink)
        .filter(
            GitOpsCiToCdLink.subscription_id == sub.id,
            GitOpsCiToCdLink.gitops_application_id == app_rec.id,
        )
        .all()
    )
    ci_summary: List[Dict[str, Any]] = []
    for link in ci_links:
        sq = (
            db.query(BuildSonarQubeReport)
            .filter(
                BuildSonarQubeReport.subscription_id == sub.id,
                BuildSonarQubeReport.pipeline_id == link.ci_pipeline_id,
            )
            .order_by(BuildSonarQubeReport.build_number.desc())
            .first()
        )
        tv = (
            db.query(BuildTrivyReport)
            .filter(
                BuildTrivyReport.subscription_id == sub.id,
                BuildTrivyReport.pipeline_id == link.ci_pipeline_id,
            )
            .order_by(BuildTrivyReport.build_number.desc())
            .first()
        )
        ci_summary.append(
            {
                "pipelineId": link.ci_pipeline_id,
                "lastBuildNumber": link.last_build_number,
                "lastCommitSha": link.last_commit_sha,
                "sonarqubeQG": sq.qg_status if sq else None,
                "trivySummary": tv.summary_json if tv else None,
            }
        )

    return sanitize_dict(
        {
            "available": bool(live_app) or argo_error is None,
            "error": argo_error,
            "application_id": app_rec.id,
            "application_name": app_rec.name,
            "repository_url": resolved_repo_url,
            "path": resolved_path,
            "target_revision": app_rec.target_revision or cfg.get("targetRevision") or "HEAD",
            "destination_cluster": cluster_name,
            "destination_namespace": app_rec.namespace,
            "sync_status": live_sync,
            "health_status": live_health,
            "operation_state": {
                "phase": op_state.get("phase"),
                "message": op_state.get("message"),
                "syncResult_revision": ((op_state.get("syncResult") or {}).get("revision")),
            },
            "conditions": conditions[:10],
            "resources": resources,
            "managed_diffs_sample": [
                {
                    "kind": m.get("kind"),
                    "name": m.get("name"),
                    "namespace": m.get("namespace"),
                    "modified": bool(m.get("modified")),
                }
                for m in managed_resources
            ],
            "manifests_sample": manifests_sample,
            "events": [
                {
                    "reason": e.get("reason"),
                    "type": e.get("type"),
                    "message": e.get("message"),
                    "involvedObject": (e.get("involvedObject") or {}).get("name"),
                }
                for e in events
            ],
            "unhealthy_pod_logs": pod_logs_sample,
            "recent_deployments": recent_history,
            "recent_operations": recent_ops,
            "ci_security_context": ci_summary,
        }
    )
