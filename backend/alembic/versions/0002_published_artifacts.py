"""Add published_artifacts table for Nexus build artifact mapping

Revision ID: 0002_published_artifacts
Revises: 0001_initial_schema
Create Date: 2026-12-02 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0002_published_artifacts"
down_revision: Union[str, None] = "0001_initial_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    if sa.inspect(bind).has_table("published_artifacts"):
        return
    op.create_table(
        "published_artifacts",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("pipeline_id", sa.String(64), sa.ForeignKey("pipelines.id", ondelete="CASCADE"), nullable=False),
        sa.Column("branch", sa.String(150), nullable=False, server_default="main"),
        sa.Column("build_number", sa.Integer(), nullable=False),
        sa.Column("commit_sha", sa.String(128), nullable=True),
        sa.Column("repository", sa.String(128), nullable=False),
        sa.Column("format", sa.String(64), nullable=False, server_default="maven2"),
        sa.Column("group_id", sa.String(255), nullable=False, server_default=""),
        sa.Column("artifact_id", sa.String(255), nullable=False),
        sa.Column("version", sa.String(128), nullable=False),
        sa.Column("resolved_version", sa.String(160), nullable=True),
        sa.Column("is_snapshot", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("component_id", sa.String(255), nullable=True),
        sa.Column("asset_ids_json", sa.JSON(), nullable=False),
        sa.Column("primary_asset_id", sa.String(255), nullable=False, server_default=""),
        sa.Column("primary_artifact_name", sa.String(255), nullable=False),
        sa.Column("packaging", sa.String(32), nullable=False, server_default="JAR"),
        sa.Column("file_size_bytes", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("artifact_urls_json", sa.JSON(), nullable=False),
        sa.Column("primary_download_url", sa.String(1024), nullable=True),
        sa.Column("checksums_json", sa.JSON(), nullable=False),
        sa.Column("assets_json", sa.JSON(), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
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
    op.create_index("ix_published_artifacts_subscription_id", "published_artifacts", ["subscription_id"])
    op.create_index("ix_published_artifacts_pipeline_id", "published_artifacts", ["pipeline_id"])
    op.create_index("ix_published_artifacts_branch", "published_artifacts", ["branch"])
    op.create_index("ix_published_artifacts_build_number", "published_artifacts", ["build_number"])
    op.create_index("ix_published_artifacts_repository", "published_artifacts", ["repository"])
    op.create_index("ix_published_artifacts_artifact_id", "published_artifacts", ["artifact_id"])
    op.create_index("ix_published_artifacts_version", "published_artifacts", ["version"])


def downgrade() -> None:
    op.drop_table("published_artifacts")
