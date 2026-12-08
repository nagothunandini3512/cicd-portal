import asyncio
import logging

from app.database import SessionLocal
from app.models.pipeline import Pipeline
from app.models.subscription import Subscription
from app.models.user import User
from app.services.ai.build_analyzer import analyze_jenkins_build
from app.workers.celery_app import celery_app

logger = logging.getLogger(__name__)


@celery_app.task(name="app.workers.ai_worker.run_async_build_failure_analysis")
def run_async_build_failure_analysis(
    subscription_id: str,
    user_id: str,
    pipeline_id: str,
    branch: str,
    build_number: int,
) -> None:
    """
    Optional background AI failure analysis task. Failures here are swallowed cleanly
    so standard CI/CD pipeline execution never depends on vLLM availability.
    """
    db = SessionLocal()
    try:
        sub = db.query(Subscription).filter(Subscription.id == subscription_id).first()
        user = db.query(User).filter(User.id == user_id).first()
        pipeline = db.query(Pipeline).filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == subscription_id).first()
        if not sub or not user or not pipeline:
            return
        asyncio.run(
            analyze_jenkins_build(
                db=db,
                sub=sub,
                user=user,
                pipeline_id=pipeline_id,
                build_number=build_number,
                branch=branch,
            )
        )
    except Exception as exc:
        logger.warning("Background AI build analysis skipped/unavailable for %s#%s: %s", pipeline_id, build_number, exc)
    finally:
        db.close()
