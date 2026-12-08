"""Add enterprise CD tables and extended GitOps metadata columns

Revision ID: 0004_enterprise_cd_module
Revises: a2f4b16ac39b
Create Date: 2026-12-06 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0004_enterprise_cd_module"
down_revision: Union[str, Sequence[str], None] = "a2f4b16ac39b"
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
        sa.Column("sync_windows_json", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("source_namespaces_json", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("orphaned_resources_json", sa.JSON(), nullable=False, server_default="{}"),
    ]:
        _add_col_if_missing("gitops_projects", col)

    for col in [
        sa.Column("provider", sa.String(32), nullable=False, server_default="generic_git"),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("custom_ca_ref", sa.String(255), nullable=True),
        sa.Column("ssh_known_hosts", sa.Text(), nullable=True),
        sa.Column("proxy_url", sa.String(512), nullable=True),
        sa.Column("last_checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("discovery_cache_json", sa.JSON(), nullable=False, server_default="{}"),
    ]:
        _add_col_if_missing("gitops_repositories", col)

    for col in [
        sa.Column("k8s_version", sa.String(64), nullable=True),
        sa.Column("connection_method", sa.String(64), nullable=False, server_default="ApiCredentials"),
        sa.Column("last_checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("validation_checks_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("labels_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("capabilities_json", sa.JSON(), nullable=False, server_default="{}"),
    ]:
        _add_col_if_missing("gitops_clusters", col)

    _add_col_if_missing(
        "gitops_environments",
        sa.Column("policy_json", sa.JSON(), nullable=False, server_default="{}"),
    )

    for col in [
        sa.Column("repo_url", sa.String(512), nullable=True),
        sa.Column("target_revision", sa.String(128), nullable=False, server_default="HEAD"),
        sa.Column("current_revision", sa.String(128), nullable=True),
        sa.Column("applicationset_id", sa.String(64), nullable=True),
        sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_refreshed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sync_policy_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("ignore_differences_json", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("managed_namespaces_json", sa.JSON(), nullable=False, server_default="[]"),
    ]:
        _add_col_if_missing("gitops_applications", col)

    for col in [
        sa.Column("template_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("preview_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("generated_app_ids_json", sa.JSON(), nullable=False, server_default="[]"),
    ]:
        _add_col_if_missing("gitops_applicationsets", col)

    for col in [
        sa.Column("previous_revision", sa.String(128), nullable=True),
        sa.Column("image_digest", sa.String(255), nullable=True),
        sa.Column("failure_summary", sa.Text(), nullable=True),
        sa.Column("operation_id", sa.String(64), nullable=True),
        sa.Column("provenance_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("is_external_drift", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    ]:
        _add_col_if_missing("gitops_deployment_history", col)

    for col in [
        sa.Column("secret_ref", sa.String(255), nullable=True),
        sa.Column("last_build_number", sa.Integer(), nullable=True),
        sa.Column("last_commit_sha", sa.String(128), nullable=True),
        sa.Column("last_triggered_at", sa.DateTime(timezone=True), nullable=True),
    ]:
        _add_col_if_missing("gitops_ci_cd_links", col)

    _add_col_if_missing(
        "audit_logs",
        sa.Column("metadata_json", sa.JSON(), nullable=False, server_default="{}"),
    )

    if not insp.has_table("cd_environment_policies"):
        op.create_table(
            "cd_environment_policies",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("environment_id", sa.String(64), sa.ForeignKey("gitops_environments.id", ondelete="CASCADE"), nullable=False),
            sa.Column("sync_mode", sa.String(32), nullable=False, server_default="Manual"),
            sa.Column("require_manual_approval", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("min_approvals", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("authorized_approver_roles_json", sa.JSON(), nullable=False),
            sa.Column("authorized_approver_user_ids_json", sa.JSON(), nullable=False),
            sa.Column("prevent_self_approval", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("allowed_ci_branches_json", sa.JSON(), nullable=False),
            sa.Column("allowed_version_patterns_json", sa.JSON(), nullable=False),
            sa.Column("require_sonarqube_qg", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("trivy_max_critical", sa.Integer(), nullable=True),
            sa.Column("trivy_max_high", sa.Integer(), nullable=True),
            sa.Column("block_on_trivy_secrets", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("allowed_registries_json", sa.JSON(), nullable=False),
            sa.Column("require_immutable_digests", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("auto_prune", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("self_heal", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("enforce_deployment_windows", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("rollback_policy_json", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("subscription_id", "environment_id", name="uq_cd_env_policy_env"),
        )
        op.create_index("ix_cd_environment_policies_subscription_id", "cd_environment_policies", ["subscription_id"])
        op.create_index("ix_cd_environment_policies_environment_id", "cd_environment_policies", ["environment_id"])

    if not insp.has_table("cd_deployment_templates"):
        op.create_table(
            "cd_deployment_templates",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("slug", sa.String(128), nullable=False),
            sa.Column("name", sa.String(150), nullable=False),
            sa.Column("category", sa.String(64), nullable=False, server_default="Application"),
            sa.Column("workload_type", sa.String(64), nullable=False, server_default="Deployment"),
            sa.Column("description", sa.Text(), nullable=False, server_default=""),
            sa.Column("version", sa.String(32), nullable=False, server_default="1.0.0"),
            sa.Column("is_builtin", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("is_shared", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("allowed_project_ids_json", sa.JSON(), nullable=False),
            sa.Column("spec_json", sa.JSON(), nullable=False),
            sa.Column("variables_json", sa.JSON(), nullable=False),
            sa.Column("created_by", sa.String(150), nullable=False, server_default="platform"),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_cd_deployment_templates_subscription_id", "cd_deployment_templates", ["subscription_id"])
        op.create_index("ix_cd_deployment_templates_slug", "cd_deployment_templates", ["slug"])

    if not insp.has_table("cd_container_registries"):
        op.create_table(
            "cd_container_registries",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("name", sa.String(150), nullable=False),
            sa.Column("registry_type", sa.String(32), nullable=False, server_default="harbor"),
            sa.Column("registry_url", sa.String(512), nullable=False),
            sa.Column("project_id", sa.String(64), nullable=False, server_default="default"),
            sa.Column("image_pull_secret_name", sa.String(128), nullable=False, server_default="registry-pull-secret"),
            sa.Column("auth_type", sa.String(64), nullable=False, server_default="UsernamePassword"),
            sa.Column("reused_connector_id", sa.String(64), nullable=True),
            sa.Column("credential_reference", sa.String(255), nullable=True),
            sa.Column("username_preview", sa.String(128), nullable=True),
            sa.Column("status", sa.String(32), nullable=False, server_default="Unverified"),
            sa.Column("config_json", sa.JSON(), nullable=False),
            sa.Column("last_verified_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_cd_container_registries_subscription_id", "cd_container_registries", ["subscription_id"])

    if not insp.has_table("cd_releases"):
        op.create_table(
            "cd_releases",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("project_id", sa.String(64), nullable=False, server_default="default"),
            sa.Column("application_id", sa.String(64), nullable=True),
            sa.Column("name", sa.String(150), nullable=False),
            sa.Column("version_tag", sa.String(128), nullable=False),
            sa.Column("image_repository", sa.String(512), nullable=False, server_default=""),
            sa.Column("image_tag", sa.String(128), nullable=False, server_default=""),
            sa.Column("image_digest", sa.String(255), nullable=True),
            sa.Column("git_repo_url", sa.String(512), nullable=False, server_default=""),
            sa.Column("git_branch", sa.String(128), nullable=False, server_default="main"),
            sa.Column("git_commit_sha", sa.String(128), nullable=True),
            sa.Column("pipeline_id", sa.String(64), nullable=True),
            sa.Column("pipeline_name", sa.String(150), nullable=True),
            sa.Column("build_number", sa.Integer(), nullable=True),
            sa.Column("sonarqube_status", sa.String(32), nullable=True),
            sa.Column("sonarqube_summary_json", sa.JSON(), nullable=False),
            sa.Column("trivy_summary_json", sa.JSON(), nullable=False),
            sa.Column("manifest_hash", sa.String(128), nullable=False, server_default=""),
            sa.Column("config_snapshot_json", sa.JSON(), nullable=False),
            sa.Column("created_by", sa.String(150), nullable=False, server_default="system"),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_cd_releases_subscription_id", "cd_releases", ["subscription_id"])
        op.create_index("ix_cd_releases_application_id", "cd_releases", ["application_id"])

    if not insp.has_table("cd_release_promotions"):
        op.create_table(
            "cd_release_promotions",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("release_id", sa.String(64), sa.ForeignKey("cd_releases.id", ondelete="CASCADE"), nullable=False),
            sa.Column("source_environment_id", sa.String(64), nullable=True),
            sa.Column("target_environment_id", sa.String(64), nullable=False),
            sa.Column("target_application_id", sa.String(64), nullable=True),
            sa.Column("status", sa.String(32), nullable=False, server_default="Queued"),
            sa.Column("policy_evaluation_json", sa.JSON(), nullable=False),
            sa.Column("approval_request_id", sa.String(64), nullable=True),
            sa.Column("pr_url", sa.String(512), nullable=True),
            sa.Column("commit_sha", sa.String(128), nullable=True),
            sa.Column("triggered_by", sa.String(150), nullable=False, server_default="system"),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        )
        op.create_index("ix_cd_release_promotions_subscription_id", "cd_release_promotions", ["subscription_id"])
        op.create_index("ix_cd_release_promotions_release_id", "cd_release_promotions", ["release_id"])
        op.create_index("ix_cd_release_promotions_target_environment_id", "cd_release_promotions", ["target_environment_id"])

    if not insp.has_table("cd_approval_requests"):
        op.create_table(
            "cd_approval_requests",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("project_id", sa.String(64), nullable=False, server_default="default"),
            sa.Column("environment_id", sa.String(64), nullable=False),
            sa.Column("application_id", sa.String(64), nullable=True),
            sa.Column("release_id", sa.String(64), nullable=True),
            sa.Column("promotion_id", sa.String(64), nullable=True),
            sa.Column("requested_by_user_id", sa.String(64), nullable=False),
            sa.Column("requested_by_username", sa.String(150), nullable=False),
            sa.Column("action_type", sa.String(32), nullable=False, server_default="Promote"),
            sa.Column("target_digest", sa.String(255), nullable=True),
            sa.Column("manifest_hash", sa.String(128), nullable=False, server_default=""),
            sa.Column("min_approvals", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("approved_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("status", sa.String(32), nullable=False, server_default="Pending"),
            sa.Column("reason", sa.Text(), nullable=False, server_default=""),
            sa.Column("policy_snapshot_json", sa.JSON(), nullable=False),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_cd_approval_requests_subscription_id", "cd_approval_requests", ["subscription_id"])
        op.create_index("ix_cd_approval_requests_environment_id", "cd_approval_requests", ["environment_id"])
        op.create_index("ix_cd_approval_requests_application_id", "cd_approval_requests", ["application_id"])

    if not insp.has_table("cd_approval_decisions"):
        op.create_table(
            "cd_approval_decisions",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("approval_request_id", sa.String(64), sa.ForeignKey("cd_approval_requests.id", ondelete="CASCADE"), nullable=False),
            sa.Column("reviewer_user_id", sa.String(64), nullable=False),
            sa.Column("reviewer_username", sa.String(150), nullable=False),
            sa.Column("decision", sa.String(32), nullable=False),
            sa.Column("comment", sa.Text(), nullable=False, server_default=""),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("approval_request_id", "reviewer_user_id", name="uq_cd_approval_reviewer"),
        )
        op.create_index("ix_cd_approval_decisions_subscription_id", "cd_approval_decisions", ["subscription_id"])
        op.create_index("ix_cd_approval_decisions_approval_request_id", "cd_approval_decisions", ["approval_request_id"])

    if not insp.has_table("cd_operations"):
        op.create_table(
            "cd_operations",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("application_id", sa.String(64), nullable=True),
            sa.Column("environment_id", sa.String(64), nullable=True),
            sa.Column("operation_type", sa.String(64), nullable=False),
            sa.Column("idempotency_key", sa.String(128), nullable=True),
            sa.Column("celery_task_id", sa.String(128), nullable=True),
            sa.Column("status", sa.String(32), nullable=False, server_default="Queued"),
            sa.Column("requested_by", sa.String(150), nullable=False, server_default="system"),
            sa.Column("payload_json", sa.JSON(), nullable=False),
            sa.Column("result_json", sa.JSON(), nullable=False),
            sa.Column("error_message", sa.Text(), nullable=True),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_cd_operations_subscription_id", "cd_operations", ["subscription_id"])
        op.create_index("ix_cd_operations_application_id", "cd_operations", ["application_id"])
        op.create_index("ix_cd_ops_sub_idemp", "cd_operations", ["subscription_id", "idempotency_key"])

    if not insp.has_table("cd_deployment_events"):
        op.create_table(
            "cd_deployment_events",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("deployment_history_id", sa.String(64), nullable=False),
            sa.Column("application_id", sa.String(64), nullable=False),
            sa.Column("phase", sa.String(64), nullable=False),
            sa.Column("status", sa.String(32), nullable=False),
            sa.Column("message", sa.Text(), nullable=False, server_default=""),
            sa.Column("details_json", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_cd_deployment_events_subscription_id", "cd_deployment_events", ["subscription_id"])
        op.create_index("ix_cd_deployment_events_deployment_history_id", "cd_deployment_events", ["deployment_history_id"])
        op.create_index("ix_cd_deployment_events_application_id", "cd_deployment_events", ["application_id"])

    if not insp.has_table("cd_deployment_windows"):
        op.create_table(
            "cd_deployment_windows",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("project_id", sa.String(64), nullable=False, server_default="default"),
            sa.Column("environment_id", sa.String(64), nullable=True),
            sa.Column("name", sa.String(150), nullable=False),
            sa.Column("window_type", sa.String(16), nullable=False, server_default="freeze"),
            sa.Column("cron_schedule", sa.String(128), nullable=False, server_default="* * * * *"),
            sa.Column("duration", sa.String(32), nullable=False, server_default="1h"),
            sa.Column("timezone_name", sa.String(64), nullable=False, server_default="UTC"),
            sa.Column("applications_pattern", sa.String(255), nullable=False, server_default="*"),
            sa.Column("namespaces_json", sa.JSON(), nullable=False),
            sa.Column("manual_sync_override", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("reason", sa.Text(), nullable=False, server_default=""),
            sa.Column("created_by", sa.String(150), nullable=False, server_default="system"),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_cd_deployment_windows_subscription_id", "cd_deployment_windows", ["subscription_id"])

    if not insp.has_table("cd_project_rbac_bindings"):
        op.create_table(
            "cd_project_rbac_bindings",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("project_id", sa.String(64), nullable=False),
            sa.Column("user_id", sa.String(64), nullable=True),
            sa.Column("username", sa.String(150), nullable=True),
            sa.Column("group_name", sa.String(150), nullable=True),
            sa.Column("role", sa.String(64), nullable=False, server_default="CDDeveloper"),
            sa.Column("created_by", sa.String(150), nullable=False, server_default="system"),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_cd_project_rbac_bindings_subscription_id", "cd_project_rbac_bindings", ["subscription_id"])
        op.create_index("ix_cd_project_rbac_bindings_project_id", "cd_project_rbac_bindings", ["project_id"])
        op.create_index("ix_cd_project_rbac_bindings_user_id", "cd_project_rbac_bindings", ["user_id"])

    if not insp.has_table("cd_notification_configs"):
        op.create_table(
            "cd_notification_configs",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("project_id", sa.String(64), nullable=False, server_default="default"),
            sa.Column("name", sa.String(150), nullable=False),
            sa.Column("channel_type", sa.String(32), nullable=False),
            sa.Column("endpoint_or_recipients", sa.String(512), nullable=False),
            sa.Column("credential_reference", sa.String(255), nullable=True),
            sa.Column("events_json", sa.JSON(), nullable=False),
            sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("config_json", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_cd_notification_configs_subscription_id", "cd_notification_configs", ["subscription_id"])

    if not insp.has_table("cd_notification_deliveries"):
        op.create_table(
            "cd_notification_deliveries",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("config_id", sa.String(64), sa.ForeignKey("cd_notification_configs.id", ondelete="CASCADE"), nullable=False),
            sa.Column("event_type", sa.String(64), nullable=False),
            sa.Column("target_resource", sa.String(255), nullable=False, server_default=""),
            sa.Column("status", sa.String(32), nullable=False, server_default="Pending"),
            sa.Column("http_status", sa.Integer(), nullable=True),
            sa.Column("attempts", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("error_message", sa.Text(), nullable=True),
            sa.Column("payload_summary_json", sa.JSON(), nullable=False),
            sa.Column("last_attempt_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_cd_notification_deliveries_subscription_id", "cd_notification_deliveries", ["subscription_id"])
        op.create_index("ix_cd_notification_deliveries_config_id", "cd_notification_deliveries", ["config_id"])

    if not insp.has_table("cd_webhook_events"):
        op.create_table(
            "cd_webhook_events",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("subscription_id", sa.String(64), sa.ForeignKey("subscriptions.id", ondelete="CASCADE"), nullable=False),
            sa.Column("ci_cd_link_id", sa.String(64), nullable=True),
            sa.Column("delivery_key", sa.String(255), nullable=False),
            sa.Column("event_source", sa.String(64), nullable=False, server_default="ci-build"),
            sa.Column("payload_hash", sa.String(128), nullable=False, server_default=""),
            sa.Column("status", sa.String(32), nullable=False, server_default="Processed"),
            sa.Column("error_message", sa.Text(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("subscription_id", "delivery_key", name="uq_cd_webhook_delivery_key"),
        )
        op.create_index("ix_cd_webhook_events_subscription_id", "cd_webhook_events", ["subscription_id"])
        op.create_index("ix_cd_webhook_events_ci_cd_link_id", "cd_webhook_events", ["ci_cd_link_id"])


def downgrade() -> None:
    op.drop_table("cd_webhook_events")
    op.drop_table("cd_notification_deliveries")
    op.drop_table("cd_notification_configs")
    op.drop_table("cd_project_rbac_bindings")
    op.drop_table("cd_deployment_windows")
    op.drop_table("cd_deployment_events")
    op.drop_table("cd_operations")
    op.drop_table("cd_approval_decisions")
    op.drop_table("cd_approval_requests")
    op.drop_table("cd_release_promotions")
    op.drop_table("cd_releases")
    op.drop_table("cd_container_registries")
    op.drop_table("cd_deployment_templates")
    op.drop_table("cd_environment_policies")
