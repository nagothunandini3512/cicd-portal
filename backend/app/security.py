import ipaddress
import os
import re
import socket
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import get_db

settings = get_settings()
ph = PasswordHasher(time_cost=2, memory_cost=65536, parallelism=2)
bearer_scheme = HTTPBearer(auto_error=False)

# In-memory revoked JTIs fallback when Redis is unavailable (e.g. unit tests)
_REVOKED_JTIS_LOCAL: set[str] = set()

_SECRET_PATTERNS = [
    re.compile(r"(ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|gho_[A-Za-z0-9]{10,})"),
    re.compile(r"(Bearer\s+[A-Za-z0-9\-._~+/]+=*)", re.IGNORECASE),
    re.compile(r"(Basic\s+[A-Za-z0-9+/=]{8,})", re.IGNORECASE),
    re.compile(
        r"((?:password|passwd|token|secret|api_key|apikey|private_key|ansible_ssh_pass|vault_password)\s*[:=]\s*['\"]?)([^\s'\",;]+)",
        re.IGNORECASE,
    ),
    re.compile(r"-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----"),
]
_IPV4_RE = re.compile(r"\b(?:10|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b")


def hash_password(plain_password: str) -> str:
    return ph.hash(plain_password)


def verify_password(plain_password: str, password_hash: str) -> bool:
    try:
        return ph.verify(password_hash, plain_password)
    except VerifyMismatchError:
        return False
    except Exception:
        return False


def mask_secret(value: str, visible_tail: int = 4) -> str:
    cleaned = (value or "").strip()
    if not cleaned:
        return "••••••••"
    if len(cleaned) <= visible_tail:
        return "••••••••"
    return f"{'•' * 12}{cleaned[-visible_tail:]}"


def sanitize_log_line(line: str, mask_private_ips: bool = True) -> str:
    if not line:
        return ""
    sanitized = line
    for idx, pat in enumerate(_SECRET_PATTERNS):
        if idx == 2 or idx == 1:
            sanitized = pat.sub("[REDACTED_AUTH]", sanitized)
        elif idx == 3:
            sanitized = pat.sub(r"\1[REDACTED]", sanitized)
        else:
            sanitized = pat.sub("[REDACTED_SECRET]", sanitized)
    if mask_private_ips:
        sanitized = _IPV4_RE.sub("[INTERNAL_HOST]", sanitized)
    return sanitized


def create_access_token(user_id: str, username: str, role: str) -> tuple[str, str, datetime]:
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    jti = str(uuid.uuid4())
    payload = {
        "sub": user_id,
        "username": username,
        "role": role,
        "jti": jti,
        "iat": int(now.timestamp()),
        "exp": int(expires_at.timestamp()),
    }
    token = jwt.encode(payload, settings.jwt_signing_key, algorithm=settings.JWT_ALGORITHM)
    return token, jti, expires_at


def revoke_jti(jti: str, exp_timestamp: Optional[int] = None) -> None:
    _REVOKED_JTIS_LOCAL.add(jti)
    try:
        import redis

        r = redis.from_url(settings.REDIS_URL, socket_connect_timeout=1)
        ttl = max(60, (exp_timestamp or 0) - int(datetime.now(timezone.utc).timestamp()))
        r.setex(f"revoked_jti:{jti}", ttl, "1")
    except Exception:
        pass


def is_jti_revoked(jti: str) -> bool:
    if jti in _REVOKED_JTIS_LOCAL:
        return True
    try:
        import redis

        r = redis.from_url(settings.REDIS_URL, socket_connect_timeout=1)
        return bool(r.exists(f"revoked_jti:{jti}"))
    except Exception:
        return False


def decode_access_token(token: str) -> dict:
    try:
        payload = jwt.decode(
            token,
            settings.jwt_signing_key,
            algorithms=[settings.JWT_ALGORITHM],
        )
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired. Please log in again.",
        )
    except jwt.InvalidTokenError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token.",
        )

    jti = payload.get("jti")
    if not jti or is_jti_revoked(jti):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session has been logged out or revoked.",
        )
    return payload


def extract_token_from_request(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials],
) -> tuple[Optional[str], bool]:
    if credentials and credentials.credentials:
        return credentials.credentials, False
    cookie_token = request.cookies.get(settings.SESSION_COOKIE_NAME)
    if cookie_token:
        return cookie_token, True
    return None, False


def enforce_cookie_csrf(request: Request) -> None:
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        origin = request.headers.get("origin")
        x_req = request.headers.get("x-requested-with")
        if origin:
            if origin not in settings.cors_origin_list and origin != settings.PUBLIC_BASE_URL:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="CSRF origin validation failed.",
                )
        elif not x_req:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Missing X-Requested-With header for cookie-authenticated mutation.",
            )


def get_current_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Session = Depends(get_db),
):
    from app.models.user import User

    token, used_cookie = extract_token_from_request(request, credentials)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
        )
    if used_cookie:
        enforce_cookie_csrf(request)

    payload = decode_access_token(token)
    user_id = payload.get("sub")
    user = db.query(User).filter(User.id == user_id, User.is_active.is_(True)).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account not found or inactive.",
        )
    request.state.token_payload = payload
    return user


def require_platform_admin(current_user=Depends(get_current_user)):
    if current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Platform administrator access required.",
        )
    return current_user


def require_active_subscription(
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    from app.models.subscription import Subscription

    sub = (
        db.query(Subscription)
        .filter(Subscription.user_id == current_user.id)
        .order_by(Subscription.created_at.desc())
        .first()
    )
    if not sub or sub.status != "ACTIVE":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="An active subscription is required to access the CI/CD workspace.",
        )
    return sub


def validate_external_url(url: str, allow_http: bool = True, allow_private: bool = False) -> str:
    parsed = urlparse((url or "").strip())
    allowed_schemes = ("https", "http") if allow_http else ("https",)
    if parsed.scheme not in allowed_schemes or not parsed.netloc or not parsed.hostname:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid URL scheme or hostname.",
        )

    host = parsed.hostname.lower()
    if not allow_private:
        if host in ("localhost", "127.0.0.1", "::1", "0.0.0.0", "169.254.169.254"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Loopback and metadata hostnames are not permitted.",
            )
        try:
            ip_obj = ipaddress.ip_address(host)
            if (
                ip_obj.is_private
                or ip_obj.is_loopback
                or ip_obj.is_link_local
                or ip_obj.is_multicast
                or ip_obj.is_reserved
            ):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Private or reserved IP addresses are not permitted.",
                )
        except ValueError:
            # Domain name: verify DNS resolution does not point to loopback/metadata if resolvable
            try:
                infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
                for info in infos:
                    resolved_ip = ipaddress.ip_address(info[4][0])
                    if resolved_ip.is_loopback or resolved_ip.is_link_local or resolved_ip.is_private:
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail="Hostname resolves to a restricted internal network address.",
                        )
            except socket.gaierror:
                # Allow DNS resolution failures to be surfaced cleanly by the HTTP client later
                pass
    return url.strip()


def confine_path(base_dir: str, relative_or_child: str) -> Path:
    base = Path(base_dir).resolve()
    candidate = (base / relative_or_child).resolve() if not os.path.isabs(relative_or_child) else Path(relative_or_child).resolve()
    if candidate != base and base not in candidate.parents:
        raise ValueError(f"Path '{relative_or_child}' escapes allowed directory '{base_dir}'.")
    return candidate
