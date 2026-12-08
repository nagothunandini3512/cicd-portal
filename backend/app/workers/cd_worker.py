from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from app.database import SessionLocal
from app.models.gitops import (
    CDDeploymentEvent,
    CDOperation,
    CDReleasePromotion,
    GitOpsApplicationRecord,
    GitOpsClusterRecord,
    GitOpsDeploymentHistory,
    GitOpsEnvironmentRecord,
)
from app.services.argocd_service import add_audit_log, get_tenant_argocd_client
from app.services.cd_notification_service import dispatch_cd_event
from app.workers.celery_app import celery_app


def _record_event(
    db: Session,
    *,
    subscription_id: str,
    history_id: str,
    application_id: str,
    phase: str,
    status: str,
    message: str,
    details: Optional[Dict[str, Any]] = None,
) -> None:
    db.add(
        CDDeploymentEvent(
            subscription_id=subscription_id,
            deployment_history_id=history_id,
            application_id=application_id,
            phase=phase,
            status=status,
            message=message,
            details_json=details or {},
        )
    )


def execute_cd_sync_operation(
    db: Session,
    *,
    operation_id: str,
    subscription_id: str,
    application_id: str,
    actor: str,
    prune: bool = False,
    dry_run: bool = False,
    revision: Optional[str] = None,
    resources: Optional[List[Dict[str, Any]]] = None,
    sync_options: Optional[List[str]] = None,
    trigger_source: str = "ManualSync",
) -> Dict[str, Any]:
    op = (
        db.query(CDOperation)
        .filter(CDOperation.id == operation_id, CDOperation.subscription_id == subscription_id)
        .first()
    )
    app = (
        db.query(GitOpsApplicationRecord)
        .filter(
            GitOpsApplicationRecord.id == application_id,
            GitOpsApplicationRecord.subscription_id == subscription_id,
        )
        .first()
    )
    if not app:
        if op:
            op.status = "Failed"
            op.error_message = "Application record not found."
            op.finished_at = datetime.now(timezone.utc)
            db.commit()
        return {"status": "failed", "error": "Application not found"}

    # Check if another sync/rollback is already running for this app+environment
    running = (
        db.query(CDOperation)
        .filter(
            CDOperation.subscription_id == subscription_id,
            CDOperation.application_id == application_id,
            CDOperation.environment_id == app.environment_id,
            CDOperation.status == "Running",
            CDOperation.id != operation_id,
        )
        .first()
    )
    if running:
        if op:
            op.status = "Failed"
            op.error_message = f"Concurrent operation '{running.id}' is already running for this application and environment."
            op.finished_at = datetime.now(timezone.utc)
            db.commit()
        return {"status": "conflict", "error": op.error_message if op else "Concurrent sync locked"}

    started = datetime.now(timezone.utc)
    if op:
        op.status = "Running"
        op.started_at = started
        db.commit()

    env = db.query(GitOpsEnvironmentRecord).filter(GitOpsEnvironmentRecord.id == app.environment_id).first()
    cluster = db.query(GitOpsClusterRecord).filter(GitOpsClusterRecord.id == app.cluster_id).first()

    prev_rev = app.current_revision
    history = GitOpsDeploymentHistory(
        subscription_id=subscription_id,
        application_id=app.id,
        application_name=app.name,
        project_id=app.project_id,
        environment_id=app.environment_id,
        environment_name=env.name if env else app.environment_id,
        cluster_id=app.cluster_id,
        cluster_name=cluster.name if cluster else app.cluster_id,
        namespace=app.namespace,
        revision=revision or app.target_revision or "HEAD",
        previous_revision=prev_rev,
        trigger_source=trigger_source,
        actor=actor,
        status="Running",
        message=f"Synchronization initiated (prune={prune}, dryRun={dry_run})",
        operation_id=operation_id,
        started_at=started,
    )
    db.add(history)
    db.flush()
    _record_event(
        db,
        subscription_id=subscription_id,
        history_id=history.id,
        application_id=app.id,
        phase="SyncStarted",
        status="Running",
        message=f"Triggering Argo CD sync on '{app.name}'",
    )
    db.commit()

    try:
        argo_client, _ = get_tenant_argocd_client(db, subscription_id)
        res = argo_client.sync_application(
            app.name,
            prune=prune,
            dry_run=dry_run,
            revision=revision,
            resources=resources,
            sync_options=sync_options,
        )
        status_obj = res.get("status") or {}
        sync_obj = status_obj.get("sync") or {}
        health_obj = status_obj.get("health") or {}
        resolved_rev = sync_obj.get("revision") or revision or app.target_revision

        app.sync_status = sync_obj.get("status") or "Synced"
        app.health_status = health_obj.get("status") or app.health_status
        app.current_revision = resolved_rev
        app.last_synced_at = datetime.now(timezone.utc)

        finished = datetime.now(timezone.utc)
        history.revision = resolved_rev
        history.status = "Succeeded"
        history.duration_ms = int((finished - started).total_seconds() * 1000)
        history.finished_at = finished
        history.message = f"Argo CD sync completed cleanly at revision {resolved_rev}."

        _record_event(
            db,
            subscription_id=subscription_id,
            history_id=history.id,
            application_id=app.id,
            phase="SyncSucceeded",
            status="Succeeded",
            message=history.message,
            details={"healthStatus": app.health_status, "syncStatus": app.sync_status},
        )
        if op:
            op.status = "Succeeded"
            op.result_json = {"revision": resolved_rev, "healthStatus": app.health_status, "syncStatus": app.sync_status}
            op.finished_at = finished
        add_audit_log(
            db,
            subscription_id,
            "worker",
            actor,
            "ApplicationSync",
            f"Synced application '{app.name}'",
            app.name,
            project_id=app.project_id,
            metadata={"revision": resolved_rev, "historyId": history.id},
        )
        db.commit()

        dispatch_cd_event(
            db,
            subscription_id=subscription_id,
            event_type="sync.succeeded",
            target_resource=app.name,
            summary=f"Application '{app.name}' synced cleanly to {resolved_rev}.",
            payload={"applicationId": app.id, "revision": resolved_rev, "healthStatus": app.health_status},
            project_id=app.project_id,
        )
        return {"status": "succeeded", "application": res, "historyId": history.id}
    except Exception as exc:
        finished = datetime.now(timezone.utc)
        err_msg = str(getattr(exc, "detail", exc))
        history.status = "Failed"
        history.failure_summary = err_msg
        history.message = err_msg
        history.finished_at = finished
        history.duration_ms = int((finished - started).total_seconds() * 1000)
        _record_event(
            db,
            subscription_id=subscription_id,
            history_id=history.id,
            application_id=app.id,
            phase="SyncFailed",
            status="Failed",
            message=err_msg,
        )
        if op:
            op.status = "Failed"
            op.error_message = err_msg
            op.finished_at = finished
        db.commit()
        dispatch_cd_event(
            db,
            subscription_id=subscription_id,
            event_type="sync.failed",
            target_resource=app.name,
            summary=f"Application '{app.name}' sync failed: {err_msg}",
            payload={"applicationId": app.id, "error": err_msg},
            project_id=app.project_id,
        )
        raise


