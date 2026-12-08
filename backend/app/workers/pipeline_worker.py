from app.database import SessionLocal
from app.services.pipeline_orchestrator import execute_pipeline_creation
from app.workers.celery_app import celery_app


@celery_app.task(name="app.workers.pipeline_worker.run_pipeline_creation_task")
def run_pipeline_creation_task(task_id: str) -> dict:
    db = SessionLocal()
    try:
        execute_pipeline_creation(db, task_id)
        return {"status": "done", "task_id": task_id}
    finally:
        db.close()
