import hashlib
import hmac
import json
import os
import smtplib
from datetime import datetime, timezone
from email.message import EmailMessage
from typing import Any, Dict, List, Optional

import httpx
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.gitops import CDNotificationConfig, CDNotificationDelivery
from app.security import validate_external_url
from app.services.credential_service import retrieve_secret

settings = get_settings()


def _format_slack_payload(event_type: str, summary: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "text": f"[{event_type}] {summary}",
        "blocks": [
            {"type": "header", "text": {"type": "plain_text", "text": f"GitOps CD: {event_type}"}},
            {"type": "section", "text": {"type": "mrkdwn", "text": summary}},
            {
                "type": "context",
                "elements": [{"type": "mrkdwn", "text": f"Details: `{json.dumps(payload)[:500]}`"}],
            },
        ],
    }


def _format_teams_payload(event_type: str, summary: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "@type": "MessageCard",
        "@context": "http://schema.org/extensions",
        "summary": f"{event_type}: {summary}",
        "themeColor": "00ADE4",
        "title": f"GitOps CD Event: {event_type}",
        "text": summary,
        "sections": [
            {
                "facts": [{"name": str(k), "value": str(v)} for k, v in list(payload.items())[:8]]
            }
        ],
    }


def _send_via_smtp(recipients: str, subject: str, body_text: str) -> Optional[str]:
    smtp_host = (os.getenv("SMTP_HOST") or "").strip()
    if not smtp_host:
        return "Email SMTP transport is not configured (SMTP_HOST unset)."
    smtp_port = int(os.getenv("SMTP_PORT") or "587")
    smtp_user = (os.getenv("SMTP_USER") or "").strip()
    smtp_pass = (os.getenv("SMTP_PASSWORD") or "").strip()
    sender = (os.getenv("SMTP_FROM") or smtp_user or "cd-notifications@devforge.local").strip()

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = sender
    msg["To"] = recipients
    msg.set_content(body_text)

    with smtplib.SMTP(smtp_host, smtp_port, timeout=10) as server:
        if os.getenv("SMTP_STARTTLS", "true").lower() == "true":
            server.starttls()
        if smtp_user and smtp_pass:
            server.login(smtp_user, smtp_pass)
        server.send_message(msg)
    return None


def deliver_single_notification(
    db: Session,
    config: CDNotificationConfig,
    *,
    event_type: str,
    target_resource: str,
    summary: str,
    payload: Dict[str, Any],
    existing_delivery: Optional[CDNotificationDelivery] = None,
) -> CDNotificationDelivery:
    delivery = existing_delivery or CDNotificationDelivery(
        subscription_id=config.subscription_id,
        config_id=config.id,
        event_type=event_type,
        target_resource=target_resource,
        status="Pending",
        attempts=1 if not existing_delivery else (existing_delivery.attempts + 1),
        payload_summary_json={"summary": summary, **payload},
    )
    if existing_delivery:
        delivery.attempts = (existing_delivery.attempts or 0) + 1
        delivery.last_attempt_at = datetime.now(timezone.utc)
    else:
        db.add(delivery)

    ctype = (config.channel_type or "").lower()
    if ctype == "email":
        err = _send_via_smtp(
            config.endpoint_or_recipients,
            f"[GitOps CD] {event_type}: {target_resource}",
            f"{summary}\n\n{json.dumps(payload, indent=2)}",
        )
        if err:
            delivery.status = "Unconfigured"
            delivery.error_message = err
        else:
            delivery.status = "Delivered"
            delivery.error_message = None
        db.commit()
        db.refresh(delivery)
        return delivery

    # HTTP-based channels (Webhook / Slack / Teams)
    endpoint = (config.endpoint_or_recipients or "").strip()
    validate_external_url(endpoint, allow_http=True, allow_private=False)

    if ctype == "slack":
        body = _format_slack_payload(event_type, summary, payload)
    elif ctype == "teams":
        body = _format_teams_payload(event_type, summary, payload)
    else:
        body = {
            "event": event_type,
            "target": target_resource,
            "summary": summary,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "data": payload,
        }

    raw_bytes = json.dumps(body).encode("utf-8")
    headers: Dict[str, str] = {"Content-Type": "application/json", "User-Agent": "DevForge-CD-Notifier/1.0"}
    if config.credential_reference:
        try:
            sec = retrieve_secret(db, config.subscription_id, config.credential_reference)
            signing_secret = str(sec.get("secret") or sec.get("signing_secret") or "")
            if signing_secret:
                sig = hmac.new(signing_secret.encode("utf-8"), raw_bytes, hashlib.sha256).hexdigest()
                headers["X-DevForge-Signature"] = f"sha256={sig}"
            bearer = str(sec.get("token") or "")
            if bearer:
                headers["Authorization"] = f"Bearer {bearer}"
        except Exception:
            pass

    try:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.post(endpoint, content=raw_bytes, headers=headers)
        delivery.http_status = resp.status_code
        if resp.status_code >= 400:
            delivery.status = "Failed"
            delivery.error_message = f"HTTP {resp.status_code}: {resp.text[:250]}"
        else:
            delivery.status = "Delivered"
            delivery.error_message = None
    except Exception as exc:
        delivery.status = "Failed"
        delivery.error_message = str(exc)

    db.commit()
    db.refresh(delivery)
    return delivery


def dispatch_cd_event(
    db: Session,
    *,
    subscription_id: str,
    event_type: str,
    target_resource: str,
    summary: str,
    payload: Optional[Dict[str, Any]] = None,
    project_id: Optional[str] = None,
) -> List[CDNotificationDelivery]:
    configs = (
        db.query(CDNotificationConfig)
        .filter(
            CDNotificationConfig.subscription_id == subscription_id,
            CDNotificationConfig.enabled.is_(True),
        )
        .all()
    )
    deliveries: List[CDNotificationDelivery] = []
    for cfg in configs:
        if project_id and cfg.project_id not in ("*", "default", project_id):
            continue
        events = cfg.events_json or []
        if events and event_type not in events and "*" not in events:
            continue
        try:
            d = deliver_single_notification(
                db,
                cfg,
                event_type=event_type,
                target_resource=target_resource,
                summary=summary,
                payload=payload or {},
            )
            deliveries.append(d)
        except Exception:
            continue
    return deliveries


def retry_notification_delivery(
    db: Session, subscription_id: str, delivery_id: str
) -> CDNotificationDelivery:
    delivery = (
        db.query(CDNotificationDelivery)
        .filter(
            CDNotificationDelivery.id == delivery_id,
            CDNotificationDelivery.subscription_id == subscription_id,
        )
        .first()
    )
    if not delivery:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification delivery record not found.")
    cfg = (
        db.query(CDNotificationConfig)
        .filter(
            CDNotificationConfig.id == delivery.config_id,
            CDNotificationConfig.subscription_id == subscription_id,
        )
        .first()
    )
    if not cfg:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification channel configuration not found.")

    payload = dict(delivery.payload_summary_json or {})
    summary = str(payload.pop("summary", delivery.event_type))
    return deliver_single_notification(
        db,
        cfg,
        event_type=delivery.event_type,
        target_resource=delivery.target_resource,
        summary=summary,
        payload=payload,
        existing_delivery=delivery,
    )