@celery_app.task(name="app.workers.cd_worker.cd_sync_application_task", bind=True, max_retries=2)
def cd_sync_application_task(
    self,
    operation_id: str,
    subscription_id: str,
    application_id: str,
    actor: str,
    prune: bool = False,
    dry_run: bool = False,
    revision: Optional[str] = None,
    resources: Optional[List[Dict[str, Any]]] = None,
    sync_options: Optional[List[str]] = None,
    trigger_source: str = "AsyncSync",
) -> Dict[str, Any]:
    db = SessionLocal()
    try:
        return execute_cd_sync_operation(
            db,
            operation_id=operation_id,
            subscription_id=subscription_id,
            application_id=application_id,
            actor=actor,
            prune=prune,
            dry_run=dry_run,
            revision=revision,
            resources=resources,
            sync_options=sync_options,
            trigger_source=trigger_source,
        )
    except Exception as exc:
        if self.request.retries < self.max_retries:
            raise self.retry(exc=exc, countdown=2 ** (self.request.retries + 1))
        return {"status": "failed", "error": str(exc)}
    finally:
        db.close()


def reconcile_subscription_applications(db: Session, subscription_id: str) -> Dict[str, Any]:
    argo_client, _ = get_tenant_argocd_client(db, subscription_id)
    live_apps = argo_client.list_applications()
    by_name = {
        ((it.get("metadata") or {}).get("name") or it.get("name")): it
        for it in live_apps
        if isinstance(it, dict)
    }

    local_apps = (
        db.query(GitOpsApplicationRecord)
        .filter(GitOpsApplicationRecord.subscription_id == subscription_id)
        .all()
    )
    updated = 0
    drift_detected: List[str] = []

    for app in local_apps:
        live = by_name.get(app.name)
        if not live:
            continue
        st = live.get("status") or {}
        new_health = (st.get("health") or {}).get("status") or app.health_status
        new_sync = (st.get("sync") or {}).get("status") or app.sync_status
        new_rev = (st.get("sync") or {}).get("revision") or app.current_revision
        was_synced = app.sync_status == "Synced"
        became_out_of_sync = new_sync == "OutOfSync" and app.sync_status != "OutOfSync"

        if new_health != app.health_status or new_sync != app.sync_status or new_rev != app.current_revision:
            app.health_status = new_health
            app.sync_status = new_sync
            app.current_revision = new_rev
            app.last_refreshed_at = datetime.now(timezone.utc)
            updated += 1

        if was_synced and became_out_of_sync:
            drift_detected.append(app.name)
            db.add(
                GitOpsDeploymentHistory(
                    subscription_id=subscription_id,
                    application_id=app.id,
                    application_name=app.name,
                    project_id=app.project_id,
                    environment_id=app.environment_id,
                    environment_name=app.environment_id,
                    cluster_id=app.cluster_id,
                    cluster_name=app.cluster_id,
                    namespace=app.namespace,
                    revision=new_rev or "HEAD",
                    trigger_source="DriftDetection",
                    actor="argocd-reconciler",
                    status="OutOfSync",
                    is_external_drift=True,
                    message="External drift detected: live cluster state diverged from desired Git revision.",
                    started_at=datetime.now(timezone.utc),
                    finished_at=datetime.now(timezone.utc),
                )
            )
            dispatch_cd_event(
                db,
                subscription_id=subscription_id,
                event_type="drift.detected",
                target_resource=app.name,
                summary=f"Drift detected on '{app.name}' ({app.namespace}): SyncStatus=OutOfSync.",
                payload={"applicationId": app.id, "healthStatus": new_health},
                project_id=app.project_id,
            )

    db.commit()
    return {"checked": len(local_apps), "updated": updated, "driftDetected": drift_detected}


