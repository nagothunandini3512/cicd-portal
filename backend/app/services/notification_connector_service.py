import re
import smtplib
import ssl
from datetime import datetime, timezone
from email.message import EmailMessage
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

import httpx
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models.approvals import JenkinsApproverMapping, NotificationConnector
from app.models.gitops import AuditLog
from app.models.pipeline import Pipeline
from app.models.subscription import Subscription, ToolInstance
from app.models.user import User
from app.security import mask_secret, sanitize_log_line, validate_external_url
from app.services.credential_service import retrieve_secret, store_secret
from app.services.instance_resolver import resolve_jenkins_instance
from app.services.jenkins_service import JenkinsClient

EMAIL_CONNECTOR_TYPES = {"email_smtp", "EmailSMTP"}
TEAMS_CONNECTOR_TYPES = {"microsoft_teams", "MicrosoftTeams"}


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9-]+", "-", (value or "").strip().lower()).strip("-")
    return slug or "connector"


def _normalize_connector_type(raw: str) -> str:
    val = (raw or "").strip()
    if val in EMAIL_CONNECTOR_TYPES:
        return "email_smtp"
    if val in TEAMS_CONNECTOR_TYPES:
        return "microsoft_teams"
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Unsupported notification connector type. Expected email_smtp or microsoft_teams.",
    )


def _extract_webhook_host_hint(url: str) -> str:
    parsed = urlparse((url or "").strip())
    if not parsed.hostname:
        return ""
    return f"{parsed.scheme}://{parsed.hostname}/..."


def to_connector_response(row: NotificationConnector) -> Dict[str, Any]:
    return {
        "id": row.id,
        "subscription_id": row.subscription_id,
        "jenkins_instance_id": row.jenkins_instance_id,
        "name": row.name,
        "identifier": row.identifier,
        "connector_type": row.connector_type,
        "ui_type": "EmailSMTP" if row.connector_type == "email_smtp" else "MicrosoftTeams",
        "description": row.description,
        "smtp_host": row.smtp_host,
        "smtp_port": row.smtp_port,
        "auth_type": row.auth_type,
        "smtp_username": row.smtp_username,
        "from_email": row.from_email,
        "from_name": row.from_name,
        "security_mode": row.security_mode,
        "test_recipient": row.test_recipient,
        "is_active_smtp": row.is_active_smtp,
        "team_name": row.team_name,
        "channel_name": row.channel_name,
        "webhook_host_hint": row.webhook_host_hint,
        "custom_header_name": row.custom_header_name,
        "has_secret": bool(row.credential_reference),
        "masked_secret": mask_secret("configured") if row.credential_reference else "",
        "jenkins_credential_id": row.jenkins_credential_id,
        "status": row.status,
        "jenkins_sync_status": row.jenkins_sync_status,
        "jenkins_sync_error": row.jenkins_sync_error,
        "last_tested_at": row.last_tested_at.isoformat() if row.last_tested_at else None,
        "last_synced_at": row.last_synced_at.isoformat() if row.last_synced_at else None,
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


def list_notification_connectors(
    db: Session,
    subscription_id: str,
    connector_type: Optional[str] = None,
) -> List[Dict[str, Any]]:
    q = db.query(NotificationConnector).filter(
        NotificationConnector.subscription_id == subscription_id
    )
    if connector_type:
        q = q.filter(NotificationConnector.connector_type == _normalize_connector_type(connector_type))
    rows = q.order_by(NotificationConnector.updated_at.desc()).all()
    return [to_connector_response(r) for r in rows]


def get_notification_connector(
    db: Session,
    subscription_id: str,
    connector_id: str,
) -> NotificationConnector:
    row = (
        db.query(NotificationConnector)
        .filter(
            NotificationConnector.id == connector_id,
            NotificationConnector.subscription_id == subscription_id,
        )
        .first()
    )
    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Notification connector not found.",
        )
    return row


def _resolve_jenkins_instance_id(db: Session, subscription_id: str) -> Optional[str]:
    inst = (
        db.query(ToolInstance)
        .filter(ToolInstance.subscription_id == subscription_id, ToolInstance.tool_type == "jenkins")
        .first()
    )
    return inst.id if inst else None


