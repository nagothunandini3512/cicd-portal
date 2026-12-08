import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Dict, List, Optional

import ansible_runner
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.config import get_settings
from app.models.subscription import ProvisioningTask, Subscription
from app.security import confine_path, sanitize_log_line

settings = get_settings()

PROVISIONING_STEPS: List[Dict[str, str]] = [
    {"key": "subscription_creation", "label": "Subscription creation"},
    {"key": "infrastructure_validation", "label": "Infrastructure & Helm preflight validation"},
    {"key": "namespace_preparation", "label": "Namespace & CloudNativePG preparation"},
    {"key": "sonarqube_database", "label": "SonarQube database & Nexus deployment"},
    {"key": "sonarqube_integration", "label": "SonarQube installation"},
    {"key": "build_tools", "label": "Harbor registry installation"},
    {"key": "argocd_installation", "label": "Argo CD GitOps installation"},
    {"key": "nexus_integration", "label": "Nexus repository rollout"},
    {"key": "api_credentials", "label": "Service credentials & secret configuration"},
    {"key": "jenkins_installation", "label": "Jenkins controller, plugins & JCasC installation"},
    {"key": "connectivity_validation", "label": "Tool connectivity & webhook validation"},
    {"key": "workspace_activation", "label": "Workspace activation"},
]

STEP_ORDER: Dict[str, int] = {item["key"]: idx for idx, item in enumerate(PROVISIONING_STEPS)}

# Ordered from most specific Ansible task phrases in site.yml to general fallbacks
TASK_TO_STEP_RULES = [
    ("preflight", "infrastructure_validation"),
    ("cluster-info", "infrastructure_validation"),
    ("helm installation", "infrastructure_validation"),
    ("helm chart repositories", "infrastructure_validation"),
    ("helm chart indexes", "infrastructure_validation"),
    ("bootstrap working directory", "infrastructure_validation"),
    ("copy bootstrap helper", "infrastructure_validation"),
    ("prepare isolated tenant namespaces", "namespace_preparation"),
    ("cloudnativepg", "namespace_preparation"),
    ("cnpg", "namespace_preparation"),
    ("apply sonarqube postgresql", "sonarqube_database"),
    ("wait for sonarqube postgresql", "sonarqube_database"),
    ("install sonarqube and harbor", "sonarqube_integration"),
    ("install argo cd", "argocd_installation"),
    ("wait for nexus", "nexus_integration"),
    ("provision and validate", "api_credentials"),
    ("secret revision", "api_credentials"),
    ("install jenkins", "jenkins_installation"),
    ("verify jenkins", "connectivity_validation"),
    ("export provisioned", "connectivity_validation"),
    ("fetch bootstrap", "connectivity_validation"),
    ("clean temporary bootstrap", "connectivity_validation"),
    # Generic fallbacks for custom playbooks
    ("validate", "infrastructure_validation"),
    ("inventory", "infrastructure_validation"),
    ("namespace", "namespace_preparation"),
    ("quota", "namespace_preparation"),
    ("network", "namespace_preparation"),
    ("postgresql", "sonarqube_database"),
    ("sonarqube", "sonarqube_integration"),
    ("harbor", "build_tools"),
    ("argocd", "argocd_installation"),
    ("nexus", "nexus_integration"),
    ("credential", "api_credentials"),
    ("token", "api_credentials"),
    ("jcasc", "jenkins_installation"),
    ("verify", "connectivity_validation"),
]


def build_initial_steps() -> List[Dict[str, Optional[str]]]:
    now_iso = datetime.now(timezone.utc).isoformat()
    steps = []
    for idx, item in enumerate(PROVISIONING_STEPS):
        steps.append(
            {
                "key": item["key"],
                "label": item["label"],
                "status": "Completed" if idx == 0 else "Pending",
                "started_at": now_iso if idx == 0 else None,
                "completed_at": now_iso if idx == 0 else None,
                "message": "Subscription record created in PostgreSQL." if idx == 0 else None,
            }
        )
    return steps


