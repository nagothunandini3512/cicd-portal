"""Add notification_connectors, build_approval_records, and jenkins_approver_mappings tables

Revision ID: 0005_approval_connectors
Revises: 0004_enterprise_cd_module
Create Date: 2026-12-05 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0005_approval_connectors"
down_revision: Union[str, Sequence[str], None] = "0004_enterprise_cd_module"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if not insp.has_table("notification_connectors"):
        op.create_table(
            "notification_connectors",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("jenkins_instance_id", sa.String(64), sa.ForeignKey("tool_instances.id", ondelete="SET NULL"), nullable=True),
            sa.Column("name", sa.String(150), nullable=False),
            sa.Column("identifier", sa.String(150), nullable=False),
            sa.Column("connector_type", sa.String(32), nullable=False),
            sa.Column("description", sa.Text(), nullable=False, server_default=""),
            sa.Column("smtp_host", sa.String(255), nullable=True),
            sa.Column("smtp_port", sa.Integer(), nullable=True),
            sa.Column("auth_type", sa.String(32), nullable=False, server_default="None"),
            sa.Column("smtp_username", sa.String(255), nullable=True),
            sa.Column("from_email", sa.String(255), nullable=True),
            sa.Column("from_name", sa.String(150), nullable=True),
            sa.Column("security_mode", sa.String(24), nullable=False, server_default="STARTTLS"),
            sa.Column("test_recipient", sa.String(255), nullable=True),
            sa.Column("is_active_smtp", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("team_name", sa.String(150), nullable=True),
            sa.Column("channel_name", sa.String(150), nullable=True),
            sa.Column("webhook_host_hint", sa.String(255), nullable=True),
            sa.Column("custom_header_name", sa.String(128), nullable=True),
            sa.Column("credential_reference", sa.String(255), nullable=True),
            sa.Column("jenkins_credential_id", sa.String(128), nullable=True),
            sa.Column("status", sa.String(32), nullable=False, server_default="Unverified"),
            sa.Column("jenkins_sync_status", sa.String(32), nullable=False, server_default="NOT_SYNCED"),
            sa.Column("jenkins_sync_error", sa.Text(), nullable=True),
            sa.Column("last_tested_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("subscription_id", "identifier", name="uq_sub_nconn_identifier"),
        )
        op.create_index("ix_notification_connectors_subscription_id", "notification_connectors", ["subscription_id"])
        op.create_index("ix_notification_connectors_jenkins_instance_id", "notification_connectors", ["jenkins_instance_id"])

    if not insp.has_table("build_approval_records"):
        op.create_table(
            "build_approval_records",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("pipeline_id", sa.String(64), sa.ForeignKey("pipelines.id", ondelete="CASCADE"), nullable=False),
            sa.Column("branch", sa.String(150), nullable=False, server_default="main"),
            sa.Column("build_number", sa.Integer(), nullable=False),
            sa.Column("stage_name", sa.String(180), nullable=False),
            sa.Column("approval_name", sa.String(180), nullable=False),
            sa.Column("jenkins_input_id", sa.String(128), nullable=True),
            sa.Column("access_mode", sa.String(32), nullable=False, server_default="native_jenkins"),
            sa.Column("approval_channel", sa.String(32), nullable=False, server_default="email"),
            sa.Column("approval_policy", sa.String(32), nullable=False, server_default="Any"),
            sa.Column("min_approvals", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("authorized_approvers_json", sa.JSON(), nullable=False),
            sa.Column("approvals_json", sa.JSON(), nullable=False),
            sa.Column("notification_status_json", sa.JSON(), nullable=False),
            sa.Column("rejection_strategy", sa.String(32), nullable=False, server_default="Abort"),
            sa.Column("timeout_behavior", sa.String(32), nullable=False, server_default="Abort"),
            sa.Column("timeout_minutes", sa.Integer(), nullable=False, server_default="1440"),
            sa.Column("status", sa.String(32), nullable=False, server_default="WaitingApproval"),
            sa.Column("jenkins_proceed_url", sa.String(512), nullable=True),
            sa.Column("jenkins_abort_url", sa.String(512), nullable=True),
            sa.Column("decided_by", sa.String(150), nullable=True),
            sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint(
                "subscription_id",
                "pipeline_id",
                "branch",
                "build_number",
                "stage_name",
                name="uq_build_approval_gate",
            ),
        )
        op.create_index("ix_build_approval_records_subscription_id", "build_approval_records", ["subscription_id"])
        op.create_index("ix_build_approval_records_pipeline_id", "build_approval_records", ["pipeline_id"])
        op.create_index("ix_build_approval_records_branch", "build_approval_records", ["branch"])
        op.create_index("ix_build_approval_records_build_number", "build_approval_records", ["build_number"])
        op.create_index("ix_build_approval_records_status", "build_approval_records", ["status"])

    if not insp.has_table("jenkins_approver_mappings"):
        op.create_table(
            "jenkins_approver_mappings",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.String(64), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("platform_username", sa.String(128), nullable=False),
            sa.Column("email", sa.String(255), nullable=True),
            sa.Column("jenkins_username", sa.String(128), nullable=False),
            sa.Column("permissions_json", sa.JSON(), nullable=False),
            sa.Column("sync_status", sa.String(32), nullable=False, server_default="PENDING"),
            sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("subscription_id", "jenkins_username", name="uq_sub_jenkins_approver"),
        )
        op.create_index("ix_jenkins_approver_mappings_subscription_id", "jenkins_approver_mappings", ["subscription_id"])


def downgrade() -> None:
    op.drop_table("jenkins_approver_mappings")
    op.drop_table("build_approval_records")
    op.drop_table("notification_connectors")
