import hashlib
import hmac
from datetime import datetime, timezone
from typing import Dict

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.pipeline import Pipeline, WebhookDelivery, WebhookMapping
from app.models.subscription import Subscription
from app.services.credential_service import retrieve_secret
from app.services.instance_resolver import resolve_jenkins_instance
from app.services.jenkins_service import JenkinsClient


def verify_github_hmac_signature(raw_body: bytes, secret: str, signature_header: str) -> bool:
    if not signature_header or not signature_header.startswith("sha256="):
        return False
    expected_mac = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    expected_header = f"sha256={expected_mac}"
    return hmac.compare_digest(expected_header, signature_header.strip())


def handle_incoming_github_webhook(
    db: Session,
    webhook_id: str,
    raw_body: bytes,
    payload: dict,
    event_type: str,
    delivery_id: str,
    signature_header: str,
) -> Dict[str, str]:
    mapping = db.query(WebhookMapping).filter(WebhookMapping.id == webhook_id).first()
    if not mapping or mapping.status != "ACTIVE":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Webhook mapping not found or inactive.")

    sub = db.query(Subscription).filter(Subscription.id == mapping.subscription_id).first()
    if not sub or sub.status != "ACTIVE":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Subscription is not active.")

    secret_data = retrieve_secret(db, mapping.subscription_id, mapping.webhook_secret_reference)
    wh_secret = secret_data.get("secret", "")
    if not verify_github_hmac_signature(raw_body, wh_secret, signature_header):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid X-Hub-Signature-256 signature.")

    repo_full_name = ((payload.get("repository") or {}).get("full_name") or "").lower()
    if repo_full_name and repo_full_name != mapping.repository_id.lower():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Webhook repository does not match mapped repository.",
        )

    if event_type == "ping":
        return {"status": "pong", "webhook_id": webhook_id}

    if event_type not in (mapping.events_json or ["push", "pull_request"]):
        return {"status": "ignored", "reason": f"Event {event_type} not subscribed"}

    # Deduplicate by X-GitHub-Delivery
    eff_delivery_id = delivery_id or hashlib.sha256(raw_body).hexdigest()[:32]
    delivery = WebhookDelivery(
        webhook_mapping_id=mapping.id,
        subscription_id=mapping.subscription_id,
        delivery_id=eff_delivery_id,
        event_type=event_type,
        status="ACCEPTED",
    )
    db.add(delivery)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        return {"status": "duplicate_ignored", "delivery_id": eff_delivery_id}

    from app.workers.webhook_worker import forward_webhook_to_jenkins

    forward_webhook_to_jenkins.apply_async(
        args=[delivery.id, raw_body.decode("utf-8"), signature_header],
        queue="webhooks",
    )
    return {"status": "accepted", "delivery_id": eff_delivery_id}


def execute_webhook_forwarding(
    db: Session,
    delivery_id: str,
    raw_body_str: str,
    signature_header: str,
) -> None:
    delivery = db.query(WebhookDelivery).filter(WebhookDelivery.id == delivery_id).first()
    if not delivery:
        return

    mapping = db.query(WebhookMapping).filter(WebhookMapping.id == delivery.webhook_mapping_id).first()
    if not mapping:
        delivery.status = "FAILED"
        delivery.error_message = "Webhook mapping removed."
        db.commit()
        return

    pipeline = db.query(Pipeline).filter(Pipeline.id == mapping.pipeline_id).first()
    try:
        jenkins_cfg = resolve_jenkins_instance(
            db,
            mapping.subscription_id,
            expected_instance_id=mapping.jenkins_instance_id,
        )
        client = JenkinsClient(jenkins_cfg)
        delivery.target_jenkins_url = f"{jenkins_cfg.service_url}/github-webhook/"

        code = client.forward_github_webhook(
            event_type=delivery.event_type,
            delivery_id=delivery.delivery_id,
            raw_body=raw_body_str.encode("utf-8"),
            signature=signature_header,
        )
        if pipeline and pipeline.pipeline_type == "Multibranch":
            # Ensure multibranch branch indexing triggers promptly
            client.trigger_multibranch_scan(pipeline.jenkins_job_path)

        delivery.response_code = code
        delivery.status = "FORWARDED" if 200 <= code < 400 else "FAILED"
        delivery.forwarded_at = datetime.now(timezone.utc)
        if delivery.status == "FAILED":
            delivery.error_message = f"Tenant Jenkins returned HTTP {code}"
        db.commit()
    except Exception as exc:
        delivery.status = "FAILED"
        delivery.error_message = str(exc)
        db.commit()
        raise
