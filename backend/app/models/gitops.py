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


class GitOpsProject(Base):
    __tablename__ = "gitops_projects"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"gproj_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    tenant_org: Mapped[str] = mapped_column(String(150), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    config_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    sync_windows_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    source_namespaces_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    orphaned_resources_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    enforce_tenant_isolation: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class GitOpsRepositoryRecord(Base):
    __tablename__ = "gitops_repositories"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"grepo_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    argocd_instance_id: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    repo_type: Mapped[str] = mapped_column(String(32), nullable=False)  # Git | Helm | OCI
    provider: Mapped[str] = mapped_column(String(32), default="generic_git", nullable=False)
    url: Mapped[str] = mapped_column(String(512), nullable=False)
    auth_method: Mapped[str] = mapped_column(String(64), nullable=False)
    associated_project_id: Mapped[str] = mapped_column(String(64), default="default", nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    credential_reference: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    custom_ca_ref: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    ssh_known_hosts: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    proxy_url: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    connection_status: Mapped[str] = mapped_column(String(32), default="Unverified", nullable=False)
    last_check_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    last_checked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    discovery_cache_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    config_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class GitOpsClusterRecord(Base):
    __tablename__ = "gitops_clusters"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"gcl_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    argocd_instance_id: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    distribution: Mapped[str] = mapped_column(String(64), nullable=False)
    api_endpoint: Mapped[str] = mapped_column(String(512), nullable=False)
    k8s_version: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    connection_method: Mapped[str] = mapped_column(String(64), default="ApiCredentials", nullable=False)
    credential_reference: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    connection_status: Mapped[str] = mapped_column(String(32), default="Connected", nullable=False)
    last_checked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    validation_checks_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    labels_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    capabilities_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    config_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class GitOpsEnvironmentRecord(Base):
    __tablename__ = "gitops_environments"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"genv_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    env_type: Mapped[str] = mapped_column(String(64), nullable=False)
    project_id: Mapped[str] = mapped_column(String(64), default="default", nullable=False)
    policy_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    config_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class GitOpsApplicationRecord(Base):
    __tablename__ = "gitops_applications"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"gapp_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    argocd_instance_id: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    project_id: Mapped[str] = mapped_column(String(64), default="default", nullable=False)
    environment_id: Mapped[str] = mapped_column(String(64), nullable=False)
    cluster_id: Mapped[str] = mapped_column(String(64), nullable=False)
    namespace: Mapped[str] = mapped_column(String(128), nullable=False)
    source_type: Mapped[str] = mapped_column(String(64), nullable=False)
    repo_url: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    target_revision: Mapped[str] = mapped_column(String(128), default="HEAD", nullable=False)
    current_revision: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    health_status: Mapped[str] = mapped_column(String(32), default="Unknown", nullable=False)
    sync_status: Mapped[str] = mapped_column(String(32), default="OutOfSync", nullable=False)
    applicationset_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    last_synced_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    last_refreshed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    sync_policy_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    ignore_differences_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    managed_namespaces_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    config_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class GitOpsApplicationSetRecord(Base):
    __tablename__ = "gitops_applicationsets"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"gaset_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    argocd_instance_id: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    project_id: Mapped[str] = mapped_column(String(64), default="default", nullable=False)
    generator_type: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="Progressing", nullable=False)
    template_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    preview_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    generated_app_ids_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    config_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class GitOpsDeploymentHistory(Base):
    __tablename__ = "gitops_deployment_history"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"gdep_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    application_id: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    application_name: Mapped[str] = mapped_column(String(150), nullable=False)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)
    environment_id: Mapped[str] = mapped_column(String(64), nullable=False)
    environment_name: Mapped[str] = mapped_column(String(150), nullable=False)
    cluster_id: Mapped[str] = mapped_column(String(64), nullable=False)
    cluster_name: Mapped[str] = mapped_column(String(150), nullable=False)
    namespace: Mapped[str] = mapped_column(String(128), nullable=False)
    revision: Mapped[str] = mapped_column(String(128), nullable=False)
    previous_revision: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    image_tag: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    image_digest: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    trigger_source: Mapped[str] = mapped_column(String(64), nullable=False)
    actor: Mapped[str] = mapped_column(String(150), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    message: Mapped[str] = mapped_column(Text, default="", nullable=False)
    failure_summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    operation_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    provenance_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    is_external_drift: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class GitOpsCiToCdLink(Base):
    __tablename__ = "gitops_ci_cd_links"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cicd_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    ci_pipeline_id: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    gitops_application_id: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    secret_ref: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    last_build_number: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    last_commit_sha: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    last_triggered_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    config_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"aud_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=True
    )
    user_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    actor: Mapped[str] = mapped_column(String(150), nullable=False)
    category: Mapped[str] = mapped_column(String(64), nullable=False)
    action: Mapped[str] = mapped_column(String(255), nullable=False)
    target: Mapped[str] = mapped_column(String(255), nullable=False)
    project_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    outcome: Mapped[str] = mapped_column(String(32), default="Allowed", nullable=False)
    details: Mapped[str] = mapped_column(Text, default="", nullable=False)
    metadata_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


