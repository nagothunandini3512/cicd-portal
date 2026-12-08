import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict

import httpx
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.subscription import Subscription, ToolInstance
from app.security import sanitize_log_line
from app.services.credential_service import retrieve_secret, store_secret

settings = get_settings()


def _store_or_reference_tool_credential(
    db: Session,
    subscription_id: str,
    tool_type: str,
    raw_block: Dict[str, Any],
) -> str:
    """
    Accepts either an existing credential_reference (e.g. Vault/K8s secret ref written by Ansible)
    or ephemeral bootstrap credentials from the bootstrap output file, immediately storing them
    in encrypted secret storage so no plaintext credential stays in ToolInstance.
    """
    existing_ref = raw_block.get("credential_reference")
    if existing_ref and isinstance(existing_ref, str) and (
        existing_ref.startswith("cred://") or existing_ref.startswith("vault://")
    ):
        return existing_ref

    payload = {
        "username": raw_block.get("username") or "cicd-automation",
        "api_token": raw_block.get("api_token") or raw_block.get("token") or "",
    }
    if not payload["api_token"]:
        raise ValueError(f"Bootstrap metadata for {tool_type} must provide either credential_reference or api_token.")

    return store_secret(
        db=db,
        subscription_id=subscription_id,
        secret_type=f"tool_{tool_type}",
        payload=payload,
        metadata={"tool_type": tool_type},
    )


def validate_jenkins_connectivity(service_url: str, username: str, api_token: str) -> str:
    url = f"{service_url.rstrip('/')}/api/json"
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(url, auth=(username, api_token))
        if resp.status_code >= 400:
            raise RuntimeError(f"Jenkins connectivity check failed with HTTP {resp.status_code}.")
        return resp.headers.get("X-Jenkins", "unknown")


def validate_argocd_connectivity(service_url: str, api_token: str) -> str:
    base = service_url.rstrip("/")
    with httpx.Client(
        timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS,
        verify=settings.ARGOCD_TLS_VERIFY,
    ) as client:
        resp = client.get(
            f"{base}/api/version",
            headers={"Authorization": f"Bearer {api_token}"},
        )
        if resp.status_code >= 400:
            raise RuntimeError(f"Argo CD connectivity check failed with HTTP {resp.status_code}.")
        data = resp.json()
        return str(data.get("Version", "unknown"))


def process_bootstrap_output(
    db: Session,
    subscription: Subscription,
    bootstrap_output_path: str,
) -> None:
    path = Path(bootstrap_output_path)
    if not path.exists() or not path.is_file():
        raise FileNotFoundError(
            f"Post-installation bootstrap file was not produced by Ansible at {bootstrap_output_path}."
        )

    raw = json.loads(path.read_text(encoding="utf-8"))
    if raw.get("subscription_id") != subscription.id:
        raise ValueError(
            f"Bootstrap subscription_id mismatch: expected {subscription.id}, got {raw.get('subscription_id')}."
        )

    tools_spec = raw.get("tools", {})
    required_tools = ["jenkins", "argocd"]
    for req_tool in required_tools:
        if req_tool not in tools_spec or not tools_spec[req_tool].get("service_url"):
            raise ValueError(f"Bootstrap metadata missing required tool definition: {req_tool}")

    now = datetime.now(timezone.utc)
    versions = raw.get("versions", {}) or {}

    for tool_type in ["jenkins", "argocd", "sonarqube", "nexus", "harbor"]:
        block = tools_spec.get(tool_type)
        if not block or not block.get("service_url"):
            continue

        cred_ref = _store_or_reference_tool_credential(db, subscription.id, tool_type, block)
        version = str(block.get("version") or versions.get(tool_type) or "")
        instance_name = block.get("instance_name") or f"{tool_type}-{subscription.id}"
        service_url = str(block["service_url"]).rstrip("/")

        existing = (
            db.query(ToolInstance)
            .filter(
                ToolInstance.subscription_id == subscription.id,
                ToolInstance.tool_type == tool_type,
            )
            .first()
        )
        if existing:
            existing.instance_name = instance_name
            existing.service_url = service_url
            existing.namespace = raw.get("namespace") or subscription.namespace
            existing.credential_reference = cred_ref
            existing.version = version or existing.version
            existing.status = "PENDING"
            db.add(existing)
        else:
            db.add(
                ToolInstance(
                    subscription_id=subscription.id,
                    tool_type=tool_type,
                    instance_name=instance_name,
                    service_url=service_url,
                    namespace=raw.get("namespace") or subscription.namespace,
                    credential_reference=cred_ref,
                    version=version or None,
                    status="PENDING",
                )
            )
    db.flush()

    # Validate actual API connectivity to dedicated Jenkins & Argo CD before activating subscription
    jenkins_inst = (
        db.query(ToolInstance)
        .filter(ToolInstance.subscription_id == subscription.id, ToolInstance.tool_type == "jenkins")
        .first()
    )
    argocd_inst = (
        db.query(ToolInstance)
        .filter(ToolInstance.subscription_id == subscription.id, ToolInstance.tool_type == "argocd")
        .first()
    )

    j_secret = retrieve_secret(db, subscription.id, jenkins_inst.credential_reference)
    j_version = validate_jenkins_connectivity(
        jenkins_inst.service_url,
        j_secret.get("username") or "cicd-automation",
        j_secret.get("api_token") or "",
    )
    jenkins_inst.status = "ACTIVE"
    jenkins_inst.version = jenkins_inst.version or j_version
    jenkins_inst.last_health_check = now

    a_secret = retrieve_secret(db, subscription.id, argocd_inst.credential_reference)
    a_version = validate_argocd_connectivity(
        argocd_inst.service_url,
        a_secret.get("api_token") or "",
    )
    argocd_inst.status = "ACTIVE"
    argocd_inst.version = argocd_inst.version or a_version
    argocd_inst.last_health_check = now

    # Mark optional tools ACTIVE if reachable (best-effort HTTP check)
    for opt_tool in ["sonarqube", "nexus", "harbor"]:
        inst = (
            db.query(ToolInstance)
            .filter(ToolInstance.subscription_id == subscription.id, ToolInstance.tool_type == opt_tool)
            .first()
        )
        if not inst:
            continue
        try:
            with httpx.Client(timeout=10.0) as client:
                r = client.get(inst.service_url)
                inst.status = "ACTIVE" if r.status_code < 500 else "DEGRADED"
        except Exception as exc:
            inst.status = "UNAVAILABLE"
            sanitize_log_line(str(exc))
        inst.last_health_check = now

    # Scrub plaintext tokens from bootstrap file on disk once persisted securely
    try:
        sanitized_file_content = {
            "subscription_id": subscription.id,
            "infrastructure_id": raw.get("infrastructure_id") or subscription.infrastructure_id,
            "namespace": raw.get("namespace") or subscription.namespace,
            "processed_at": now.isoformat(),
        }
        path.write_text(json.dumps(sanitized_file_content, indent=2), encoding="utf-8")
    except Exception:
        pass

    db.commit()
