import json
from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.services.webhook_service import handle_incoming_github_webhook

router = APIRouter(prefix="/api/webhooks", tags=["Webhooks"])


@router.post("/github/{webhook_id}", status_code=status.HTTP_202_ACCEPTED)
async def receive_github_webhook(
    webhook_id: str,
    request: Request,
    x_github_event: str = Header(default="push"),
    x_github_delivery: str = Header(default=""),
    x_hub_signature_256: str = Header(default=""),
    db: Session = Depends(get_db),
):
    raw_body = await request.body()
    try:
        payload = json.loads(raw_body.decode("utf-8") or "{}")
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid JSON webhook body.")

    return handle_incoming_github_webhook(
        db=db,
        webhook_id=webhook_id,
        raw_body=raw_body,
        payload=payload,
        event_type=x_github_event,
        delivery_id=x_github_delivery,
        signature_header=x_hub_signature_256,
    )
