import asyncio
import json
import re
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import SessionLocal, get_db
from app.models.gitops import AuditLog
from app.models.pipeline import (
    GitHubConnection,
    Pipeline,
    PipelineCreationTask,
    PipelineExecutionRecord,
    WebhookMapping,
)
from app.models.subscription import Subscription
from app.models.user import User
from app.schemas.pipeline import (
    PipelineCreateAcceptedResponse,
    PipelineCreationTaskResponse,
    PipelineResponse,
    PipelineUpsertRequest,
    RunPipelineRequest,
)
from app.security import get_current_user, require_active_subscription
from app.services.credential_service import retrieve_secret, store_secret
from app.services.github_service import delete_repository_webhook, parse_github_owner_repo
from app.services.instance_resolver import resolve_jenkins_instance
from app.services.jenkins_service import JenkinsClient
from app.services.pipeline_orchestrator import (
    create_or_update_pipeline_and_enqueue,
    retry_pipeline_task,
    to_pipeline_response,
    to_task_response,
)
from app.services.python_runtime_service import verify_python_image_available

router = APIRouter(tags=["Pipelines"])


class RetryPipelineTaskBody(BaseModel):
    confirmed_overwrite_branches: List[str] = []


@router.get("/api/pipelines", response_model=list[PipelineResponse])
def list_pipelines(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(Pipeline)
        .filter(Pipeline.subscription_id == sub.id)
        .order_by(Pipeline.updated_at.desc())
        .all()
    )
    out = []
    for p in rows:
        latest_task = (
            db.query(PipelineCreationTask)
            .filter(PipelineCreationTask.pipeline_id == p.id)
            .order_by(PipelineCreationTask.created_at.desc())
            .first()
        )
        out.append(to_pipeline_response(p, latest_task_id=latest_task.id if latest_task else None))
    return out


@router.post("/api/pipelines", response_model=PipelineCreateAcceptedResponse, status_code=status.HTTP_202_ACCEPTED)
def create_pipeline(
    req: PipelineUpsertRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return create_or_update_pipeline_and_enqueue(db, sub, user, req)


@router.get("/api/pipelines/{pipeline_id}", response_model=PipelineResponse)
def get_pipeline(
    pipeline_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    latest_task = (
        db.query(PipelineCreationTask)
        .filter(PipelineCreationTask.pipeline_id == p.id)
        .order_by(PipelineCreationTask.created_at.desc())
        .first()
    )
    return to_pipeline_response(p, latest_task_id=latest_task.id if latest_task else None)


@router.put("/api/pipelines/{pipeline_id}", response_model=PipelineCreateAcceptedResponse, status_code=status.HTTP_202_ACCEPTED)
def update_pipeline(
    pipeline_id: str,
    req: PipelineUpsertRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    return create_or_update_pipeline_and_enqueue(db, sub, user, req, existing_pipeline=p)


@router.delete("/api/pipelines/{pipeline_id}", status_code=status.HTTP_200_OK)
def delete_pipeline(
    pipeline_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    # Attempt cleanup in tenant Jenkins & GitHub webhook best-effort
    try:
        j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=p.jenkins_instance_id)
        JenkinsClient(j_cfg).delete_job(p.jenkins_job_path)
    except Exception:
        pass

    whs = db.query(WebhookMapping).filter(WebhookMapping.pipeline_id == p.id).all()
    if p.github_connection_id and whs:
        gh_conn = (
            db.query(GitHubConnection)
            .filter(GitHubConnection.id == p.github_connection_id, GitHubConnection.subscription_id == sub.id)
            .first()
        )
        if gh_conn:
            try:
                token = retrieve_secret(db, sub.id, gh_conn.credential_reference).get("access_token", "")
                owner, repo = parse_github_owner_repo(p.repository_url)
                for wh in whs:
                    if wh.github_webhook_id:
                        delete_repository_webhook(token, owner, repo, wh.github_webhook_id)
            except Exception:
                pass

    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="Pipeline",
            action=f"Deleted pipeline '{p.pipeline_name}'",
            target=p.identifier,
            outcome="Allowed",
        )
    )
    db.delete(p)
    db.commit()
    return {"status": "deleted", "id": pipeline_id}


@router.post("/api/pipelines/{pipeline_id}/run")
def run_pipeline(
    pipeline_id: str,
    req: RunPipelineRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=p.jenkins_instance_id)
    client = JenkinsClient(j_cfg)
    queue_id = client.trigger_build(
        job_name=p.jenkins_job_path,
        branch=req.branch,
        is_multibranch=(p.pipeline_type == "Multibranch"),
        parameters=req.parameters or None,
    )
    rec = PipelineExecutionRecord(
        subscription_id=sub.id,
        pipeline_id=p.id,
        jenkins_instance_id=j_cfg.instance_id,
        queue_id=queue_id,
        branch=req.branch,
        trigger_type="Manual",
        triggered_by=user.username,
        status="Running",
    )
    db.add(rec)
    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="PipelineExecution",
            action=f"Triggered Jenkins build for '{p.pipeline_name}'",
            target=f"{p.identifier}@{req.branch}",
            outcome="Allowed",
        )
    )
    db.commit()
    db.refresh(rec)
    return {
        "execution_id": rec.id,
        "pipeline_id": p.id,
        "branch": req.branch,
        "queue_id": queue_id,
        "status": "Queued",
    }


