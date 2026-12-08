import logging
from typing import Any, Dict, Optional

from app.database import SessionLocal
from app.models.pipeline import Pipeline
from app.models.subscription import Subscription
from app.services.instance_resolver import resolve_jenkins_instance
from app.services.jenkins_service import JenkinsClient
from app.services.sonarqube_collector import collect_sonarqube_reports_for_build
from app.workers.celery_app import celery_app

logger = logging.getLogger(__name__)


@celery_app.task(
    bind=True,
    name="app.workers.sonarqube_worker.collect_build_sonarqube_report_task",
    max_retries=10,
)
def collect_build_sonarqube_report_task(
    self,
    subscription_id: str,
    pipeline_id: str,
    branch: str,
    build_number: int,
    force_refresh: bool = False,
) -> Dict[str, Any]:
    db = SessionLocal()
    try:
        sub = db.query(Subscription).filter(Subscription.id == subscription_id).first()
        pipeline = (
            db.query(Pipeline)
            .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == subscription_id)
            .first()
        )
        if not sub or not pipeline:
            return {"status": "missing_entity"}

        build_details = None
        console_text = None
        try:
            j_cfg = resolve_jenkins_instance(
                db, sub.id, expected_instance_id=pipeline.jenkins_instance_id, require_active=False
            )
            j_client = JenkinsClient(j_cfg)
            is_mb = pipeline.pipeline_type == "Multibranch"
            build_details = j_client.get_build_details(
                pipeline.jenkins_job_path, build_number, branch=branch, is_multibranch=is_mb
            )
            console_text = j_client.get_build_console(
                pipeline.jenkins_job_path, build_number, branch=branch, is_multibranch=is_mb, start=0
            ).get("text")
        except Exception as exc:
            logger.warning("Jenkins fetch in Celery SonarQube worker failed: %s", exc)
            if self.request.retries < self.max_retries:
                raise self.retry(exc=exc, countdown=10)
            return {"status": "jenkins_unavailable"}

        reports = collect_sonarqube_reports_for_build(
            db=db,
            sub=sub,
            pipeline=pipeline,
            branch=branch,
            build_number=build_number,
            build_details=build_details,
            console_text=console_text,
            force_refresh=force_refresh,
        )

        still_processing = any(r.collection_status == "PROCESSING" for r in reports)
        if still_processing and self.request.retries < self.max_retries:
            countdown = min(30, 5 + (self.request.retries * 3))
            raise self.retry(countdown=countdown)

        return {
            "status": "done",
            "build_number": build_number,
            "branch": branch,
            "report_statuses": [r.collection_status for r in reports],
        }
    finally:
        db.close()


def enqueue_sonarqube_collection(
    subscription_id: str,
    pipeline_id: str,
    branch: str,
    build_number: int,
    force_refresh: bool = False,
) -> Optional[str]:
    try:
        async_res = collect_build_sonarqube_report_task.apply_async(
            args=[subscription_id, pipeline_id, branch, build_number, force_refresh],
            queue="pipelines",
        )
        return str(async_res.id) if async_res else None
    except Exception as exc:
        logger.info("Celery enqueue skipped (broker unavailable): %s", exc)
        return None