def map_ansible_task_to_step(task_name: str, play_name: str = "") -> str:
    # Prefer matching the specific task name before falling back to play name
    t_lower = (task_name or "").lower()
    for keyword, step_key in TASK_TO_STEP_RULES:
        if keyword in t_lower:
            return step_key
    combined = f"{play_name} {task_name}".lower()
    for keyword, step_key in TASK_TO_STEP_RULES:
        if keyword in combined:
            return step_key
    return ""


def validate_ansible_configuration() -> Dict[str, str]:
    project_dir = Path(settings.ANSIBLE_PROJECT_DIR)
    if not project_dir.exists() or not project_dir.is_dir():
        raise FileNotFoundError(
            f"Configured ANSIBLE_PROJECT_DIR does not exist: {settings.ANSIBLE_PROJECT_DIR}. "
            "Mount or configure your existing Ansible automation directory before provisioning."
        )

    inventory_path = Path(settings.ANSIBLE_INVENTORY_PATH)
    if not inventory_path.exists() or not inventory_path.is_file():
        raise FileNotFoundError(
            f"Configured ANSIBLE_INVENTORY_PATH was not found: {settings.ANSIBLE_INVENTORY_PATH}. "
            "Provider inventory must exist; localhost fallback is intentionally disabled."
        )

    inv_content = inventory_path.read_text(encoding="utf-8", errors="ignore").strip()
    if not inv_content:
        raise ValueError(f"Configured inventory file is empty: {settings.ANSIBLE_INVENTORY_PATH}")

    playbook_path = confine_path(str(project_dir), settings.ANSIBLE_PLAYBOOK_PATH)
    if not playbook_path.exists() or not playbook_path.is_file():
        raise FileNotFoundError(
            f"Configured ANSIBLE_PLAYBOOK_PATH was not found: {playbook_path}"
        )

    if settings.ANSIBLE_PRIVATE_KEY_PATH:
        key_path = Path(settings.ANSIBLE_PRIVATE_KEY_PATH)
        if not key_path.exists():
            raise FileNotFoundError(
                f"Configured ANSIBLE_PRIVATE_KEY_PATH does not exist: {settings.ANSIBLE_PRIVATE_KEY_PATH}"
            )

    if settings.ANSIBLE_VAULT_PASSWORD_FILE:
        vault_path = Path(settings.ANSIBLE_VAULT_PASSWORD_FILE)
        if not vault_path.exists():
            raise FileNotFoundError(
                f"Configured ANSIBLE_VAULT_PASSWORD_FILE does not exist: {settings.ANSIBLE_VAULT_PASSWORD_FILE}"
            )

    return {
        "project_dir": str(project_dir.resolve()),
        "inventory_path": str(inventory_path.resolve()),
        "playbook_path": str(playbook_path),
    }


def build_subscription_extravars(subscription: Subscription, task_id: str) -> Dict[str, object]:
    sub_slug = subscription.id.lower().replace("_", "-")
    tenant_ns = subscription.namespace.lower().replace("_", "-")
    bootstrap_dir = Path(settings.BOOTSTRAP_OUTPUT_DIR)
    bootstrap_dir.mkdir(parents=True, exist_ok=True)
    bootstrap_file = str((bootstrap_dir / f"{subscription.id}.json").resolve())

    return {
        "customer_id": subscription.user_id,
        "subscription_id": subscription.id,
        "tenant_id": subscription.user_id,
        "namespace": tenant_ns,
        "sonar_namespace": f"{tenant_ns}-sonar",
        "nexus_namespace": f"{tenant_ns}-nexus",
        "harbor_namespace": f"{tenant_ns}-harbor",
        "jenkins_namespace": f"{tenant_ns}-jenkins",
        "argocd_namespace": f"{tenant_ns}-argocd",
        "harbor_project": f"ci-{sub_slug}",
        "infrastructure_id": subscription.infrastructure_id,
        "provider_infra_mode": settings.PROVIDER_INFRA_MODE,
        "jenkins_release_name": f"jenkins-{sub_slug}",
        "argocd_release_name": f"argocd-{sub_slug}",
        "sonarqube_release_name": f"sonarqube-{sub_slug}",
        "nexus_release_name": f"nexus-{sub_slug}",
        "harbor_release_name": f"harbor-{sub_slug}",
        "jenkins_service_type": settings.PROVIDER_TOOL_SERVICE_TYPE,
        "argocd_service_type": settings.PROVIDER_TOOL_SERVICE_TYPE,
        "tool_public_host": settings.PROVIDER_TOOL_HOST,
        "install_argocd": True,
        "secret_name_prefix": f"tenant-{sub_slug}",
        "provisioning_id": task_id,
        "bootstrap_output_path": bootstrap_file,
    }


def run_ansible_provisioning(
    db: Session,
    subscription: Subscription,
    task: ProvisioningTask,
    emit_event: Callable[[Dict], None],
) -> str:
    """
    Executes the provider's existing Ansible playbook via ansible_runner.
    Never simulates success when Ansible files or inventory are unavailable.
    Returns path to the post-installation bootstrap JSON output.
    """
    paths = validate_ansible_configuration()
    extravars = build_subscription_extravars(subscription, task.id)
    bootstrap_output_path = extravars["bootstrap_output_path"]

    # Remove stale bootstrap artifact from previous failed attempts if any
    if os.path.exists(bootstrap_output_path):
        os.remove(bootstrap_output_path)

    private_data_dir = Path(settings.BOOTSTRAP_OUTPUT_DIR) / "runner" / task.id
    private_data_dir.mkdir(parents=True, exist_ok=True)

    # Mark infrastructure validation running while preflight/Helm tasks start
    _update_step(db, task, "infrastructure_validation", "Running", "Validating provider cluster access and Helm repositories.")
    db.commit()
    emit_event({"type": "step", "step": "infrastructure_validation", "status": "Running"})

    envvars = {
        "ANSIBLE_HOST_KEY_CHECKING": settings.ANSIBLE_HOST_KEY_CHECKING,
        "ANSIBLE_FORCE_COLOR": "0",
    }
    if settings.ANSIBLE_VAULT_PASSWORD_FILE:
        envvars["ANSIBLE_VAULT_PASSWORD_FILE"] = settings.ANSIBLE_VAULT_PASSWORD_FILE

    cmdline_parts = []
    if settings.ANSIBLE_PRIVATE_KEY_PATH:
        cmdline_parts.append(f"--private-key={settings.ANSIBLE_PRIVATE_KEY_PATH}")

    def _event_handler(event: dict) -> bool:
        ev_type = event.get("event", "")
        event_data = event.get("event_data", {}) or {}
        stdout_line = event.get("stdout", "")

        if stdout_line:
            clean_line = sanitize_log_line(stdout_line)
            task.sanitized_logs = (task.sanitized_logs or "") + clean_line + "\n"
            emit_event({"type": "log", "line": clean_line})

        if ev_type == "playbook_on_task_start":
            t_name = event_data.get("name", "")
            play_name = event_data.get("play", "")
            step_key = map_ansible_task_to_step(t_name, play_name)
            if step_key:
                _advance_steps_to(db, task, step_key, f"Executing Ansible task: {sanitize_log_line(t_name)}")
                emit_event({"type": "step", "step": step_key, "status": "Running", "task": t_name})

        elif ev_type == "runner_item_on_ok":
            # Track SonarQube -> Harbor progression inside the looped Helm install task
            res = event_data.get("res", {}) or {}
            item_val = res.get("item", "")
            item_str = json.dumps(item_val).lower() if not isinstance(item_val, str) else item_val.lower()
            t_name = str(event_data.get("task", "")).lower()
            if "sonarqube" in t_name and ("sonarqube" in item_str or "sonar" in item_str):
                _advance_steps_to(db, task, "build_tools", "Installing Harbor container registry via Helm.")
                emit_event({"type": "step", "step": "build_tools", "status": "Running", "task": "Harbor Helm install"})

        elif ev_type == "runner_on_failed":
            t_name = event_data.get("task", "Ansible task")
            res = event_data.get("res", {}) or {}
            msg = sanitize_log_line(str(res.get("msg") or "Task execution failed"))
            step_key = map_ansible_task_to_step(t_name) or task.current_step
            _update_step(db, task, step_key, "Failed", msg)
            emit_event({"type": "step", "step": step_key, "status": "Failed", "error": msg})

        db.commit()
        return True

    runner = ansible_runner.run(
        private_data_dir=str(private_data_dir),
        playbook=paths["playbook_path"],
        inventory=paths["inventory_path"],
        project_dir=paths["project_dir"],
        extravars=extravars,
        envvars=envvars,
        cmdline=" ".join(cmdline_parts) if cmdline_parts else None,
        timeout=settings.PROVISIONING_TIMEOUT,
        event_handler=_event_handler,
        quiet=True,
    )

    if runner.rc != 0 or runner.status != "successful":
        err_msg = sanitize_log_line(
            f"Ansible provisioning exited with status={runner.status}, rc={runner.rc}."
        )
        raise RuntimeError(err_msg)

    # Mark remaining Ansible-managed steps completed before bootstrap validation
    for step_key in [
        "infrastructure_validation",
        "namespace_preparation",
        "sonarqube_database",
        "sonarqube_integration",
        "build_tools",
        "argocd_installation",
        "nexus_integration",
        "api_credentials",
        "jenkins_installation",
    ]:
        _complete_if_not_failed(db, task, step_key)
    db.commit()

    return bootstrap_output_path


