import asyncio
import json

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import SessionLocal, get_db
from app.models.user import User
from app.schemas.subscription import ProvisioningTaskResponse
from app.security import get_current_user
from app.services.subscription_service import (
    get_provisioning_task_for_user,
    retry_provisioning_task,
)

router = APIRouter(prefix="/api/provisioning", tags=["Provisioning"])
settings = get_settings()


@router.get("/{task_id}", response_model=ProvisioningTaskResponse)
def get_provisioning_status(
    task_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return get_provisioning_task_for_user(db, task_id, current_user)


@router.post("/{task_id}/retry", response_model=ProvisioningTaskResponse)
def retry_provisioning(
    task_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return retry_provisioning_task(db, task_id, current_user)


@router.get("/{task_id}/events")
async def stream_provisioning_events(
    task_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # Verify authorization first
    initial_snapshot = get_provisioning_task_for_user(db, task_id, current_user)

    def _sig(snap: ProvisioningTaskResponse):
        return (
            snap.status,
            snap.current_step,
            len(snap.sanitized_logs or ""),
            tuple((s.key, s.status, s.message) for s in (snap.steps or [])),
        )

    async def event_generator():
        yield f"data: {json.dumps({'type': 'snapshot', 'task': initial_snapshot.model_dump(mode='json')})}\n\n"
        if initial_snapshot.status in ("COMPLETED", "FAILED"):
            return

        last_sig = _sig(initial_snapshot)
        for _ in range(1800):  # up to ~30 min
            if await request.is_disconnected():
                break
            await asyncio.sleep(1.5)
            poll_db = SessionLocal()
            try:
                poll_db.expire_all()
                snap = get_provisioning_task_for_user(poll_db, task_id, current_user)
                sig = _sig(snap)
                if sig != last_sig:
                    last_sig = sig
                    yield f"data: {json.dumps({'type': 'snapshot', 'task': snap.model_dump(mode='json')})}\n\n"
                else:
                    yield ": keep-alive\n\n"
                if snap.status in ("COMPLETED", "FAILED"):
                    break
            finally:
                poll_db.close()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )

