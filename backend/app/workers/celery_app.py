from celery import Celery
from app.config import get_settings

settings = get_settings()

celery_app = Celery(
    "cicd_saas_workers",
    broker=settings.CELERY_BROKER_URL,
    backend=settings.CELERY_RESULT_BACKEND,
    include=[
        "app.workers.provisioning_worker",
        "app.workers.pipeline_worker",
        "app.workers.webhook_worker",
        "app.workers.sonarqube_worker",
        "app.workers.ai_worker",
        "app.workers.cd_worker",
    ],
)

celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="UTC",
    enable_utc=True,
    task_acks_late=True,
    worker_prefetch_multiplier=1,
    task_routes={
        "app.workers.provisioning_worker.*": {"queue": "provisioning"},
        "app.workers.pipeline_worker.*": {"queue": "pipelines"},
        "app.workers.webhook_worker.*": {"queue": "webhooks"},
        "app.workers.sonarqube_worker.*": {"queue": "pipelines"},
        "app.workers.ai_worker.*": {"queue": "pipelines"},
        "app.workers.cd_worker.cd_sync_application_task": {"queue": "cd_operations"},
        "app.workers.cd_worker.cd_reconcile_subscription_apps_task": {"queue": "cd_reconciliation"},
        "app.workers.cd_worker.cd_execute_promotion_task": {"queue": "release_management"},
        "app.workers.cd_worker.cd_dispatch_notification_task": {"queue": "notifications"},
    },
)
