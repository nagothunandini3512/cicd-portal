"""Initial multi-tenant CI/CD SaaS schema

Revision ID: 0001_initial_schema
Revises:
Create Date: 2026-11-28 00:00:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "0001_initial_schema"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("username", sa.String(80), nullable=False, unique=True),
        sa.Column("email", sa.String(255), nullable=False, unique=True),
        sa.Column("password_hash", sa.String(512), nullable=False),
        sa.Column("full_name", sa.String(150), nullable=False),
        sa.Column("organization", sa.String(150), nullable=False),
        sa.Column("role", sa.String(32), nullable=False, server_default="customer"),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_users_username", "users", ["username"], unique=True)
    op.create_index("ix_users_email", "users", ["email"], unique=True)

    op.create_table(
        "subscriptions",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("user_id", sa.String(64), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("plan", sa.String(64), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("namespace", sa.String(128), nullable=False, unique=True),
        sa.Column("infrastructure_id", sa.String(128), nullable=False),
        sa.Column("idempotency_key", sa.String(128), nullable=True, unique=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("activated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_subscriptions_user_id", "subscriptions", ["user_id"])

    # Enforce at most one active or provisioning subscription per customer in PostgreSQL
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute(
            "CREATE UNIQUE INDEX uq_active_or_provisioning_sub_per_user "
            "ON subscriptions (user_id) WHERE status IN ('PENDING', 'PROVISIONING', 'ACTIVE')"
        )

    op.create_table(
        "provisioning_tasks",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("celery_task_id", sa.String(128), nullable=True),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("current_step", sa.String(128), nullable=False),
        sa.Column("steps_json", sa.JSON(), nullable=False),
        sa.Column("sanitized_logs", sa.Text(), nullable=False),
        sa.Column("sanitized_error", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_provisioning_tasks_subscription_id", "provisioning_tasks", ["subscription_id"])

    op.create_table(
        "tool_instances",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("tool_type", sa.String(32), nullable=False),
        sa.Column("instance_name", sa.String(128), nullable=False),
        sa.Column("service_url", sa.String(512), nullable=False),
        sa.Column("namespace", sa.String(128), nullable=False),
        sa.Column("credential_reference", sa.String(255), nullable=False),
        sa.Column("version", sa.String(64), nullable=True),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("last_health_check", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("subscription_id", "tool_type", name="uq_subscription_tool_type"),
    )
    op.create_index("ix_tool_instances_subscription_id", "tool_instances", ["subscription_id"])

    op.create_table(
        "encrypted_secrets",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("credential_reference", sa.String(255), nullable=False, unique=True),
        sa.Column("secret_type", sa.String(64), nullable=False),
        sa.Column("encrypted_payload", sa.Text(), nullable=False),
        sa.Column("metadata_json", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_encrypted_secrets_subscription_id", "encrypted_secrets", ["subscription_id"])

    op.create_table(
        "github_connections",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("connection_name", sa.String(128), nullable=False),
        sa.Column("authentication_type", sa.String(32), nullable=False),
        sa.Column("credential_reference", sa.String(255), nullable=False),
        sa.Column("installation_id", sa.String(64), nullable=True),
        sa.Column("github_username", sa.String(128), nullable=True),
        sa.Column("scopes_summary", sa.String(255), nullable=True),
        sa.Column("connection_status", sa.String(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_github_connections_subscription_id", "github_connections", ["subscription_id"])

    op.create_table(
        "pipelines",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("jenkins_instance_id", sa.String(64), sa.ForeignKey("tool_instances.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("pipeline_name", sa.String(150), nullable=False),
        sa.Column("identifier", sa.String(150), nullable=False),
        sa.Column("pipeline_type", sa.String(32), nullable=False),
        sa.Column("repository_url", sa.String(512), nullable=False),
        sa.Column("branch_configuration", sa.JSON(), nullable=False),
        sa.Column("jenkinsfile_path", sa.String(255), nullable=False),
        sa.Column("jenkins_job_path", sa.String(255), nullable=False),
        sa.Column("github_connection_id", sa.String(64), sa.ForeignKey("github_connections.id", ondelete="SET NULL"), nullable=True),
        sa.Column("trigger_configuration", sa.JSON(), nullable=False),
        sa.Column("pipeline_configuration", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("pull_request_url", sa.String(512), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("subscription_id", "identifier", name="uq_sub_pipeline_identifier"),
    )
    op.create_index("ix_pipelines_subscription_id", "pipelines", ["subscription_id"])

    op.create_table(
        "pipeline_creation_tasks",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("pipeline_id", sa.String(64), sa.ForeignKey("pipelines.id", ondelete="CASCADE"), nullable=False),
        sa.Column("celery_task_id", sa.String(128), nullable=True),
        sa.Column("current_step", sa.String(128), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("steps_json", sa.JSON(), nullable=False),
        sa.Column("metadata_json", sa.JSON(), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "pipeline_executions",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("pipeline_id", sa.String(64), sa.ForeignKey("pipelines.id", ondelete="CASCADE"), nullable=False),
        sa.Column("jenkins_instance_id", sa.String(64), nullable=False),
        sa.Column("build_number", sa.Integer(), nullable=True),
        sa.Column("queue_id", sa.Integer(), nullable=True),
        sa.Column("branch", sa.String(150), nullable=False),
        sa.Column("trigger_type", sa.String(64), nullable=False),
        sa.Column("triggered_by", sa.String(150), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("duration_ms", sa.Integer(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
    )

    op.create_table(
        "webhook_mappings",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("repository_id", sa.String(255), nullable=False),
        sa.Column("pipeline_id", sa.String(64), sa.ForeignKey("pipelines.id", ondelete="CASCADE"), nullable=False),
        sa.Column("github_webhook_id", sa.String(64), nullable=True),
        sa.Column("webhook_secret_reference", sa.String(255), nullable=False),
        sa.Column("jenkins_instance_id", sa.String(64), sa.ForeignKey("tool_instances.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("events_json", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "webhook_deliveries",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("webhook_mapping_id", sa.String(64), sa.ForeignKey("webhook_mappings.id", ondelete="CASCADE"), nullable=False),
        sa.Column("subscription_id", sa.String(64), nullable=False),
        sa.Column("delivery_id", sa.String(128), nullable=False),
        sa.Column("event_type", sa.String(64), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("target_jenkins_url", sa.String(512), nullable=True),
        sa.Column("response_code", sa.Integer(), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("forwarded_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("webhook_mapping_id", "delivery_id", name="uq_webhook_delivery_id"),
    )

    op.create_table(
        "stage_templates",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(150), nullable=False),
        sa.Column("identifier", sa.String(150), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("application_type", sa.String(64), nullable=False),
        sa.Column("infra_provider", sa.String(64), nullable=True),
        sa.Column("stages_json", sa.JSON(), nullable=False),
        sa.Column("is_built_in", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "workspace_states",
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("projects_json", sa.JSON(), nullable=False),
        sa.Column("connectors_json", sa.JSON(), nullable=False),
        sa.Column("secrets_json", sa.JSON(), nullable=False),
        sa.Column("triggers_json", sa.JSON(), nullable=False),
        sa.Column("environments_json", sa.JSON(), nullable=False),
        sa.Column("infrastructures_json", sa.JSON(), nullable=False),
        sa.Column("activities_json", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "gitops_projects",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(128), nullable=False),
        sa.Column("tenant_org", sa.String(150), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("config_json", sa.JSON(), nullable=False),
        sa.Column("enforce_tenant_isolation", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "gitops_repositories",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("argocd_instance_id", sa.String(64), nullable=False),
        sa.Column("name", sa.String(150), nullable=False),
        sa.Column("repo_type", sa.String(32), nullable=False),
        sa.Column("url", sa.String(512), nullable=False),
        sa.Column("auth_method", sa.String(64), nullable=False),
        sa.Column("associated_project_id", sa.String(64), nullable=False),
        sa.Column("credential_reference", sa.String(255), nullable=True),
        sa.Column("connection_status", sa.String(32), nullable=False),
        sa.Column("last_check_message", sa.Text(), nullable=True),
        sa.Column("config_json", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "gitops_clusters",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("argocd_instance_id", sa.String(64), nullable=False),
        sa.Column("name", sa.String(150), nullable=False),
        sa.Column("distribution", sa.String(64), nullable=False),
        sa.Column("api_endpoint", sa.String(512), nullable=False),
        sa.Column("credential_reference", sa.String(255), nullable=True),
        sa.Column("connection_status", sa.String(32), nullable=False),
        sa.Column("config_json", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "gitops_environments",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(150), nullable=False),
        sa.Column("env_type", sa.String(64), nullable=False),
        sa.Column("project_id", sa.String(64), nullable=False),
        sa.Column("config_json", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "gitops_applications",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("argocd_instance_id", sa.String(64), nullable=False),
        sa.Column("name", sa.String(150), nullable=False),
        sa.Column("project_id", sa.String(64), nullable=False),
        sa.Column("environment_id", sa.String(64), nullable=False),
        sa.Column("cluster_id", sa.String(64), nullable=False),
        sa.Column("namespace", sa.String(128), nullable=False),
        sa.Column("source_type", sa.String(64), nullable=False),
        sa.Column("health_status", sa.String(32), nullable=False),
        sa.Column("sync_status", sa.String(32), nullable=False),
        sa.Column("config_json", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "gitops_applicationsets",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("argocd_instance_id", sa.String(64), nullable=False),
        sa.Column("name", sa.String(150), nullable=False),
        sa.Column("project_id", sa.String(64), nullable=False),
        sa.Column("generator_type", sa.String(64), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("config_json", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "gitops_deployment_history",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("application_id", sa.String(64), nullable=False),
        sa.Column("application_name", sa.String(150), nullable=False),
        sa.Column("project_id", sa.String(64), nullable=False),
        sa.Column("environment_id", sa.String(64), nullable=False),
        sa.Column("environment_name", sa.String(150), nullable=False),
        sa.Column("cluster_id", sa.String(64), nullable=False),
        sa.Column("cluster_name", sa.String(150), nullable=False),
        sa.Column("namespace", sa.String(128), nullable=False),
        sa.Column("revision", sa.String(128), nullable=False),
        sa.Column("image_tag", sa.String(128), nullable=True),
        sa.Column("trigger_source", sa.String(64), nullable=False),
        sa.Column("actor", sa.String(150), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("duration_ms", sa.Integer(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
    )

    op.create_table(
        "gitops_ci_cd_links",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("ci_pipeline_id", sa.String(64), nullable=False),
        sa.Column("gitops_application_id", sa.String(64), nullable=False),
        sa.Column("config_json", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "audit_logs",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=True),
        sa.Column("user_id", sa.String(64), nullable=True),
        sa.Column("actor", sa.String(150), nullable=False),
        sa.Column("category", sa.String(64), nullable=False),
        sa.Column("action", sa.String(255), nullable=False),
        sa.Column("target", sa.String(255), nullable=False),
        sa.Column("project_id", sa.String(64), nullable=True),
        sa.Column("outcome", sa.String(32), nullable=False),
        sa.Column("details", sa.Text(), nullable=False),
        sa.Column("timestamp", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    for table in [
        "audit_logs",
        "gitops_ci_cd_links",
        "gitops_deployment_history",
        "gitops_applicationsets",
        "gitops_applications",
        "gitops_environments",
        "gitops_clusters",
        "gitops_repositories",
        "gitops_projects",
        "workspace_states",
        "stage_templates",
        "webhook_deliveries",
        "webhook_mappings",
        "pipeline_executions",
        "pipeline_creation_tasks",
        "pipelines",
        "github_connections",
        "encrypted_secrets",
        "tool_instances",
        "provisioning_tasks",
        "subscriptions",
        "users",
    ]:
        op.drop_table(table)