def upsert_notification_connector(
    db: Session,
    sub: Subscription,
    user: User,
    payload: Dict[str, Any],
    connector_id: Optional[str] = None,
) -> Dict[str, Any]:
    ctype = _normalize_connector_type(payload.get("connector_type") or payload.get("type") or "")
    name = (payload.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Connector name is required.")

    identifier = _slugify(payload.get("identifier") or name)
    existing: Optional[NotificationConnector] = None
    if connector_id:
        existing = get_notification_connector(db, sub.id, connector_id)
    else:
        dup = (
            db.query(NotificationConnector)
            .filter(
                NotificationConnector.subscription_id == sub.id,
                NotificationConnector.identifier == identifier,
            )
            .first()
        )
        if dup:
            identifier = f"{identifier}-{datetime.now(timezone.utc).strftime('%H%M%S')}"

    jenkins_instance_id = _resolve_jenkins_instance_id(db, sub.id)
    secret_payload: Dict[str, Any] = {}
    if existing and existing.credential_reference:
        try:
            secret_payload = retrieve_secret(db, sub.id, existing.credential_reference)
        except Exception:
            secret_payload = {}

    if ctype == "email_smtp":
        smtp_host = (payload.get("smtp_host") or "").strip()
        if not smtp_host:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="SMTP host is required.")
        try:
            smtp_port = int(payload.get("smtp_port") or 587)
        except Exception:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="SMTP port must be an integer.")
        if smtp_port < 1 or smtp_port > 65535:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="SMTP port must be between 1 and 65535.")

        auth_type = (payload.get("auth_type") or "UsernamePassword").strip()
        if auth_type not in ("None", "UsernamePassword", "AppPassword"):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid SMTP auth type.")
        security_mode = (payload.get("security_mode") or "STARTTLS").strip().upper()
        if security_mode == "NONE":
            security_mode = "None"
        if security_mode not in ("None", "STARTTLS", "SSL"):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid SMTP security mode.")

        smtp_username = (payload.get("smtp_username") or "").strip()
        from_email = (payload.get("from_email") or "").strip()
        if not from_email:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="From Email is required.")

        raw_password = payload.get("smtp_password")
        if raw_password and not str(raw_password).startswith("••••"):
            secret_payload["smtp_password"] = str(raw_password)
        elif auth_type != "None" and not secret_payload.get("smtp_password"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="SMTP password / App Password is required for authenticated SMTP.",
            )

        want_active = bool(payload.get("is_active_smtp", True if not existing else existing.is_active_smtp))
        confirm_overwrite = bool(payload.get("confirm_overwrite_active_smtp", False))
        active_other = (
            db.query(NotificationConnector)
            .filter(
                NotificationConnector.subscription_id == sub.id,
                NotificationConnector.connector_type == "email_smtp",
                NotificationConnector.is_active_smtp.is_(True),
            )
            .all()
        )
        other_ids = [o for o in active_other if not existing or o.id != existing.id]
        if want_active and other_ids and not confirm_overwrite:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"SMTP connector '{other_ids[0].name}' is currently the active Jenkins SMTP configuration. "
                    "Pass confirm_overwrite_active_smtp=true to switch active Jenkins SMTP configuration."
                ),
            )
        if want_active and other_ids:
            for o in other_ids:
                o.is_active_smtp = False

        cred_ref = existing.credential_reference if existing else None
        if secret_payload.get("smtp_password"):
            cred_ref = store_secret(
                db=db,
                subscription_id=sub.id,
                secret_type="email_smtp",
                payload={"smtp_password": secret_payload["smtp_password"]},
                metadata={"identifier": identifier, "smtp_host": smtp_host},
                existing_reference=cred_ref,
            )

        jenkins_cred_id = f"smtp-{identifier}"[:64] if auth_type != "None" else None

        if existing is None:
            row = NotificationConnector(
                subscription_id=sub.id,
                jenkins_instance_id=jenkins_instance_id,
                name=name,
                identifier=identifier,
                connector_type="email_smtp",
                description=(payload.get("description") or "").strip(),
                smtp_host=smtp_host,
                smtp_port=smtp_port,
                auth_type=auth_type,
                smtp_username=smtp_username,
                from_email=from_email,
                from_name=(payload.get("from_name") or "").strip(),
                security_mode=security_mode,
                test_recipient=(payload.get("test_recipient") or "").strip() or None,
                is_active_smtp=want_active,
                credential_reference=cred_ref,
                jenkins_credential_id=jenkins_cred_id,
                status="Unverified",
                jenkins_sync_status="NOT_SYNCED",
            )
            db.add(row)
        else:
            row = existing
            row.name = name
            row.description = (payload.get("description") or "").strip()
            row.smtp_host = smtp_host
            row.smtp_port = smtp_port
            row.auth_type = auth_type
            row.smtp_username = smtp_username
            row.from_email = from_email
            row.from_name = (payload.get("from_name") or "").strip()
            row.security_mode = security_mode
            row.test_recipient = (payload.get("test_recipient") or "").strip() or None
            row.is_active_smtp = want_active
            row.credential_reference = cred_ref
            row.jenkins_credential_id = jenkins_cred_id
            row.jenkins_instance_id = jenkins_instance_id
    else:
        raw_webhook = (payload.get("webhook_url") or "").strip()
        if raw_webhook and not raw_webhook.startswith("••••"):
            clean_webhook = validate_external_url(raw_webhook, allow_http=False, allow_private=False)
            secret_payload["webhook_url"] = clean_webhook
            webhook_hint = _extract_webhook_host_hint(clean_webhook)
        elif secret_payload.get("webhook_url"):
            webhook_hint = existing.webhook_host_hint if existing else _extract_webhook_host_hint(secret_payload["webhook_url"])
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="HTTPS Microsoft Teams Workflow Webhook URL is required.",
            )

        auth_type = (payload.get("auth_type") or "None").strip()
        if auth_type not in ("None", "BearerToken", "CustomHeader"):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid Teams webhook auth type.")
        raw_auth_secret = payload.get("auth_secret")
        if raw_auth_secret and not str(raw_auth_secret).startswith("••••"):
            secret_payload["auth_secret"] = str(raw_auth_secret)

        cred_ref = store_secret(
            db=db,
            subscription_id=sub.id,
            secret_type="microsoft_teams",
            payload=secret_payload,
            metadata={"identifier": identifier, "webhook_host": webhook_hint},
            existing_reference=existing.credential_reference if existing else None,
        )
        jenkins_cred_id = f"teams-{identifier}"[:64]

        if existing is None:
            row = NotificationConnector(
                subscription_id=sub.id,
                jenkins_instance_id=jenkins_instance_id,
                name=name,
                identifier=identifier,
                connector_type="microsoft_teams",
                description=(payload.get("description") or "").strip(),
                auth_type=auth_type,
                team_name=(payload.get("team_name") or "").strip() or None,
                channel_name=(payload.get("channel_name") or "").strip() or None,
                webhook_host_hint=webhook_hint,
                custom_header_name=(payload.get("custom_header_name") or "").strip() or None,
                credential_reference=cred_ref,
                jenkins_credential_id=jenkins_cred_id,
                status="Unverified",
                jenkins_sync_status="NOT_SYNCED",
            )
            db.add(row)
        else:
            row = existing
            row.name = name
            row.description = (payload.get("description") or "").strip()
            row.auth_type = auth_type
            row.team_name = (payload.get("team_name") or "").strip() or None
            row.channel_name = (payload.get("channel_name") or "").strip() or None
            row.webhook_host_hint = webhook_hint
            row.custom_header_name = (payload.get("custom_header_name") or "").strip() or None
            row.credential_reference = cred_ref
            row.jenkins_credential_id = jenkins_cred_id
            row.jenkins_instance_id = jenkins_instance_id

    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="NotificationConnector",
            action=f"{'Updated' if existing else 'Created'} {ctype} connector '{name}'",
            target=identifier,
            outcome="Allowed",
        )
    )
    db.commit()
    db.refresh(row)

    if payload.get("sync_to_jenkins", True):
        try:
            sync_connector_to_jenkins(db, sub, user, row.id)
            db.refresh(row)
        except Exception as exc:
            row.jenkins_sync_status = "FAILED"
            row.jenkins_sync_error = sanitize_log_line(str(getattr(exc, "detail", exc)))
            db.commit()
            db.refresh(row)

    return to_connector_response(row)


