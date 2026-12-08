import respx
from httpx import Response

from app.models.gitops import CDProjectRBACBinding
from tests.test_isolation_and_pipelines import _seed_active_tenant


@respx.mock
def test_cd_security_ssrf_redaction_kubeconfig_rbac_and_tenant_isolation(client, db_session):
    session, _ = db_session
    user_a, sub_a, _j_a, tok_a = _seed_active_tenant(
        session, "cdsec_a", "https://jenkins.cdseca.example.com"
    )
    _user_b, _sub_b, _j_b, tok_b = _seed_active_tenant(
        session, "cdsec_b", "https://jenkins.cdsecb.example.com"
    )
    headers_a = {"Authorization": f"Bearer {tok_a}"}
    headers_b = {"Authorization": f"Bearer {tok_b}"}
    argo_a = "https://argocd.cdsec_a.example.com"

    # 1. SSRF & scheme blocks on repo, cluster, and notifications
    for bad_url in [
        "http://127.0.0.1:8080/repo.git",
        "http://169.254.169.254/latest/meta-data",
        "https://10.0.0.5/internal.git",
        "file:///etc/passwd",
    ]:
        r_repo = client.post(
            "/api/cd/repositories",
            headers=headers_a,
            json={"name": "bad-repo", "type": "Git", "url": bad_url, "authMethod": "Public"},
        )
        assert r_repo.status_code == 400

        r_cl = client.post(
            "/api/cd/clusters",
            headers=headers_a,
            json={"name": "bad-cluster", "distribution": "Other", "apiEndpoint": bad_url, "bearerToken": "t"},
        )
        assert r_cl.status_code == 400

    # 2. Kubeconfig exec & auth-provider plugin rejection (400)
    exec_kubeconfig = """
apiVersion: v1
kind: Config
current-context: eks
clusters:
- name: eks
  cluster:
    server: https://eks-bad.acme.example.com
users:
- name: eks-exec
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1beta1
      command: aws
contexts:
- name: eks
  context:
    cluster: eks
    user: eks-exec
"""
    assert (
        client.post(
            "/api/cd/clusters/parse-kubeconfig",
            headers=headers_a,
            json={"kubeconfigYaml": exec_kubeconfig},
        ).status_code
        == 400
    )

    auth_provider_kubeconfig = """
apiVersion: v1
kind: Config
current-context: gke
clusters:
- name: gke
  cluster:
    server: https://gke-bad.acme.example.com
users:
- name: gke-user
  user:
    auth-provider:
      name: gcp
contexts:
- name: gke
  context:
    cluster: gke
    user: gke-user
"""
    assert (
        client.post(
            "/api/cd/clusters/parse-kubeconfig",
            headers=headers_a,
            json={"kubeconfigYaml": auth_provider_kubeconfig},
        ).status_code
        == 400
    )

    # Mock Argo CD for tenant A
    respx.post(f"{argo_a}/api/v1/repositories").mock(return_value=Response(200, json={"connectionState": {"status": "Successful"}}))
    respx.post(f"{argo_a}/api/v1/clusters").mock(return_value=Response(200, json={"info": {"connectionState": {"status": "Successful"}}}))
    respx.post(f"{argo_a}/api/v1/projects").mock(return_value=Response(200, json={"metadata": {"name": "isolated-proj"}}))
    respx.post(f"{argo_a}/api/v1/applications").mock(
        return_value=Response(200, json={"status": {"health": {"status": "Healthy"}, "sync": {"status": "Synced", "revision": "r1"}}})
    )
    respx.post(f"{argo_a}/api/v1/applications/secret-app/sync").mock(
        return_value=Response(200, json={"status": {"health": {"status": "Healthy"}, "sync": {"status": "Synced", "revision": "r2"}}})
    )

    # Setup valid repo, cluster, isolated project, dev & prod environments, and app
    repo_a = client.post(
        "/api/cd/repositories",
        headers=headers_a,
        json={"name": "allowed-repo", "type": "Git", "url": "https://github.com/acme/allowed", "authMethod": "Public"},
    ).json()["id"]
    cl_a = client.post(
        "/api/cd/clusters",
        headers=headers_a,
        json={"name": "sec-eks", "distribution": "EKS", "apiEndpoint": "https://sec-eks.acme.example.com", "bearerToken": "tok"},
    ).json()["id"]
    proj_a = client.post(
        "/api/gitops/projects",
        headers=headers_a,
        json={
            "name": "isolated-proj",
            "allowedRepoIds": [repo_a],
            "allowAllProjectRepos": False,
            "allowedDestinations": [{"server": "https://sec-eks.acme.example.com", "namespace": "team-*"}],
            "enforceTenantIsolation": True,
        },
    ).json()["id"]
    env_dev = client.post(
        "/api/gitops/environments",
        headers=headers_a,
        json={"name": "Development", "type": "Development", "projectId": proj_a},
    ).json()["id"]
    env_prod = client.post(
        "/api/gitops/environments",
        headers=headers_a,
        json={"name": "Production", "type": "Production", "projectId": proj_a},
    ).json()["id"]

    # 3. Control-plane namespace & AppProject allowlist isolation
    for bad_ns in ["argocd", "kube-system", "other-ns"]:
        ns_resp = client.post(
            "/api/cd/applications",
            headers=headers_a,
            json={
                "name": "blocked-ns-app",
                "projectId": proj_a,
                "environmentId": env_prod,
                "clusterId": cl_a,
                "namespace": bad_ns,
                "sources": [{"repoUrl": "https://github.com/acme/allowed", "path": "manifests"}],
            },
        )
        assert ns_resp.status_code == 403

    bad_repo_app = client.post(
        "/api/cd/applications",
        headers=headers_a,
        json={
            "name": "blocked-repo-app",
            "projectId": proj_a,
            "environmentId": env_prod,
            "clusterId": cl_a,
            "namespace": "team-payments",
            "sources": [{"repoUrl": "https://github.com/untrusted/evil", "path": "manifests"}],
        },
    )
    assert bad_repo_app.status_code == 403

    app_a = client.post(
        "/api/cd/applications",
        headers=headers_a,
        json={
            "name": "secret-app",
            "projectId": proj_a,
            "environmentId": env_prod,
            "clusterId": cl_a,
            "namespace": "team-payments",
            "sources": [{"repoUrl": "https://github.com/acme/allowed", "path": "manifests"}],
        },
    )
    assert app_a.status_code == 201
    app_id = app_a.json()["id"]

    # 4. Kubernetes Secret redaction in /manifests & /diff
    secret_yaml = (
        "apiVersion: v1\n"
        "kind: Secret\n"
        "metadata:\n"
        "  name: db-creds\n"
        "  namespace: team-payments\n"
        "  annotations:\n"
        "    kubectl.kubernetes.io/last-applied-configuration: '{\"data\":{\"password\":\"c3VwZXJzZWNyZXQ=\"}}'\n"
        "data:\n"
        "  password: c3VwZXJzZWNyZXQ=\n"
        "stringData:\n"
        "  api_key: super-plaintext-key\n"
    )
    respx.get(f"{argo_a}/api/v1/applications/secret-app/manifests").mock(
        return_value=Response(200, json={"manifests": [secret_yaml]})
    )
    respx.get(f"{argo_a}/api/v1/applications/secret-app/managed-resources").mock(
        return_value=Response(
            200,
            json={
                "items": [
                    {
                        "kind": "Secret",
                        "name": "db-creds",
                        "namespace": "team-payments",
                        "targetState": secret_yaml,
                        "liveState": secret_yaml,
                    }
                ]
            },
        )
    )

    man_resp = client.get(f"/api/cd/applications/{app_id}/manifests", headers=headers_a)
    assert man_resp.status_code == 200
    redacted_man = man_resp.json()["manifests"][0]
    assert "c3VwZXJzZWNyZXQ=" not in redacted_man
    assert "super-plaintext-key" not in redacted_man
    assert "<REDACTED>" in redacted_man
    assert "<REDACTED_SECRET_ANNOTATION>" in redacted_man

    diff_resp = client.get(f"/api/cd/applications/{app_id}/diff", headers=headers_a)
    assert diff_resp.status_code == 200
    assert "c3VwZXJzZWNyZXQ=" not in diff_resp.json()["resources"][0]["desired"]
    assert "<REDACTED>" in diff_resp.json()["resources"][0]["desired"]

    # 5. Cross-tenant isolation (Tenant B cannot view or mutate Tenant A resources)
    assert client.get("/api/cd/applications", headers=headers_b).json() == []
    assert client.get(f"/api/cd/applications/{app_id}/diff", headers=headers_b).status_code == 404
    assert client.post(f"/api/cd/applications/{app_id}/sync", headers=headers_b, json={}).status_code == 404
    assert client.get(f"/api/cd/clusters/{cl_a}/details", headers=headers_b).status_code == 404
    assert client.delete(f"/api/cd/repositories/{repo_a}", headers=headers_b).status_code == 404

    # 6. AppProject RBAC role matrix enforcement via CDProjectRBACBinding
    binding = CDProjectRBACBinding(
        subscription_id=sub_a.id,
        project_id=proj_a,
        user_id=user_a.id,
        username=user_a.username,
        role="CDViewer",
        created_by="platform",
    )
    session.add(binding)
    session.commit()

    # CDViewer blocked from creating, syncing, deleting, governance
    assert (
        client.post(f"/api/cd/applications/{app_id}/sync", headers=headers_a, json={}).status_code
        == 403
    )
    assert client.delete(f"/api/cd/applications/{app_id}", headers=headers_a).status_code == 403
    assert (
        client.put(f"/api/cd/environments/{env_prod}/policy", headers=headers_a, json={}).status_code
        == 403
    )

    # CDDeveloper can sync dev app, but NOT prod app
    binding.role = "CDDeveloper"
    session.commit()
    dev_app = client.post(
        "/api/cd/applications",
        headers=headers_a,
        json={
            "name": "secret-dev-app",
            "projectId": proj_a,
            "environmentId": env_dev,
            "clusterId": cl_a,
            "namespace": "team-dev",
            "sources": [{"repoUrl": "https://github.com/acme/allowed", "path": "manifests"}],
        },
    )
    assert dev_app.status_code == 201
    respx.post(f"{argo_a}/api/v1/applications/secret-dev-app/sync").mock(
        return_value=Response(200, json={"status": {"health": {"status": "Healthy"}, "sync": {"status": "Synced", "revision": "r1"}}})
    )
    assert client.post(f"/api/cd/applications/{dev_app.json()['id']}/sync", headers=headers_a, json={}).status_code == 200
    assert client.post(f"/api/cd/applications/{app_id}/sync", headers=headers_a, json={}).status_code == 403

    # CDOperator can sync prod, cannot delete
    binding.role = "CDOperator"
    session.commit()
    assert client.post(f"/api/cd/applications/{app_id}/sync", headers=headers_a, json={}).status_code == 200
    assert client.delete(f"/api/cd/applications/{app_id}", headers=headers_a).status_code == 403

    # Visual Manifest Builder rejects inline plaintext secret env vars (400)
    secret_env_gen = client.post(
        "/api/cd/manifests/generate",
        headers=headers_a,
        json={
            "outputFormat": "k8s",
            "spec": {
                "name": "bad-env-app",
                "namespace": "team-dev",
                "image": "ghcr.io/acme/app",
                "envVars": [{"name": "DB_PASSWORD", "value": "plaintext123"}],
            },
        },
    )
    assert secret_env_gen.status_code == 400
    assert "plaintext secret" in secret_env_gen.json()["detail"].lower()
