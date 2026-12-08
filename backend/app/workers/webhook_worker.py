from app.database import SessionLocal
from app.services.webhook_service import execute_webhook_forwarding
from app.workers.celery_app import celery_app


@celery_app.task(
    name="app.workers.webhook_worker.forward_webhook_to_jenkins",
    autoretry_for=(Exception,),
    retry_backoff=True,
    retry_kwargs={"max_retries": 3},
)
def forward_webhook_to_jenkins(delivery_id: str, raw_body_str: str, signature_header: str) -> dict:
    db = SessionLocal()
    try:
        execute_webhook_forwarding(db, delivery_id, raw_body_str, signature_header)
        return {"status": "forwarded", "delivery_id": delivery_id}
    finally:
        db.close()
