"""Add build execution snapshots and SonarQube reports

Revision ID: 0002_build_reports
Revises: 0001_initial_schema
Create Date: 2026-12-02 09:00:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "0002_build_reports"
down_revision: Union[str, None] = "0002_published_artifacts"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    existing_exec_cols = {col["name"] for col in inspector.get_columns("pipeline_executions")}
    if "commit_id" not in existing_exec_cols:
        op.add_column("pipeline_executions", sa.Column("commit_id", sa.String(128), nullable=True))
    if "commit_message" not in existing_exec_cols:
        op.add_column("pipeline_executions", sa.Column("commit_message", sa.Text(), nullable=True))

    if inspector.has_table("build_execution_snapshots"):
        return

    op.create_table(
        "build_execution_snapshots",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("pipeline_id", sa.String(64), sa.ForeignKey("pipelines.id", ondelete="CASCADE"), nullable=False),
        sa.Column("execution_record_id", sa.String(64), nullable=True),
        sa.Column("branch", sa.String(150), nullable=False),
        sa.Column("build_number", sa.Integer(), nullable=False),
        sa.Column("commit_id", sa.String(128), nullable=True),
        sa.Column("commit_message", sa.Text(), nullable=True),
        sa.Column("commit_author", sa.String(150), nullable=True),
        sa.Column("trigger_type", sa.String(64), nullable=False, server_default="Manual"),
        sa.Column("triggered_by", sa.String(150), nullable=False, server_default="jenkins"),
        sa.Column("status", sa.String(32), nullable=False, server_default="Running"),
        sa.Column("duration_ms", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("jenkins_build_url", sa.String(512), nullable=True),
        sa.Column("has_sonarqube", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("steps_config_json", sa.JSON(), nullable=False),
        sa.Column("wfapi_stages_json", sa.JSON(), nullable=False),
        sa.Column("artifacts_index_json", sa.JSON(), nullable=False),
        sa.Column("collected_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("subscription_id", "pipeline_id", "branch", "build_number", name="uq_sub_pipe_branch_build"),
    )
    op.create_index("ix_build_execution_snapshots_subscription_id", "build_execution_snapshots", ["subscription_id"])
    op.create_index("ix_build_execution_snapshots_pipeline_id", "build_execution_snapshots", ["pipeline_id"])

    op.create_table(
        "build_sonarqube_reports",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("pipeline_id", sa.String(64), sa.ForeignKey("pipelines.id", ondelete="CASCADE"), nullable=False),
        sa.Column("branch", sa.String(150), nullable=False),
        sa.Column("build_number", sa.Integer(), nullable=False),
        sa.Column("commit_id", sa.String(128), nullable=True),
        sa.Column("step_key", sa.String(128), nullable=False, server_default="default"),
        sa.Column("step_index", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("step_name", sa.String(150), nullable=False, server_default="SonarQube Scan"),
        sa.Column("collection_status", sa.String(32), nullable=False, server_default="PENDING"),
        sa.Column("scanner_status", sa.String(32), nullable=False, server_default="UNKNOWN"),
        sa.Column("qg_status", sa.String(32), nullable=False, server_default="NOT_EVALUATED"),
        sa.Column("qg_name", sa.String(150), nullable=True),
        sa.Column("project_key", sa.String(255), nullable=True),
        sa.Column("project_name", sa.String(255), nullable=True),
        sa.Column("ce_task_id", sa.String(128), nullable=True),
        sa.Column("analysis_id", sa.String(128), nullable=True),
        sa.Column("dashboard_url", sa.String(512), nullable=True),
        sa.Column("sonarqube_version", sa.String(64), nullable=True),
        sa.Column("sonarqube_edition", sa.String(64), nullable=True),
        sa.Column("supports_branches", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("supports_new_code", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("analyzed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("duration_ms", sa.Integer(), nullable=True),
        sa.Column("error_detail", sa.Text(), nullable=True),
        sa.Column("overview_json", sa.JSON(), nullable=False),
        sa.Column("qg_conditions_json", sa.JSON(), nullable=False),
        sa.Column("measures_json", sa.JSON(), nullable=False),
        sa.Column("issues_json", sa.JSON(), nullable=False),
        sa.Column("hotspots_json", sa.JSON(), nullable=False),
        sa.Column("coverage_tree_json", sa.JSON(), nullable=False),
        sa.Column("code_tree_json", sa.JSON(), nullable=False),
        sa.Column("rules_cache_json", sa.JSON(), nullable=False),
        sa.Column("history_snapshot_json", sa.JSON(), nullable=False),
        sa.Column("analysis_logs_json", sa.JSON(), nullable=False),
        sa.Column("collected_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("subscription_id", "pipeline_id", "branch", "build_number", "step_key", name="uq_sonar_build_step"),
    )
    op.create_index("ix_build_sonarqube_reports_subscription_id", "build_sonarqube_reports", ["subscription_id"])
    op.create_index("ix_build_sonarqube_reports_pipeline_id", "build_sonarqube_reports", ["pipeline_id"])


def downgrade() -> None:
    op.drop_table("build_sonarqube_reports")
    op.drop_table("build_execution_snapshots")
    op.drop_column("pipeline_executions", "commit_message")
    op.drop_column("pipeline_executions", "commit_id")
