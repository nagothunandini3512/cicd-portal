import json
from datetime import datetime, timezone

from app.config import get_settings
from app.database import SessionLocal
from app.models.gitops import AuditLog
from app.models.subscription import ProvisioningTask, Subscription
from app.security import sanitize_log_line
from app.services.ansible_service import _update_step, run_ansible_provisioning
from app.services.bootstrap_service import process_bootstrap_output
from app.workers.celery_app import celery_app

settings = get_settings()


def _publish_provisioning_event(task_id: str, payload: dict) -> None:
    try:
        import redis

        r = redis.from_url(settings.REDIS_URL, socket_connect_timeout=1)
        r.publish(f"provisioning_task:{task_id}", json.dumps(payload))
    except Exception:
        pass


def _acquire_sub_lock(subscription_id: str):
    try:
        import redis

        r = redis.from_url(settings.REDIS_URL, socket_connect_timeout=1)
        lock = r.lock(f"lock:provisioning:{subscription_id}", timeout=settings.PROVISIONING_TIMEOUT + 60, blocking_timeout=2)
        if lock.acquire(blocking=True):
            return lock
        return None
    except Exception:
        # If Redis lock helper unavailable in unit tests, allow single-process execution
        return "no-redis"


@celery_app.task(name="app.workers.provisioning_worker.run_subscription_provisioning", bind=True)
def run_subscription_provisioning(self, task_id: str) -> dict:
    db = SessionLocal()
    lock = None
    try:
        task = db.query(ProvisioningTask).filter(ProvisioningTask.id == task_id).first()
        if not task:
            return {"status": "missing", "task_id": task_id}

        sub = db.query(Subscription).filter(Subscription.id == task.subscription_id).first()
        if not sub:
            task.status = "FAILED"
            task.sanitized_error = "Parent subscription record not found."
            db.commit()
            return {"status": "failed", "error": task.sanitized_error}

        lock = _acquire_sub_lock(sub.id)
        if lock is None:
            return {"status": "skipped_locked", "task_id": task_id}

        task.status = "RUNNING"
        task.started_at = datetime.now(timezone.utc)
        sub.status = "PROVISIONING"
        db.commit()
        _publish_provisioning_event(
            task_id,
            {"type": "status", "task_id": task_id, "status": "RUNNING", "current_step": task.current_step},
        )

        def _emit(ev: dict) -> None:
            _publish_provisioning_event(task_id, {"task_id": task_id, **ev})

        bootstrap_path = run_ansible_provisioning(db, sub, task, _emit)

        # Step 11: Connectivity validation via bootstrap service
        _update_step(db, task, "connectivity_validation", "Running", "Validating dedicated Jenkins and Argo CD APIs.")
        db.commit()
        _emit({"type": "step", "step": "connectivity_validation", "status": "Running"})

        process_bootstrap_output(db, sub, bootstrap_path)

        _update_step(db, task, "connectivity_validation", "Completed", "Verified Jenkins and Argo CD endpoints.")
        _update_step(db, task, "workspace_activation", "Completed", "Dedicated CI/CD workspace is active.")
        now = datetime.now(timezone.utc)
        sub.status = "ACTIVE"
        sub.activated_at = now
        task.status = "COMPLETED"
        task.completed_at = now
        task.current_step = "workspace_activation"
        task.sanitized_logs = (task.sanitized_logs or "") + f"[{now.isoformat()}] Subscription {sub.id} activated.\n"
        db.add(
            AuditLog(
                subscription_id=sub.id,
                user_id=sub.user_id,
                actor="system-provisioning-worker",
                category="Subscription",
                action="Activated dedicated CI/CD SaaS workspace",
                target=sub.id,
                outcome="Allowed",
                details=f"Namespace={sub.namespace}",
            )
        )
        db.commit()
        _emit({"type": "status", "status": "COMPLETED", "current_step": "workspace_activation"})
        return {"status": "COMPLETED", "subscription_id": sub.id}

    except Exception as exc:
        err_msg = sanitize_log_line(str(exc))
        now = datetime.now(timezone.utc)
        try:
            task = db.query(ProvisioningTask).filter(ProvisioningTask.id == task_id).first()
            if task:
                sub = db.query(Subscription).filter(Subscription.id == task.subscription_id).first()
                _update_step(db, task, task.current_step, "Failed", err_msg)
                task.status = "FAILED"
                task.sanitized_error = err_msg
                task.completed_at = now
                task.sanitized_logs = (task.sanitized_logs or "") + f"[{now.isoformat()}] ERROR: {err_msg}\n"
                if sub:
                    sub.status = "FAILED"
                    db.add(
                        AuditLog(
                            subscription_id=sub.id,
                            user_id=sub.user_id,
                            actor="system-provisioning-worker",
                            category="Subscription",
                            action="Provisioning failed",
                            target=sub.id,
                            outcome="Denied",
                            details=err_msg[:500],
                        )
                    )
                db.commit()
        finally:
            _publish_provisioning_event(
                task_id,
                {"type": "status", "task_id": task_id, "status": "FAILED", "error": err_msg},
            )
        return {"status": "FAILED", "error": err_msg}
    finally:
        if lock and lock != "no-redis":
            try:
                lock.release()
            except Exception:
                pass
        db.close()
