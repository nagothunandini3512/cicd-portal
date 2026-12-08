from typing import Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.subscription import Subscription
from app.models.user import User
from app.security import get_current_user, require_active_subscription
from app.services.approval_service import (
    decide_build_approval,
    list_pending_workspace_approvals,
    sync_and_list_build_approvals,
)

router = APIRouter(tags=["Pipeline Approvals"])


class ApprovalDecisionBody(BaseModel):
    stage_name: Optional[str] = None
    comment: str = ""


@router.get("/api/workspace/users")
def list_workspace_users(
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    from app.services.notification_connector_service import _resolve_jenkins_username

    users = (
        db.query(User)
        .filter(User.is_active == True)  # noqa: E712
        .order_by(User.username.asc())
        .all()
    )
    scoped = [
        u
        for u in users
        if u.id == user.id
        or (user.organization and u.organization == user.organization)
        or u.role == "admin"
    ]
    return {
        "users": [
            {
                "id": u.id,
                "username": u.username,
                "full_name": u.full_name,
                "email": u.email,
                "role": u.role,
                "jenkins_username": _resolve_jenkins_username(u.username),
            }
            for u in scoped
        ]
    }


@router.get("/api/approvals/pending")
def list_pending_approvals(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    return {"approvals": list_pending_workspace_approvals(db, sub)}


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/approvals")
def get_build_approvals(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    items = sync_and_list_build_approvals(db, sub, pipeline_id, build_number, branch=branch)
    return {"pipeline_id": pipeline_id, "build_number": build_number, "approvals": items}


@router.post("/api/pipelines/{pipeline_id}/builds/{build_number}/approvals/approve")
def approve_build_gate(
    pipeline_id: str,
    build_number: int,
    body: ApprovalDecisionBody,
    branch: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = decide_build_approval(
        db=db,
        sub=sub,
        user=user,
        pipeline_id=pipeline_id,
        build_number=build_number,
        approved=True,
        branch=branch,
        stage_name=body.stage_name,
        comment=body.comment,
    )
    return {"approval": rec}


@router.post("/api/pipelines/{pipeline_id}/builds/{build_number}/approvals/reject")
def reject_build_gate(
    pipeline_id: str,
    build_number: int,
    body: ApprovalDecisionBody,
    branch: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = decide_build_approval(
        db=db,
        sub=sub,
        user=user,
        pipeline_id=pipeline_id,
        build_number=build_number,
        approved=False,
        branch=branch,
        stage_name=body.stage_name,
        comment=body.comment,
    )
    return {"approval": rec}
