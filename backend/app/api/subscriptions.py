from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.subscription import Subscription, ToolInstance
from app.models.user import User
from app.rate_limit import limiter
from app.schemas.subscription import (
    SubscribeRequest,
    SubscribeResponse,
    SubscriptionStatusResponse,
    ToolAvailabilityResponse,
)
from app.security import get_current_user
from app.services.subscription_service import (
    build_tool_availability,
    create_subscription_and_enqueue,
    get_current_subscription_status,
)

router = APIRouter(prefix="/api/subscriptions", tags=["Subscriptions"])


@router.post("", response_model=SubscribeResponse, status_code=status.HTTP_202_ACCEPTED)
@limiter.limit("5/minute")
def subscribe(
    request: Request,
    req: SubscribeRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return create_subscription_and_enqueue(db, current_user, req)


@router.get("/current", response_model=SubscriptionStatusResponse)
def get_current_subscription(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    res = get_current_subscription_status(db, current_user)
    if not res:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No subscription found.")
    return res


@router.get("/current/status", response_model=SubscriptionStatusResponse)
def get_current_status(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    res = get_current_subscription_status(db, current_user)
    if not res:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No subscription found.")
    return res


@router.get("/current/tools", response_model=list[ToolAvailabilityResponse])
def get_current_tools(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    sub = (
        db.query(Subscription)
        .filter(Subscription.user_id == current_user.id)
        .order_by(Subscription.created_at.desc())
        .first()
    )
    if not sub:
        return []
    tools = (
        db.query(ToolInstance)
        .filter(ToolInstance.subscription_id == sub.id)
        .order_by(ToolInstance.tool_type.asc())
        .all()
    )
    return [build_tool_availability(t, sub.namespace) for t in tools]

