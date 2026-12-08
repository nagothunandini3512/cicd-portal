import json
from unittest.mock import patch

import httpx
import respx
from httpx import Response

from app.models.pipeline import Pipeline
from app.models.subscription import Subscription, ToolInstance
from app.models.user import User
from app.security import create_access_token, hash_password
from app.services.credential_service import store_secret
from app.services.jenkinsfile_generator import generate_jenkinsfile_for_branch


def _seed_tenant(
    session,
    username: str,
    jenkins_url: str,
    sonar_url: str | None = None,
):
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
        {"username": "cicd-automation", "api_token": f"jtok-{username}"},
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
    session.add(j_inst)

    s_inst = None
    if sonar_url:
        s_cred = store_secret(
            session,
            sub.id,
            "tool_sonarqube",
            {"api_token": f"squ_{username}_secret"},
        )
        s_inst = ToolInstance(
            subscription_id=sub.id,
            tool_type="sonarqube",
            instance_name=f"sonarqube-{username}",
            service_url=sonar_url,
            namespace=sub.namespace,
            credential_reference=s_cred,
            status="ACTIVE",
            version="10.4.1",
        )
        session.add(s_inst)

    session.commit()
    jwt_token, _, _ = create_access_token(user.id, user.username, user.role)
    return user, sub, j_inst, s_inst, jwt_token


def _create_sonar_pipeline(
    session,
    sub_id: str,
    jenkins_instance_id: str,
    *,
    pipeline_type: str = "SingleBranch",
    identifier: str = "orders_svc",
    abort_on_qg: bool = False,
    multi_scan: bool = False,
    include_sonar: bool = True,
):
    sonar_steps = []
    if include_sonar:
        sonar_steps.append(
            {
                "id": "step_sonar_1" if not multi_scan else "backend_scan",
                "type": "SonarQubeScan",
                "name": "SonarQube Scan" if not multi_scan else "Backend Sonar Scan",
                "enabled": True,
                "config": {
                    "projectKey": f"{identifier}-backend" if multi_scan else identifier,
                    "scannerConfig": "sonar-scanner",
                },
            }
        )
        if multi_scan:
            sonar_steps.append(
                {
                    "id": "frontend_scan",
                    "type": "SonarQubeScan",
                    "name": "Frontend Sonar Scan",
                    "enabled": True,
                    "config": {
                        "projectKey": f"{identifier}-frontend",
                        "scannerConfig": "sonar-scanner",
                    },
                }
            )
        sonar_steps.append(
            {
                "id": "step_qg",
                "type": "QualityGate",
                "name": "SonarQube Quality Gate",
                "enabled": True,
                "config": {"failOnQualityGateError": abort_on_qg},
            }
        )

    stages = [
        {
            "id": "stg_build",
            "name": "Build",
            "type": "Build",
            "steps": [
                {
                    "id": "step_mvn",
                    "type": "MavenBuild",
                    "name": "Maven Build",
                    "enabled": True,
                    "config": {"goals": "clean test"},
                }
            ],
        },
        {
            "id": "stg_sec",
            "name": "Security & Quality",
            "type": "Security",
            "steps": sonar_steps,
        },
    ]

    branch_cfg = (
        {
            "selectedBranches": ["main", "develop"],
            "branchConfigs": {
                "main": {"branch": "main", "stages": stages},
                "develop": {"branch": "develop", "stages": stages},
            },
        }
        if pipeline_type == "Multibranch"
        else {"branch": "main"}
    )

    p = Pipeline(
        subscription_id=sub_id,
        pipeline_name=f"Pipeline {identifier}",
        identifier=identifier,
        pipeline_type=pipeline_type,
        repository_url="https://github.com/acme/orders",
        default_branch="main",
        jenkins_instance_id=jenkins_instance_id,
        jenkins_job_path=identifier,
        pipeline_configuration={"stages": stages, "singleBranch": "main"},
        branch_configuration=branch_cfg,
    )
    session.add(p)
    session.commit()
    session.refresh(p)
    return p


def _mock_sonar_common(sonar_url: str, *, edition: str = "community", version: str = "10.4.1"):
    respx.get(f"{sonar_url}/api/server/version").mock(return_value=Response(200, text=version))
    respx.get(f"{sonar_url}/api/navigation/global").mock(
        return_value=Response(200, json={"edition": edition})
    )
    respx.get(f"{sonar_url}/api/metrics/search").mock(
        return_value=Response(
            200,
            json={
                "metrics": [
                    {"key": k, "name": k.replace("_", " ").title()}
                    for k in [
                        "bugs",
                        "vulnerabilities",
                        "code_smells",
                        "security_hotspots",
                        "security_hotspots_reviewed",
                        "security_review_rating",
                        "coverage",
                        "duplicated_lines_density",
                        "sqale_index",
                        "ncloc",
                        "reliability_rating",
                        "security_rating",
                        "sqale_rating",
                        "new_bugs",
                        "new_vulnerabilities",
                        "new_code_smells",
                        "new_coverage",
                        "new_duplicated_lines_density",
                        "new_technical_debt",
                        "new_lines",
                    ]
                ],
                "total": 20,
            },
        )
    )


def test_jenkinsfile_generator_clean_standard_sonarqube_syntax():
    p_stages = [
        {
            "id": "stg_sec",
            "name": "Code Quality",
            "type": "Security",
            "steps": [
                {"type": "SonarQubeScan", "name": "Scan One", "enabled": True, "config": {"projectKey": "svc-one"}},
                {"type": "SonarQubeScan", "name": "Scan Two", "enabled": True, "config": {"projectKey": "svc-two"}},
                {"type": "QualityGate", "name": "QG", "enabled": True, "config": {"failOnQualityGateError": False}},
            ],
        }
    ]
    p = Pipeline(
        subscription_id="sub-1",
        pipeline_name="Orders API",
        identifier="orders_api",
        pipeline_type="SingleBranch",
        repository_url="https://github.com/acme/orders",
        default_branch="main",
        jenkins_instance_id="j-1",
        jenkins_job_path="orders_api",
        pipeline_configuration={"stages": p_stages},
        branch_configuration={"branch": "main"},
    )
    jf = generate_jenkinsfile_for_branch(p, "main")
    assert "withSonarQubeEnv('sonar-server')" in jf
    assert "sonar-scanner -Dsonar.projectKey=svc-one" in jf
    assert "sonar-scanner -Dsonar.projectKey=svc-two" in jf
    assert "waitForQualityGate abortPipeline: false" in jf
    assert ".devforge/reports/sonar" not in jf
    assert "[DEVFORGE_SONAR_META]" not in jf
    assert "archiveArtifacts" not in jf


@respx.mock
def test_build_specific_isolation_and_qg_fail_with_jenkins_success(client, db_session):
    session, _ = db_session
    jenkins_url = "https://jenkins.sqa.example.com"
    sonar_url = "https://sonar.sqa.example.com"
    _, sub, j_inst, _, tok = _seed_tenant(session, "sqauser", jenkins_url, sonar_url)
    p = _create_sonar_pipeline(session, sub.id, j_inst.id, abort_on_qg=False)

    _mock_sonar_common(sonar_url)
    respx.get(f"{sonar_url}/api/qualitygates/get_by_project").mock(
        return_value=Response(200, json={"qualityGate": {"name": "Enterprise Gate"}})
    )
    respx.get(f"{sonar_url}/api/rules/show").mock(
        return_value=Response(
            200,
            json={
                "rule": {
                    "key": "java:S1135",
                    "name": "Track uses of TODO tags",
                    "htmlDesc": "<p>Complete pending TODO task.</p>",
                    "descriptionSections": [
                        {"key": "root_cause", "content": "<p>Unresolved TODO marker.</p>"},
                        {"key": "how_to_fix", "content": "<p>Implement or ticket the TODO.</p>"},
                    ],
                }
            },
        )
    )

    # --- Step A: Build #33 executes first and is latest in SonarQube ---
    respx.get(f"{jenkins_url}/job/orders_svc/33/api/json").mock(
        return_value=Response(
            200,
            json={
                "number": 33,
                "building": False,
                "result": "SUCCESS",
                "timestamp": 1700000000000,
                "duration": 42000,
                "url": f"{jenkins_url}/job/orders_svc/33/",
                "actions": [{"lastBuiltRevision": {"SHA1": "commit33aaaaaaaa"}}],
                "artifacts": [{"relativePath": ".devforge/reports/sonar/step_sonar_1/metadata.json"}],
            },
        )
    )
    respx.get(f"{jenkins_url}/job/orders_svc/33/wfapi/describe").mock(
        return_value=Response(200, json={"stages": [{"id": "1", "name": "Build", "status": "SUCCESS"}]})
    )
    respx.get(f"{jenkins_url}/job/orders_svc/33/logText/progressiveText").mock(
        return_value=Response(200, text="Scan finished", headers={"X-More-Data": "false", "X-Text-Size": "13"})
    )
    respx.get(f"{jenkins_url}/job/orders_svc/33/artifact/.devforge/reports/sonar/step_sonar_1/metadata.json").mock(
        return_value=Response(
            200,
            text=json.dumps(
                {
                    "stepKey": "step_sonar_1",
                    "stepName": "SonarQube Scan",
                    "projectKey": "orders_svc",
                    "ceTaskId": "ce_33",
                    "gitCommit": "commit33aaaaaaaa",
                    "abortPipelineOnQgFail": False,
                }
            ),
        )
    )
    respx.get(f"{jenkins_url}/job/orders_svc/33/artifact/.devforge/reports/sonar/step_sonar_1/report-task.txt").mock(
        return_value=Response(404)
    )

    respx.get(f"{sonar_url}/api/ce/task", params={"id": "ce_33"}).mock(
        return_value=Response(
            200,
            json={
                "task": {
                    "id": "ce_33",
                    "status": "SUCCESS",
                    "componentKey": "orders_svc",
                    "componentName": "Orders Service",
                    "analysisId": "ana_33",
                    "executionTimeMs": 1400,
                    "executedAt": "2026-12-01T10:00:00+0000",
                }
            },
        )
    )
    respx.get(f"{sonar_url}/api/qualitygates/project_status", params={"analysisId": "ana_33"}).mock(
        return_value=Response(
            200,
            json={
                "projectStatus": {
                    "status": "OK",
                    "conditions": [
                        {
                            "status": "OK",
                            "metricKey": "new_coverage",
                            "comparator": "LT",
                            "periodIndex": 1,
                            "errorThreshold": "80",
                            "actualValue": "85.0",
                        }
                    ],
                }
            },
        )
    )
    analyses_route = respx.get(f"{sonar_url}/api/project_analyses/search").mock(
        return_value=Response(
            200,
            json={"analyses": [{"key": "ana_33", "date": "2026-12-01T10:00:00+0000", "revision": "commit33aaaaaaaa"}]},
        )
    )
    measures_route = respx.get(f"{sonar_url}/api/measures/component").mock(
        return_value=Response(
            200,
            json={
                "component": {
                    "name": "Orders Service",
                    "measures": [
                        {"metric": "bugs", "value": "0"},
                        {"metric": "vulnerabilities", "value": "0"},
                        {"metric": "code_smells", "value": "1"},
                        {"metric": "coverage", "value": "85.0"},
                        {"metric": "duplicated_lines_density", "value": "1.2"},
                        {"metric": "sqale_index", "value": "15"},
                        {"metric": "ncloc", "value": "1200"},
                        {"metric": "reliability_rating", "value": "1.0"},
                        {"metric": "security_rating", "value": "1.0"},
                        {"metric": "sqale_rating", "value": "1.0"},
                        {"metric": "new_coverage", "period": {"index": 1, "value": "85.0"}},
                    ],
                }
            },
        )
    )
    issues_route = respx.get(f"{sonar_url}/api/issues/search").mock(
        return_value=Response(
            200,
            json={
                "total": 1,
                "issues": [
                    {
                        "key": "issue_33_a",
                        "rule": "java:S1135",
                        "severity": "MINOR",
                        "type": "CODE_SMELL",
                        "status": "OPEN",
                        "component": "orders_svc:src/App.java",
                        "line": 12,
                        "message": "Build 33 TODO comment",
                        "effort": "5min",
                    }
                ],
            },
        )
    )
    respx.get(f"{sonar_url}/api/hotspots/search").mock(return_value=Response(200, json={"total": 0, "hotspots": []}))
    respx.get(f"{sonar_url}/api/measures/component_tree").mock(return_value=Response(200, json={"components": []}))

    r33 = client.get(
        f"/api/pipelines/{p.id}/builds/33/sonarqube?branch=main",
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert r33.status_code == 200
    d33 = r33.json()
    assert d33["ui_state"] == "READY"
    assert d33["selected_report"]["qg_status"] == "PASSED"
    assert d33["selected_report"]["overall_metrics"]["coverage"] == 85.0
    assert d33["selected_report"]["overall_metrics"]["bugs"] == 0

    # --- Step B: Now Build #34 executes and FAILS Quality Gate while Jenkins build SUCCEEDS ---
    # Also verify native Jenkins SonarAnalysisAction attribution (no custom Jenkinsfile artifacts required)
    respx.get(f"{jenkins_url}/job/orders_svc/34/api/json").mock(
        return_value=Response(
            200,
            json={
                "number": 34,
                "building": False,
                "result": "SUCCESS",
                "timestamp": 1700003600000,
                "duration": 51000,
                "url": f"{jenkins_url}/job/orders_svc/34/",
                "actions": [
                    {"lastBuiltRevision": {"SHA1": "commit34bbbbbbbb"}},
                    {
                        "_class": "hudson.plugins.sonar.action.SonarAnalysisAction",
                        "ceTaskId": "ce_34",
                        "url": f"{sonar_url}/dashboard?id=orders_svc",
                        "serverUrl": sonar_url,
                        "isSkipped": False,
                    },
                ],
                "artifacts": [],
            },
        )
    )
    respx.get(f"{jenkins_url}/job/orders_svc/34/wfapi/describe").mock(
        return_value=Response(200, json={"stages": []})
    )
    respx.get(f"{jenkins_url}/job/orders_svc/34/logText/progressiveText").mock(
        return_value=Response(200, text="", headers={"X-More-Data": "false", "X-Text-Size": "0"})
    )
    respx.get(f"{sonar_url}/api/ce/task", params={"id": "ce_34"}).mock(
        return_value=Response(
            200,
            json={
                "task": {
                    "id": "ce_34",
                    "status": "SUCCESS",
                    "componentKey": "orders_svc",
                    "componentName": "Orders Service",
                    "analysisId": "ana_34",
                    "executionTimeMs": 2200,
                    "executedAt": "2026-12-01T11:00:00+0000",
                }
            },
        )
    )
    respx.get(f"{sonar_url}/api/qualitygates/project_status", params={"analysisId": "ana_34"}).mock(
        return_value=Response(
            200,
            json={
                "projectStatus": {
                    "status": "ERROR",
                    "conditions": [
                        {
                            "status": "ERROR",
                            "metricKey": "new_coverage",
                            "comparator": "LT",
                            "periodIndex": 1,
                            "errorThreshold": "80",
                            "actualValue": "62.5",
                        }
                    ],
                }
            },
        )
    )
    analyses_route.mock(
        return_value=Response(
            200,
            json={
                "analyses": [
                    {"key": "ana_34", "date": "2026-12-01T11:00:00+0000", "revision": "commit34bbbbbbbb"},
                    {"key": "ana_33", "date": "2026-12-01T10:00:00+0000", "revision": "commit33aaaaaaaa"},
                ]
            },
        )
    )
    measures_route.mock(
        return_value=Response(
            200,
            json={
                "component": {
                    "name": "Orders Service",
                    "measures": [
                        {"metric": "bugs", "value": "3"},
                        {"metric": "vulnerabilities", "value": "1"},
                        {"metric": "code_smells", "value": "8"},
                        {"metric": "coverage", "value": "62.5"},
                        {"metric": "duplicated_lines_density", "value": "4.8"},
                        {"metric": "sqale_index", "value": "90"},
                        {"metric": "ncloc", "value": "1450"},
                        {"metric": "reliability_rating", "value": "3.0"},
                        {"metric": "security_rating", "value": "4.0"},
                        {"metric": "sqale_rating", "value": "2.0"},
                        {"metric": "new_coverage", "period": {"index": 1, "value": "62.5"}},
                    ],
                }
            },
        )
    )
    issues_route.mock(
        return_value=Response(
            200,
            json={
                "total": 2,
                "issues": [
                    {
                        "key": "issue_34_crit",
                        "rule": "java:S1135",
                        "severity": "CRITICAL",
                        "type": "BUG",
                        "impacts": [{"softwareQuality": "RELIABILITY", "severity": "HIGH"}],
                        "status": "OPEN",
                        "component": "orders_svc:src/Pay.java",
                        "line": 44,
                        "message": "Build 34 NPE bug",
                        "effort": "20min",
                    },
                    {
                        "key": "issue_34_sec",
                        "rule": "java:S2068",
                        "severity": "BLOCKER",
                        "type": "VULNERABILITY",
                        "impacts": [{"softwareQuality": "SECURITY", "severity": "HIGH"}],
                        "status": "OPEN",
                        "component": "orders_svc:src/Auth.java",
                        "line": 9,
                        "message": "Build 34 hardcoded credential",
                        "effort": "30min",
                    },
                ],
            },
        )
    )

    r34 = client.get(
        f"/api/pipelines/{p.id}/builds/34/sonarqube?branch=main",
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert r34.status_code == 200
    d34 = r34.json()
    assert d34["jenkins_build"]["status"] == "Success"
    assert d34["selected_report"]["qg_status"] == "FAILED"
    assert d34["selected_report"]["abort_pipeline_on_qg_fail"] is False
    assert d34["selected_report"]["overall_metrics"]["bugs"] == 3
    assert d34["selected_report"]["overall_metrics"]["coverage"] == 62.5

    # --- Step C: Switch back to Build #33 -> MUST still show Build #33 snapshot, NEVER Build #34! ---
    r33_again = client.get(
        f"/api/pipelines/{p.id}/builds/33/sonarqube?branch=main",
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert r33_again.status_code == 200
    d33_again = r33_again.json()
    assert d33_again["selected_report"]["analysis_id"] == "ana_33"
    assert d33_again["selected_report"]["qg_status"] == "PASSED"
    assert d33_again["selected_report"]["overall_metrics"]["bugs"] == 0
    assert d33_again["selected_report"]["overall_metrics"]["coverage"] == 85.0

    # Check Issues isolation & filtering
    iss33 = client.get(
        f"/api/pipelines/{p.id}/builds/33/sonarqube/issues?branch=main",
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert iss33.status_code == 200
    assert iss33.json()["total"] == 1
    assert iss33.json()["items"][0]["issue_key"] == "issue_33_a"

    iss34_filtered = client.get(
        f"/api/pipelines/{p.id}/builds/34/sonarqube/issues?branch=main&severity=BLOCKER",
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert iss34_filtered.status_code == 200
    assert iss34_filtered.json()["total"] == 1
    assert iss34_filtered.json()["items"][0]["issue_key"] == "issue_34_sec"

    # Cross-project source snippet check must return 403
    bad_src = client.get(
        f"/api/pipelines/{p.id}/builds/34/sonarqube/source?branch=main&component_key=other_project:Secret.java",
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert bad_src.status_code == 403

    # History endpoint contains builds #33 and #34 with delta comparison
    hist = client.get(
        f"/api/pipelines/{p.id}/sonarqube/history?branch=main",
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert hist.status_code == 200
    hdata = hist.json()
    assert [pt["build_number"] for pt in hdata["series"]] == [33, 34]
    assert hdata["comparison"]["bugs_delta"] == 3.0
    assert hdata["comparison"]["coverage_delta"] == -22.5


@respx.mock
def test_superseded_historical_build_never_leaks_latest_issues(client, db_session):
    session, _ = db_session
    jenkins_url = "https://jenkins.hist.example.com"
    sonar_url = "https://sonar.hist.example.com"
    _, sub, j_inst, _, tok = _seed_tenant(session, "histuser", jenkins_url, sonar_url)
    p = _create_sonar_pipeline(session, sub.id, j_inst.id, identifier="hist_svc")

    _mock_sonar_common(sonar_url)
    respx.get(f"{sonar_url}/api/qualitygates/get_by_project").mock(return_value=Response(200, json={}))
    respx.get(f"{jenkins_url}/job/hist_svc/12/api/json").mock(
        return_value=Response(
            200,
            json={
                "number": 12,
                "building": False,
                "result": "SUCCESS",
                "timestamp": 1700000000000,
                "duration": 20000,
                "artifacts": [],
            },
        )
    )
    respx.get(f"{jenkins_url}/job/hist_svc/12/wfapi/describe").mock(return_value=Response(200, json={"stages": []}))
    respx.get(f"{jenkins_url}/job/hist_svc/12/logText/progressiveText").mock(
        return_value=Response(
            200,
            text="More about the report processing at https://sonar.hist.example.com/api/ce/task?id=ce_12",
            headers={"X-More-Data": "false", "X-Text-Size": "80"},
        )
    )
    respx.get(f"{sonar_url}/api/ce/task", params={"id": "ce_12"}).mock(
        return_value=Response(
            200,
            json={
                "task": {
                    "id": "ce_12",
                    "status": "SUCCESS",
                    "componentKey": "hist_svc",
                    "analysisId": "ana_12",
                    "executedAt": "2026-12-01T08:00:00+0000",
                }
            },
        )
    )
    respx.get(f"{sonar_url}/api/qualitygates/project_status", params={"analysisId": "ana_12"}).mock(
        return_value=Response(200, json={"projectStatus": {"status": "OK", "conditions": []}})
    )
    # SonarQube reports ana_99 as latest, so ana_12 is historical & superseded!
    respx.get(f"{sonar_url}/api/project_analyses/search").mock(
        return_value=Response(200, json={"analyses": [{"key": "ana_99"}, {"key": "ana_12"}]})
    )
    respx.get(f"{sonar_url}/api/measures/search_history").mock(
        return_value=Response(
            200,
            json={
                "measures": [
                    {"metric": "bugs", "history": [{"date": "2026-12-01T08:00:00+0000", "value": "1"}]},
                    {"metric": "coverage", "history": [{"date": "2026-12-01T08:00:00+0000", "value": "74.0"}]},
                ]
            },
        )
    )

    resp = client.get(
        f"/api/pipelines/{p.id}/builds/12/sonarqube?branch=main",
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["ui_state"] == "PARTIAL_DATA"
    assert body["selected_report"]["overall_metrics"]["bugs"] == 1
    assert body["selected_report"]["overall_metrics"]["coverage"] == 74.0
    assert body["selected_report"]["native_ui_shows_latest_notice"] is True

    iss = client.get(
        f"/api/pipelines/{p.id}/builds/12/sonarqube/issues?branch=main",
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert iss.status_code == 200
    assert iss.json()["available"] is False


@respx.mock
def test_multibranch_isolation_and_tenant_isolation(client, db_session):
    session, _ = db_session
    jenkins_url = "https://jenkins.mb.example.com"
    sonar_url = "https://sonar.mb.example.com"
    _, sub_a, j_inst_a, _, tok_a = _seed_tenant(session, "mba", jenkins_url, sonar_url)
    _, _, _, _, tok_b = _seed_tenant(session, "mbb", "https://jenkins.b.example.com", "https://sonar.b.example.com")

    p = _create_sonar_pipeline(session, sub_a.id, j_inst_a.id, pipeline_type="Multibranch", identifier="mb_app")
    _mock_sonar_common(sonar_url, edition="developer")
    respx.get(f"{sonar_url}/api/qualitygates/get_by_project").mock(return_value=Response(200, json={}))
    respx.get(f"{sonar_url}/api/hotspots/search").mock(return_value=Response(200, json={"total": 0, "hotspots": []}))
    respx.get(f"{sonar_url}/api/measures/component_tree").mock(return_value=Response(200, json={"components": []}))
    respx.get(f"{sonar_url}/api/issues/search").mock(return_value=Response(200, json={"total": 0, "issues": []}))

    for br, ce_id, ana_id, qg_st, bugs_val in [
        ("main", "ce_main_10", "ana_main_10", "OK", "0"),
        ("develop", "ce_dev_10", "ana_dev_10", "ERROR", "4"),
    ]:
        respx.get(f"{jenkins_url}/job/mb_app/job/{br}/10/api/json").mock(
            return_value=Response(
                200,
                json={
                    "number": 10,
                    "building": False,
                    "result": "SUCCESS",
                    "timestamp": 1700000000000,
                    "duration": 12000,
                    "artifacts": [{"relativePath": ".devforge/reports/sonar/step_sonar_1/metadata.json"}],
                },
            )
        )
        respx.get(f"{jenkins_url}/job/mb_app/job/{br}/10/wfapi/describe").mock(return_value=Response(200, json={"stages": []}))
        respx.get(f"{jenkins_url}/job/mb_app/job/{br}/10/logText/progressiveText").mock(
            return_value=Response(200, text="", headers={"X-More-Data": "false", "X-Text-Size": "0"})
        )
        respx.get(f"{jenkins_url}/job/mb_app/job/{br}/10/artifact/.devforge/reports/sonar/step_sonar_1/metadata.json").mock(
            return_value=Response(
                200,
                text=json.dumps({"stepKey": "step_sonar_1", "projectKey": "mb_app", "ceTaskId": ce_id}),
            )
        )
        respx.get(f"{jenkins_url}/job/mb_app/job/{br}/10/artifact/.devforge/reports/sonar/step_sonar_1/report-task.txt").mock(
            return_value=Response(404)
        )
        respx.get(f"{sonar_url}/api/ce/task", params={"id": ce_id}).mock(
            return_value=Response(
                200,
                json={"task": {"id": ce_id, "status": "SUCCESS", "componentKey": "mb_app", "analysisId": ana_id}},
            )
        )
        respx.get(f"{sonar_url}/api/qualitygates/project_status", params={"analysisId": ana_id}).mock(
            return_value=Response(200, json={"projectStatus": {"status": qg_st, "conditions": []}})
        )
        respx.get(f"{sonar_url}/api/project_analyses/search", params={"project": "mb_app", "ps": "50", "branch": br}).mock(
            return_value=Response(200, json={"analyses": [{"key": ana_id}]})
        )
        respx.get(f"{sonar_url}/api/measures/component", params={"component": "mb_app", "branch": br}).mock(
            return_value=Response(200, json={"component": {"measures": [{"metric": "bugs", "value": bugs_val}]}})
        )

    r_main = client.get(
        f"/api/pipelines/{p.id}/builds/10/sonarqube?branch=main",
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    r_dev = client.get(
        f"/api/pipelines/{p.id}/builds/10/sonarqube?branch=develop",
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert r_main.status_code == 200
    assert r_dev.status_code == 200
    assert r_main.json()["selected_report"]["qg_status"] == "PASSED"
    assert r_main.json()["selected_report"]["overall_metrics"]["bugs"] == 0
    assert r_dev.json()["selected_report"]["qg_status"] == "FAILED"
    assert r_dev.json()["selected_report"]["overall_metrics"]["bugs"] == 4

    # History stays strictly branch-scoped
    h_main = client.get(
        f"/api/pipelines/{p.id}/sonarqube/history?branch=main",
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert len(h_main.json()["series"]) == 1
    assert h_main.json()["series"][0]["branch"] == "main"

    # Tenant B cannot read Tenant A's build SonarQube results
    forbidden = client.get(
        f"/api/pipelines/{p.id}/builds/10/sonarqube?branch=main",
        headers={"Authorization": f"Bearer {tok_b}"},
    )
    assert forbidden.status_code == 404


@respx.mock
def test_multiple_scans_and_empty_error_ui_states(client, db_session):
    session, _ = db_session
    jenkins_url = "https://jenkins.states.example.com"
    sonar_url = "https://sonar.states.example.com"
    _, sub, j_inst, _, tok = _seed_tenant(session, "stateuser", jenkins_url, sonar_url)

    # 1. Pipeline with NO SonarQube step -> NO_STEP_CONFIGURED
    p_no = _create_sonar_pipeline(session, sub.id, j_inst.id, identifier="no_sonar", include_sonar=False)
    respx.get(f"{jenkins_url}/job/no_sonar/1/api/json").mock(
        return_value=Response(200, json={"number": 1, "building": False, "result": "SUCCESS", "artifacts": []})
    )
    respx.get(f"{jenkins_url}/job/no_sonar/1/wfapi/describe").mock(return_value=Response(200, json={"stages": []}))
    respx.get(f"{jenkins_url}/job/no_sonar/1/logText/progressiveText").mock(
        return_value=Response(200, text="Done", headers={"X-More-Data": "false", "X-Text-Size": "4"})
    )
    r_no = client.get(
        f"/api/pipelines/{p_no.id}/builds/1/sonarqube?branch=main",
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert r_no.status_code == 200
    assert r_no.json()["ui_state"] == "NO_STEP_CONFIGURED"

    # 2. Pipeline with SonarQube step aborted before scan -> ABORTED_BEFORE_SCAN
    p_yes = _create_sonar_pipeline(session, sub.id, j_inst.id, identifier="yes_sonar")
    respx.get(f"{jenkins_url}/job/yes_sonar/2/api/json").mock(
        return_value=Response(200, json={"number": 2, "building": False, "result": "ABORTED", "artifacts": []})
    )
    respx.get(f"{jenkins_url}/job/yes_sonar/2/wfapi/describe").mock(return_value=Response(200, json={"stages": []}))
    respx.get(f"{jenkins_url}/job/yes_sonar/2/logText/progressiveText").mock(
        return_value=Response(200, text="Aborted", headers={"X-More-Data": "false", "X-Text-Size": "7"})
    )
    r_abort = client.get(
        f"/api/pipelines/{p_yes.id}/builds/2/sonarqube?branch=main",
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert r_abort.status_code == 200
    assert r_abort.json()["ui_state"] == "ABORTED_BEFORE_SCAN"

    # 3. Multiple scans in single build & unreachable SonarQube
    p_multi = _create_sonar_pipeline(session, sub.id, j_inst.id, identifier="multi_app", multi_scan=True)
    respx.get(f"{jenkins_url}/job/multi_app/5/api/json").mock(
        return_value=Response(
            200,
            json={
                "number": 5,
                "building": False,
                "result": "SUCCESS",
                "artifacts": [
                    {"relativePath": ".devforge/reports/sonar/backend_scan/metadata.json"},
                    {"relativePath": ".devforge/reports/sonar/frontend_scan/metadata.json"},
                ],
            },
        )
    )
    respx.get(f"{jenkins_url}/job/multi_app/5/wfapi/describe").mock(return_value=Response(200, json={"stages": []}))
    respx.get(f"{jenkins_url}/job/multi_app/5/logText/progressiveText").mock(
        return_value=Response(200, text="", headers={"X-More-Data": "false", "X-Text-Size": "0"})
    )
    respx.get(f"{jenkins_url}/job/multi_app/5/artifact/.devforge/reports/sonar/backend_scan/metadata.json").mock(
        return_value=Response(
            200,
            text=json.dumps({"stepKey": "backend_scan", "projectKey": "multi_app-backend", "ceTaskId": "ce_be"}),
        )
    )
    respx.get(f"{jenkins_url}/job/multi_app/5/artifact/.devforge/reports/sonar/backend_scan/report-task.txt").mock(
        return_value=Response(404)
    )
    respx.get(f"{jenkins_url}/job/multi_app/5/artifact/.devforge/reports/sonar/frontend_scan/metadata.json").mock(
        return_value=Response(
            200,
            text=json.dumps({"stepKey": "frontend_scan", "projectKey": "multi_app-frontend", "ceTaskId": "ce_fe"}),
        )
    )
    respx.get(f"{jenkins_url}/job/multi_app/5/artifact/.devforge/reports/sonar/frontend_scan/report-task.txt").mock(
        return_value=Response(404)
    )

    # Simulate SonarQube unreachable network error
    respx.get(f"{sonar_url}/api/server/version").mock(side_effect=httpx.ConnectError("Connection refused"))

    r_unreach = client.get(
        f"/api/pipelines/{p_multi.id}/builds/5/sonarqube?branch=main",
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert r_unreach.status_code == 200
    body_unreach = r_unreach.json()
    assert body_unreach["ui_state"] == "UNREACHABLE"
    assert len(body_unreach["steps"]) == 2
    assert {s["step_key"] for s in body_unreach["steps"]} == {"backend_scan", "frontend_scan"}
    assert body_unreach["sonarqube_instance"]["reachable"] is False