def _build_smtp_client(
    host: str,
    port: int,
    security_mode: str,
    username: str,
    password: str,
    auth_type: str,
) -> smtplib.SMTP:
    ctx = ssl.create_default_context()
    if security_mode == "SSL":
        server: smtplib.SMTP = smtplib.SMTP_SSL(host, port, timeout=12, context=ctx)
    else:
        server = smtplib.SMTP(host, port, timeout=12)
        server.ehlo()
        if security_mode == "STARTTLS":
            server.starttls(context=ctx)
            server.ehlo()
    if auth_type != "None" and username:
        server.login(username, password)
    return server


def test_notification_connector(
    db: Session,
    sub: Subscription,
    payload: Dict[str, Any],
    connector_id: Optional[str] = None,
    send_test_message: bool = False,
    recipient_override: Optional[str] = None,
) -> Dict[str, Any]:
    row = get_notification_connector(db, sub.id, connector_id) if connector_id else None
    ctype = row.connector_type if row else _normalize_connector_type(payload.get("connector_type") or payload.get("type") or "")

    secret_data: Dict[str, Any] = {}
    if row and row.credential_reference:
        try:
            secret_data = retrieve_secret(db, sub.id, row.credential_reference)
        except Exception:
            secret_data = {}

    now = datetime.now(timezone.utc)
    if ctype == "email_smtp":
        host = (payload.get("smtp_host") or (row.smtp_host if row else "") or "").strip()
        port = int(payload.get("smtp_port") or (row.smtp_port if row else 587) or 587)
        security_mode = (payload.get("security_mode") or (row.security_mode if row else "STARTTLS") or "STARTTLS")
        auth_type = (payload.get("auth_type") or (row.auth_type if row else "UsernamePassword") or "UsernamePassword")
        username = (payload.get("smtp_username") or (row.smtp_username if row else "") or "").strip()
        from_email = (payload.get("from_email") or (row.from_email if row else "") or "").strip()
        from_name = (payload.get("from_name") or (row.from_name if row else "") or "").strip()
        raw_pw = payload.get("smtp_password")
        password = str(raw_pw) if raw_pw and not str(raw_pw).startswith("••••") else str(secret_data.get("smtp_password") or "")
        recipient = (recipient_override or payload.get("test_recipient") or (row.test_recipient if row else "") or from_email).strip()

        if not host or not from_email:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="SMTP host and From Email are required.")

        try:
            server = _build_smtp_client(host, port, security_mode, username, password, auth_type)
            try:
                if send_test_message:
                    if not recipient:
                        raise ValueError("A test recipient email address is required to send a test email.")
                    msg = EmailMessage()
                    msg["Subject"] = "CI/CD Platform SMTP Verification Test"
                    msg["From"] = f"{from_name} <{from_email}>" if from_name else from_email
                    msg["To"] = recipient
                    msg.set_content(
                        f"Your Jenkins Email Notification connector ({host}:{port}, {security_mode}) is working correctly."
                    )
                    server.send_message(msg)
                    detail_msg = f"Test email sent successfully to {recipient} via {host}:{port}."
                else:
                    server.noop()
                    detail_msg = f"SMTP connection verified with {host}:{port} ({security_mode})."
            finally:
                try:
                    server.quit()
                except Exception:
                    pass
            if row:
                row.status = "Connected"
                row.last_tested_at = now
                db.commit()
            return {"ok": True, "status": "Connected", "message": detail_msg}
        except Exception as exc:
            err_msg = sanitize_log_line(f"SMTP verification failed: {exc}")
            if row:
                row.status = "Failed"
                row.last_tested_at = now
                db.commit()
            return {"ok": False, "status": "Failed", "message": err_msg}

    # Microsoft Teams Workflow Webhook test
    raw_url = (payload.get("webhook_url") or "").strip()
    webhook_url = (
        validate_external_url(raw_url, allow_http=False, allow_private=False)
        if raw_url and not raw_url.startswith("••••")
        else validate_external_url(str(secret_data.get("webhook_url") or ""), allow_http=False, allow_private=False)
    )
    auth_type = (payload.get("auth_type") or (row.auth_type if row else "None") or "None")
    custom_header_name = (payload.get("custom_header_name") or (row.custom_header_name if row else "") or "").strip()
    raw_auth = payload.get("auth_secret")
    auth_secret = str(raw_auth) if raw_auth and not str(raw_auth).startswith("••••") else str(secret_data.get("auth_secret") or "")

    headers = {"Content-Type": "application/json"}
    if auth_type == "BearerToken" and auth_secret:
        headers["Authorization"] = f"Bearer {auth_secret}"
    elif auth_type == "CustomHeader" and custom_header_name and auth_secret:
        headers[custom_header_name] = auth_secret

    card_payload = {
        "type": "message",
        "attachments": [
            {
                "contentType": "application/vnd.microsoft.card.adaptive",
                "contentUrl": None,
                "content": {
                    "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
                    "type": "AdaptiveCard",
                    "version": "1.4",
                    "body": [
                        {
                            "type": "TextBlock",
                            "text": "Approval Notification Channel Verified" if not send_test_message else "CI/CD Platform Test Approval Alert",
                            "weight": "Bolder",
                            "size": "Medium",
                        },
                        {
                            "type": "TextBlock",
                            "text": f"Connector: {(row.name if row else payload.get('name') or 'Microsoft Teams')} | Channel: {(row.channel_name if row else payload.get('channel_name') or 'Default')}",
                            "wrap": True,
                        },
                    ],
                },
            }
        ],
    }

    try:
        with httpx.Client(timeout=12.0, follow_redirects=False) as client:
            resp = client.post(webhook_url, headers=headers, json=card_payload)
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Teams webhook endpoint returned HTTP {resp.status_code}.",
            )
        if row:
            row.status = "Connected"
            row.last_tested_at = now
            db.commit()
        return {
            "ok": True,
            "status": "Connected",
            "message": "Teams Workflow Adaptive Card delivered successfully." if send_test_message else "Teams Workflow webhook verified successfully.",
        }
    except Exception as exc:
        err_msg = sanitize_log_line(f"Teams webhook test failed: {getattr(exc, 'detail', exc)}")
        if row:
            row.status = "Failed"
            row.last_tested_at = now
            db.commit()
        return {"ok": False, "status": "Failed", "message": err_msg}