def _update_step(db: Session, task: ProvisioningTask, step_key: str, step_status: str, message: Optional[str] = None) -> None:
    now_iso = datetime.now(timezone.utc).isoformat()
    steps = [dict(s) for s in (task.steps_json or [])]
    for s in steps:
        if s["key"] == step_key:
            s["status"] = step_status
            if step_status == "Running" and not s.get("started_at"):
                s["started_at"] = now_iso
            if step_status in ("Completed", "Failed"):
                if not s.get("started_at"):
                    s["started_at"] = now_iso
                s["completed_at"] = now_iso
            if message:
                s["message"] = message
    task.steps_json = steps
    flag_modified(task, "steps_json")
    task.current_step = step_key
    db.add(task)


def _advance_steps_to(db: Session, task: ProvisioningTask, target_key: str, message: Optional[str] = None) -> None:
    current_idx = STEP_ORDER.get(task.current_step, 0)
    target_idx = STEP_ORDER.get(target_key, -1)
    if target_idx < 0:
        return
    # Never regress linearly if an earlier keyword matches a later sub-task
    if target_idx < current_idx:
        if message:
            _update_step(db, task, task.current_step, "Running", message)
        return

    now_iso = datetime.now(timezone.utc).isoformat()
    steps = [dict(s) for s in (task.steps_json or [])]
    seen_target = False
    for s in steps:
        if s["key"] == target_key:
            seen_target = True
            if s["status"] in ("Pending", "Running"):
                s["status"] = "Running"
                if not s.get("started_at"):
                    s["started_at"] = now_iso
            if message:
                s["message"] = message
        elif not seen_target and s["status"] in ("Pending", "Running"):
            s["status"] = "Completed"
            if not s.get("started_at"):
                s["started_at"] = now_iso
            s["completed_at"] = now_iso
    task.steps_json = steps
    flag_modified(task, "steps_json")
    task.current_step = target_key
    db.add(task)


def _complete_if_not_failed(db: Session, task: ProvisioningTask, step_key: str) -> None:
    now_iso = datetime.now(timezone.utc).isoformat()
    steps = [dict(s) for s in (task.steps_json or [])]
    for s in steps:
        if s["key"] == step_key and s["status"] in ("Pending", "Running"):
            s["status"] = "Completed"
            if not s.get("started_at"):
                s["started_at"] = now_iso
            s["completed_at"] = now_iso
    task.steps_json = steps
    flag_modified(task, "steps_json")
    db.add(task)

