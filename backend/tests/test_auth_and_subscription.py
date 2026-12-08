import json
from pathlib import Path
from unittest.mock import patch

import respx
from httpx import Response

from app.models.subscription import ProvisioningTask, Subscription, ToolInstance
from app.services.ansible_service import run_ansible_provisioning
from app.services.bootstrap_service import process_bootstrap_output
from app.services.subscription_service import build_initial_steps


def _register_user(client, username="alice", email="alice@acme.io"):
    resp = client.post(
        "/api/auth/register",
        json={
            "full_name": f"{username.title()} Admin",
            "organization": "Acme Corp",
            "email": email,
            "username": username,
            "password": "StrongPassword123!",
            "confirm_password": "StrongPassword123!",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_scenario_a_registration_and_workspace_guard(client):
    reg = _register_user(client, "alice", "alice@acme.io")
    assert reg["redirect_to"] == "/subscribe"
    token = reg["access_token"]

    # Unsubscribed customer cannot access CI/CD workspace endpoints
    pipelines_resp = client.get("/api/pipelines", headers={"Authorization": f"Bearer {token}"})
    assert pipelines_resp.status_code == 403


def test_scenario_b_subscribe_duplicate_guard_and_missing_ansible_failure(client, db_session, tmp_path: Path):
    session, _ = db_session
    reg = _register_user(client, "bob", "bob@acme.io")
    headers = {"Authorization": f"Bearer {reg['access_token']}"}

    class FakeDelay:
        id = "celery-fake-1"

    with patch("app.workers.provisioning_worker.run_subscription_provisioning.apply_async", return_value=FakeDelay()):
        sub_resp = client.post(
            "/api/subscriptions",
            headers=headers,
            json={"plan": "dedicated-cicd-saas", "idempotency_key": "idem-bob-1"},
        )
        assert sub_resp.status_code == 202
        body = sub_resp.json()
        assert body["status"] == "PROVISIONING"

        # Same idempotency_key returns existing subscription instead of creating duplicate
        dup_idem = client.post(
            "/api/subscriptions",
            headers=headers,
            json={"plan": "dedicated-cicd-saas", "idempotency_key": "idem-bob-1"},
        )
        assert dup_idem.status_code == 202
        assert dup_idem.json()["subscription_id"] == body["subscription_id"]

        # New idempotency key for same user is rejected with 409 CONFLICT
        dup_new = client.post(
            "/api/subscriptions",
            headers=headers,
            json={"plan": "dedicated-cicd-saas", "idempotency_key": "idem-bob-2"},
        )
        assert dup_new.status_code == 409

    # Running Ansible without configured ANSIBLE_PROJECT_DIR fails honestly (never falls back to localhost)
    sub = session.query(Subscription).filter(Subscription.id == body["subscription_id"]).first()
    task = session.query(ProvisioningTask).filter(ProvisioningTask.id == body["provisioning_task_id"]).first()
    with patch("app.services.ansible_service.settings.ANSIBLE_PROJECT_DIR", str(tmp_path / "nonexistent")):
        try:
            run_ansible_provisioning(session, sub, task, lambda _e: None)
            assert False, "Expected FileNotFoundError when Ansible directory is missing"
        except FileNotFoundError as exc:
            assert "ANSIBLE_PROJECT_DIR" in str(exc)


@respx.mock
def test_bootstrap_validates_real_tools_and_scrubs_secrets(db_session, tmp_path: Path):
    session, _ = db_session
    sub = Subscription(
        id="sub-boot123",
        user_id="usr_1",
        plan="dedicated-cicd-saas",
        status="PROVISIONING",
        namespace="tenant-sub-boot123",
        infrastructure_id="provider-cluster-01",
    )
    session.add(sub)
    session.add(
        ProvisioningTask(
            subscription_id=sub.id,
            status="RUNNING",
            current_step="connectivity_validation",
            steps_json=build_initial_steps(),
        )
    )
    session.commit()

    bootstrap_file = tmp_path / "sub-boot123.json"
    bootstrap_file.write_text(
        json.dumps(
            {
                "subscription_id": "sub-boot123",
                "namespace": "tenant-sub-boot123",
                "tools": {
                    "jenkins": {
                        "service_url": "https://jenkins.tenant-boot123.example.com",
                        "username": "cicd-automation",
                        "api_token": "jenkins-super-secret-token",
                    },
                    "argocd": {
                        "service_url": "https://argocd.tenant-boot123.example.com",
                        "api_token": "argocd-super-secret-token",
                    },
                },
            }
        ),
        encoding="utf-8",
    )

    respx.get("https://jenkins.tenant-boot123.example.com/api/json").mock(
        return_value=Response(200, json={"mode": "NORMAL"}, headers={"X-Jenkins": "2.462.3"})
    )
    respx.get("https://argocd.tenant-boot123.example.com/api/version").mock(
        return_value=Response(200, json={"Version": "v2.12.0"})
    )

    process_bootstrap_output(session, sub, str(bootstrap_file))

    tools = session.query(ToolInstance).filter(ToolInstance.subscription_id == sub.id).all()
    assert len(tools) == 2
    assert all(t.status == "ACTIVE" for t in tools)
    # Verify plaintext tokens were scrubbed from disk
    scrubbed = bootstrap_file.read_text(encoding="utf-8")
    assert "jenkins-super-secret-token" not in scrubbed
    assert "argocd-super-secret-token" not in scrubbed