def sync_connector_to_jenkins(
    db: Session,
    sub: Subscription,
    user: User,
    connector_id: str,
) -> Dict[str, Any]:
    row = get_notification_connector(db, sub.id, connector_id)
    j_cfg = resolve_jenkins_instance(db, sub.id)
    j_client = JenkinsClient(j_cfg)

    secret_data: Dict[str, Any] = {}
    if row.credential_reference:
        secret_data = retrieve_secret(db, sub.id, row.credential_reference)

    now = datetime.now(timezone.utc)
    try:
        if row.connector_type == "email_smtp":
            smtp_password = str(secret_data.get("smtp_password") or "")
            res = j_client.configure_smtp_and_emailext(
                smtp_host=row.smtp_host or "",
                smtp_port=int(row.smtp_port or 587),
                security_mode=row.security_mode or "STARTTLS",
                auth_type=row.auth_type or "UsernamePassword",
                smtp_username=row.smtp_username or "",
                smtp_password=smtp_password,
                from_email=row.from_email or "",
                from_name=row.from_name or "",
                smtp_credential_id=row.jenkins_credential_id or f"smtp-{row.identifier}",
            )
            row.jenkins_sync_status = "SYNCED"
            row.jenkins_sync_error = None
            row.last_synced_at = now
            row.jenkins_instance_id = j_cfg.instance_id
            if row.status == "Unverified":
                row.status = "Connected"
        else:
            webhook_url = str(secret_data.get("webhook_url") or "")
            if not webhook_url:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Stored Teams webhook URL is missing.",
                )
            cred_id = row.jenkins_credential_id or f"teams-{row.identifier}"
            j_client.ensure_secret_text_credential(
                credential_id=cred_id,
                secret_text=webhook_url,
                description=f"Microsoft Teams Workflow Webhook for {row.name}",
            )
            if row.auth_type in ("BearerToken", "CustomHeader") and secret_data.get("auth_secret"):
                j_client.ensure_secret_text_credential(
                    credential_id=f"{cred_id}-auth"[:64],
                    secret_text=str(secret_data["auth_secret"]),
                    description=f"Microsoft Teams Webhook Auth Secret for {row.name}",
                )
            row.jenkins_credential_id = cred_id
            row.jenkins_sync_status = "SYNCED"
            row.jenkins_sync_error = None
            row.last_synced_at = now
            row.jenkins_instance_id = j_cfg.instance_id
            if row.status == "Unverified":
                row.status = "Connected"
            res = {"jenkins_credential_id": cred_id}

        db.add(
            AuditLog(
                subscription_id=sub.id,
                user_id=user.id,
                actor=user.username,
                category="NotificationConnector",
                action=f"Synced '{row.name}' ({row.connector_type}) to Jenkins {j_cfg.instance_id}",
                target=row.identifier,
                outcome="Allowed",
            )
        )
        db.commit()
        db.refresh(row)
        return {"connector": to_connector_response(row), "jenkins_sync": res}
    except Exception as exc:
        err = sanitize_log_line(str(getattr(exc, "detail", exc)))
        row.jenkins_sync_status = "FAILED"
        row.jenkins_sync_error = err
        db.commit()
        raise