@router.get("/api/pipelines/{pipeline_id}/builds")
def list_pipeline_builds(
    pipeline_id: str,
    branch: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=p.jenkins_instance_id)
    client = JenkinsClient(j_cfg)
    is_mb = p.pipeline_type == "Multibranch"
    target_branch = branch or ((p.branch_configuration or {}).get("selectedBranches") or ["main"])[0]
    builds = client.get_builds(p.jenkins_job_path, branch=target_branch, is_multibranch=is_mb)
    return {"pipeline_id": p.id, "branch": target_branch, "builds": builds}


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}")
def get_pipeline_build_details(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=p.jenkins_instance_id)
    client = JenkinsClient(j_cfg)
    is_mb = p.pipeline_type == "Multibranch"
    target_branch = branch or ((p.branch_configuration or {}).get("selectedBranches") or ["main"])[0]
    return client.get_build_details(p.jenkins_job_path, build_number, branch=target_branch, is_multibranch=is_mb)


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/logs")
def get_pipeline_build_logs(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    start: int = Query(0, ge=0),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=p.jenkins_instance_id)
    client = JenkinsClient(j_cfg)
    is_mb = p.pipeline_type == "Multibranch"
    target_branch = branch or ((p.branch_configuration or {}).get("selectedBranches") or ["main"])[0]
    return client.get_build_console(p.jenkins_job_path, build_number, branch=target_branch, is_multibranch=is_mb, start=start)


@router.post("/api/pipelines/{pipeline_id}/builds/{build_number}/abort")
def abort_pipeline_build(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=p.jenkins_instance_id)
    client = JenkinsClient(j_cfg)
    is_mb = p.pipeline_type == "Multibranch"
    target_branch = branch or ((p.branch_configuration or {}).get("selectedBranches") or ["main"])[0]
    client.stop_build(p.jenkins_job_path, build_number, branch=target_branch, is_multibranch=is_mb)
    return {"status": "aborted", "build_number": build_number}


@router.get("/api/executions")
def list_executions(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(PipelineExecutionRecord)
        .filter(PipelineExecutionRecord.subscription_id == sub.id)
        .order_by(PipelineExecutionRecord.started_at.desc())
        .limit(100)
        .all()
    )
    return [
        {
            "id": r.id,
            "pipeline_id": r.pipeline_id,
            "build_number": r.build_number,
            "queue_id": r.queue_id,
            "branch": r.branch,
            "trigger_type": r.trigger_type,
            "triggered_by": r.triggered_by,
            "status": r.status,
            "duration_ms": r.duration_ms,
            "started_at": r.started_at,
            "ended_at": r.ended_at,
        }
        for r in rows
    ]


