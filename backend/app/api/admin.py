from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.gitops import AuditLog
from app.models.pipeline import Pipeline, PipelineCreationTask
from app.models.subscription import ProvisioningTask, Subscription, ToolInstance
from app.models.user import User
from app.security import require_platform_admin
from app.services.bootstrap_service import validate_argocd_connectivity, validate_jenkins_connectivity
from app.services.credential_service import retrieve_secret
from app.services.subscription_service import retry_provisioning_task

router = APIRouter(prefix="/api/admin", tags=["Platform Admin"])


@router.get("/subscriptions")
def admin_list_subscriptions(
    admin: User = Depends(require_platform_admin),
    db: Session = Depends(get_db),
):
    subs = db.query(Subscription).order_by(Subscription.created_at.desc()).all()
    results = []
    for sub in subs:
        owner = db.query(User).filter(User.id == sub.user_id).first()
        latest_task = (
            db.query(ProvisioningTask)
            .filter(ProvisioningTask.subscription_id == sub.id)
            .order_by(ProvisioningTask.created_at.desc())
            .first()
        )
        tools = db.query(ToolInstance).filter(ToolInstance.subscription_id == sub.id).all()
        results.append(
            {
                "id": sub.id,
                "user_id": sub.user_id,
                "username": owner.username if owner else None,
                "email": owner.email if owner else None,
                "organization": owner.organization if owner else None,
                "plan": sub.plan,
                "status": sub.status,
                "namespace": sub.namespace,
                "infrastructure_id": sub.infrastructure_id,
                "created_at": sub.created_at.isoformat(),
                "activated_at": sub.activated_at.isoformat() if sub.activated_at else None,
                "latest_task_id": latest_task.id if latest_task else None,
                "latest_task_status": latest_task.status if latest_task else None,
                "sanitized_error": latest_task.sanitized_error if latest_task else None,
                "tools": [
                    {
                        "id": t.id,
                        "tool_type": t.tool_type,
                        "instance_name": t.instance_name,
                        "status": t.status,
                        "version": t.version,
                        "namespace": t.namespace,
                    }
                    for t in tools
                ],
            }
        )
    return results


@router.get("/provisioning/{task_id}/logs")
def admin_get_provisioning_logs(
    task_id: str,
    admin: User = Depends(require_platform_admin),
    db: Session = Depends(get_db),
):
    task = db.query(ProvisioningTask).filter(ProvisioningTask.id == task_id).first()
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Provisioning task not found.")
    return {
        "task_id": task.id,
        "subscription_id": task.subscription_id,
        "status": task.status,
        "current_step": task.current_step,
        "steps": task.steps_json,
        "sanitized_logs": task.sanitized_logs,
        "sanitized_error": task.sanitized_error,
    }


@router.post("/provisioning/{task_id}/retry")
def admin_retry_provisioning(
    task_id: str,
    admin: User = Depends(require_platform_admin),
    db: Session = Depends(get_db),
):
    return retry_provisioning_task(db, task_id, admin)


@router.get("/tools/health")
def admin_tools_health(
    admin: User = Depends(require_platform_admin),
    db: Session = Depends(get_db),
):
    instances = db.query(ToolInstance).order_by(ToolInstance.created_at.desc()).all()
    report = []
    for inst in instances:
        reachable = False
        err = None
        try:
            sec = retrieve_secret(db, inst.subscription_id, inst.credential_reference)
            if inst.tool_type == "jenkins":
                validate_jenkins_connectivity(inst.service_url, sec.get("username") or "cicd-automation", sec.get("api_token") or "")
                reachable = True
            elif inst.tool_type == "argocd":
                validate_argocd_connectivity(inst.service_url, sec.get("api_token") or "")
                reachable = True
            else:
                reachable = inst.status == "ACTIVE"
        except Exception as exc:
            err = str(exc)
        report.append(
            {
                "id": inst.id,
                "subscription_id": inst.subscription_id,
                "tool_type": inst.tool_type,
                "instance_name": inst.instance_name,
                "namespace": inst.namespace,
                "status": "ACTIVE" if reachable else inst.status,
                "reachable": reachable,
                "error": err,
                "version": inst.version,
            }
        )
    return report


@router.get("/pipeline-failures")
def admin_failed_pipeline_tasks(
    admin: User = Depends(require_platform_admin),
    db: Session = Depends(get_db),
):
    tasks = (
        db.query(PipelineCreationTask)
        .filter(PipelineCreationTask.status.in_(["FAILED", "CONFLICT"]))
        .order_by(PipelineCreationTask.updated_at.desc())
        .limit(100)
        .all()
    )
    out = []
    for t in tasks:
        p = db.query(Pipeline).filter(Pipeline.id == t.pipeline_id).first()
        out.append(
            {
                "task_id": t.id,
                "subscription_id": t.subscription_id,
                "pipeline_id": t.pipeline_id,
                "pipeline_name": p.pipeline_name if p else None,
                "status": t.status,
                "current_step": t.current_step,
                "error": t.error,
                "updated_at": t.updated_at.isoformat(),
            }
        )
    return out


@router.get("/audit-logs")
def admin_audit_logs(
    admin: User = Depends(require_platform_admin),
    db: Session = Depends(get_db),
):
    rows = db.query(AuditLog).order_by(AuditLog.timestamp.desc()).limit(250).all()
    return [
        {
            "id": r.id,
            "subscription_id": r.subscription_id,
            "actor": r.actor,
            "category": r.category,
            "action": r.action,
            "target": r.target,
            "outcome": r.outcome,
            "details": r.details,
            "timestamp": r.timestamp.isoformat(),
        }
        for r in rows
    ]