def delete_notification_connector(
    db: Session,
    sub: Subscription,
    user: User,
    connector_id: str,
) -> Dict[str, Any]:
    row = get_notification_connector(db, sub.id, connector_id)
    if row.jenkins_credential_id:
        try:
            j_cfg = resolve_jenkins_instance(db, sub.id)
            j_client = JenkinsClient(j_cfg)
            j_client.delete_credential(row.jenkins_credential_id)
            if row.connector_type == "microsoft_teams":
                j_client.delete_credential(f"{row.jenkins_credential_id}-auth"[:64])
        except Exception:
            pass
    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="NotificationConnector",
            action=f"Deleted notification connector '{row.name}'",
            target=row.identifier,
            outcome="Allowed",
        )
    )
    db.delete(row)
    db.commit()
    return {"status": "deleted", "id": connector_id}


def _collect_approval_steps(pipeline_cfg: Dict[str, Any]) -> List[Dict[str, Any]]:
    steps: List[Dict[str, Any]] = []
    for st in pipeline_cfg.get("stages") or []:
        for s in st.get("steps") or []:
            if s.get("enabled") is not False and s.get("type") in (
                "ManualApproval",
                "EnvironmentApproval",
                "DeploymentApproval",
            ):
                steps.append(s)
    mb = pipeline_cfg.get("multibranchConfig") or {}
    for br_cfg in (mb.get("branchConfigs") or {}).values():
        for st in (br_cfg or {}).get("stages") or []:
            for s in st.get("steps") or []:
                if s.get("enabled") is not False and s.get("type") in (
                    "ManualApproval",
                    "EnvironmentApproval",
                    "DeploymentApproval",
                ):
                    steps.append(s)
    return steps