@celery_app.task(name="app.workers.cd_worker.cd_reconcile_subscription_apps_task")
def cd_reconcile_subscription_apps_task(subscription_id: str) -> Dict[str, Any]:
    db = SessionLocal()
    try:
        return reconcile_subscription_applications(db, subscription_id)
    finally:
        db.close()


@celery_app.task(name="app.workers.cd_worker.cd_execute_promotion_task")
def cd_execute_promotion_task(promotion_id: str, subscription_id: str, actor: str) -> Dict[str, Any]:
    db = SessionLocal()
    try:
        promo = (
            db.query(CDReleasePromotion)
            .filter(
                CDReleasePromotion.id == promotion_id,
                CDReleasePromotion.subscription_id == subscription_id,
            )
            .first()
        )
        if not promo:
            return {"status": "missing"}
        if promo.target_application_id:
            op = CDOperation(
                subscription_id=subscription_id,
                application_id=promo.target_application_id,
                environment_id=promo.target_environment_id,
                operation_type="PromoteSync",
                requested_by=actor,
                status="Queued",
            )
            db.add(op)
            db.commit()
            db.refresh(op)
            res = execute_cd_sync_operation(
                db,
                operation_id=op.id,
                subscription_id=subscription_id,
                application_id=promo.target_application_id,
                actor=actor,
                trigger_source="Promotion",
            )
            promo.status = "Succeeded"
            promo.completed_at = datetime.now(timezone.utc)
            db.commit()
            return res
        promo.status = "Succeeded"
        promo.completed_at = datetime.now(timezone.utc)
        db.commit()
        return {"status": "succeeded"}
    finally:
        db.close()


@celery_app.task(name="app.workers.cd_worker.cd_dispatch_notification_task")
def cd_dispatch_notification_task(
    subscription_id: str,
    event_type: str,
    target_resource: str,
    summary: str,
    payload: Optional[Dict[str, Any]] = None,
    project_id: Optional[str] = None,
) -> int:
    db = SessionLocal()
    try:
        deliveries = dispatch_cd_event(
            db,
            subscription_id=subscription_id,
            event_type=event_type,
            target_resource=target_resource,
            summary=summary,
            payload=payload or {},
            project_id=project_id,
        )
        return len(deliveries)
    finally:
        db.close()
