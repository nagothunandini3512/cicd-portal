from datetime import datetime, timezone
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.gitops import (
    AuditLog,
    GitOpsApplicationRecord,
    GitOpsApplicationSetRecord,
    GitOpsCiToCdLink,
    GitOpsClusterRecord,
    GitOpsDeploymentHistory,
    GitOpsEnvironmentRecord,
    GitOpsProject,
    GitOpsRepositoryRecord,
)
from app.models.subscription import Subscription
from app.models.user import User
from app.schemas.gitops import (
    CiToCdLinkUpsert,
    GitOpsApplicationCreate,
    GitOpsApplicationSetCreate,
    GitOpsClusterCreate,
    GitOpsEnvironmentUpsert,
    GitOpsProjectUpsert,
    GitOpsRepositoryCreate,
    GitOpsRepositoryTest,
    GitOpsRollbackRequest,
    GitOpsSyncRequest,
)
from app.security import get_current_user, require_active_subscription, validate_external_url
from app.services.argocd_service import add_audit_log, get_tenant_argocd_client
from app.services.cd_manifest_service import normalize_argo_source, normalize_argo_sync_policy
from app.services.credential_service import store_secret

router = APIRouter(prefix="/api/gitops", tags=["GitOps / Argo CD"])


# ---------------- Repositories ----------------

@router.get("/repositories")
def list_repositories(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(GitOpsRepositoryRecord)
        .filter(GitOpsRepositoryRecord.subscription_id == sub.id)
        .order_by(GitOpsRepositoryRecord.created_at.desc())
        .all()
    )
    return [
        {
            "id": r.id,
            "name": r.name,
            "type": r.repo_type,
            "url": r.url,
            "authMethod": r.auth_method,
            "associatedProjectId": r.associated_project_id,
            "credentialStatus": "Configured" if r.credential_reference else "Public",
            "connectionStatus": r.connection_status,
            "lastCheckMessage": r.last_check_message,
            "createdAt": r.created_at.isoformat(),
            **(r.config_json or {}),
        }
        for r in rows
    ]


@router.post("/repositories", status_code=status.HTTP_201_CREATED)
def upsert_repository(
    req: GitOpsRepositoryCreate,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    validate_external_url(req.url, allow_http=True, allow_private=False)
    argo_client, instance_id = get_tenant_argocd_client(db, sub.id)

    argo_payload: dict = {
        "repo": req.url,
        "name": req.name,
        "type": req.type.lower(),
        "project": req.associatedProjectId or "default",
        "insecure": req.tlsSkipVerify,
    }
    cred_ref = None
    if req.rawSecretInput:
        cred_ref = store_secret(
            db,
            sub.id,
            "gitops_repo",
            {"secret": req.rawSecretInput, "username": req.username or ""},
            metadata={"repo_url": req.url, "auth_method": req.authMethod},
        )
        if req.authMethod == "SSH":
            argo_payload["sshPrivateKey"] = req.rawSecretInput
        else:
            argo_payload["username"] = req.username or "git"
            argo_payload["password"] = req.rawSecretInput

    argo_res = argo_client.register_repository(argo_payload)
    conn_state = (argo_res.get("connectionState") or {}).get("status") or "Connected"
    conn_msg = (argo_res.get("connectionState") or {}).get("message") or "Registered in tenant Argo CD."

    rec = None
    if req.id:
        rec = (
            db.query(GitOpsRepositoryRecord)
            .filter(GitOpsRepositoryRecord.id == req.id, GitOpsRepositoryRecord.subscription_id == sub.id)
            .first()
        )
    if rec is None:
        rec = GitOpsRepositoryRecord(
            subscription_id=sub.id,
            argocd_instance_id=instance_id,
            name=req.name,
            repo_type=req.type,
            url=req.url,
            auth_method=req.authMethod,
            associated_project_id=req.associatedProjectId,
            credential_reference=cred_ref,
            connection_status=conn_state,
            last_check_message=conn_msg,
            config_json={"tlsSkipVerify": req.tlsSkipVerify},
        )
        db.add(rec)
    else:
        rec.name = req.name
        rec.repo_type = req.type
        rec.url = req.url
        rec.auth_method = req.authMethod
        rec.associated_project_id = req.associatedProjectId
        if cred_ref:
            rec.credential_reference = cred_ref
        rec.connection_status = conn_state
        rec.last_check_message = conn_msg
        rec.config_json = {"tlsSkipVerify": req.tlsSkipVerify}

    add_audit_log(
        db,
        sub.id,
        user.id,
        user.username,
        "Repository",
        f"Registered {req.type} repository '{req.name}'",
        req.url,
        project_id=req.associatedProjectId,
    )
    db.commit()
    db.refresh(rec)
    return {
        "id": rec.id,
        "name": rec.name,
        "type": rec.repo_type,
        "url": rec.url,
        "authMethod": rec.auth_method,
        "associatedProjectId": rec.associated_project_id,
        "credentialStatus": "Configured" if rec.credential_reference else "Public",
        "connectionStatus": rec.connection_status,
        "lastCheckMessage": rec.last_check_message,
        "createdAt": rec.created_at.isoformat(),
    }


@router.post("/repositories/test")
def test_repository(
    req: GitOpsRepositoryTest,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    validate_external_url(req.url, allow_http=True, allow_private=False)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    payload: dict = {
        "repo": req.url,
        "type": req.type.lower(),
        "insecure": req.tlsSkipVerify,
    }
    if req.credentialInput:
        if req.authMethod == "SSH":
            payload["sshPrivateKey"] = req.credentialInput
        else:
            payload["username"] = req.username or "git"
            payload["password"] = req.credentialInput
    res = argo_client.validate_repository(payload)
    return {"ok": True, "details": res}


@router.delete("/repositories/{repo_id}")
def delete_repository(
    repo_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(GitOpsRepositoryRecord)
        .filter(GitOpsRepositoryRecord.id == repo_id, GitOpsRepositoryRecord.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Repository not found.")
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    argo_client.delete_repository(rec.url)
    add_audit_log(db, sub.id, user.id, user.username, "Repository", f"Removed repository '{rec.name}'", rec.url)
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": repo_id}


# ---------------- Clusters ----------------

@router.get("/clusters")
def list_clusters(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(GitOpsClusterRecord)
        .filter(GitOpsClusterRecord.subscription_id == sub.id)
        .order_by(GitOpsClusterRecord.created_at.desc())
        .all()
    )
    return [
        {
            "id": c.id,
            "name": c.name,
            "distribution": c.distribution,
            "apiEndpoint": c.api_endpoint,
            "connectionStatus": c.connection_status,
            "createdAt": c.created_at.isoformat(),
            **(c.config_json or {}),
        }
        for c in rows
    ]


@router.post("/clusters", status_code=status.HTTP_201_CREATED)
def register_cluster(
    req: GitOpsClusterCreate,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    validate_external_url(req.apiEndpoint, allow_http=True, allow_private=False)
    argo_client, instance_id = get_tenant_argocd_client(db, sub.id)

    cred_payload = {
        "bearer_token": req.bearerToken or "",
        "kubeconfig": req.kubeconfigYaml or "",
        "ca_cert": req.caCertificate or "",
    }
    cred_ref = store_secret(db, sub.id, "gitops_cluster", cred_payload, metadata={"cluster": req.name})

    argo_cluster_payload = {
        "name": req.name,
        "server": req.apiEndpoint,
        "namespaces": req.allowedNamespaces,
        "config": {
            "bearerToken": req.bearerToken,
            "tlsClientConfig": {
                "insecure": not req.tlsVerify,
                "caData": req.caCertificate,
            },
        },
    }
    argo_res = argo_client.register_cluster(argo_cluster_payload)
    conn_state = ((argo_res.get("info") or {}).get("connectionState") or {}).get("status") or "Connected"

    rec = GitOpsClusterRecord(
        subscription_id=sub.id,
        argocd_instance_id=instance_id,
        name=req.name,
        distribution=req.distribution,
        api_endpoint=req.apiEndpoint,
        credential_reference=cred_ref,
        connection_status=conn_state,
        config_json={
            "description": req.description or "",
            "allowedNamespaces": req.allowedNamespaces,
            "tlsVerify": req.tlsVerify,
            "leastPrivilegeServiceAccount": req.leastPrivilegeServiceAccount,
            **req.config,
        },
    )
    db.add(rec)
    add_audit_log(db, sub.id, user.id, user.username, "Cluster", f"Registered cluster '{req.name}'", req.apiEndpoint)
    db.commit()
    db.refresh(rec)
    return {
        "id": rec.id,
        "name": rec.name,
        "distribution": rec.distribution,
        "apiEndpoint": rec.api_endpoint,
        "connectionStatus": rec.connection_status,
        "createdAt": rec.created_at.isoformat(),
        **(rec.config_json or {}),
    }


@router.delete("/clusters/{cluster_id}")
def delete_cluster(
    cluster_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(GitOpsClusterRecord)
        .filter(GitOpsClusterRecord.id == cluster_id, GitOpsClusterRecord.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cluster not found.")
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    argo_client.delete_cluster(rec.api_endpoint)
    add_audit_log(db, sub.id, user.id, user.username, "Cluster", f"Removed cluster '{rec.name}'", rec.api_endpoint)
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": cluster_id}


# ---------------- Environments & AppProjects ----------------

@router.get("/environments")
def list_environments(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = db.query(GitOpsEnvironmentRecord).filter(GitOpsEnvironmentRecord.subscription_id == sub.id).all()
    return [
        {"id": e.id, "name": e.name, "type": e.env_type, "projectId": e.project_id, **(e.config_json or {})}
        for e in rows
    ]


@router.post("/environments", status_code=status.HTTP_201_CREATED)
def upsert_environment(
    req: GitOpsEnvironmentUpsert,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rec = None
    if req.id:
        rec = (
            db.query(GitOpsEnvironmentRecord)
            .filter(GitOpsEnvironmentRecord.id == req.id, GitOpsEnvironmentRecord.subscription_id == sub.id)
            .first()
        )
    cfg = {
        "customTypeName": req.customTypeName,
        "description": req.description,
        "clusterBindings": req.clusterBindings,
        "defaultNamespace": req.defaultNamespace,
        "defaultSyncPolicy": req.defaultSyncPolicy,
    }
    if rec is None:
        rec = GitOpsEnvironmentRecord(
            subscription_id=sub.id,
            name=req.name,
            env_type=req.type,
            project_id=req.projectId,
            config_json=cfg,
        )
        db.add(rec)
    else:
        rec.name = req.name
        rec.env_type = req.type
        rec.project_id = req.projectId
        rec.config_json = cfg
    db.commit()
    db.refresh(rec)
    return {"id": rec.id, "name": rec.name, "type": rec.env_type, "projectId": rec.project_id, **(rec.config_json or {})}


@router.get("/projects")
def list_projects(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = db.query(GitOpsProject).filter(GitOpsProject.subscription_id == sub.id).all()
    return [
        {
            "id": p.id,
            "name": p.name,
            "tenantOrg": p.tenant_org,
            "description": p.description,
            "enforceTenantIsolation": p.enforce_tenant_isolation,
            **(p.config_json or {}),
        }
        for p in rows
    ]


@router.post("/projects", status_code=status.HTTP_201_CREATED)
def upsert_project(
    req: GitOpsProjectUpsert,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    argo_project = {
        "metadata": {"name": req.name},
        "spec": {
            "description": req.description,
            "sourceRepos": ["*"] if req.allowAllProjectRepos else req.allowedRepoIds,
            "destinations": req.allowedDestinations or [{"namespace": "*", "server": "*"}],
            "clusterResourceWhitelist": req.clusterResourceWhitelist,
        },
    }
    argo_client.upsert_project(argo_project)

    rec = None
    if req.id:
        rec = db.query(GitOpsProject).filter(GitOpsProject.id == req.id, GitOpsProject.subscription_id == sub.id).first()
    cfg = {
        "allowedRepoIds": req.allowedRepoIds,
        "allowAllProjectRepos": req.allowAllProjectRepos,
        "allowedDestinations": req.allowedDestinations,
        "clusterResourceWhitelist": req.clusterResourceWhitelist,
        "clusterResourceBlacklist": req.clusterResourceBlacklist,
        "namespaceResourceBlacklist": req.namespaceResourceBlacklist,
        "roles": req.roles,
    }
    if rec is None:
        rec = GitOpsProject(
            subscription_id=sub.id,
            name=req.name,
            tenant_org=req.tenantOrg or sub.namespace,
            description=req.description,
            enforce_tenant_isolation=req.enforceTenantIsolation,
            config_json=cfg,
        )
        db.add(rec)
    else:
        rec.name = req.name
        rec.tenant_org = req.tenantOrg or rec.tenant_org
        rec.description = req.description
        rec.enforce_tenant_isolation = req.enforceTenantIsolation
        rec.config_json = cfg
    add_audit_log(db, sub.id, user.id, user.username, "AppProject", f"Saved AppProject '{req.name}'", req.name)
    db.commit()
    db.refresh(rec)
    return {
        "id": rec.id,
        "name": rec.name,
        "tenantOrg": rec.tenant_org,
        "description": rec.description,
        "enforceTenantIsolation": rec.enforce_tenant_isolation,
        **(rec.config_json or {}),
    }


# ---------------- Applications ----------------

@router.get("/applications")
def list_applications(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = (
        db.query(GitOpsApplicationRecord)
        .filter(GitOpsApplicationRecord.subscription_id == sub.id)
        .order_by(GitOpsApplicationRecord.updated_at.desc())
        .all()
    )
    return [
        {
            "id": a.id,
            "name": a.name,
            "projectId": a.project_id,
            "environmentId": a.environment_id,
            "clusterId": a.cluster_id,
            "namespace": a.namespace,
            "sourceType": a.source_type,
            "healthStatus": a.health_status,
            "syncStatus": a.sync_status,
            "createdAt": a.created_at.isoformat(),
            **(a.config_json or {}),
        }
        for a in rows
    ]


@router.post("/applications", status_code=status.HTTP_201_CREATED)
def create_application(
    req: GitOpsApplicationCreate,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    cluster = (
        db.query(GitOpsClusterRecord)
        .filter(GitOpsClusterRecord.id == req.clusterId, GitOpsClusterRecord.subscription_id == sub.id)
        .first()
    )
    if not cluster:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target cluster not found.")

    argo_client, instance_id = get_tenant_argocd_client(db, sub.id)
    argo_sync_policy = normalize_argo_sync_policy(req.syncPolicy)
    argo_spec = {
        "project": req.projectId or "default",
        "destination": {
            "server": cluster.api_endpoint,
            "namespace": req.namespace,
        },
        "syncPolicy": argo_sync_policy,
    }
    if len(req.sources) > 1:
        argo_spec["sources"] = [normalize_argo_source(s, req.targetRevision or "HEAD") for s in req.sources]
    else:
        primary_source = req.sources[0] if req.sources else {}
        argo_spec["source"] = normalize_argo_source(primary_source, req.targetRevision or "HEAD")

    argo_app_payload = {
        "metadata": {"name": req.name, "namespace": "argocd"},
        "spec": argo_spec,
    }
    argo_res = argo_client.create_or_update_application(argo_app_payload)
    argo_status = argo_res.get("status") or {}
    health = ((argo_status.get("health") or {}).get("status")) or "Unknown"
    sync_st = ((argo_status.get("sync") or {}).get("status")) or "OutOfSync"

    rec = GitOpsApplicationRecord(
        subscription_id=sub.id,
        argocd_instance_id=instance_id,
        name=req.name,
        project_id=req.projectId,
        environment_id=req.environmentId,
        cluster_id=req.clusterId,
        namespace=req.namespace,
        source_type=req.sourceType,
        health_status=health,
        sync_status=sync_st,
        config_json={
            "microserviceGroup": req.microserviceGroup,
            "description": req.description,
            "labels": req.labels,
            "annotations": req.annotations,
            "sources": req.sources,
            "generatedSpec": req.generatedSpec,
            "syncPolicy": req.syncPolicy,
            "targetRevision": req.targetRevision,
        },
    )
    db.add(rec)
    add_audit_log(
        db,
        sub.id,
        user.id,
        user.username,
        "Application",
        f"Created Argo CD application '{req.name}'",
        req.name,
        project_id=req.projectId,
    )
    db.commit()
    db.refresh(rec)
    return {
        "id": rec.id,
        "name": rec.name,
        "projectId": rec.project_id,
        "environmentId": rec.environment_id,
        "clusterId": rec.cluster_id,
        "namespace": rec.namespace,
        "sourceType": rec.source_type,
        "healthStatus": rec.health_status,
        "syncStatus": rec.sync_status,
        **(rec.config_json or {}),
    }


def _get_app_or_404(db: Session, sub_id: str, app_id: str) -> GitOpsApplicationRecord:
    app = (
        db.query(GitOpsApplicationRecord)
        .filter(GitOpsApplicationRecord.id == app_id, GitOpsApplicationRecord.subscription_id == sub_id)
        .first()
    )
    if not app:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="GitOps application not found.")
    return app


@router.get("/applications/{app_id}")
def get_application(app_id: str, sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    a = _get_app_or_404(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    live = argo_client.get_application(a.name)
    argo_status = live.get("status") or {}
    a.health_status = ((argo_status.get("health") or {}).get("status")) or a.health_status
    a.sync_status = ((argo_status.get("sync") or {}).get("status")) or a.sync_status
    db.commit()
    return {
        "id": a.id,
        "name": a.name,
        "projectId": a.project_id,
        "environmentId": a.environment_id,
        "clusterId": a.cluster_id,
        "namespace": a.namespace,
        "sourceType": a.source_type,
        "healthStatus": a.health_status,
        "syncStatus": a.sync_status,
        "live": live,
        **(a.config_json or {}),
    }


@router.post("/applications/{app_id}/sync")
def sync_application(
    app_id: str,
    req: GitOpsSyncRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _get_app_or_404(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    started = datetime.now(timezone.utc)
    res = argo_client.sync_application(a.name, prune=req.prune, dry_run=req.dryRun, revision=req.revision)
    status_obj = res.get("status") or {}
    a.sync_status = ((status_obj.get("sync") or {}).get("status")) or "Synced"
    a.health_status = ((status_obj.get("health") or {}).get("status")) or a.health_status

    db.add(
        GitOpsDeploymentHistory(
            subscription_id=sub.id,
            application_id=a.id,
            application_name=a.name,
            project_id=a.project_id,
            environment_id=a.environment_id,
            environment_name=a.environment_id,
            cluster_id=a.cluster_id,
            cluster_name=a.cluster_id,
            namespace=a.namespace,
            revision=req.revision or ((status_obj.get("sync") or {}).get("revision")) or "HEAD",
            trigger_source="ManualSync",
            actor=user.username,
            status="Succeeded",
            message=f"Argo CD sync invoked (prune={req.prune}, dryRun={req.dryRun})",
            started_at=started,
            finished_at=datetime.now(timezone.utc),
        )
    )
    add_audit_log(db, sub.id, user.id, user.username, "ApplicationSync", f"Synced application '{a.name}'", a.name, project_id=a.project_id)
    db.commit()
    return {"status": "synced", "application": res}


@router.post("/applications/{app_id}/refresh")
def refresh_application(
    app_id: str,
    hard: bool = Query(False),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    a = _get_app_or_404(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    live = argo_client.get_application(a.name, refresh_mode="hard" if hard else "normal")
    status_obj = live.get("status") or {}
    a.health_status = ((status_obj.get("health") or {}).get("status")) or a.health_status
    a.sync_status = ((status_obj.get("sync") or {}).get("status")) or a.sync_status
    db.commit()
    return {"healthStatus": a.health_status, "syncStatus": a.sync_status, "live": live}


@router.post("/applications/{app_id}/rollback")
def rollback_application(
    app_id: str,
    req: GitOpsRollbackRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _get_app_or_404(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    rev_int = int(req.revision_id) if str(req.revision_id).isdigit() else 0
    res = argo_client.rollback_application(a.name, rev_int)
    add_audit_log(db, sub.id, user.id, user.username, "Rollback", f"Rolled back '{a.name}' to revision {req.revision_id}", a.name)
    db.commit()
    return {"status": "rolled_back", "result": res}


@router.delete("/applications/{app_id}")
def delete_application(
    app_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = _get_app_or_404(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    argo_client.delete_application(a.name)
    add_audit_log(db, sub.id, user.id, user.username, "Application", f"Deleted application '{a.name}'", a.name)
    db.delete(a)
    db.commit()
    return {"status": "deleted", "id": app_id}


@router.get("/applications/{app_id}/tree")
def get_application_tree(app_id: str, sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    a = _get_app_or_404(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    return argo_client.get_resource_tree(a.name)


@router.get("/applications/{app_id}/resources")
def get_application_resources(app_id: str, sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    a = _get_app_or_404(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    return argo_client.get_managed_resources(a.name)


@router.get("/applications/{app_id}/logs")
def get_application_pod_logs(
    app_id: str,
    pod_name: str = Query(...),
    container: Optional[str] = Query(None),
    namespace: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    a = _get_app_or_404(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    return {"logs": argo_client.get_pod_logs(a.name, pod_name=pod_name, container=container, namespace=namespace or a.namespace)}


@router.get("/applications/{app_id}/events")
def get_application_events(app_id: str, sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    a = _get_app_or_404(db, sub.id, app_id)
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    return argo_client.get_events(a.name)


# ---------------- ApplicationSets, History, Links, Audit ----------------

@router.get("/applicationsets")
def list_applicationsets(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = db.query(GitOpsApplicationSetRecord).filter(GitOpsApplicationSetRecord.subscription_id == sub.id).all()
    return [
        {"id": s.id, "name": s.name, "projectId": s.project_id, "generatorType": s.generator_type, "status": s.status, **(s.config_json or {})}
        for s in rows
    ]


@router.post("/applicationsets", status_code=status.HTTP_201_CREATED)
def create_applicationset(
    req: GitOpsApplicationSetCreate,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    _, instance_id = get_tenant_argocd_client(db, sub.id)
    rec = GitOpsApplicationSetRecord(
        subscription_id=sub.id,
        argocd_instance_id=instance_id,
        name=req.name,
        project_id=req.projectId,
        generator_type=req.generatorType,
        status="Active",
        config_json=req.model_dump(),
    )
    db.add(rec)
    db.commit()
    db.refresh(rec)
    return {"id": rec.id, "name": rec.name, "projectId": rec.project_id, "generatorType": rec.generator_type, "status": rec.status, **(rec.config_json or {})}


@router.get("/history")
def list_deployment_history(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = (
        db.query(GitOpsDeploymentHistory)
        .filter(GitOpsDeploymentHistory.subscription_id == sub.id)
        .order_by(GitOpsDeploymentHistory.started_at.desc())
        .limit(100)
        .all()
    )
    return [
        {
            "id": h.id,
            "applicationId": h.application_id,
            "applicationName": h.application_name,
            "projectId": h.project_id,
            "environmentId": h.environment_id,
            "environmentName": h.environment_name,
            "clusterId": h.cluster_id,
            "clusterName": h.cluster_name,
            "namespace": h.namespace,
            "revision": h.revision,
            "imageTag": h.image_tag,
            "triggerSource": h.trigger_source,
            "actor": h.actor,
            "status": h.status,
            "message": h.message,
            "durationMs": h.duration_ms,
            "startedAt": h.started_at.isoformat(),
            "finishedAt": h.finished_at.isoformat() if h.finished_at else None,
        }
        for h in rows
    ]


@router.get("/ci-cd-links")
def list_ci_cd_links(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = db.query(GitOpsCiToCdLink).filter(GitOpsCiToCdLink.subscription_id == sub.id).all()
    return [{"id": l.id, **(l.config_json or {})} for l in rows]


@router.post("/ci-cd-links", status_code=status.HTTP_201_CREATED)
def upsert_ci_cd_link(
    req: CiToCdLinkUpsert,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rec = GitOpsCiToCdLink(
        subscription_id=sub.id,
        ci_pipeline_id=req.ciPipelineId,
        gitops_application_id=req.gitopsApplicationId,
        config_json=req.model_dump(),
    )
    db.add(rec)
    db.commit()
    db.refresh(rec)
    return {"id": rec.id, **(rec.config_json or {})}


@router.get("/audit-logs")
def list_audit_logs(sub: Subscription = Depends(require_active_subscription), db: Session = Depends(get_db)):
    rows = (
        db.query(AuditLog)
        .filter(AuditLog.subscription_id == sub.id)
        .order_by(AuditLog.timestamp.desc())
        .limit(200)
        .all()
    )
    return [
        {
            "id": a.id,
            "actor": a.actor,
            "category": a.category,
            "action": a.action,
            "target": a.target,
            "projectId": a.project_id,
            "outcome": a.outcome,
            "details": a.details,
            "timestamp": a.timestamp.isoformat(),
        }
        for a in rows
    ]


@router.delete("/environments/{env_id}")
def delete_environment(
    env_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(GitOpsEnvironmentRecord)
        .filter(GitOpsEnvironmentRecord.id == env_id, GitOpsEnvironmentRecord.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Environment not found.")
    add_audit_log(db, sub.id, user.id, user.username, "Environment", f"Deleted environment '{rec.name}'", env_id)
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": env_id}


@router.delete("/projects/{project_id}")
def delete_project(
    project_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(GitOpsProject)
        .filter(GitOpsProject.id == project_id, GitOpsProject.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AppProject not found.")
    argo_client, _ = get_tenant_argocd_client(db, sub.id)
    argo_client.delete_project(rec.name)
    add_audit_log(db, sub.id, user.id, user.username, "AppProject", f"Deleted AppProject '{rec.name}'", rec.name)
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": project_id}


@router.delete("/applicationsets/{aset_id}")
def delete_applicationset(
    aset_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(GitOpsApplicationSetRecord)
        .filter(GitOpsApplicationSetRecord.id == aset_id, GitOpsApplicationSetRecord.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="ApplicationSet not found.")
    try:
        argo_client, _ = get_tenant_argocd_client(db, sub.id)
        argo_client.delete_applicationset(rec.name)
    except Exception:
        pass
    add_audit_log(db, sub.id, user.id, user.username, "ApplicationSet", f"Deleted ApplicationSet '{rec.name}'", rec.name)
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": aset_id}


@router.delete("/ci-cd-links/{link_id}")
def delete_ci_cd_link_legacy(
    link_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(GitOpsCiToCdLink)
        .filter(GitOpsCiToCdLink.id == link_id, GitOpsCiToCdLink.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="CI-to-CD link not found.")
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": link_id}

