import hashlib
import hmac
import json
from unittest.mock import patch

import respx
from httpx import Response

from app.models.pipeline import GitHubConnection, Pipeline, PipelineCreationTask, WebhookMapping
from app.models.subscription import Subscription, ToolInstance
from app.models.user import User
from app.security import create_access_token, hash_password
from app.services.credential_service import store_secret
from app.services.pipeline_orchestrator import execute_pipeline_creation, retry_pipeline_task


def _seed_active_tenant(session, username: str, jenkins_url: str):
    user = User(
        username=username,
        email=f"{username}@example.com",
        password_hash=hash_password("SecretPass123!"),
        full_name=username.title(),
        organization=f"{username} Org",
        role="customer",
        is_active=True,
    )
    session.add(user)
    session.flush()

    sub = Subscription(
        user_id=user.id,
        plan="dedicated-cicd-saas",
        status="ACTIVE",
        namespace=f"tenant-{username}",
        infrastructure_id="provider-cluster-01",
    )
    session.add(sub)
    session.flush()

    j_cred = store_secret(
        session,
        sub.id,
        "tool_jenkins",
        {"username": "cicd-automation", "api_token": f"token-{username}"},
    )
    j_inst = ToolInstance(
        subscription_id=sub.id,
        tool_type="jenkins",
        instance_name=f"jenkins-{username}",
        service_url=jenkins_url,
        namespace=sub.namespace,
        credential_reference=j_cred,
        status="ACTIVE",
    )
    a_cred = store_secret(
        session,
        sub.id,
        "tool_argocd",
        {"api_token": f"argo-token-{username}"},
    )
    a_inst = ToolInstance(
        subscription_id=sub.id,
        tool_type="argocd",
        instance_name=f"argocd-{username}",
        service_url=f"https://argocd.{username}.example.com",
        namespace=sub.namespace,
        credential_reference=a_cred,
        status="ACTIVE",
    )
    session.add_all([j_inst, a_inst])
    session.commit()
    jwt_token, _, _ = create_access_token(user.id, user.username, user.role)
    return user, sub, j_inst, jwt_token


@respx.mock
def test_scenario_c_d_e_f_isolation_pipeline_conflict_pr_and_webhook(client, db_session):
    session, _ = db_session
    user_a, sub_a, j_inst_a, tok_a = _seed_active_tenant(
        session, "tenanta", "https://jenkins.tenanta.example.com"
    )
    user_b, sub_b, j_inst_b, tok_b = _seed_active_tenant(
        session, "tenantb", "https://jenkins.tenantb.example.com"
    )

    # Create GitHub connection for Tenant A
    gh_cred = store_secret(session, sub_a.id, "github_pat", {"access_token": "ghp_testtoken123456789"})
    gh_conn = GitHubConnection(
        subscription_id=sub_a.id,
        connection_name="Tenant A GitHub",
        authentication_type="pat",
        credential_reference=gh_cred,
        github_username="tenanta-dev",
        connection_status="Connected",
    )
    session.add(gh_conn)
    session.commit()

    # Tenant B cannot see Tenant A's GitHub connection or create a pipeline referencing it
    resp_b_conn = client.get("/api/github/connections", headers={"Authorization": f"Bearer {tok_b}"})
    assert resp_b_conn.status_code == 200
    assert resp_b_conn.json() == []

    class FakeDelay:
        id = "celery-pipe-1"

    # Mock Tenant A Jenkins & GitHub API
    respx.get("https://jenkins.tenanta.example.com/api/json").mock(return_value=Response(200, json={}))
    respx.get("https://jenkins.tenanta.example.com/crumbIssuer/api/json").mock(return_value=Response(404))
    respx.get(url__regex=r"https://jenkins\.tenanta\.example\.com/credentials/.*").mock(return_value=Response(404))
    respx.post("https://jenkins.tenanta.example.com/credentials/store/system/domain/_/createCredentials").mock(
        return_value=Response(200)
    )
    respx.get("https://jenkins.tenanta.example.com/job/svc_payment/api/json").mock(return_value=Response(404))
    respx.post("https://jenkins.tenanta.example.com/createItem").mock(return_value=Response(200))

    respx.get("https://api.github.com/repos/acme/payments").mock(
        return_value=Response(200, json={"full_name": "acme/payments", "permissions": {"push": True}})
    )
    # First check: Jenkinsfile already exists on main -> triggers CONFLICT pause!
    respx.get("https://api.github.com/repos/acme/payments/contents/Jenkinsfile").mock(
        return_value=Response(200, json={"sha": "existing-sha-111"})
    )
    respx.get("https://api.github.com/repos/acme/payments/branches/main").mock(
        return_value=Response(200, json={"name": "main", "protected": True})
    )

    with patch("app.workers.pipeline_worker.run_pipeline_creation_task.apply_async", return_value=FakeDelay()):
        create_resp = client.post(
            "/api/pipelines",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={
                "pipeline_name": "Payments Service",
                "identifier": "svc_payment",
                "pipeline_type": "SingleBranch",
                "repository_url": "https://github.com/acme/payments",
                "github_connection_id": gh_conn.id,
                "jenkinsfile_path": "Jenkinsfile",
                "branch_configuration": {"branch": "main"},
                "pipeline_configuration": {"name": "Payments Service", "identifier": "svc_payment", "stages": []},
            },
        )
        assert create_resp.status_code == 202
        task_id = create_resp.json()["task"]["id"]
        pipeline_id = create_resp.json()["pipeline"]["id"]

    # Execute step machine -> pauses at CONFLICT because Jenkinsfile exists and overwrite not confirmed
    execute_pipeline_creation(session, task_id)
    task = session.query(PipelineCreationTask).filter(PipelineCreationTask.id == task_id).first()
    assert task.status == "CONFLICT"

    # Now mock protected branch PR creation when retrying with confirmed overwrite
    respx.get("https://api.github.com/repos/acme/payments/git/ref/heads/main").mock(
        return_value=Response(200, json={"object": {"sha": "base-head-sha"}})
    )
    respx.post("https://api.github.com/repos/acme/payments/git/refs").mock(return_value=Response(201, json={}))
    respx.put("https://api.github.com/repos/acme/payments/contents/Jenkinsfile").mock(
        return_value=Response(200, json={"commit": {"sha": "new-pr-commit-sha"}, "content": {"sha": "new-file-sha"}})
    )
    respx.post("https://api.github.com/repos/acme/payments/pulls").mock(
        return_value=Response(201, json={"html_url": "https://github.com/acme/payments/pull/42"})
    )
    respx.get("https://api.github.com/repos/acme/payments/hooks").mock(return_value=Response(200, json=[]))
    respx.post("https://api.github.com/repos/acme/payments/hooks").mock(return_value=Response(201, json={"id": 9901}))

    with patch("app.workers.pipeline_worker.run_pipeline_creation_task.apply_async", return_value=FakeDelay()):
        retry_pipeline_task(session, sub_a, user_a, task_id, confirmed_overwrite_branches=["main"])

    execute_pipeline_creation(session, task_id)
    session.refresh(task)
    pipe = session.query(Pipeline).filter(Pipeline.id == pipeline_id).first()
    assert task.status == "PENDING_PR"
    assert pipe.status == "PENDING_PR"
    assert pipe.pull_request_url == "https://github.com/acme/payments/pull/42"

    # Tenant B cannot read Tenant A's pipeline
    assert client.get(f"/api/pipelines/{pipeline_id}", headers={"Authorization": f"Bearer {tok_b}"}).status_code == 404

    # Scenario F: Webhook HMAC signature validation + deduplication
    wh = session.query(WebhookMapping).filter(WebhookMapping.pipeline_id == pipeline_id).first()
    assert wh is not None

    from app.services.credential_service import retrieve_secret

    wh_secret = retrieve_secret(session, sub_a.id, wh.webhook_secret_reference)["secret"]
    payload_bytes = json.dumps({"ref": "refs/heads/main", "repository": {"full_name": "acme/payments"}}).encode("utf-8")

    # Invalid signature rejected
    bad_wh = client.post(
        f"/api/webhooks/github/{wh.id}",
        content=payload_bytes,
        headers={
            "X-GitHub-Event": "push",
            "X-GitHub-Delivery": "deliv-1",
            "X-Hub-Signature-256": "sha256=deadbeef",
        },
    )
    assert bad_wh.status_code == 401

    valid_sig = "sha256=" + hmac.new(wh_secret.encode("utf-8"), payload_bytes, hashlib.sha256).hexdigest()
    with patch("app.workers.webhook_worker.forward_webhook_to_jenkins.apply_async", return_value=FakeDelay()) as mock_fwd:
        ok_wh = client.post(
            f"/api/webhooks/github/{wh.id}",
            content=payload_bytes,
            headers={
                "X-GitHub-Event": "push",
                "X-GitHub-Delivery": "deliv-1",
                "X-Hub-Signature-256": valid_sig,
            },
        )
        assert ok_wh.status_code == 202
        assert ok_wh.json()["status"] == "accepted"
        assert mock_fwd.call_count == 1

        # Duplicate X-GitHub-Delivery is safely deduplicated
        dup_wh = client.post(
            f"/api/webhooks/github/{wh.id}",
            content=payload_bytes,
            headers={
                "X-GitHub-Event": "push",
                "X-GitHub-Delivery": "deliv-1",
                "X-Hub-Signature-256": valid_sig,
            },
        )
        assert dup_wh.status_code == 202
        assert dup_wh.json()["status"] == "duplicate_ignored"
        assert mock_fwd.call_count == 1
