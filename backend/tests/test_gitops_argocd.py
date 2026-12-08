import respx
from httpx import Response

from tests.test_isolation_and_pipelines import _seed_active_tenant


@respx.mock
def test_scenario_g_tenant_isolated_argocd_gitops_workflow(client, db_session):
    session, _ = db_session
    _user_a, _sub_a, _j_a, tok_a = _seed_active_tenant(
        session, "cdtenanta", "https://jenkins.cdtenanta.example.com"
    )
    _user_b, _sub_b, _j_b, tok_b = _seed_active_tenant(
        session, "cdtenantb", "https://jenkins.cdtenantb.example.com"
    )

    argo_base_a = "https://argocd.cdtenanta.example.com"
    respx.post(f"{argo_base_a}/api/v1/repositories").mock(
        return_value=Response(200, json={"connectionState": {"status": "Successful", "message": "OK"}})
    )
    respx.post(f"{argo_base_a}/api/v1/clusters").mock(
        return_value=Response(200, json={"info": {"connectionState": {"status": "Successful"}}})
    )
    respx.post(f"{argo_base_a}/api/v1/applications").mock(
        return_value=Response(200, json={"status": {"health": {"status": "Healthy"}, "sync": {"status": "OutOfSync"}}})
    )
    respx.post(f"{argo_base_a}/api/v1/applications/orders-api/sync").mock(
        return_value=Response(200, json={"status": {"health": {"status": "Healthy"}, "sync": {"status": "Synced", "revision": "abc1234"}}})
    )

    headers_a = {"Authorization": f"Bearer {tok_a}"}
    headers_b = {"Authorization": f"Bearer {tok_b}"}

    repo_resp = client.post(
        "/api/gitops/repositories",
        headers=headers_a,
        json={
            "name": "orders-gitops",
            "type": "Git",
            "url": "https://github.com/acme/orders-gitops.git",
            "authMethod": "Public",
        },
    )
    assert repo_resp.status_code == 201

    cluster_resp = client.post(
        "/api/gitops/clusters",
        headers=headers_a,
        json={
            "name": "prod-eks-01",
            "distribution": "EKS",
            "apiEndpoint": "https://eks-prod.acme.example.com",
            "bearerToken": "k8s-sa-token",
        },
    )
    assert cluster_resp.status_code == 201
    cluster_id = cluster_resp.json()["id"]

    env_resp = client.post(
        "/api/gitops/environments",
        headers=headers_a,
        json={"name": "Production", "type": "Production"},
    )
    assert env_resp.status_code == 201
    env_id = env_resp.json()["id"]

    app_resp = client.post(
        "/api/gitops/applications",
        headers=headers_a,
        json={
            "name": "orders-api",
            "environmentId": env_id,
            "clusterId": cluster_id,
            "namespace": "orders-prod",
            "sourceType": "KubernetesYAML",
            "sources": [{"repoUrl": "https://github.com/acme/orders-gitops.git", "path": "manifests"}],
        },
    )
    assert app_resp.status_code == 201
    app_id = app_resp.json()["id"]

    sync_resp = client.post(
        f"/api/gitops/applications/{app_id}/sync",
        headers=headers_a,
        json={"prune": False, "dryRun": False},
    )
    assert sync_resp.status_code == 200
    assert sync_resp.json()["status"] == "synced"

    # Tenant B must have zero access to Tenant A's GitOps applications
    assert client.get(f"/api/gitops/applications/{app_id}", headers=headers_b).status_code == 404
    assert client.get("/api/gitops/applications", headers=headers_b).json() == []