def _resolve_jenkins_username(raw_approver: str, detail_map: Dict[str, Dict[str, Any]]) -> Dict[str, str]:
    key = raw_approver.strip()
    info = detail_map.get(key) or detail_map.get(key.lower()) or {}
    jenkins_username = (info.get("jenkinsUsername") or info.get("jenkins_username") or "").strip()
    if not jenkins_username:
        email = (info.get("email") or (key if "@" in key else "")).strip()
        uname = (info.get("username") or info.get("name") or key).strip()
        if uname.startswith("usr_"):
            uname = email.split("@")[0] if email else "approver"
        jenkins_username = re.sub(r"[^a-zA-Z0-9._-]", ".", uname.lower()).strip(".") or "approver"
    return {
        "user_id": str(info.get("userId") or info.get("user_id") or ""),
        "username": str(info.get("username") or info.get("name") or jenkins_username),
        "email": str(info.get("email") or (key if "@" in key else "")),
        "full_name": str(info.get("fullName") or info.get("name") or jenkins_username),
        "jenkins_username": jenkins_username,
    }


def sync_pipeline_approval_resources(
    db: Session,
    sub: Subscription,
    user: User,
    pipeline: Pipeline,
    jenkins_client: Optional[JenkinsClient] = None,
) -> Dict[str, Any]:
    approval_steps = _collect_approval_steps(pipeline.pipeline_configuration or {})
    if not approval_steps:
        return {"synced_connectors": [], "synced_approvers": []}

    if jenkins_client is None:
        j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=pipeline.jenkins_instance_id)
        jenkins_client = JenkinsClient(j_cfg)

    synced_connectors: List[str] = []
    approvers_to_sync: Dict[str, Dict[str, str]] = {}

    for step in approval_steps:
        c = step.get("config") or {}
        channel = (c.get("approvalChannel") or "email").lower()

        if channel in ("email", "both"):
            email_conn_id = c.get("emailConnectorId")
            email_conn = (
                db.query(NotificationConnector)
                .filter(
                    NotificationConnector.subscription_id == sub.id,
                    NotificationConnector.connector_type == "email_smtp",
                    NotificationConnector.id == email_conn_id if email_conn_id else NotificationConnector.is_active_smtp.is_(True),
                )
                .first()
            )
            if email_conn and email_conn.id not in synced_connectors:
                sync_connector_to_jenkins(db, sub, user, email_conn.id)
                synced_connectors.append(email_conn.id)

        if channel in ("teams", "both"):
            teams_conn_id = c.get("teamsConnectorId")
            teams_conn = (
                db.query(NotificationConnector)
                .filter(
                    NotificationConnector.subscription_id == sub.id,
                    NotificationConnector.connector_type == "microsoft_teams",
                    NotificationConnector.id == teams_conn_id if teams_conn_id else NotificationConnector.status == "Connected",
                )
                .first()
            )
            if teams_conn and teams_conn.id not in synced_connectors:
                sync_connector_to_jenkins(db, sub, user, teams_conn.id)
                synced_connectors.append(teams_conn.id)

        details_raw = c.get("approverDetails") or []
        detail_map: Dict[str, Dict[str, Any]] = {}
        for item in details_raw:
            if isinstance(item, dict):
                for k in (item.get("jenkinsUsername"), item.get("username"), item.get("name"), item.get("email"), item.get("userId")):
                    if k:
                        detail_map[str(k)] = item
                        detail_map[str(k).lower()] = item

        for raw in (c.get("approvers") or []):
            resolved = _resolve_jenkins_username(str(raw), detail_map)
            j_uname = resolved["jenkins_username"]
            approvers_to_sync[j_uname] = resolved

    synced_approver_names: List[str] = []
    if approvers_to_sync:
        jenkins_client.ensure_approver_users_and_permissions(list(approvers_to_sync.values()))
        now = datetime.now(timezone.utc)
        for j_uname, info in approvers_to_sync.items():
            mapping = (
                db.query(JenkinsApproverMapping)
                .filter(
                    JenkinsApproverMapping.subscription_id == sub.id,
                    JenkinsApproverMapping.jenkins_username == j_uname,
                )
                .first()
            )
            if not mapping:
                mapping = JenkinsApproverMapping(
                    subscription_id=sub.id,
                    user_id=info["user_id"] or None,
                    platform_username=info["username"],
                    email=info["email"] or None,
                    jenkins_username=j_uname,
                    sync_status="SYNCED",
                    last_synced_at=now,
                )
                db.add(mapping)
            else:
                mapping.sync_status = "SYNCED"
                mapping.last_synced_at = now
                if info["email"]:
                    mapping.email = info["email"]
            synced_approver_names.append(j_uname)
        db.commit()

    return {
        "synced_connectors": synced_connectors,
        "synced_approvers": synced_approver_names,
    }
