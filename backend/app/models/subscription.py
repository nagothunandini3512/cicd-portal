import uuid
from datetime import datetime, timezone
from typing import Optional
from sqlalchemy import DateTime, ForeignKey, Index, JSON, String, Text, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Subscription(Base):
    __tablename__ = "subscriptions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"sub-{uuid.uuid4().hex[:12]}")
    user_id: Mapped[str] = mapped_column(String(64), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    plan: Mapped[str] = mapped_column(String(64), default="dedicated-cicd-saas", nullable=False)
    status: Mapped[str] = mapped_column(
        String(32),
        default="PROVISIONING",
        nullable=False,
    )  # PENDING | PROVISIONING | ACTIVE | FAILED | SUSPENDED
    namespace: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)
    infrastructure_id: Mapped[str] = mapped_column(String(128), nullable=False)
    idempotency_key: Mapped[Optional[str]] = mapped_column(String(128), unique=True, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    activated_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    user = relationship("User", back_populates="subscriptions")
    provisioning_tasks = relationship("ProvisioningTask", back_populates="subscription", cascade="all, delete-orphan")
    tool_instances = relationship("ToolInstance", back_populates="subscription", cascade="all, delete-orphan")


class ProvisioningTask(Base):
    __tablename__ = "provisioning_tasks"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"prov_{uuid.uuid4().hex[:14]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    celery_task_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="PENDING", nullable=False)  # PENDING | RUNNING | COMPLETED | FAILED
    current_step: Mapped[str] = mapped_column(String(128), default="subscription_creation", nullable=False)
    steps_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    sanitized_logs: Mapped[str] = mapped_column(Text, default="", nullable=False)
    sanitized_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    subscription = relationship("Subscription", back_populates="provisioning_tasks")


class ToolInstance(Base):
    __tablename__ = "tool_instances"
    __table_args__ = (
        UniqueConstraint("subscription_id", "tool_type", name="uq_subscription_tool_type"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"tool_{uuid.uuid4().hex[:14]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    tool_type: Mapped[str] = mapped_column(String(32), nullable=False)  # jenkins | argocd | sonarqube | nexus | harbor
    instance_name: Mapped[str] = mapped_column(String(128), nullable=False)
    service_url: Mapped[str] = mapped_column(String(512), nullable=False)
    namespace: Mapped[str] = mapped_column(String(128), nullable=False)
    credential_reference: Mapped[str] = mapped_column(String(255), nullable=False)
    version: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="PENDING", nullable=False)  # ACTIVE | DEGRADED | UNAVAILABLE | PENDING
    last_health_check: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    subscription = relationship("Subscription", back_populates="tool_instances")
