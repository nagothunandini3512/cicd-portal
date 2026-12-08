import uuid
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class BuildExecutionSnapshot(Base):
    __tablename__ = "build_execution_snapshots"
    __table_args__ = (
        UniqueConstraint(
            "subscription_id",
            "pipeline_id",
            "branch",
            "build_number",
            name="uq_sub_pipe_branch_build",
        ),
    )

    id: Mapped[str] = mapped_column(
        String(64), primary_key=True, default=lambda: f"bsnap_{uuid.uuid4().hex[:14]}"
    )
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    pipeline_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("pipelines.id", ondelete="CASCADE"), index=True, nullable=False
    )
    execution_record_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    branch: Mapped[str] = mapped_column(String(150), nullable=False)
    build_number: Mapped[int] = mapped_column(Integer, nullable=False)
    commit_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    commit_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    commit_author: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    trigger_type: Mapped[str] = mapped_column(String(64), default="Manual", nullable=False)
    triggered_by: Mapped[str] = mapped_column(String(150), default="jenkins", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="Running", nullable=False)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    ended_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    jenkins_build_url: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    has_sonarqube: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    steps_config_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    wfapi_stages_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    artifacts_index_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    trivy_report_references: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    collected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )


class BuildSonarQubeReport(Base):
    __tablename__ = "build_sonarqube_reports"
    __table_args__ = (
        UniqueConstraint(
            "subscription_id",
            "pipeline_id",
            "branch",
            "build_number",
            "step_key",
            name="uq_sonar_build_step",
        ),
        Index(
            "ix_sonar_reports_lookup",
            "subscription_id",
            "pipeline_id",
            "branch",
            "build_number",
        ),
        Index("ix_sonar_reports_project_analysis", "project_key", "analysis_id"),
    )

    id: Mapped[str] = mapped_column(
        String(64), primary_key=True, default=lambda: f"bsonar_{uuid.uuid4().hex[:14]}"
    )
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    pipeline_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("pipelines.id", ondelete="CASCADE"), index=True, nullable=False
    )
    pipeline_type: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    jenkins_instance_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    jenkins_job_path: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    jenkins_build_url: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    sonarqube_instance_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)

    branch: Mapped[str] = mapped_column(String(150), nullable=False)
    sonar_branch: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    build_number: Mapped[int] = mapped_column(Integer, nullable=False)
    commit_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    step_key: Mapped[str] = mapped_column(String(128), default="default", nullable=False)
    scan_step_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    step_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    step_name: Mapped[str] = mapped_column(String(150), default="SonarQube Scan", nullable=False)

    collection_status: Mapped[str] = mapped_column(
        String(32), default="PENDING", nullable=False
    )
    scanner_status: Mapped[str] = mapped_column(
        String(32), default="UNKNOWN", nullable=False
    )
    qg_status: Mapped[str] = mapped_column(
        String(32), default="NOT_EVALUATED", nullable=False
    )
    qg_name: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    abort_pipeline_on_qg_fail: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)

    project_key: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    project_name: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    ce_task_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    analysis_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    dashboard_url: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    attribution_source: Mapped[str] = mapped_column(String(32), default="none", nullable=False)
    is_snapshot_complete: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    sonarqube_version: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    sonarqube_edition: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    supports_branches: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    supports_new_code: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)

    analyzed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    duration_ms: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    error_detail: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    report_task_metadata_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    overview_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    qg_conditions_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    measures_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    overall_metrics_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    new_code_metrics_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    issue_summary_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    issues_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    hotspots_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    coverage_tree_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    code_tree_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    rules_cache_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    history_snapshot_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    analysis_logs_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)

    collected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )


class BuildSonarQubeIssue(Base):
    __tablename__ = "build_sonarqube_issues"
    __table_args__ = (
        UniqueConstraint("report_id", "issue_key", name="uq_sonar_report_issue_key"),
        Index(
            "ix_sonar_issues_build_scope",
            "subscription_id",
            "pipeline_id",
            "branch",
            "build_number",
        ),
        Index("ix_sonar_issues_filters", "report_id", "severity", "issue_type", "status"),
    )

    id: Mapped[str] = mapped_column(
        String(64), primary_key=True, default=lambda: f"bsissue_{uuid.uuid4().hex[:14]}"
    )
    report_id: Mapped[str] = mapped_column(
        String(64),
        ForeignKey("build_sonarqube_reports.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    pipeline_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("pipelines.id", ondelete="CASCADE"), index=True, nullable=False
    )
    branch: Mapped[str] = mapped_column(String(150), nullable=False)
    build_number: Mapped[int] = mapped_column(Integer, nullable=False)

    issue_key: Mapped[str] = mapped_column(String(128), nullable=False)
    rule: Mapped[str] = mapped_column(String(150), index=True, nullable=False)
    severity: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    issue_type: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    software_quality: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    impact_severity: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    status: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    resolution: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)

    component: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    file_path: Mapped[Optional[str]] = mapped_column(String(512), index=True, nullable=True)
    line: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    message: Mapped[str] = mapped_column(Text, default="", nullable=False)
    effort: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    debt: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    author: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    creation_date: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)

    tags_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    flows_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    text_range_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    raw_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class BuildTrivyReport(Base):
    __tablename__ = "build_trivy_reports"
    __table_args__ = (
        UniqueConstraint(
            "subscription_id",
            "pipeline_id",
            "branch",
            "build_number",
            "scan_type",
            name="uq_trivy_build_scan_type",
        ),
    )

    id: Mapped[str] = mapped_column(
        String(64), primary_key=True, default=lambda: f"btrivy_{uuid.uuid4().hex[:14]}"
    )
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    pipeline_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("pipelines.id", ondelete="CASCADE"), index=True, nullable=False
    )
    branch: Mapped[str] = mapped_column(String(150), nullable=False)
    build_number: Mapped[int] = mapped_column(Integer, nullable=False)
    commit_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    scan_type: Mapped[str] = mapped_column(String(24), default="fs", nullable=False)
    target: Mapped[str] = mapped_column(String(512), default=".", nullable=False)
    image_digest: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    report_artifact_path: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    summary_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    vulnerabilities_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    misconfigurations_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    secrets_redacted_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    raw_source: Mapped[str] = mapped_column(String(48), default="jenkins_artifact", nullable=False)
    collected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )
