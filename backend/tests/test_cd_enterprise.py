from unittest.mock import patch

import respx
from httpx import Response

from app.main import app
from app.models.gitops import CDProjectRBACBinding
from app.security import require_active_subscription
from tests.test_isolation_and_pipelines import _seed_active_tenant


@respx.mock
def test_cd_enterprise_end_to_end_lifecycle(client, db_session):
    session, _ = db_session
    user_a, sub_a, _j_a, tok_a = _seed_active_tenant(
        session, "cdent", "https://jenkins.cdent.example.com"
    )
    reviewer_b, _sub_b, _j_b, tok_b = _seed_active_tenant(
        session, "cdreviewer", "https://jenkins.cdreviewer.example.com"
    )
    headers_a = {"Authorization": f"Bearer {tok_a}"}
    argo_base = "https://argocd.cdent.example.com"

    # Mock tenant Argo CD API endpoints
    respx.get(f"{argo_base}/api/version").mock(return_value=Response(200, json={"Version": "v2.13.1"}))
    respx.post(f"{argo_base}/api/v1/repositories").mock(
        return_value=Response(200, json={"connectionState": {"status": "Successful", "message": "Repo OK"}})
    )
    respx.post(f"{argo_base}/api/v1/repositories/validate").mock(
        return_value=Response(200, json={"ok": True})
    )
    respx.post(f"{argo_base}/api/v1/clusters").mock(
        return_value=Response(200, json={"info": {"connectionState": {"status": "Successful"}, "serverVersion": "v1.30.2"}})
    )
    respx.post(f"{argo_base}/api/v1/projects").mock(
        return_value=Response(200, json={"metadata": {"name": "payments"}})
    )
    respx.post(f"{argo_base}/api/v1/applications").mock(
        return_value=Response(200, json={"status": {"health": {"status": "Healthy"}, "sync": {"status": "Synced", "revision": "rev100"}}})
    )
    respx.put(f"{argo_base}/api/v1/applications/orders-api").mock(
        return_value=Response(200, json={"metadata": {"name": "orders-api"}})
    )
    respx.post(f"{argo_base}/api/v1/applications/orders-api/sync").mock(
        return_value=Response(200, json={"status": {"health": {"status": "Healthy"}, "sync": {"status": "Synced", "revision": "rev101"}}})
    )
    respx.post(f"{argo_base}/api/v1/applications/orders-api/rollback").mock(
        return_value=Response(200, json={"status": {"sync": {"status": "Synced", "revision": "rev099"}}})
    )

    # Mock GitHub discovery API
    respx.get("https://api.github.com/repos/acme/orders-gitops").mock(
        return_value=Response(200, json={"default_branch": "main", "private": False})
    )
    respx.get("https://api.github.com/repos/acme/orders-gitops/branches").mock(
        return_value=Response(200, json=[{"name": "main"}, {"name": "staging"}])
    )
    respx.get("https://api.github.com/repos/acme/orders-gitops/tags").mock(
        return_value=Response(200, json=[{"name": "v1.0.0"}])
    )
    respx.get("https://api.github.com/repos/acme/orders-gitops/commits").mock(
        return_value=Response(200, json=[{"sha": "abc1234567", "commit": {"message": "init", "author": {"name": "ci"}}}])
    )
    respx.get("https://api.github.com/repos/acme/orders-gitops/git/trees/main").mock(
        return_value=Response(
            200,
            json={
                "tree": [
                    {"path": "charts/orders/Chart.yaml", "type": "blob"},
                    {"path": "charts/orders/values.yaml", "type": "blob"},
                    {"path": "envs/prod/kustomization.yaml", "type": "blob"},
                ]
            },
        )
    )

    # Mock target Kubernetes API endpoints
    k8s_api = "https://eks-prod.acme.example.com"
    respx.get(f"{k8s_api}/version").mock(return_value=Response(200, json={"gitVersion": "v1.30.2"}))
    respx.get(f"{k8s_api}/apis").mock(return_value=Response(200, json={"groups": [{"name": "argoproj.io"}]}))
    respx.get(f"{k8s_api}/api/v1/namespaces").mock(return_value=Response(200, json={"items": [{"metadata": {"name": "orders-prod"}, "status": {"phase": "Active"}}]}))
    respx.get(f"{k8s_api}/api/v1/nodes").mock(return_value=Response(200, json={"items": [{"metadata": {"name": "node-1", "labels": {}}, "status": {"conditions": [{"type": "Ready", "status": "True"}], "nodeInfo": {"kubeletVersion": "v1.30.2"}}}]}))
    respx.get(f"{k8s_api}/apis/storage.k8s.io/v1/storageclasses").mock(return_value=Response(200, json={"items": [{"metadata": {"name": "gp3"}, "provisioner": "ebs.csi.aws.com"}]}))
    respx.get(f"{k8s_api}/api/v1/events").mock(return_value=Response(200, json={"items": []}))

    # 1. Overview before onboarding
    ov0 = client.get("/api/cd/overview", headers=headers_a)
    assert ov0.status_code == 200
    assert ov0.json()["argoInstance"]["version"] == "v2.13.1"
    assert ov0.json()["onboarding"]["instanceProvisioned"] is True

    # 2. Repository CRUD + secret rotation + discovery
    repo_resp = client.post(
        "/api/cd/repositories",
        headers=headers_a,
        json={
            "name": "orders-gitops",
            "type": "Git",
            "url": "https://github.com/acme/orders-gitops",
            "authMethod": "PAT",
            "username": "git",
            "rawSecretInput": "ghp_initial_secret",
        },
    )
    assert repo_resp.status_code == 201
    repo_id = repo_resp.json()["id"]

    rot_resp = client.post(
        f"/api/cd/repositories/{repo_id}/rotate",
        headers=headers_a,
        json={"rawSecretInput": "ghp_rotated_secret"},
    )
    assert rot_resp.status_code == 200
    assert rot_resp.json()["status"] == "rotated"

    disc_resp = client.post(f"/api/cd/repositories/{repo_id}/discover", headers=headers_a, json={})
    assert disc_resp.status_code == 200
    disc_data = disc_resp.json()
    assert any(b["name"] == "main" for b in disc_data["branches"])
    assert "charts/orders" in disc_data["detected"]["helm_charts"]

    # 3. Parse Kubeconfig + Cluster registration + live validation + details
    valid_kubeconfig = """
apiVersion: v1
kind: Config
current-context: prod-eks
clusters:
- name: prod-eks-cluster
  cluster:
    server: https://eks-prod.acme.example.com
users:
- name: deployer
  user:
    token: k8s-sa-bearer-token-123
contexts:
- name: prod-eks
  context:
    cluster: prod-eks-cluster
    user: deployer
    namespace: orders-prod
"""
    kc_parse = client.post(
        "/api/cd/clusters/parse-kubeconfig",
        headers=headers_a,
        json={"kubeconfigYaml": valid_kubeconfig},
    )
    assert kc_parse.status_code == 200
    assert kc_parse.json()["server"] == "https://eks-prod.acme.example.com"
    assert kc_parse.json()["hasToken"] is True

    cl_resp = client.post(
        "/api/cd/clusters?validate_live=true",
        headers=headers_a,
        json={
            "name": "prod-eks-01",
            "distribution": "EKS",
            "apiEndpoint": "https://eks-prod.acme.example.com",
            "connectionMethod": "Kubeconfig",
            "kubeconfigYaml": valid_kubeconfig,
            "allowedNamespaces": ["orders-prod"],
            "tlsVerify": True,
        },
    )
    assert cl_resp.status_code == 201
    cluster_id = cl_resp.json()["id"]
    assert cl_resp.json()["k8sVersion"] == "v1.30.2"

    cl_det = client.get(f"/api/cd/clusters/{cluster_id}/details", headers=headers_a)
    assert cl_det.status_code == 200
    assert cl_det.json()["live"]["nodes"][0]["name"] == "node-1"
    assert "gp3" in cl_det.json()["live"]["storage_classes"]

    # 4. Project & Environment + Policy
    proj_resp = client.post(
        "/api/gitops/projects",
        headers=headers_a,
        json={"name": "payments", "description": "Payments tenant project"},
    )
    assert proj_resp.status_code == 201
    project_id = proj_resp.json()["id"]

    env_resp = client.post(
        "/api/gitops/environments",
        headers=headers_a,
        json={"name": "Production", "type": "Production", "projectId": project_id},
    )
    assert env_resp.status_code == 201
    env_id = env_resp.json()["id"]

    pol_resp = client.put(
        f"/api/cd/environments/{env_id}/policy",
        headers=headers_a,
        json={
            "syncMode": "Manual",
            "requireManualApproval": True,
            "minApprovals": 1,
            "preventSelfApproval": True,
            "requireImmutableDigests": True,
            "enforceDeploymentWindows": True,
        },
    )
    assert pol_resp.status_code == 200
    assert pol_resp.json()["requireManualApproval"] is True

    # 5. Application creation with Auto-Sync & rollback pausing auto-sync
    app_resp = client.post(
        "/api/cd/applications",
        headers=headers_a,
        json={
            "name": "orders-api",
            "projectId": project_id,
            "environmentId": env_id,
            "clusterId": cluster_id,
            "namespace": "orders-prod",
            "sourceType": "KubernetesYAML",
            "sources": [{"repoUrl": "https://github.com/acme/orders-gitops", "path": "manifests"}],
            "syncPolicy": {"automated": {"prune": True, "selfHeal": True}},
        },
    )
    assert app_resp.status_code == 201
    app_id = app_resp.json()["id"]

    rb_resp = client.post(
        f"/api/cd/applications/{app_id}/rollback",
        headers=headers_a,
        json={"revisionId": "1", "pauseAutoSync": True, "mode": "ArgoHistory"},
    )
    assert rb_resp.status_code == 200
    assert rb_resp.json()["strategy"] == "ArgoHistoryRollback"

    # 6. Releases, Compare, Approval Quorum & Separation of Duties, Digest Invalidation
    rel1 = client.post(
        "/api/cd/releases",
        headers=headers_a,
        json={
            "name": "orders-api",
            "versionTag": "v1.0.0",
            "projectId": project_id,
            "applicationId": app_id,
            "imageRepository": "ghcr.io/acme/orders",
            "imageTag": "v1.0.0",
            "imageDigest": "sha256:1111111111111111111111111111111111111111111111111111111111111111",
        },
    )
    assert rel1.status_code == 201
    rel1_id = rel1.json()["id"]

    rel2 = client.post(
        "/api/cd/releases",
        headers=headers_a,
        json={
            "name": "orders-api",
            "versionTag": "v1.0.1",
            "projectId": project_id,
            "applicationId": app_id,
            "imageRepository": "ghcr.io/acme/orders",
            "imageTag": "v1.0.1",
            "imageDigest": "sha256:2222222222222222222222222222222222222222222222222222222222222222",
        },
    )
    assert rel2.status_code == 201
    rel2_id = rel2.json()["id"]

    cmp_resp = client.get(f"/api/cd/releases/compare?fromId={rel1_id}&toId={rel2_id}", headers=headers_a)
    assert cmp_resp.status_code == 200
    assert cmp_resp.json()["digestChanged"] is True

    # Promote release -> requires approval
    prom_req = client.post(
        f"/api/cd/releases/{rel2_id}/promote",
        headers=headers_a,
        json={"targetEnvironmentId": env_id, "targetApplicationId": app_id, "updateGit": False},
    )
    assert prom_req.status_code == 200
    assert prom_req.json()["status"] == "approval_required"
    approval_id = prom_req.json()["approvalRequest"]["id"]

    # Self-approval must be blocked by SoD (403)
    self_app = client.post(
        f"/api/cd/approvals/{approval_id}/decide",
        headers=headers_a,
        json={"decision": "Approved", "comment": "Self approving"},
    )
    assert self_app.status_code == 403

    # Bind reviewer_b on sub_a as CDReleaseManager and approve
    session.add(
        CDProjectRBACBinding(
            subscription_id=sub_a.id,
            project_id=project_id,
            user_id=reviewer_b.id,
            username=reviewer_b.username,
            role="CDReleaseManager",
            created_by=user_a.username,
        )
    )
    session.commit()

    orig_override = app.dependency_overrides.get(require_active_subscription)
    app.dependency_overrides[require_active_subscription] = lambda: sub_a
    try:
        app_dec = client.post(
            f"/api/cd/approvals/{approval_id}/decide",
            headers={"Authorization": f"Bearer {tok_b}"},
            json={"decision": "Approved", "comment": "Verified release digest"},
        )
    finally:
        if orig_override is not None:
            app.dependency_overrides[require_active_subscription] = orig_override
        else:
            app.dependency_overrides.pop(require_active_subscription, None)
    assert app_dec.status_code == 200
    assert app_dec.json()["status"] == "Approved"

    # Promotion with approved request succeeds
    prom_ok = client.post(
        f"/api/cd/releases/{rel2_id}/promote",
        headers=headers_a,
        json={
            "targetEnvironmentId": env_id,
            "targetApplicationId": app_id,
            "updateGit": False,
            "approvalRequestId": approval_id,
        },
    )
    assert prom_ok.status_code == 200
    assert prom_ok.json()["status"] == "promoted"

    # Stale approval invalidated if application config mutates
    app_upd = client.put(
        f"/api/cd/applications/{app_id}",
        headers=headers_a,
        json={"targetRevision": "v2.0.0"},
    )
    assert app_upd.status_code == 200
    app_list = client.get("/api/cd/approvals", headers=headers_a).json()
    assert any(a["id"] == approval_id and a["status"] == "Invalidated" for a in app_list)

    # 7. 14 Built-in CD Templates, clone, render, custom CRUD, Manifest Builder
    tpls = client.get("/api/cd/templates", headers=headers_a)
    assert tpls.status_code == 200
    assert len(tpls.json()) >= 14
    builtin_id = tpls.json()[0]["id"]
    assert client.delete(f"/api/cd/templates/{builtin_id}", headers=headers_a).status_code == 403

    cloned = client.post(f"/api/cd/templates/{builtin_id}/clone?name=Custom+Spring", headers=headers_a)
    assert cloned.status_code == 201
    cloned_id = cloned.json()["id"]

    rendered = client.post(
        f"/api/cd/templates/{cloned_id}/render",
        headers=headers_a,
        json={"appName": "billing-svc", "namespace": "billing", "outputFormat": "helm"},
    )
    assert rendered.status_code == 200
    assert any(f["path"].endswith("Chart.yaml") for f in rendered.json()["files"])
    assert client.delete(f"/api/cd/templates/{cloned_id}", headers=headers_a).status_code == 200

    man_gen = client.post(
        "/api/cd/manifests/generate",
        headers=headers_a,
        json={
            "outputFormat": "kustomize",
            "spec": {
                "name": "payments-worker",
                "namespace": "payments",
                "workloadKind": "Deployment",
                "image": "ghcr.io/acme/worker",
                "imageTag": "1.2.0",
                "imagePullSecretName": "harbor-pull-secret",
                "strategy": {"type": "Recreate"},
                "resources": {
                    "cpuRequest": "250m",
                    "cpuLimit": "1000m",
                    "memoryRequest": "256Mi",
                    "memoryLimit": "1Gi",
                },
                "service": {"enabled": True, "type": "ClusterIP", "port": 80},
                "ingress": {
                    "enabled": True,
                    "host": "worker.acme.example.com",
                    "ingressClassName": "alb",
                    "tlsEnabled": True,
                    "tlsSecretName": "worker-tls",
                },
                "storage": {"enabled": True, "size": "20Gi", "mountPath": "/data", "storageClassName": "gp3"},
                "hpa": {"enabled": True, "minReplicas": 2, "maxReplicas": 6, "targetCpuUtilization": 70},
                "probes": {
                    "livenessProbe": {"enabled": True, "type": "httpGet", "path": "/healthz", "port": 8080},
                    "readinessProbe": {"enabled": True, "type": "httpGet", "path": "/ready", "port": 8080},
                    "startupProbe": {"enabled": True, "type": "httpGet", "path": "/startup", "port": 8080, "failureThreshold": 12, "periodSeconds": 5},
                },
                "envVars": [{"name": "LOG_LEVEL", "value": "info"}],
                "secretRefNames": ["worker-db-secret"],
                "nodeSelector": {"workload": "compute"},
                "tolerations": [{"key": "dedicated", "operator": "Equal", "value": "payments", "effect": "NoSchedule"}],
                "affinity": {"podAntiAffinity": {"preferredDuringSchedulingIgnoredDuringExecution": []}},
            },
        },
    )
    assert man_gen.status_code == 200
    gen_files = {f["path"]: f["content"] for f in man_gen.json()["files"]}
    assert any("kustomization.yaml" in p for p in gen_files)
    dep_yaml = next(c for p, c in gen_files.items() if p.endswith("deployment.yaml"))
    assert "type: Recreate" in dep_yaml
    assert "startupProbe:" in dep_yaml
    assert "nodeSelector:" in dep_yaml
    assert "tolerations:" in dep_yaml
    assert "worker-db-secret" in dep_yaml
    ing_yaml = next(c for p, c in gen_files.items() if p.endswith("ingress.yaml"))
    assert "ingressClassName: alb" in ing_yaml
    assert "secretName: worker-tls" in ing_yaml

    from app.services.cd_manifest_service import normalize_argo_sync_policy

    argo_sp = normalize_argo_sync_policy(
        {
            "mode": "Automatic",
            "autoPrune": True,
            "selfHeal": True,
            "allowEmpty": False,
            "syncOptions": {
                "createNamespace": True,
                "pruneLast": True,
                "serverSideApply": True,
                "prunePropagationPolicy": "foreground",
            },
        }
    )
    assert argo_sp["automated"] == {"prune": True, "selfHeal": True, "allowEmpty": False}
    assert "CreateNamespace=true" in argo_sp["syncOptions"]
    assert "PruneLast=true" in argo_sp["syncOptions"]
    assert "ServerSideApply=true" in argo_sp["syncOptions"]

    # 8. Freeze window blocks automatic / non-override sync
    win_resp = client.post(
        "/api/cd/windows",
        headers=headers_a,
        json={
            "projectId": project_id,
            "environmentId": env_id,
            "name": "Black Friday Freeze",
            "windowType": "freeze",
            "cronSchedule": "* * * * *",
            "duration": "24h",
            "timezoneName": "UTC",
            "applicationsPattern": "*",
            "namespaces": [],
            "manualSyncOverride": False,
            "isActive": True,
            "reason": "Peak traffic lock",
        },
    )
    assert win_resp.status_code == 201

    blocked_sync = client.post(
        f"/api/cd/applications/{app_id}/sync",
        headers=headers_a,
        json={"prune": False, "dryRun": False},
    )
    assert blocked_sync.status_code == 403
    assert "freeze window" in blocked_sync.json()["detail"].lower()

    # 9. Audit Logs Export CSV/JSON
    csv_exp = client.get("/api/cd/audit-logs/export?format=csv", headers=headers_a)
    assert csv_exp.status_code == 200
    assert "text/csv" in csv_exp.headers["content-type"]
    assert "timestamp,actor,category" in csv_exp.text

    # 10. Notifications CRUD + Webhook test delivery
    respx.post("https://hooks.slack.example.com/services/T0/B0/X").mock(return_value=Response(200, text="ok"))
    notif = client.post(
        "/api/cd/notifications",
        headers=headers_a,
        json={
            "projectId": project_id,
            "name": "CD Alerts Slack",
            "channelType": "Slack",
            "endpointOrRecipients": "https://hooks.slack.example.com/services/T0/B0/X",
            "events": ["sync.succeeded", "sync.failed", "approval.requested"],
            "enabled": True,
        },
    )
    assert notif.status_code == 201
    notif_id = notif.json()["id"]
    test_deliv = client.post(f"/api/cd/notifications/{notif_id}/test", headers=headers_a)
    assert test_deliv.status_code == 200
    assert test_deliv.json()["status"] == "Delivered"

    # 11. Overview final check (onboarding 5/5)
    ov1 = client.get("/api/cd/overview", headers=headers_a)
    assert ov1.status_code == 200
    assert ov1.json()["onboarding"]["isOperational"] is True
    assert ov1.json()["onboarding"]["completedSteps"] == 5