@router.get("/api/pipeline-tasks/{task_id}", response_model=PipelineCreationTaskResponse)
def get_pipeline_task(
    task_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    task = (
        db.query(PipelineCreationTask)
        .filter(PipelineCreationTask.id == task_id, PipelineCreationTask.subscription_id == sub.id)
        .first()
    )
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline creation task not found.")
    return to_task_response(task)


@router.post("/api/pipeline-tasks/{task_id}/retry", response_model=PipelineCreationTaskResponse)
def retry_pipeline_task_endpoint(
    task_id: str,
    body: Optional[RetryPipelineTaskBody] = Body(default=None),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return retry_pipeline_task(
        db=db,
        sub=sub,
        user=user,
        task_id=task_id,
        confirmed_overwrite_branches=(body.confirmed_overwrite_branches if body else None),
    )


@router.get("/api/pipeline-tasks/{task_id}/events")
async def stream_pipeline_task_events(
    task_id: str,
    request: Request,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    task = (
        db.query(PipelineCreationTask)
        .filter(PipelineCreationTask.id == task_id, PipelineCreationTask.subscription_id == sub.id)
        .first()
    )
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline creation task not found.")

    initial_snap = to_task_response(task)

    async def event_generator():
        yield f"data: {json.dumps({'type': 'snapshot', 'task': initial_snap.model_dump(mode='json')})}\n\n"
        if initial_snap.status in ("COMPLETED", "FAILED", "CONFLICT", "PENDING_PR"):
            return

        last_sig = (initial_snap.status, initial_snap.current_step)
        for _ in range(600):
            if await request.is_disconnected():
                break
            await asyncio.sleep(1.0)
            poll_db = SessionLocal()
            try:
                t = (
                    poll_db.query(PipelineCreationTask)
                    .filter(PipelineCreationTask.id == task_id, PipelineCreationTask.subscription_id == sub.id)
                    .first()
                )
                if not t:
                    break
                snap = to_task_response(t)
                sig = (snap.status, snap.current_step)
                if sig != last_sig:
                    last_sig = sig
                    yield f"data: {json.dumps({'type': 'snapshot', 'task': snap.model_dump(mode='json')})}\n\n"
                else:
                    yield ": keep-alive\n\n"
                if snap.status in ("COMPLETED", "FAILED", "CONFLICT", "PENDING_PR"):
                    break
            finally:
                poll_db.close()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/api/runtimes/python/validate")
def validate_python_runtime(
    version: str = Query(..., min_length=1, max_length=32),
    sub: Subscription = Depends(require_active_subscription),
):
    return verify_python_image_available(version)


class AwsCredentialSyncRequest(BaseModel):
    credentials_id: str
    access_key_id: str
    secret_access_key: str
    region: str = "us-east-1"
    description: str = ""
    sync_to_jenkins: bool = True


def _mask_access_key(val: str) -> str:
    cleaned = (val or "").strip()
    if len(cleaned) <= 4:
        return "••••••••"
    return f"{'•' * 12}{cleaned[-4:]}"


@router.post("/api/credentials/aws", status_code=status.HTTP_201_CREATED)
def sync_aws_credentials_to_jenkins(
    req: AwsCredentialSyncRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    cred_id = (req.credentials_id or "").strip()
    access_key = (req.access_key_id or "").strip()
    secret_key = (req.secret_access_key or "").strip()
    region = (req.region or "us-east-1").strip() or "us-east-1"

    if not re.match(r"^[A-Za-z0-9_.-]{2,64}$", cred_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Jenkins AWS Credentials ID must be 2-64 characters using letters, numbers, dots, underscores, or hyphens.",
        )
    if not access_key or not secret_key:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Both AWS Access Key ID and AWS Secret Access Key are required.",
        )

    masked_ak = _mask_access_key(access_key)
    secret_ref = store_secret(
        db,
        sub.id,
        "aws_iam_credentials",
        {
            "credentials_id": cred_id,
            "access_key_id": access_key,
            "secret_access_key": secret_key,
            "region": region,
        },
        metadata={"credentials_id": cred_id, "region": region, "masked_access_key": masked_ak},
    )

    jenkins_synced = False
    plugin_installed = False
    jenkins_action = None
    message = "Encrypted AWS credentials saved to vault."

    if req.sync_to_jenkins:
        j_cfg = resolve_jenkins_instance(db, sub.id)
        sync_res = JenkinsClient(j_cfg).ensure_aws_credentials(
            credential_id=cred_id,
            access_key=access_key,
            secret_key=secret_key,
            description=(req.description or "").strip() or f"AWS IAM credentials ({region})",
        )
        jenkins_synced = True
        plugin_installed = True
        jenkins_action = sync_res.get("action")
        message = f"AWS credentials '{cred_id}' {jenkins_action} in Jenkins (aws-credentials plugin active)."

    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="Credentials",
            action=f"Configured AWS Jenkins credential '{cred_id}'",
            target=cred_id,
            outcome="Allowed",
            details=f"region={region}, accessKey={masked_ak}, jenkinsSynced={jenkins_synced}",
        )
    )
    db.commit()

    return {
        "status": "synced" if jenkins_synced else "stored",
        "credentials_id": cred_id,
        "credential_reference": secret_ref,
        "region": region,
        "masked_access_key": masked_ak,
        "plugin_installed": plugin_installed,
        "jenkins_synced": jenkins_synced,
        "jenkins_action": jenkins_action,
        "message": message,
    }
