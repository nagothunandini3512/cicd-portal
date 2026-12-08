from typing import Optional
from fastapi import HTTPException, status
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.subscription import ProvisioningTask, Subscription
from app.models.user import User
from app.schemas.auth import AuthResponse, MeResponse, RegisterRequest, SubscriptionSummary, UserSummary
from app.security import create_access_token, hash_password, verify_password

settings = get_settings()


def _build_subscription_summary(db: Session, sub: Optional[Subscription]) -> Optional[SubscriptionSummary]:
    if not sub:
        return None
    latest_task = (
        db.query(ProvisioningTask)
        .filter(ProvisioningTask.subscription_id == sub.id)
        .order_by(ProvisioningTask.created_at.desc())
        .first()
    )
    return SubscriptionSummary(
        id=sub.id,
        plan=sub.plan,
        status=sub.status,
        namespace=sub.namespace,
        created_at=sub.created_at,
        activated_at=sub.activated_at,
        latest_task_id=latest_task.id if latest_task else None,
        latest_task_status=latest_task.status if latest_task else None,
        latest_task_error=latest_task.sanitized_error if latest_task else None,
    )


def compute_redirect_target(sub_summary: Optional[SubscriptionSummary]) -> str:
    if not sub_summary:
        return "/subscribe"
    if sub_summary.status == "ACTIVE":
        return "/pipelines"
    if sub_summary.status in ("PROVISIONING", "PENDING", "FAILED") and sub_summary.latest_task_id:
        return f"/provisioning/{sub_summary.latest_task_id}"
    return "/subscribe"


def _to_user_summary(user: User) -> UserSummary:
    return UserSummary(
        id=user.id,
        username=user.username,
        email=user.email,
        full_name=user.full_name,
        organization=user.organization,
        role=user.role,
        created_at=user.created_at,
    )


def register_customer(db: Session, req: RegisterRequest) -> AuthResponse:
    username_norm = req.username.strip().lower()
    email_norm = req.email.strip().lower()

    existing = (
        db.query(User)
        .filter(or_(User.username == username_norm, User.email == email_norm))
        .first()
    )
    if existing:
        if existing.username == username_norm:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Username is already registered.",
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email address is already registered.",
        )

    user = User(
        username=username_norm,
        email=email_norm,
        password_hash=hash_password(req.password),
        full_name=req.full_name.strip(),
        organization=req.organization.strip(),
        role="customer",
        is_active=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    token, _jti, expires_at = create_access_token(user.id, user.username, user.role)
    return AuthResponse(
        access_token=token,
        expires_at=expires_at,
        user=_to_user_summary(user),
        subscription=None,
        redirect_to="/subscribe",
    )


def authenticate_user(db: Session, username_or_email: str, password: str) -> AuthResponse:
    ident = username_or_email.strip().lower()
    user = (
        db.query(User)
        .filter(or_(User.username == ident, User.email == ident))
        .first()
    )
    if not user or not verify_password(password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password.",
        )
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is disabled.",
        )

    sub = (
        db.query(Subscription)
        .filter(Subscription.user_id == user.id)
        .order_by(Subscription.created_at.desc())
        .first()
    )
    sub_summary = _build_subscription_summary(db, sub)
    token, _jti, expires_at = create_access_token(user.id, user.username, user.role)
    return AuthResponse(
        access_token=token,
        expires_at=expires_at,
        user=_to_user_summary(user),
        subscription=sub_summary,
        redirect_to="/admin" if user.role == "admin" and not sub_summary else compute_redirect_target(sub_summary),
    )


def get_me_payload(db: Session, user: User) -> MeResponse:
    sub = (
        db.query(Subscription)
        .filter(Subscription.user_id == user.id)
        .order_by(Subscription.created_at.desc())
        .first()
    )
    sub_summary = _build_subscription_summary(db, sub)
    return MeResponse(
        user=_to_user_summary(user),
        subscription=sub_summary,
        redirect_to="/admin" if user.role == "admin" and not sub_summary else compute_redirect_target(sub_summary),
    )


def ensure_configured_admin(db: Session) -> None:
    if not (settings.PLATFORM_ADMIN_USERNAME and settings.PLATFORM_ADMIN_EMAIL and settings.PLATFORM_ADMIN_PASSWORD):
        return
    uname = settings.PLATFORM_ADMIN_USERNAME.strip().lower()
    existing = db.query(User).filter(User.username == uname).first()
    if existing:
        return
    admin_user = User(
        username=uname,
        email=settings.PLATFORM_ADMIN_EMAIL.strip().lower(),
        password_hash=hash_password(settings.PLATFORM_ADMIN_PASSWORD),
        full_name="Platform Administrator",
        organization="Platform Operations",
        role="admin",
        is_active=True,
    )
    db.add(admin_user)
    db.commit()
