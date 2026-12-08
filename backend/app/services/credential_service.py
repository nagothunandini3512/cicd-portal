import base64
import hashlib
import json
import uuid
from typing import Any, Dict, Optional

import httpx
from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.secret import EncryptedSecret

settings = get_settings()

_EPHEMERAL_FERNET_KEY: Optional[bytes] = None


def _get_fernet() -> Fernet:
    global _EPHEMERAL_FERNET_KEY
    raw_key = (settings.SECRET_ENCRYPTION_KEY or "").strip()
    if raw_key and not raw_key.startswith("CHANGE_ME"):
        try:
            return Fernet(raw_key.encode("utf-8"))
        except Exception:
            derived = base64.urlsafe_b64encode(hashlib.sha256(raw_key.encode("utf-8")).digest())
            return Fernet(derived)
    # Dev/test fallback derived from jwt_signing_key if SECRET_ENCRYPTION_KEY not set
    if _EPHEMERAL_FERNET_KEY is None:
        _EPHEMERAL_FERNET_KEY = base64.urlsafe_b64encode(
            hashlib.sha256(settings.jwt_signing_key.encode("utf-8")).digest()
        )
    return Fernet(_EPHEMERAL_FERNET_KEY)


def _vault_enabled() -> bool:
    return bool(settings.VAULT_ADDR.strip() and settings.VAULT_TOKEN.strip())


def store_secret(
    db: Session,
    subscription_id: str,
    secret_type: str,
    payload: Dict[str, Any],
    metadata: Optional[Dict[str, Any]] = None,
    existing_reference: Optional[str] = None,
) -> str:
    serialized = json.dumps(payload)

    if _vault_enabled():
        secret_id = existing_reference.replace("vault://", "") if existing_reference and existing_reference.startswith("vault://") else f"{subscription_id}/{secret_type}/{uuid.uuid4().hex[:12]}"
        vault_url = f"{settings.VAULT_ADDR.rstrip('/')}/v1/{settings.VAULT_MOUNT_POINT}/data/{secret_id}"
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.post(
                vault_url,
                headers={"X-Vault-Token": settings.VAULT_TOKEN},
                json={"data": payload},
            )
            resp.raise_for_status()
        ref = f"vault://{secret_id}"
        return ref

    token_str = _get_fernet().encrypt(serialized.encode("utf-8")).decode("utf-8")
    if existing_reference:
        row = (
            db.query(EncryptedSecret)
            .filter(
                EncryptedSecret.credential_reference == existing_reference,
                EncryptedSecret.subscription_id == subscription_id,
            )
            .first()
        )
        if row:
            row.encrypted_payload = token_str
            row.metadata_json = metadata or row.metadata_json
            db.flush()
            return row.credential_reference

    ref = f"cred://{subscription_id}/{uuid.uuid4().hex[:16]}"
    row = EncryptedSecret(
        subscription_id=subscription_id,
        credential_reference=ref,
        secret_type=secret_type,
        encrypted_payload=token_str,
        metadata_json=metadata or {},
    )
    db.add(row)
    db.flush()
    return ref


def retrieve_secret(db: Session, subscription_id: str, credential_reference: str) -> Dict[str, Any]:
    if not credential_reference:
        raise ValueError("Missing credential reference.")

    if credential_reference.startswith("vault://"):
        if not _vault_enabled():
            raise RuntimeError("Vault credential reference encountered but VAULT_ADDR/VAULT_TOKEN is not configured.")
        secret_path = credential_reference.replace("vault://", "", 1)
        if not secret_path.startswith(f"{subscription_id}/"):
            raise PermissionError("Cross-tenant secret access denied.")
        vault_url = f"{settings.VAULT_ADDR.rstrip('/')}/v1/{settings.VAULT_MOUNT_POINT}/data/{secret_path}"
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(vault_url, headers={"X-Vault-Token": settings.VAULT_TOKEN})
            resp.raise_for_status()
            return resp.json().get("data", {}).get("data", {})

    row = (
        db.query(EncryptedSecret)
        .filter(
            EncryptedSecret.credential_reference == credential_reference,
            EncryptedSecret.subscription_id == subscription_id,
        )
        .first()
    )
    if not row:
        raise PermissionError("Secret not found or access denied for this tenant.")

    try:
        decrypted = _get_fernet().decrypt(row.encrypted_payload.encode("utf-8")).decode("utf-8")
        return json.loads(decrypted)
    except InvalidToken as exc:
        raise RuntimeError("Failed to decrypt stored credential with current SECRET_ENCRYPTION_KEY.") from exc
