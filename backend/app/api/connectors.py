from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, Depends, Query, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.subscription import Subscription
from app.models.user import User
from app.security import get_current_user, require_active_subscription
from app.services.notification_connector_service import (
    delete_notification_connector,
    list_notification_connectors,
    sync_connector_to_jenkins,
    test_notification_connector,
    upsert_notification_connector,
)

router = APIRouter(prefix="/api/connectors/notifications", tags=["Notification Connectors"])


class NotificationConnectorUpsertBody(BaseModel):
    name: str = Field(min_length=1, max_length=150)
    identifier: Optional[str] = None
    connector_type: str
    description: str = ""
    smtp_host: Optional[str] = None
    smtp_port: Optional[int] = 587
    auth_type: str = "UsernamePassword"
    smtp_username: Optional[str] = None
    smtp_password: Optional[str] = None
    from_email: Optional[str] = None
    from_name: Optional[str] = None
    security_mode: str = "STARTTLS"
    test_recipient: Optional[str] = None
    is_active_smtp: Optional[bool] = None
    confirm_overwrite_active_smtp: bool = False
    team_name: Optional[str] = None
    channel_name: Optional[str] = None
    webhook_url: Optional[str] = None
    custom_header_name: Optional[str] = None
    auth_secret: Optional[str] = None
    sync_to_jenkins: bool = True


class NotificationConnectorTestBody(BaseModel):
    connector_type: Optional[str] = None
    name: Optional[str] = None
    smtp_host: Optional[str] = None
    smtp_port: Optional[int] = 587
    auth_type: Optional[str] = None
    smtp_username: Optional[str] = None
    smtp_password: Optional[str] = None
    from_email: Optional[str] = None
    from_name: Optional[str] = None
    security_mode: Optional[str] = None
    test_recipient: Optional[str] = None
    webhook_url: Optional[str] = None
    channel_name: Optional[str] = None
    custom_header_name: Optional[str] = None
    auth_secret: Optional[str] = None
    recipient_email: Optional[str] = None
    send_test_message: bool = False


@router.get("")
def list_connectors(
    connector_type: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    return list_notification_connectors(db, sub.id, connector_type=connector_type)


@router.post("", status_code=status.HTTP_201_CREATED)
def create_connector(
    body: NotificationConnectorUpsertBody,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return upsert_notification_connector(db, sub, user, body.model_dump())


@router.put("/{connector_id}")
def update_connector(
    connector_id: str,
    body: NotificationConnectorUpsertBody,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return upsert_notification_connector(db, sub, user, body.model_dump(), connector_id=connector_id)


@router.delete("/{connector_id}")
def delete_connector(
    connector_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return delete_notification_connector(db, sub, user, connector_id)


@router.post("/test")
def test_unsaved_connector(
    body: NotificationConnectorTestBody,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    return test_notification_connector(
        db,
        sub,
        body.model_dump(),
        send_test_message=body.send_test_message,
        recipient_override=body.recipient_email,
    )


@router.post("/{connector_id}/test")
def test_saved_connector(
    connector_id: str,
    body: Optional[NotificationConnectorTestBody] = Body(default=None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    payload: Dict[str, Any] = body.model_dump() if body else {}
    return test_notification_connector(
        db,
        sub,
        payload,
        connector_id=connector_id,
        send_test_message=bool(payload.get("send_test_message")),
        recipient_override=payload.get("recipient_email"),
    )


@router.post("/{connector_id}/sync-jenkins")
def sync_connector(
    connector_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return sync_connector_to_jenkins(db, sub, user, connector_id)
