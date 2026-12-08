"""Add AI Copilot tables, build Trivy reports, and extended build snapshot columns

Revision ID: 0003_ai_copilot
Revises: 0002_build_reports, 0002_published_artifacts
Create Date: 2026-12-03 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0003_ai_copilot"
down_revision: Union[str, Sequence[str], None] = ("0002_build_reports", "0002_published_artifacts")
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _add_col_if_missing(table: str, col: sa.Column) -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if insp.has_table(table):
        existing = {c["name"] for c in insp.get_columns(table)}
        if col.name not in existing:
            op.add_column(table, col)


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    for col in [
        sa.Column("sonarqube_project_key", sa.String(255), nullable=True),
        sa.Column("sonarqube_ce_task_id", sa.String(128), nullable=True),
        sa.Column("sonarqube_analysis_id", sa.String(128), nullable=True),
        sa.Column("sonarqube_snapshot_reference", sa.String(128), nullable=True),
        sa.Column("nexus_artifact_coordinates", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("nexus_asset_references", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("trivy_report_references", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("harbor_image_tag", sa.String(255), nullable=True),
        sa.Column("harbor_image_digest", sa.String(255), nullable=True),
    ]:
        _add_col_if_missing("build_execution_snapshots", col)

    if not insp.has_table("build_trivy_reports"):
        op.create_table(
            "build_trivy_reports",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("pipeline_id", sa.String(64), sa.ForeignKey("pipelines.id", ondelete="CASCADE"), nullable=False),
            sa.Column("branch", sa.String(150), nullable=False),
            sa.Column("build_number", sa.Integer(), nullable=False),
            sa.Column("commit_id", sa.String(128), nullable=True),
            sa.Column("scan_type", sa.String(24), nullable=False, server_default="fs"),
            sa.Column("target", sa.String(512), nullable=False, server_default="."),
            sa.Column("image_digest", sa.String(255), nullable=True),
            sa.Column("report_artifact_path", sa.String(512), nullable=True),
            sa.Column("summary_json", sa.JSON(), nullable=False),
            sa.Column("vulnerabilities_json", sa.JSON(), nullable=False),
            sa.Column("misconfigurations_json", sa.JSON(), nullable=False),
            sa.Column("secrets_redacted_json", sa.JSON(), nullable=False),
            sa.Column("raw_source", sa.String(48), nullable=False, server_default="jenkins_artifact"),
            sa.Column("collected_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("subscription_id", "pipeline_id", "branch", "build_number", "scan_type", name="uq_trivy_build_scan_type"),
        )
        op.create_index("ix_build_trivy_reports_subscription_id", "build_trivy_reports", ["subscription_id"])
        op.create_index("ix_build_trivy_reports_pipeline_id", "build_trivy_reports", ["pipeline_id"])

    if not insp.has_table("ai_conversations"):
        op.create_table(
            "ai_conversations",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.String(64), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("title", sa.String(200), nullable=False, server_default="New Conversation"),
            sa.Column("mode", sa.String(48), nullable=False, server_default="general"),
            sa.Column("model_name", sa.String(160), nullable=False, server_default="Qwen2.5-Coder-7B-Instruct"),
            sa.Column("context_refs_json", sa.JSON(), nullable=False),
            sa.Column("summary_text", sa.Text(), nullable=True),
            sa.Column("is_archived", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_ai_conversations_subscription_id", "ai_conversations", ["subscription_id"])
        op.create_index("ix_ai_conversations_user_id", "ai_conversations", ["user_id"])

    if not insp.has_table("ai_messages"):
        op.create_table(
            "ai_messages",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("conversation_id", sa.String(64), sa.ForeignKey("ai_conversations.id", ondelete="CASCADE"), nullable=False),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.String(64), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("role", sa.String(24), nullable=False),
            sa.Column("content", sa.Text(), nullable=False),
            sa.Column("context_refs_json", sa.JSON(), nullable=False),
            sa.Column("sources_used_json", sa.JSON(), nullable=False),
            sa.Column("attachments_json", sa.JSON(), nullable=False),
            sa.Column("model_name", sa.String(160), nullable=True),
            sa.Column("prompt_tokens", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("completion_tokens", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("total_tokens", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("usage_source", sa.String(24), nullable=False, server_default="actual"),
            sa.Column("latency_ms", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("status", sa.String(32), nullable=False, server_default="completed"),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_ai_messages_conversation_id", "ai_messages", ["conversation_id"])
        op.create_index("ix_ai_messages_subscription_id", "ai_messages", ["subscription_id"])
        op.create_index("ix_ai_messages_user_id", "ai_messages", ["user_id"])

    if not insp.has_table("ai_analyses"):
        op.create_table(
            "ai_analyses",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.String(64), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("analysis_type", sa.String(48), nullable=False),
            sa.Column("pipeline_id", sa.String(64), nullable=True),
            sa.Column("branch", sa.String(150), nullable=True),
            sa.Column("build_number", sa.Integer(), nullable=True),
            sa.Column("target_ref", sa.String(255), nullable=True),
            sa.Column("commit_id", sa.String(128), nullable=True),
            sa.Column("status", sa.String(32), nullable=False, server_default="completed"),
            sa.Column("summary", sa.Text(), nullable=False, server_default=""),
            sa.Column("result_json", sa.JSON(), nullable=False),
            sa.Column("sources_used_json", sa.JSON(), nullable=False),
            sa.Column("model_name", sa.String(160), nullable=False, server_default="Qwen2.5-Coder-7B-Instruct"),
            sa.Column("prompt_tokens", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("completion_tokens", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("total_tokens", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("usage_source", sa.String(24), nullable=False, server_default="actual"),
            sa.Column("latency_ms", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_ai_analyses_subscription_id", "ai_analyses", ["subscription_id"])
        op.create_index("ix_ai_analyses_user_id", "ai_analyses", ["user_id"])
        op.create_index("ix_ai_analyses_analysis_type", "ai_analyses", ["analysis_type"])
        op.create_index("ix_ai_analyses_pipeline_id", "ai_analyses", ["pipeline_id"])

    if not insp.has_table("ai_usage_records"):
        op.create_table(
            "ai_usage_records",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.String(64), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("feature", sa.String(64), nullable=False),
            sa.Column("model_name", sa.String(160), nullable=False, server_default="Qwen2.5-Coder-7B-Instruct"),
            sa.Column("prompt_tokens", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("completion_tokens", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("total_tokens", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("usage_source", sa.String(24), nullable=False, server_default="actual"),
            sa.Column("latency_ms", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("success", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("error_code", sa.String(64), nullable=True),
            sa.Column("request_id", sa.String(64), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_ai_usage_records_subscription_id", "ai_usage_records", ["subscription_id"])
        op.create_index("ix_ai_usage_records_user_id", "ai_usage_records", ["user_id"])
        op.create_index("ix_ai_usage_records_feature", "ai_usage_records", ["feature"])

    if not insp.has_table("ai_subscription_entitlements"):
        op.create_table(
            "ai_subscription_entitlements",
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("ai_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("features_json", sa.JSON(), nullable=False),
            sa.Column("monthly_token_limit", sa.Integer(), nullable=False, server_default="5000000"),
            sa.Column("daily_request_limit", sa.Integer(), nullable=False, server_default="500"),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )


def downgrade() -> None:
    op.drop_table("ai_subscription_entitlements")
    op.drop_table("ai_usage_records")
    op.drop_table("ai_analyses")
    op.drop_table("ai_messages")
    op.drop_table("ai_conversations")
    op.drop_table("build_trivy_reports")
