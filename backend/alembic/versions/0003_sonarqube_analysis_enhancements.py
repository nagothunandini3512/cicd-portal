"""Add build-specific SonarQube provenance columns and indexed issues table

Revision ID: 0003_sonarqube_analysis_enhancements
Revises: 0002_build_reports
Create Date: 2026-12-03 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0003_sonarqube_analysis_enhancements"
down_revision: Union[str, None] = "0002_build_reports"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if inspector.has_table("build_sonarqube_reports"):
        existing_cols = {col["name"] for col in inspector.get_columns("build_sonarqube_reports")}
        columns_to_add = [
            ("pipeline_type", sa.Column("pipeline_type", sa.String(32), nullable=True)),
            ("jenkins_instance_id", sa.Column("jenkins_instance_id", sa.String(64), nullable=True)),
            ("jenkins_job_path", sa.Column("jenkins_job_path", sa.String(255), nullable=True)),
            ("jenkins_build_url", sa.Column("jenkins_build_url", sa.String(512), nullable=True)),
            ("sonarqube_instance_id", sa.Column("sonarqube_instance_id", sa.String(64), nullable=True)),
            ("sonar_branch", sa.Column("sonar_branch", sa.String(150), nullable=True)),
            ("scan_step_id", sa.Column("scan_step_id", sa.String(128), nullable=True)),
            (
                "abort_pipeline_on_qg_fail",
                sa.Column("abort_pipeline_on_qg_fail", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            ),
            (
                "attribution_source",
                sa.Column("attribution_source", sa.String(32), nullable=False, server_default="none"),
            ),
            (
                "is_snapshot_complete",
                sa.Column("is_snapshot_complete", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            ),
            ("report_task_metadata_json", sa.Column("report_task_metadata_json", sa.JSON(), nullable=True)),
            ("overall_metrics_json", sa.Column("overall_metrics_json", sa.JSON(), nullable=True)),
            ("new_code_metrics_json", sa.Column("new_code_metrics_json", sa.JSON(), nullable=True)),
            ("issue_summary_json", sa.Column("issue_summary_json", sa.JSON(), nullable=True)),
        ]
        for col_name, col_def in columns_to_add:
            if col_name not in existing_cols:
                op.add_column("build_sonarqube_reports", col_def)

        existing_indexes = {idx["name"] for idx in inspector.get_indexes("build_sonarqube_reports")}
        if "ix_sonar_reports_lookup" not in existing_indexes:
            op.create_index(
                "ix_sonar_reports_lookup",
                "build_sonarqube_reports",
                ["subscription_id", "pipeline_id", "branch", "build_number"],
            )
        if "ix_sonar_reports_project_analysis" not in existing_indexes:
            op.create_index(
                "ix_sonar_reports_project_analysis",
                "build_sonarqube_reports",
                ["project_key", "analysis_id"],
            )

    if not inspector.has_table("build_sonarqube_issues"):
        op.create_table(
            "build_sonarqube_issues",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column(
                "report_id",
                sa.String(64),
                sa.ForeignKey("build_sonarqube_reports.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "subscription_id",
                sa.String(64),
                sa.ForeignKey("subscriptions.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "pipeline_id",
                sa.String(64),
                sa.ForeignKey("pipelines.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("branch", sa.String(150), nullable=False),
            sa.Column("build_number", sa.Integer(), nullable=False),
            sa.Column("issue_key", sa.String(128), nullable=False),
            sa.Column("rule", sa.String(150), nullable=False),
            sa.Column("severity", sa.String(32), nullable=True),
            sa.Column("issue_type", sa.String(64), nullable=True),
            sa.Column("software_quality", sa.String(64), nullable=True),
            sa.Column("impact_severity", sa.String(32), nullable=True),
            sa.Column("status", sa.String(64), nullable=True),
            sa.Column("resolution", sa.String(64), nullable=True),
            sa.Column("component", sa.String(512), nullable=True),
            sa.Column("file_path", sa.String(512), nullable=True),
            sa.Column("line", sa.Integer(), nullable=True),
            sa.Column("message", sa.Text(), nullable=False),
            sa.Column("effort", sa.String(64), nullable=True),
            sa.Column("debt", sa.String(64), nullable=True),
            sa.Column("author", sa.String(150), nullable=True),
            sa.Column("creation_date", sa.String(64), nullable=True),
            sa.Column("tags_json", sa.JSON(), nullable=False),
            sa.Column("flows_json", sa.JSON(), nullable=False),
            sa.Column("text_range_json", sa.JSON(), nullable=False),
            sa.Column("raw_json", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("report_id", "issue_key", name="uq_sonar_report_issue_key"),
        )
        op.create_index("ix_build_sonarqube_issues_report_id", "build_sonarqube_issues", ["report_id"])
        op.create_index("ix_build_sonarqube_issues_subscription_id", "build_sonarqube_issues", ["subscription_id"])
        op.create_index("ix_build_sonarqube_issues_pipeline_id", "build_sonarqube_issues", ["pipeline_id"])
        op.create_index("ix_build_sonarqube_issues_rule", "build_sonarqube_issues", ["rule"])
        op.create_index("ix_build_sonarqube_issues_file_path", "build_sonarqube_issues", ["file_path"])
        op.create_index(
            "ix_sonar_issues_build_scope",
            "build_sonarqube_issues",
            ["subscription_id", "pipeline_id", "branch", "build_number"],
        )
        op.create_index(
            "ix_sonar_issues_filters",
            "build_sonarqube_issues",
            ["report_id", "severity", "issue_type", "status"],
        )


def downgrade() -> None:
    op.drop_table("build_sonarqube_issues")
