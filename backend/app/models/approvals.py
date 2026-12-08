import uuid
from datetime import datetime, timezone
from typing import Optional
from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, JSON, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class NotificationConnector(Base):
    __tablename__ = "notification_connectors"
    __table_args__ = (
        UniqueConstraint("subscription_id", "identifier", name="uq_sub_nconn_identifier"),
    )

    id: Mapped[str] = mapped_column(
        String(64), primary_key=True, default=lambda: f"nconn_{uuid.uuid4().hex[:14]}"
    )
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    jenkins_instance_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("tool_instances.id", ondelete="SET NULL"), index=True, nullable=True
    )
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    identifier: Mapped[str] = mapped_column(String(150), nullable=False)
    connector_type: Mapped[str] = mapped_column(String(32), nullable=False)  # email_smtp | microsoft_teams
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)

    # Non-secret Email SMTP configuration
    smtp_host: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    smtp_port: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    auth_type: Mapped[str] = mapped_column(String(32), default="None", nullable=False)
    smtp_username: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    from_email: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    from_name: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    security_mode: Mapped[str] = mapped_column(String(24), default="STARTTLS", nullable=False)  # None | STARTTLS | SSL
    test_recipient: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    is_active_smtp: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    # Non-secret Microsoft Teams configuration
    team_name: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    channel_name: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    webhook_host_hint: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    custom_header_name: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)

    # Encrypted secret storage & Jenkins sync state
    credential_reference: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    jenkins_credential_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="Unverified", nullable=False)  # Connected | Failed | Unverified
    jenkins_sync_status: Mapped[str] = mapped_column(String(32), default="NOT_SYNCED", nullable=False)  # NOT_SYNCED | SYNCED | FAILED
    jenkins_sync_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    last_tested_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    last_synced_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )


class BuildApprovalRecord(Base):
    __tablename__ = "build_approval_records"
    __table_args__ = (
        UniqueConstraint(
            "subscription_id",
            "pipeline_id",
            "branch",
            "build_number",
            "stage_name",
            name="uq_build_approval_gate",
        ),
    )

    id: Mapped[str] = mapped_column(
        String(64), primary_key=True, default=lambda: f"appr_{uuid.uuid4().hex[:14]}"
    )
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    pipeline_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("pipelines.id", ondelete="CASCADE"), index=True, nullable=False
    )
    branch: Mapped[str] = mapped_column(String(150), default="main", index=True, nullable=False)
    build_number: Mapped[int] = mapped_column(Integer, index=True, nullable=False)
    stage_name: Mapped[str] = mapped_column(String(180), nullable=False)
    approval_name: Mapped[str] = mapped_column(String(180), nullable=False)
    jenkins_input_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    access_mode: Mapped[str] = mapped_column(String(32), default="native_jenkins", nullable=False)  # native_jenkins | platform
    approval_channel: Mapped[str] = mapped_column(String(32), default="email", nullable=False)  # email | teams | both
    approval_policy: Mapped[str] = mapped_column(String(32), default="Any", nullable=False)  # Any | All | MinimumN
    min_approvals: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    authorized_approvers_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    approvals_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    notification_status_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    rejection_strategy: Mapped[str] = mapped_column(String(32), default="Abort", nullable=False)
    timeout_behavior: Mapped[str] = mapped_column(String(32), default="Abort", nullable=False)
    timeout_minutes: Mapped[int] = mapped_column(Integer, default=1440, nullable=False)
    status: Mapped[str] = mapped_column(
        String(32), default="WaitingApproval", index=True, nullable=False
    )  # WaitingApproval | Approved | Rejected | TimedOut | Aborted
    jenkins_proceed_url: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    jenkins_abort_url: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    decided_by: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    decided_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )


class JenkinsApproverMapping(Base):
    __tablename__ = "jenkins_approver_mappings"
    __table_args__ = (
        UniqueConstraint("subscription_id", "jenkins_username", name="uq_sub_jenkins_approver"),
    )

    id: Mapped[str] = mapped_column(
        String(64), primary_key=True, default=lambda: f"japr_{uuid.uuid4().hex[:14]}"
    )
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    user_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    platform_username: Mapped[str] = mapped_column(String(128), nullable=False)
    email: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    jenkins_username: Mapped[str] = mapped_column(String(128), nullable=False)
    permissions_json: Mapped[list] = mapped_column(
        JSON,
        default=lambda: ["Overall/Read", "Job/Read", "Job/Build", "Job/Cancel"],
        nullable=False,
    )
    sync_status: Mapped[str] = mapped_column(String(32), default="PENDING", nullable=False)  # PENDING | SYNCED | FAILED
    last_synced_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )
