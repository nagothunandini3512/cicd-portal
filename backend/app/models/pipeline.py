import uuid
from datetime import datetime, timezone
from typing import Optional
from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Integer, JSON, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class GitHubConnection(Base):
    __tablename__ = "github_connections"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"ghconn_{uuid.uuid4().hex[:14]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    connection_name: Mapped[str] = mapped_column(String(128), nullable=False)
    authentication_type: Mapped[str] = mapped_column(String(32), default="pat", nullable=False)  # pat | github_app
    credential_reference: Mapped[str] = mapped_column(String(255), nullable=False)
    installation_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    github_username: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    scopes_summary: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    connection_status: Mapped[str] = mapped_column(String(32), default="Connected", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class Pipeline(Base):
    __tablename__ = "pipelines"
    __table_args__ = (
        UniqueConstraint("subscription_id", "identifier", name="uq_sub_pipeline_identifier"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"pipe_{uuid.uuid4().hex[:14]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    jenkins_instance_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("tool_instances.id", ondelete="RESTRICT"), index=True, nullable=False
    )
    pipeline_name: Mapped[str] = mapped_column(String(150), nullable=False)
    identifier: Mapped[str] = mapped_column(String(150), nullable=False)
    pipeline_type: Mapped[str] = mapped_column(String(32), default="SingleBranch", nullable=False)  # SingleBranch | Multibranch
    repository_url: Mapped[str] = mapped_column(String(512), nullable=False)
    branch_configuration: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    jenkinsfile_path: Mapped[str] = mapped_column(String(255), default="Jenkinsfile", nullable=False)
    jenkins_job_path: Mapped[str] = mapped_column(String(255), nullable=False)
    github_connection_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("github_connections.id", ondelete="SET NULL"), nullable=True
    )
    trigger_configuration: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    pipeline_configuration: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="PROVISIONING", nullable=False)  # PROVISIONING | READY | PENDING_PR | CONFLICT | FAILED
    pull_request_url: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class PipelineCreationTask(Base):
    __tablename__ = "pipeline_creation_tasks"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"ptask_{uuid.uuid4().hex[:14]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    pipeline_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("pipelines.id", ondelete="CASCADE"), index=True, nullable=False
    )
    celery_task_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    current_step: Mapped[str] = mapped_column(String(128), default="validating_subscription", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="PENDING", nullable=False)  # PENDING | RUNNING | COMPLETED | FAILED | CONFLICT | PENDING_PR
    steps_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    metadata_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class PipelineExecutionRecord(Base):
    __tablename__ = "pipeline_executions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"exec_{uuid.uuid4().hex[:14]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    pipeline_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("pipelines.id", ondelete="CASCADE"), index=True, nullable=False
    )
    jenkins_instance_id: Mapped[str] = mapped_column(String(64), nullable=False)
    build_number: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    queue_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    branch: Mapped[str] = mapped_column(String(150), default="main", nullable=False)
    trigger_type: Mapped[str] = mapped_column(String(64), default="Manual", nullable=False)
    triggered_by: Mapped[str] = mapped_column(String(150), nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="Pending", nullable=False)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    ended_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class WebhookMapping(Base):
    __tablename__ = "webhook_mappings"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"wh_{uuid.uuid4().hex[:16]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    repository_id: Mapped[str] = mapped_column(String(255), index=True, nullable=False)  # owner/repo
    pipeline_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("pipelines.id", ondelete="CASCADE"), index=True, nullable=False
    )
    github_webhook_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    webhook_secret_reference: Mapped[str] = mapped_column(String(255), nullable=False)
    jenkins_instance_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("tool_instances.id", ondelete="RESTRICT"), nullable=False
    )
    events_json: Mapped[list] = mapped_column(JSON, default=lambda: ["push", "pull_request"], nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="ACTIVE", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class WebhookDelivery(Base):
    __tablename__ = "webhook_deliveries"
    __table_args__ = (
        UniqueConstraint("webhook_mapping_id", "delivery_id", name="uq_webhook_delivery_id"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"whdel_{uuid.uuid4().hex[:14]}")
    webhook_mapping_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("webhook_mappings.id", ondelete="CASCADE"), index=True, nullable=False
    )
    subscription_id: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    delivery_id: Mapped[str] = mapped_column(String(128), nullable=False)
    event_type: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="ACCEPTED", nullable=False)  # ACCEPTED | FORWARDED | FAILED | IGNORED
    target_jenkins_url: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    response_code: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    forwarded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class StageTemplateRecord(Base):
    __tablename__ = "stage_templates"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"stpl_{uuid.uuid4().hex[:14]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    identifier: Mapped[str] = mapped_column(String(150), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    application_type: Mapped[str] = mapped_column(String(64), default="WebApplication", nullable=False)
    infra_provider: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    stages_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    is_built_in: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class WorkspaceStateRecord(Base):
    __tablename__ = "workspace_states"

    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), primary_key=True
    )
    projects_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    connectors_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    secrets_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    triggers_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    environments_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    infrastructures_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    activities_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class PublishedArtifactRecord(Base):
    __tablename__ = "published_artifacts"
    __table_args__ = (
        UniqueConstraint(
            "subscription_id",
            "pipeline_id",
            "branch",
            "build_number",
            "repository",
            "group_id",
            "artifact_id",
            "version",
            "primary_asset_id",
            name="uq_published_artifact_build_asset",
        ),
    )

    id: Mapped[str] = mapped_column(
        String(64), primary_key=True, default=lambda: f"art_{uuid.uuid4().hex[:14]}"
    )
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    pipeline_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("pipelines.id", ondelete="CASCADE"), index=True, nullable=False
    )
    branch: Mapped[str] = mapped_column(String(150), default="main", index=True, nullable=False)
    build_number: Mapped[int] = mapped_column(Integer, index=True, nullable=False)
    commit_sha: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    repository: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    format: Mapped[str] = mapped_column(String(64), default="maven2", nullable=False)
    group_id: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    artifact_id: Mapped[str] = mapped_column(String(255), index=True, nullable=False)
    version: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    resolved_version: Mapped[Optional[str]] = mapped_column(String(160), nullable=True)
    is_snapshot: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    component_id: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    asset_ids_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    primary_asset_id: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    primary_artifact_name: Mapped[str] = mapped_column(String(255), nullable=False)
    packaging: Mapped[str] = mapped_column(String(32), default="JAR", nullable=False)
    file_size_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    artifact_urls_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    primary_download_url: Mapped[Optional[str]] = mapped_column(String(1024), nullable=True)
    checksums_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    assets_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    published_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )
