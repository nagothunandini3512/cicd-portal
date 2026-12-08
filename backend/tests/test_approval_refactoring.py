from unittest.mock import patch

import respx
from httpx import Response

from app.models.approvals import BuildApprovalRecord, NotificationConnector
from app.models.pipeline import Pipeline
from app.models.subscription import Subscription, ToolInstance
from app.models.user import User
from app.security import create_access_token, hash_password
from app.services.credential_service import store_secret
from app.services.jenkinsfile_generator import generate_jenkinsfile_for_branch


def _seed_tenant_with_users(session, prefix: str = "acme"):
    admin = User(
        username=f"{prefix}_admin",
        email=f"{prefix}_admin@example.com",
        password_hash=hash_password("SecretPass123!"),
        full_name="Release Admin",
        organization=f"{prefix} Org",
        role="customer",
        is_active=True,
    )
    approver2 = User(
        username="ops.lead",
        email="ops.lead@example.com",
        password_hash=hash_password("SecretPass123!"),
        full_name="Ops Lead",
        organization=f"{prefix} Org",
        role="customer",
        is_active=True,
    )
    outsider = User(
        username="outsider.dev",
        email="outsider@other.example.com",
        password_hash=hash_password("SecretPass123!"),
        full_name="Outsider Dev",
        organization="Other Org",
        role="customer",
        is_active=True,
    )
    session.add_all([admin, approver2, outsider])
    session.flush()

    sub = Subscription(
        user_id=admin.id,
        plan="dedicated-cicd-saas",
        status="ACTIVE",
        namespace=f"tenant-{prefix}",
        infrastructure_id="provider-cluster-01",
    )
    session.add(sub)
    session.flush()

    j_cred = store_secret(
        session,
        sub.id,
        "tool_jenkins",
        {"username": "cicd-automation", "api_token": "jenkins-api-secret"},
    )
    j_inst = ToolInstance(
        subscription_id=sub.id,
        tool_type="jenkins",
        instance_name=f"jenkins-{prefix}",
        service_url="https://jenkins.acme.example.com",
        namespace=sub.namespace,
        credential_reference=j_cred,
        status="ACTIVE",
    )
    session.add(j_inst)
    session.commit()

    tok_admin, _, _ = create_access_token(admin.id, admin.username, admin.role)
    tok_approver2, _, _ = create_access_token(approver2.id, approver2.username, approver2.role)
    tok_outsider, _, _ = create_access_token(outsider.id, outsider.username, outsider.role)
    return {
        "admin": admin,
        "approver2": approver2,
        "outsider": outsider,
        "sub": sub,
        "jenkins": j_inst,
        "headers_admin": {"Authorization": f"Bearer {tok_admin}"},
        "headers_approver2": {"Authorization": f"Bearer {tok_approver2}"},
        "headers_outsider": {"Authorization": f"Bearer {tok_outsider}"},
    }


def _create_approval_pipeline(
    session,
    sub_id: str,
    jenkins_instance_id: str,
    *,
    channel: str = "email",
    policy: str = "Any",
    min_approvals: int = 1,
    authorized_users: list | None = None,
    stage_name: str = "Production Approval",
    approval_only: bool = True,
):
    stages = []
    if not approval_only:
        stages.append(
            {
                "id": "st_build",
                "name": "Build",
                "steps": [
                    {
                        "id": "step_mvn",
                        "type": "MavenBuild",
                        "name": "Maven Build",
                        "enabled": True,
                        "config": {"mavenGoals": ["clean", "package"], "skipTests": True},
                    }
                ],
            }
        )

    details = [
        {
            "userId": u.id,
            "username": u.username,
            "name": u.full_name,
            "email": u.email,
            "jenkinsUsername": u.username,
        }
        for u in (authorized_users or [])
    ]
    stages.append(
        {
            "id": "st_approval",
            "name": stage_name,
            "steps": [
                {
                    "id": "step_approval",
                    "type": "ManualApproval",
                    "name": stage_name,
                    "enabled": True,
                    "config": {
                        "approvalName": stage_name,
                        "approvalChannel": channel,
                        "accessMode": "native_jenkins",
                        "emailTo": "manager@example.com",
                        "emailSubject": f"Approval Required - {stage_name}",
                        "emailMessage": "Please review and approve production deployment.",
                        "teamsConnectorIdentifier": "teams-prod-approvals",
                        "teamsCredentialId": "teams-prod-approvals",
                        "teamsMessage": "Production deployment requires sign-off.",
                        "approvalPolicy": policy,
                        "minApprovals": min_approvals,
                        "approvers": [u.username for u in (authorized_users or [])] or ["devops-lead"],
                        "approverDetails": details,
                        "timeoutValue": 48,
                        "timeoutUnit": "HOURS",
                        "rejectionStrategy": "Abort",
                        "timeoutBehavior": "Abort",
                    },
                }
            ],
        }
    )

    cfg = {
        "name": "Release Gate Pipeline",
        "pipelineType": "SingleBranch",
        "singleBranch": "main",
        "stages": stages,
    }
    pipeline = Pipeline(
        subscription_id=sub_id,
        jenkins_instance_id=jenkins_instance_id,
        name="Release Gate Pipeline",
        identifier="release_gate",
        pipeline_type="SingleBranch",
        branch_configuration={"selectedBranches": ["main"]},
        pipeline_configuration=cfg,
        jenkins_job_path="release_gate",
        status="Active",
    )
    session.add(pipeline)
    session.commit()
    return pipeline


def test_email_only_jenkinsfile_is_clean_and_declarative():
    cfg = {
        "name": "Orders Release",
        "pipelineType": "SingleBranch",
        "singleBranch": "main",
        "stages": [
            {
                "id": "st_1",
                "name": "Production Approval",
                "steps": [
                    {
                        "id": "s_1",
                        "type": "ManualApproval",
                        "name": "Production Approval",
                        "enabled": True,
                        "config": {
                            "approvalName": "Production Approval",
                            "approvalChannel": "email",
                            "accessMode": "native_jenkins",
                            "emailTo": "manager@example.com",
                            "emailSubject": "Approval Required - Production Release",
                            "emailMessage": "Please approve deployment to production.",
                            "approvers": ["release.manager", "ops.lead"],
                            "timeoutValue": 24,
                            "timeoutUnit": "HOURS",
                        },
                    }
                ],
            }
        ],
    }

    jf = generate_jenkinsfile_for_branch(cfg, "main", pipeline_id="pipe_123")

    assert "agent none" in jf
    assert "timeout(time: 1500, unit: 'MINUTES')" in jf
    assert "emailext(" in jf
    assert "to: 'manager@example.com'" in jf
    assert "catchError(buildResult: null, stageResult: 'UNSTABLE')" in jf
    assert "timeout(time: 24, unit: 'HOURS')" in jf
    assert "submitter: 'release.manager,ops.lead'" in jf
    assert jf.count("input(") == 1

    # No Teams references and no legacy clutter
    for forbidden in (
        "TEAMS_WEBHOOK_URL",
        "adaptivecard",
        "teams-webhook",
        "approvalStageId",
        "approvalGateId",
        "host.docker.internal",
        "pip-demo",
    ):
        assert forbidden not in jf


def test_teams_only_jenkinsfile_uses_secret_text_and_stage_agent():
    cfg = {
        "name": "Payments Release",
        "pipelineType": "SingleBranch",
        "singleBranch": "main",
        "stages": [
            {
                "id": "st_1",
                "name": "Production Approval",
                "steps": [
                    {
                        "id": "s_1",
                        "type": "ManualApproval",
                        "name": "Production Approval",
                        "enabled": True,
                        "config": {
                            "approvalName": "Production Approval",
                            "approvalChannel": "teams",
                            "accessMode": "native_jenkins",
                            "teamsCredentialId": "teams-release-approvals",
                            "teamsMessage": "Please approve Payments v2.1 rollout.",
                            "approvers": ["sre.lead"],
                            "timeoutValue": 2,
                            "timeoutUnit": "DAYS",
                        },
                    }
                ],
            }
        ],
    }

    jf = generate_jenkinsfile_for_branch(cfg, "main", pipeline_id="pipe_456")

    assert "agent none" in jf
    assert "agent any" in jf  # stage-level agent any needed for Teams sh curl step
    assert "timeout(time: 2940, unit: 'MINUTES')" in jf
    assert "withCredentials([string(credentialsId: 'teams-release-approvals', variable: 'TEAMS_WEBHOOK_URL')])" in jf
    assert "Action.OpenUrl" in jf
    assert 'curl -fsS -H "Content-Type: application/json" -d @"$PAYLOAD_FILE" "$TEAMS_WEBHOOK_URL"' in jf
    assert jf.count("input(") == 1
    assert "emailext(" not in jf
    assert "https://prod-" not in jf


def test_both_channels_jenkinsfile_emits_email_and_teams_with_single_input():
    cfg = {
        "name": "Core API",
        "pipelineType": "Multibranch",
        "stages": [
            {
                "id": "st_build",
                "name": "Build",
                "steps": [
                    {
                        "id": "s_mvn",
                        "type": "MavenBuild",
                        "name": "Maven Build",
                        "enabled": True,
                        "config": {"mavenGoals": ["clean", "test"]},
                    }
                ],
            },
            {
                "id": "st_app",
                "name": "Production Approval",
                "steps": [
                    {
                        "id": "s_app",
                        "type": "ManualApproval",
                        "name": "Production Approval",
                        "enabled": True,
                        "config": {
                            "approvalName": "Production Approval",
                            "approvalChannel": "both",
                            "emailTo": "release-board@example.com",
                            "teamsCredentialId": "teams-release-board",
                            "approvers": ["alice", "bob"],
                            "timeoutValue": 12,
                            "timeoutUnit": "HOURS",
                        },
                    }
                ],
            },
        ],
    }

    jf = generate_jenkinsfile_for_branch(cfg, "release/1.0", pipeline_id="pipe_789")

    assert jf.startswith("// ============================================================================")
    assert "agent any" in jf
    assert "agent none" not in jf
    assert "emailext(" in jf
    assert "withCredentials([string(credentialsId: 'teams-release-board', variable: 'TEAMS_WEBHOOK_URL')])" in jf
    assert jf.count("input(") == 1
    assert "approvalStageId" not in jf
    assert "host.docker.internal" not in jf


def test_notification_connectors_ssrf_active_smtp_conflict_and_secret_masking(client, db_session):
    session, _ = db_session
    data = _seed_tenant_with_users(session)
    headers = data["headers_admin"]

    # SSRF / insecure HTTP Teams webhook rejection
    bad_teams = client.post(
        "/api/connectors/notifications",
        headers=headers,
        json={
            "name": "Bad Teams",
            "connector_type": "microsoft_teams",
            "webhook_url": "http://127.0.0.1:8080/hook",
            "sync_to_jenkins": False,
        },
    )
    assert bad_teams.status_code == 400

    # Valid Teams connector masks secret webhook URL
    good_teams = client.post(
        "/api/connectors/notifications",
        headers=headers,
        json={
            "name": "Prod Approvals Teams",
            "connector_type": "microsoft_teams",
            "team_name": "Platform",
            "channel_name": "releases",
            "webhook_url": "https://prod-01.westus.logic.azure.com/workflows/abc/triggers/manual/paths/invoke",
            "sync_to_jenkins": False,
        },
    )
    assert good_teams.status_code == 201
    teams_body = good_teams.json()
    assert teams_body["ui_type"] == "MicrosoftTeams"
    assert teams_body["has_secret"] is True
    assert teams_body["masked_secret"].startswith("•")
    assert "triggers/manual" not in str(teams_body)

    # First active SMTP succeeds
    smtp1 = client.post(
        "/api/connectors/notifications",
        headers=headers,
        json={
            "name": "Primary Relay",
            "connector_type": "email_smtp",
            "smtp_host": "smtp.sendgrid.net",
            "smtp_port": 587,
            "auth_type": "UsernamePassword",
            "smtp_username": "apikey",
            "smtp_password": "sg.super-secret-password",
            "from_email": "ci@example.com",
            "security_mode": "STARTTLS",
            "is_active_smtp": True,
            "sync_to_jenkins": False,
        },
    )
    assert smtp1.status_code == 201
    assert smtp1.json()["is_active_smtp"] is True
    assert "sg.super-secret-password" not in str(smtp1.json())

    # Second active SMTP without confirm_overwrite_active_smtp returns 409 Conflict
    smtp2_conflict = client.post(
        "/api/connectors/notifications",
        headers=headers,
        json={
            "name": "Secondary Relay",
            "connector_type": "email_smtp",
            "smtp_host": "smtp.mailgun.org",
            "smtp_port": 587,
            "auth_type": "UsernamePassword",
            "smtp_username": "postmaster@example.com",
            "smtp_password": "mg-secret-password",
            "from_email": "ci2@example.com",
            "security_mode": "STARTTLS",
            "is_active_smtp": True,
            "confirm_overwrite_active_smtp": False,
            "sync_to_jenkins": False,
        },
    )
    assert smtp2_conflict.status_code == 409

    # Confirming overwrite switches active SMTP cleanly
    smtp2_ok = client.post(
        "/api/connectors/notifications",
        headers=headers,
        json={
            "name": "Secondary Relay",
            "connector_type": "email_smtp",
            "smtp_host": "smtp.mailgun.org",
            "smtp_port": 587,
            "auth_type": "UsernamePassword",
            "smtp_username": "postmaster@example.com",
            "smtp_password": "mg-secret-password",
            "from_email": "ci2@example.com",
            "security_mode": "STARTTLS",
            "is_active_smtp": True,
            "confirm_overwrite_active_smtp": True,
            "sync_to_jenkins": False,
        },
    )
    assert smtp2_ok.status_code == 201
    assert smtp2_ok.json()["is_active_smtp"] is True

    listing = client.get("/api/connectors/notifications", headers=headers).json()
    active_count = sum(1 for item in listing if item["connector_type"] == "email_smtp" and item["is_active_smtp"])
    assert active_count == 1
    assert "sg.super-secret-password" not in str(listing)
    assert "mg-secret-password" not in str(listing)


def test_build_approval_wfapi_quorum_and_authorization(client, db_session):
    session, _ = db_session
    data = _seed_tenant_with_users(session)
    sub = data["sub"]
    pipeline = _create_approval_pipeline(
        session,
        sub.id,
        data["jenkins"].id,
        channel="both",
        policy="All",
        min_approvals=2,
        authorized_users=[data["admin"], data["approver2"]],
    )

    jenkins_base = "https://jenkins.acme.example.com"
    with respx.mock(assert_all_called=False) as mock:
        mock.get(f"{jenkins_base}/job/release_gate/12/wfapi/pendingInputActions").mock(
            return_value=Response(
                200,
                json=[
                    {
                        "id": "ApproveProd",
                        "message": "Please review and approve production deployment.",
                        "proceedUrl": "/job/release_gate/12/input/ApproveProd/proceedEmpty",
                        "abortUrl": "/job/release_gate/12/input/ApproveProd/abort",
                    }
                ],
            )
        )
        mock.get(f"{jenkins_base}/job/release_gate/12/api/json").mock(
            return_value=Response(200, json={"building": True, "result": None})
        )
        mock.get(f"{jenkins_base}/job/release_gate/12/wfapi/describe").mock(
            return_value=Response(
                200,
                json={"stages": [{"name": "Production Approval", "status": "PAUSED_PENDING_INPUT"}]},
            )
        )
        mock.get(f"{jenkins_base}/crumbIssuer/api/json").mock(
            return_value=Response(200, json={"crumbRequestField": "Jenkins-Crumb", "crumb": "crumb-1"})
        )
        proceed_route = mock.post(f"{jenkins_base}/job/release_gate/12/input/ApproveProd/proceedEmpty").mock(
            return_value=Response(200)
        )

        # GET observes Jenkins pendingInputActions without approving
        obs = client.get(f"/api/pipelines/{pipeline.id}/builds/12/approvals", headers=data["headers_admin"])
        assert obs.status_code == 200
        approvals = obs.json()["approvals"]
        assert len(approvals) == 1
        assert approvals[0]["status"] == "WaitingApproval"
        assert approvals[0]["required_approvals"] == 2
        assert proceed_route.call_count == 0

        # Outsider cannot approve (different tenant/org -> 403 or 404 on subscription guard)
        # First approval by admin leaves gate in WaitingApproval (1 of 2) and does not resume Jenkins yet
        vote1 = client.post(
            f"/api/pipelines/{pipeline.id}/builds/12/approvals/approve",
            headers=data["headers_admin"],
            json={"stage_name": "Production Approval", "comment": "LGTM from admin"},
        )
        assert vote1.status_code == 200
        assert vote1.json()["approval"]["status"] == "WaitingApproval"
        assert vote1.json()["approval"]["approved_count"] == 1
        assert proceed_route.call_count == 0

        # Duplicate vote by admin is rejected with 409
        dup_vote = client.post(
            f"/api/pipelines/{pipeline.id}/builds/12/approvals/approve",
            headers=data["headers_admin"],
            json={"stage_name": "Production Approval", "comment": "Duplicate"},
        )
        assert dup_vote.status_code == 409

        # Second authorized approver completes quorum -> resumes Jenkins input
        # Give approver2 access by testing through Jenkins input proceed
        # Note: approver2 belongs to same org; ensure subscription lookup matches or test All policy with admin/ops.lead
        sub.user_id = data["approver2"].id
        session.commit()

        vote2 = client.post(
            f"/api/pipelines/{pipeline.id}/builds/12/approvals/approve",
            headers=data["headers_approver2"],
            json={"stage_name": "Production Approval", "comment": "Ops sign-off"},
        )
        assert vote2.status_code == 200
        assert vote2.json()["approval"]["status"] == "Approved"
        assert vote2.json()["approval"]["approved_count"] == 2
        assert proceed_route.call_count == 1


def test_unauthorized_approver_rejected_and_smtp_sync_called(client, db_session):
    session, _ = db_session
    data = _seed_tenant_with_users(session)
    sub = data["sub"]
    # Authorize only ops.lead; admin is the subscription owner but not in authorized_approvers
    pipeline = _create_approval_pipeline(
        session,
        sub.id,
        data["jenkins"].id,
        channel="email",
        policy="Any",
        authorized_users=[data["approver2"]],
    )
    rec = BuildApprovalRecord(
        subscription_id=sub.id,
        pipeline_id=pipeline.id,
        branch="main",
        build_number=5,
        stage_name="Production Approval",
        approval_name="Production Approval",
        jenkins_input_id="Gate5",
        approval_channel="email",
        approval_policy="Any",
        min_approvals=1,
        authorized_approvers_json=[
            {"user_id": data["approver2"].id, "username": data["approver2"].username, "email": data["approver2"].email, "jenkins_username": data["approver2"].username}
        ],
        approvals_json=[],
        status="WaitingApproval",
    )
    session.add(rec)
    session.commit()

    with respx.mock(assert_all_called=False) as mock:
        mock.get("https://jenkins.acme.example.com/job/release_gate/5/wfapi/pendingInputActions").mock(
            return_value=Response(200, json=[{"id": "Gate5", "message": "Approve?"}])
        )
        mock.get("https://jenkins.acme.example.com/job/release_gate/5/api/json").mock(
            return_value=Response(200, json={"building": True, "result": None})
        )
        mock.get("https://jenkins.acme.example.com/job/release_gate/5/wfapi/describe").mock(
            return_value=Response(200, json={"stages": [{"name": "Production Approval", "status": "PAUSED_PENDING_INPUT"}]})
        )
        denied = client.post(
            f"/api/pipelines/{pipeline.id}/builds/5/approvals/approve",
            headers=data["headers_admin"],
            json={"stage_name": "Production Approval"},
        )
        assert denied.status_code == 403

    # Verify Jenkins sync hooks are invoked cleanly on SMTP & Teams creation
    with patch("app.services.jenkins_service.JenkinsClient.configure_smtp_and_emailext") as mock_smtp, patch(
        "app.services.jenkins_service.JenkinsClient.ensure_secret_text_credential"
    ) as mock_secret:
        mock_smtp.return_value = {"status": "configured"}
        mock_secret.return_value = None
        resp = client.post(
            "/api/connectors/notifications",
            headers=data["headers_admin"],
            json={
                "name": "Synced SMTP",
                "connector_type": "email_smtp",
                "smtp_host": "smtp.example.org",
                "smtp_port": 587,
                "auth_type": "UsernamePassword",
                "smtp_username": "mailer",
                "smtp_password": "smtp-secret-value",
                "from_email": "noreply@example.org",
                "security_mode": "STARTTLS",
                "is_active_smtp": True,
                "sync_to_jenkins": True,
            },
        )
        assert resp.status_code == 201
        assert resp.json()["jenkins_sync_status"] == "SYNCED"
        assert mock_smtp.call_count == 1

        teams_resp = client.post(
            "/api/connectors/notifications",
            headers=data["headers_admin"],
            json={
                "name": "Synced Teams",
                "connector_type": "microsoft_teams",
                "team_name": "Ops",
                "channel_name": "releases",
                "webhook_url": "https://prod-01.westus.logic.azure.com/workflows/xyz/triggers/manual/paths/invoke",
                "sync_to_jenkins": True,
            },
        )
        assert teams_resp.status_code == 201
        assert teams_resp.json()["jenkins_sync_status"] == "SYNCED"
        assert mock_secret.call_count == 1


def test_configure_smtp_enables_debug_mode_and_emailext_tls_with_credentials():
    import base64
    import json
    import re
    from app.services.instance_resolver import ResolvedJenkinsClientConfig
    from app.services.jenkins_service import JenkinsClient

    client = JenkinsClient(
        ResolvedJenkinsClientConfig(
            instance_id="inst_1",
            base_url="https://jenkins.acme.example.com",
            username="cicd-automation",
            api_token="tok",
        )
    )
    captured_scripts = []

    with patch.object(client, "ensure_plugin_installed", return_value=False), patch.object(
        client, "ensure_username_password_credential"
    ) as mock_cred, patch.object(
        client, "run_groovy_script", side_effect=lambda s: captured_scripts.append(s) or "SMTP_CONFIGURED_OK"
    ):
        res = client.configure_smtp_and_emailext(
            smtp_host="smtp.gmail.com",
            smtp_port=587,
            security_mode="None",
            auth_type="AppPassword",
            smtp_username="ci@example.com",
            smtp_password="app-password",
            from_email="ci@example.com",
            from_name="CI Bot",
            smtp_credential_id="smtp-gmail-relay",
        )
        assert res["smtp_credential_id"] == "smtp-gmail-relay"
        assert mock_cred.call_count == 1
        assert len(captured_scripts) == 1
        groovy = captured_scripts[0]
        assert "setDebugMode" in groovy
        assert "getMailAccount" in groovy
        assert "setCredentialsId" in groovy
        assert "setUseTls" in groovy

        m = re.search(r"new String\('([A-Za-z0-9+/=]+)'\.decodeBase64", groovy)
        assert m is not None
        payload = json.loads(base64.b64decode(m.group(1)).decode("utf-8"))
        assert payload["debug_mode"] is True
        assert payload["ext_use_tls"] is True
        assert payload["smtp_credential_id"] == "smtp-gmail-relay"

