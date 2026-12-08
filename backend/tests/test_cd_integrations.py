import hashlib
import hmac
import json

import respx
from httpx import Response

from app.models.build_reports import BuildSonarQubeReport, BuildTrivyReport
from app.models.gitops import GitOpsCiToCdLink
from app.models.pipeline import Pipeline
from app.models.subscription import ToolInstance
from app.services.credential_service import store_secret
from tests.test_isolation_and_pipelines import _seed_active_tenant


@respx.mock
def test_cd_sonarqube_trivy_harbor_manifest_commit_and_ci_webhook(client, db_session):
    session, _ = db_session
    user_a, sub_a, j_inst_a, tok_a = _seed_active_tenant(
        session, "cdinteg", "https://jenkins.cdinteg.example.com"
    )
    headers_a = {"Authorization": f"Bearer {tok_a}"}
    argo_base = "https://argocd.cdinteg.example.com"

    # Mock Argo CD
    respx.post(f"{argo_base}/api/v1/repositories").mock(
        return_value=Response(200, json={"connectionState": {"status": "Successful"}})
    )
    respx.post(f"{argo_base}/api/v1/clusters").mock(
        return_value=Response(200, json={"info": {"connectionState": {"status": "Successful"}}})
    )
    respx.post(f"{argo_base}/api/v1/projects").mock(
        return_value=Response(200, json={"metadata": {"name": "core"}})
    )
    respx.post(f"{argo_base}/api/v1/applications").mock(
        return_value=Response(200, json={"status": {"health": {"status": "Healthy"}, "sync": {"status": "Synced", "revision": "abc123"}}})
    )
    respx.post(f"{argo_base}/api/v1/applications/billing-api/sync").mock(
        return_value=Response(200, json={"status": {"health": {"status": "Healthy"}, "sync": {"status": "Synced", "revision": "abc124"}}})
    )

    # Seed Harbor ToolInstance on tenant subscription
    harbor_cred = store_secret(
        session, sub_a.id, "tool_harbor", {"username": "robot", "password": "harbor-password"}
    )
    harbor_inst = ToolInstance(
        subscription_id=sub_a.id,
        tool_type="harbor",
        instance_name="harbor-cdinteg",
        service_url="https://harbor.cdinteg.example.com",
        namespace=sub_a.namespace,
        credential_reference=harbor_cred,
        status="ACTIVE",
    )
    session.add(harbor_inst)

    # Seed CI Pipeline + SonarQube FAIL build #10 + PASS build #11 + Trivy reports
    pipe = Pipeline(
        subscription_id=sub_a.id,
        jenkins_instance_id=j_inst_a.id,
        pipeline_name="billing-service",
        identifier="billing_service",
        pipeline_type="SingleBranch",
        repository_url="https://github.com/acme/billing",
        jenkins_job_path="job/billing_service",
        status="READY",
    )
    session.add(pipe)
    session.flush()

    session.add_all(
        [
            BuildSonarQubeReport(
                subscription_id=sub_a.id,
                pipeline_id=pipe.id,
                branch="main",
                build_number=10,
                step_key="default",
                qg_status="ERROR",
            ),
            BuildTrivyReport(
                subscription_id=sub_a.id,
                pipeline_id=pipe.id,
                branch="main",
                build_number=10,
                scan_type="image",
                summary_json={"severity_counts": {"CRITICAL": 3, "HIGH": 8}},
                secrets_redacted_json=[{"rule": "aws-access-key", "match": "***"}],
            ),
            BuildSonarQubeReport(
                subscription_id=sub_a.id,
                pipeline_id=pipe.id,
                branch="main",
                build_number=11,
                step_key="default",
                qg_status="OK",
            ),
            BuildTrivyReport(
                subscription_id=sub_a.id,
                pipeline_id=pipe.id,
                branch="main",
                build_number=11,
                scan_type="image",
                summary_json={"severity_counts": {"CRITICAL": 0, "HIGH": 1}},
                secrets_redacted_json=[],
            ),
        ]
    )
    session.commit()

    # 1. Verify Harbor platform reuse + live tags inspection
    regs = client.get("/api/cd/registries", headers=headers_a)
    assert regs.status_code == 200
    harbor_regs = [r for r in regs.json() if r["registryType"] == "harbor"]
    assert len(harbor_regs) == 1
    assert harbor_regs[0]["reusedFromPlatform"] is True
    harbor_id = harbor_regs[0]["id"]

    respx.get("https://harbor.cdinteg.example.com/api/v2.0/projects/apps/repositories/billing/artifacts").mock(
        return_value=Response(
            200,
            json=[{"digest": "sha256:9999", "tags": [{"name": "v1.1.0"}], "push_time": "2026-01-01T00:00:00Z", "scan_overview": {}}],
        )
    )
    tags_resp = client.get(f"/api/cd/registries/{harbor_id}/tags?repository=apps/billing", headers=headers_a)
    assert tags_resp.status_code == 200
    assert tags_resp.json()["artifacts"][0]["digest"] == "sha256:9999"

    # 2. Repo, Cluster, Env with SonarQube + Trivy + Immutable Digest gate
    repo_resp = client.post(
        "/api/cd/repositories",
        headers=headers_a,
        json={
            "name": "billing-gitops",
            "type": "Git",
            "url": "https://github.com/acme/billing-gitops",
            "authMethod": "PAT",
            "username": "git",
            "rawSecretInput": "ghp_write_tok",
        },
    )
    assert repo_resp.status_code == 201
    repo_id = repo_resp.json()["id"]

    cl_resp = client.post(
        "/api/cd/clusters",
        headers=headers_a,
        json={
            "name": "prod-aks",
            "distribution": "AKS",
            "apiEndpoint": "https://aks-prod.acme.example.com",
            "bearerToken": "aks-tok",
            "allowedNamespaces": ["billing-prod"],
        },
    )
    assert cl_resp.status_code == 201
    cluster_id = cl_resp.json()["id"]

    env_resp = client.post(
        "/api/gitops/environments",
        headers=headers_a,
        json={"name": "Production", "type": "Production"},
    )
    assert env_resp.status_code == 201
    env_id = env_resp.json()["id"]

    pol_resp = client.put(
        f"/api/cd/environments/{env_id}/policy",
        headers=headers_a,
        json={
            "syncMode": "Manual",
            "requireManualApproval": False,
            "allowedCiBranches": ["main"],
            "requireSonarQubeQG": True,
            "trivyMaxCritical": 0,
            "trivyMaxHigh": 2,
            "blockOnTrivySecrets": True,
            "requireImmutableDigests": True,
        },
    )
    assert pol_resp.status_code == 200

    app_resp = client.post(
        "/api/cd/applications",
        headers=headers_a,
        json={
            "name": "billing-api",
            "projectId": "default",
            "environmentId": env_id,
            "clusterId": cluster_id,
            "namespace": "billing-prod",
            "sourceType": "KubernetesYAML",
            "sources": [{"repoUrl": "https://github.com/acme/billing-gitops", "path": "apps/billing"}],
        },
    )
    assert app_resp.status_code == 201
    app_id = app_resp.json()["id"]

    # 3. Release from failing build #10 must be BLOCKED (403)
    bad_rel = client.post(
        "/api/cd/releases",
        headers=headers_a,
        json={
            "name": "billing-api",
            "versionTag": "v1.0.10",
            "projectId": "default",
            "applicationId": app_id,
            "pipelineId": pipe.id,
            "buildNumber": 10,
            "branch": "main",
            "imageRepository": "harbor.cdinteg.example.com/apps/billing",
            "imageTag": "v1.0.10",
            "imageDigest": "sha256:aaaa",
        },
    )
    assert bad_rel.status_code == 201
    bad_prom = client.post(
        f"/api/cd/releases/{bad_rel.json()['id']}/promote",
        headers=headers_a,
        json={"targetEnvironmentId": env_id, "targetApplicationId": app_id, "updateGit": False},
    )
    assert bad_prom.status_code == 403
    detail = bad_prom.json()["detail"]
    assert "SonarQube Quality Gate" in detail
    assert "Trivy found 3 critical" in detail
    assert "Trivy detected 1 secret" in detail

    # Release from passing build #11 passes security gates cleanly
    good_rel = client.post(
        "/api/cd/releases",
        headers=headers_a,
        json={
            "name": "billing-api",
            "versionTag": "v1.0.11",
            "projectId": "default",
            "applicationId": app_id,
            "pipelineId": pipe.id,
            "buildNumber": 11,
            "branch": "main",
            "imageRepository": "harbor.cdinteg.example.com/apps/billing",
            "imageTag": "v1.0.11",
            "imageDigest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        },
    )
    assert good_rel.status_code == 201
    assert good_rel.json()["sonarqubeStatus"] == "OK"
    good_prom = client.post(
        f"/api/cd/releases/{good_rel.json()['id']}/promote",
        headers=headers_a,
        json={"targetEnvironmentId": env_id, "targetApplicationId": app_id, "updateGit": False},
    )
    assert good_prom.status_code == 200
    assert good_prom.json()["status"] == "promoted"

    # 4. Visual Manifest Builder Commit to Git (Pull Request mode)
    respx.get("https://api.github.com/repos/acme/billing-gitops/git/ref/heads/main").mock(
        return_value=Response(200, json={"object": {"sha": "base-sha-1"}})
    )
    respx.post("https://api.github.com/repos/acme/billing-gitops/git/refs").mock(
        return_value=Response(201, json={"ref": "refs/heads/gitops-pr"})
    )
    respx.get(url__regex=r"https://api\.github\.com/repos/acme/billing-gitops/contents/(?!apps/billing/values\.yaml).*").mock(
        return_value=Response(404)
    )
    respx.put(url__regex=r"https://api\.github\.com/repos/acme/billing-gitops/contents/.*").mock(
        return_value=Response(201, json={"commit": {"sha": "commit-sha-pr"}})
    )
    respx.post("https://api.github.com/repos/acme/billing-gitops/pulls").mock(
        return_value=Response(201, json={"html_url": "https://github.com/acme/billing-gitops/pull/77"})
    )

    commit_resp = client.post(
        "/api/cd/manifests/commit",
        headers=headers_a,
        json={
            "repositoryId": repo_id,
            "branch": "main",
            "outputFormat": "k8s",
            "commitMode": "PullRequest",
            "spec": {
                "name": "billing-api",
                "namespace": "billing-prod",
                "image": "harbor.cdinteg.example.com/apps/billing",
                "imageTag": "v1.0.11",
            },
        },
    )
    assert commit_resp.status_code == 200
    assert commit_resp.json()["git"]["pr_url"] == "https://github.com/acme/billing-gitops/pull/77"

    # 5. CI-to-CD Webhook HMAC validation, policy enforcement, YAML update & idempotency
    wh_secret = "cd-webhook-secret-999"
    wh_secret_ref = store_secret(session, sub_a.id, "ci_cd_webhook", {"secret": wh_secret})
    ci_link = GitOpsCiToCdLink(
        subscription_id=sub_a.id,
        ci_pipeline_id=pipe.id,
        gitops_application_id=app_id,
        secret_ref=wh_secret_ref,
        config_json={
            "enabled": True,
            "gitopsRepoId": repo_id,
            "gitopsBranch": "main",
            "targetFilePath": "apps/billing/values.yaml",
            "manifestOrValuesKey": "image.tag",
            "updateMethod": "DirectCommit",
            "autoSyncAfterUpdate": True,
        },
    )
    session.add(ci_link)
    session.commit()

    import base64

    values_b64 = base64.b64encode(b"image:\n  repository: billing\n  tag: old\n").decode("ascii")
    respx.get("https://api.github.com/repos/acme/billing-gitops/contents/apps/billing/values.yaml").mock(
        return_value=Response(200, json={"content": values_b64, "encoding": "base64", "sha": "val-sha-1"})
    )

    # Invalid HMAC rejected (401)
    bad_body = json.dumps({"pipelineId": pipe.id, "buildNumber": 11}).encode("utf-8")
    assert (
        client.post(
            "/api/cd/webhooks/ci-build",
            content=bad_body,
            headers={"X-Delivery-Id": "deliv-bad", "X-CD-Signature": "sha256=deadbeef"},
        ).status_code
        == 401
    )

    # Failing build #10 rejected by policy (403)
    fail_body = json.dumps(
        {
            "pipelineId": pipe.id,
            "buildNumber": 10,
            "branch": "main",
            "imageTag": "v1.0.10",
            "imageDigest": "sha256:cccc",
        }
    ).encode("utf-8")
    fail_sig = "sha256=" + hmac.new(wh_secret.encode("utf-8"), fail_body, hashlib.sha256).hexdigest()
    assert (
        client.post(
            "/api/cd/webhooks/ci-build",
            content=fail_body,
            headers={"X-Delivery-Id": "deliv-fail-10", "X-CD-Signature": fail_sig},
        ).status_code
        == 403
    )

    # Passing build #11 processed cleanly and updates YAML + syncs
    ok_body = json.dumps(
        {
            "pipelineId": pipe.id,
            "buildNumber": 11,
            "branch": "main",
            "imageTag": "v1.0.11",
            "imageDigest": "sha256:dddd",
        }
    ).encode("utf-8")
    ok_sig = "sha256=" + hmac.new(wh_secret.encode("utf-8"), ok_body, hashlib.sha256).hexdigest()
    ok_wh = client.post(
        "/api/cd/webhooks/ci-build",
        content=ok_body,
        headers={"X-Delivery-Id": "deliv-ok-11", "X-CD-Signature": ok_sig},
    )
    assert ok_wh.status_code == 200
    assert ok_wh.json()["status"] == "processed"
    assert str(ok_wh.json()["sync"]["status"]).lower() in ("synced", "succeeded", "queued")

    # Duplicate delivery ID ignored safely
    dup_wh = client.post(
        "/api/cd/webhooks/ci-build",
        content=ok_body,
        headers={"X-Delivery-Id": "deliv-ok-11", "X-CD-Signature": ok_sig},
    )
    assert dup_wh.status_code == 200
    assert dup_wh.json()["status"] == "duplicate_ignored"