# ---------------------------------------------------------------------------
# Enterprise CD Models (Module-scoped enhancements)
# ---------------------------------------------------------------------------


class CDEnvironmentPolicy(Base):
    __tablename__ = "cd_environment_policies"
    __table_args__ = (
        UniqueConstraint("subscription_id", "environment_id", name="uq_cd_env_policy_env"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdep_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    environment_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("gitops_environments.id", ondelete="CASCADE"), index=True, nullable=False
    )
    sync_mode: Mapped[str] = mapped_column(String(32), default="Manual", nullable=False)  # Manual | Automatic
    require_manual_approval: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    min_approvals: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    authorized_approver_roles_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    authorized_approver_user_ids_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    prevent_self_approval: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    allowed_ci_branches_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    allowed_version_patterns_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    require_sonarqube_qg: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    trivy_max_critical: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    trivy_max_high: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    block_on_trivy_secrets: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    allowed_registries_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    require_immutable_digests: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    auto_prune: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    self_heal: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    enforce_deployment_windows: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    rollback_policy_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class CDDeploymentTemplate(Base):
    __tablename__ = "cd_deployment_templates"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdtpl_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    slug: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    category: Mapped[str] = mapped_column(String(64), default="Application", nullable=False)
    workload_type: Mapped[str] = mapped_column(String(64), default="Deployment", nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    version: Mapped[str] = mapped_column(String(32), default="1.0.0", nullable=False)
    is_builtin: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_shared: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    allowed_project_ids_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    spec_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    variables_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    created_by: Mapped[str] = mapped_column(String(150), default="platform", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class CDContainerRegistry(Base):
    __tablename__ = "cd_container_registries"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdreg_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    registry_type: Mapped[str] = mapped_column(String(32), default="harbor", nullable=False)
    registry_url: Mapped[str] = mapped_column(String(512), nullable=False)
    project_id: Mapped[str] = mapped_column(String(64), default="default", nullable=False)
    image_pull_secret_name: Mapped[str] = mapped_column(String(128), default="registry-pull-secret", nullable=False)
    auth_type: Mapped[str] = mapped_column(String(64), default="UsernamePassword", nullable=False)
    reused_connector_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    credential_reference: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    username_preview: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="Unverified", nullable=False)
    config_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    last_verified_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class CDRelease(Base):
    __tablename__ = "cd_releases"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdrel_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    project_id: Mapped[str] = mapped_column(String(64), default="default", nullable=False)
    application_id: Mapped[Optional[str]] = mapped_column(String(64), index=True, nullable=True)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    version_tag: Mapped[str] = mapped_column(String(128), nullable=False)
    image_repository: Mapped[str] = mapped_column(String(512), default="", nullable=False)
    image_tag: Mapped[str] = mapped_column(String(128), default="", nullable=False)
    image_digest: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    git_repo_url: Mapped[str] = mapped_column(String(512), default="", nullable=False)
    git_branch: Mapped[str] = mapped_column(String(128), default="main", nullable=False)
    git_commit_sha: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    pipeline_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    pipeline_name: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    build_number: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    sonarqube_status: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    sonarqube_summary_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    trivy_summary_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    manifest_hash: Mapped[str] = mapped_column(String(128), default="", nullable=False)
    config_snapshot_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    created_by: Mapped[str] = mapped_column(String(150), default="system", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class CDReleasePromotion(Base):
    __tablename__ = "cd_release_promotions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdprm_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    release_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("cd_releases.id", ondelete="CASCADE"), index=True, nullable=False
    )
    source_environment_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    target_environment_id: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    target_application_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="Queued", nullable=False)
    policy_evaluation_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    approval_request_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    pr_url: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    commit_sha: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    triggered_by: Mapped[str] = mapped_column(String(150), default="system", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    completed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class CDApprovalRequest(Base):
    __tablename__ = "cd_approval_requests"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdapr_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    project_id: Mapped[str] = mapped_column(String(64), default="default", nullable=False)
    environment_id: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    application_id: Mapped[Optional[str]] = mapped_column(String(64), index=True, nullable=True)
    release_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    promotion_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    requested_by_user_id: Mapped[str] = mapped_column(String(64), nullable=False)
    requested_by_username: Mapped[str] = mapped_column(String(150), nullable=False)
    action_type: Mapped[str] = mapped_column(String(32), default="Promote", nullable=False)
    target_digest: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    manifest_hash: Mapped[str] = mapped_column(String(128), default="", nullable=False)
    min_approvals: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    approved_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="Pending", nullable=False)
    reason: Mapped[str] = mapped_column(Text, default="", nullable=False)
    policy_snapshot_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    expires_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class CDApprovalDecision(Base):
    __tablename__ = "cd_approval_decisions"
    __table_args__ = (
        UniqueConstraint("approval_request_id", "reviewer_user_id", name="uq_cd_approval_reviewer"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cddec_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    approval_request_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("cd_approval_requests.id", ondelete="CASCADE"), index=True, nullable=False
    )
    reviewer_user_id: Mapped[str] = mapped_column(String(64), nullable=False)
    reviewer_username: Mapped[str] = mapped_column(String(150), nullable=False)
    decision: Mapped[str] = mapped_column(String(32), nullable=False)  # Approved | Rejected
    comment: Mapped[str] = mapped_column(Text, default="", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class CDOperation(Base):
    __tablename__ = "cd_operations"
    __table_args__ = (
        Index("ix_cd_ops_sub_idemp", "subscription_id", "idempotency_key"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdop_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    application_id: Mapped[Optional[str]] = mapped_column(String(64), index=True, nullable=True)
    environment_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    operation_type: Mapped[str] = mapped_column(String(64), nullable=False)
    idempotency_key: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    celery_task_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="Queued", nullable=False)
    requested_by: Mapped[str] = mapped_column(String(150), default="system", nullable=False)
    payload_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    result_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class CDDeploymentEvent(Base):
    __tablename__ = "cd_deployment_events"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdevt_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    deployment_history_id: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    application_id: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    phase: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    message: Mapped[str] = mapped_column(Text, default="", nullable=False)
    details_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class CDDeploymentWindow(Base):
    __tablename__ = "cd_deployment_windows"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdwin_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    project_id: Mapped[str] = mapped_column(String(64), default="default", nullable=False)
    environment_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    window_type: Mapped[str] = mapped_column(String(16), default="freeze", nullable=False)  # allow | freeze
    cron_schedule: Mapped[str] = mapped_column(String(128), default="* * * * *", nullable=False)
    duration: Mapped[str] = mapped_column(String(32), default="1h", nullable=False)
    timezone_name: Mapped[str] = mapped_column(String(64), default="UTC", nullable=False)
    applications_pattern: Mapped[str] = mapped_column(String(255), default="*", nullable=False)
    namespaces_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    manual_sync_override: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    reason: Mapped[str] = mapped_column(Text, default="", nullable=False)
    created_by: Mapped[str] = mapped_column(String(150), default="system", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class CDProjectRBACBinding(Base):
    __tablename__ = "cd_project_rbac_bindings"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdrbac_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    project_id: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    user_id: Mapped[Optional[str]] = mapped_column(String(64), index=True, nullable=True)
    username: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    group_name: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    role: Mapped[str] = mapped_column(String(64), default="CDDeveloper", nullable=False)
    created_by: Mapped[str] = mapped_column(String(150), default="system", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class CDNotificationConfig(Base):
    __tablename__ = "cd_notification_configs"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdntf_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    project_id: Mapped[str] = mapped_column(String(64), default="default", nullable=False)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    channel_type: Mapped[str] = mapped_column(String(32), nullable=False)  # Email | Slack | Teams | Webhook
    endpoint_or_recipients: Mapped[str] = mapped_column(String(512), nullable=False)
    credential_reference: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    events_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    config_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class CDNotificationDelivery(Base):
    __tablename__ = "cd_notification_deliveries"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdndel_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    config_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("cd_notification_configs.id", ondelete="CASCADE"), index=True, nullable=False
    )
    event_type: Mapped[str] = mapped_column(String(64), nullable=False)
    target_resource: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="Pending", nullable=False)
    http_status: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    payload_summary_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    last_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class CDWebhookEvent(Base):
    __tablename__ = "cd_webhook_events"
    __table_args__ = (
        UniqueConstraint("subscription_id", "delivery_key", name="uq_cd_webhook_delivery_key"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"cdwh_{uuid.uuid4().hex[:12]}")
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    ci_cd_link_id: Mapped[Optional[str]] = mapped_column(String(64), index=True, nullable=True)
    delivery_key: Mapped[str] = mapped_column(String(255), nullable=False)
    event_source: Mapped[str] = mapped_column(String(64), default="ci-build", nullable=False)
    payload_hash: Mapped[str] = mapped_column(String(128), default="", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="Processed", nullable=False)
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
