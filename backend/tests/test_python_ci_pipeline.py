from pathlib import Path

import pytest
import respx
from fastapi import HTTPException
from httpx import Response

from app.models.user import User
from app.security import create_access_token, hash_password
from app.services.jenkins_service import JenkinsClient
from app.services.jenkinsfile_generator import generate_jenkinsfile_for_branch
from app.services.python_runtime_service import (
    clear_python_image_validation_cache,
    get_python_agent_label,
    validate_and_collect_pipeline_python_runtimes,
    verify_python_image_available,
)


def _auth_header(session, username: str = "pytester") -> dict[str, str]:
    user = User(
        username=username,
        email=f"{username}@example.com",
        password_hash=hash_password("SecretPass123!"),
        full_name="Python Tester",
        organization="Test Org",
        role="customer",
        is_active=True,
    )
    session.add(user)
    session.commit()
    token, _, _ = create_access_token(user.id, user.username, user.role)
    return {"Authorization": f"Bearer {token}"}


def test_helm_jenkins_values_removes_static_python_311_agent():
    values_path = Path(__file__).resolve().parents[2] / "ansible-automation" / "values" / "jenkins.yml.j2"
    content = values_path.read_text(encoding="utf-8")
    assert "python:3.11-slim" not in content
    assert "podName: python-agent" not in content
    assert 'customJenkinsLabels: "python-agent"' not in content


def test_python_pip_pipeline_jenkinsfile_clean_and_no_poetry():
    cfg = {
        "name": "FastAPI Hello World",
        "identifier": "fastapi_hello",
        "pipelineType": "SingleBranch",
        "singleBranch": "main",
        "agentMode": "predefined",
        "stages": [
            {
                "id": "st_build",
                "name": "Build & Test",
                "type": "Build",
                "steps": [
                    {
                        "id": "s_deps",
                        "type": "PythonDependencyInstall",
                        "name": "Install Dependencies",
                        "enabled": True,
                        "config": {
                            "pythonVersion": "3.11",
                            "dependencyManager": "pip",
                            "manifestFile": "requirements/prod.txt",
                            "workingDirectory": "backend",
                        },
                    },
                    {
                        "id": "s_test",
                        "type": "PythonUnitTests",
                        "name": "Unit Tests",
                        "enabled": True,
                        "config": {
                            "pythonVersion": "3.11",
                            "dependencyManager": "pip",
                            "testDirectory": "tests",
                            "enableCoverage": True,
                            "coverageSource": "app",
                            "coverageReportPath": "coverage.xml",
                            "workingDirectory": "backend",
                        },
                    },
                ],
            }
        ],
    }

    jf = generate_jenkinsfile_for_branch(cfg, "main")

    assert "label 'python-agent-3-11'" in jf
    assert "container('python')" in jf
    assert "dir('backend')" in jf
    assert "pip install -r requirements/prod.txt" in jf
    assert "pytest tests --cov=app --cov-report=xml:coverage.xml" in jf
    assert "poetry" not in jf.lower()
    assert "POETRY_VERSION" not in jf


def test_python_poetry_pipeline_jenkinsfile_env_and_commands():
    cfg = {
        "name": "ML Inference API",
        "identifier": "ml_inference_api",
        "pipelineType": "SingleBranch",
        "singleBranch": "main",
        "agentMode": "predefined",
        "stages": [
            {
                "id": "st_build",
                "name": "Build",
                "type": "Build",
                "steps": [
                    {
                        "id": "s_deps",
                        "type": "PythonDependencyInstall",
                        "name": "Install Poetry Deps",
                        "enabled": True,
                        "config": {
                            "pythonVersion": "3.10.5",
                            "dependencyManager": "Poetry",
                            "poetryVersion": "1.1.13",
                            "manifestFile": "pyproject.toml",
                            "workingDirectory": ".",
                        },
                    },
                    {
                        "id": "s_test",
                        "type": "PythonUnitTests",
                        "name": "Run Pytest",
                        "enabled": True,
                        "config": {
                            "pythonVersion": "3.10.5",
                            "dependencyManager": "Poetry",
                            "testDirectory": "tests",
                            "enableCoverage": True,
                            "coverageSource": "src",
                            "coverageReportPath": "coverage.xml",
                        },
                    },
                ],
            }
        ],
    }

    jf = generate_jenkinsfile_for_branch(cfg, "main")

    assert "label 'python-agent-3-10-5'" in jf
    assert "POETRY_VERSION = '1.1.13'" in jf
    assert "POETRY_VIRTUALENVS_IN_PROJECT = 'true'" in jf
    assert "POETRY_NO_INTERACTION = '1'" in jf
    assert "pip install poetry==$POETRY_VERSION" in jf
    assert "poetry install --no-interaction --no-root" in jf
    assert "poetry run pytest tests --cov=src --cov-report=xml:coverage.xml" in jf
    assert "--user" not in jf
    assert "poetry build" not in jf


def test_missing_poetry_version_rejected_explicitly():
    cfg = {
        "name": "Poetry Missing Ver",
        "identifier": "poetry_missing_ver",
        "pipelineType": "SingleBranch",
        "singleBranch": "main",
        "stages": [
            {
                "id": "st_build",
                "name": "Build",
                "steps": [
                    {
                        "id": "s_deps",
                        "type": "PythonDependencyInstall",
                        "name": "Install Deps",
                        "enabled": True,
                        "config": {
                            "pythonVersion": "3.12",
                            "dependencyManager": "Poetry",
                            "poetryVersion": "",
                            "manifestFile": "pyproject.toml",
                        },
                    }
                ],
            }
        ],
    }

    with pytest.raises(HTTPException) as exc:
        validate_and_collect_pipeline_python_runtimes(cfg, verify_registry=False)
    assert exc.value.status_code == 400
    assert "Poetry version is required" in exc.value.detail


@respx.mock
def test_docker_hub_python_image_validation_succeeds_and_fails_explicitly(client, db_session):
    session, _ = db_session
    headers = _auth_header(session, "hubuser")
    clear_python_image_validation_cache()

    respx.get("https://hub.docker.com/v2/repositories/library/python/tags/3.10.5-slim").mock(
        return_value=Response(200, json={"name": "3.10.5-slim", "digest": "sha256:abc123"})
    )
    respx.get("https://hub.docker.com/v2/repositories/library/python/tags/3.99.9-slim").mock(
        return_value=Response(404, json={"message": "object not found"})
    )

    ok_resp = client.get("/api/runtimes/python/validate?version=3.10.5", headers=headers)
    assert ok_resp.status_code == 200
    ok_data = ok_resp.json()
    assert ok_data["valid"] is True
    assert ok_data["image"] == "python:3.10.5-slim"
    assert ok_data["agent_label"] == "python-agent-3-10-5"
    assert ok_data["major_minor"] == "3.10"

    missing_resp = client.get("/api/runtimes/python/validate?version=3.99.9", headers=headers)
    assert missing_resp.status_code == 400
    assert "python:3.99.9-slim" in missing_resp.json()["detail"]

    bad_fmt = client.get("/api/runtimes/python/validate?version=2.7", headers=headers)
    assert bad_fmt.status_code == 400


@respx.mock
def test_jenkins_client_provisions_isolated_versioned_pod_templates():
    captured_scripts: list[str] = []

    def _capture(request):
        from urllib.parse import parse_qs

        body = parse_qs(request.content.decode("utf-8"))
        captured_scripts.append(body.get("script", [""])[0])
        return Response(200, text="PROVISIONED_PYTHON_AGENT:python-agent-x")

    respx.post("https://jenkins.example.com/scriptText").mock(side_effect=_capture)

    jc = JenkinsClient("https://jenkins.example.com", "admin", "tok-123")
    res_3105 = jc.ensure_python_pod_template("3.10.5")
    res_313 = jc.ensure_python_pod_template("3.13")

    assert res_3105["label"] == "python-agent-3-10-5"
    assert res_3105["image"] == "python:3.10.5-slim"
    assert res_313["label"] == "python-agent-3-13"
    assert res_313["image"] == "python:3.13-slim"
    assert len(captured_scripts) == 2

    s1, s2 = captured_scripts
    assert "def templateName = 'python-agent-3-10-5'" in s1
    assert "def pythonImage = 'python:3.10.5-slim'" in s1
    assert "gcr.io/kaniko-project/executor:debug" in s1
    assert "aquasec/trivy:latest" in s1
    assert "def templateName = 'python-agent-3-13'" in s2
    assert "def pythonImage = 'python:3.13-slim'" in s2


def test_sonarqube_python_flags_and_harbor_kaniko_tls_modes():
    def _build_cfg(harbor_url: str, insecure_flag: bool = False):
        return {
            "name": "FastAPI Service",
            "identifier": "fastapi_service",
            "pipelineType": "SingleBranch",
            "singleBranch": "main",
            "agentMode": "predefined",
            "stages": [
                {
                    "id": "st_build",
                    "name": "Build",
                    "steps": [
                        {
                            "id": "s_deps",
                            "type": "PythonDependencyInstall",
                            "name": "Install Dependencies",
                            "enabled": True,
                            "config": {
                                "pythonVersion": "3.10.5",
                                "dependencyManager": "pip",
                                "manifestFile": "requirements.txt",
                            },
                        },
                        {
                            "id": "s_tests",
                            "type": "PythonUnitTests",
                            "name": "Unit Tests",
                            "enabled": True,
                            "config": {
                                "pythonVersion": "3.10.5",
                                "dependencyManager": "pip",
                                "testDirectory": "tests",
                                "enableCoverage": True,
                                "coverageSource": "app",
                                "coverageReportPath": "coverage.xml",
                            },
                        },
                    ],
                },
                {
                    "id": "st_sec",
                    "name": "Security",
                    "steps": [
                        {
                            "id": "s_sonar",
                            "type": "SonarQubeScan",
                            "name": "SonarQube Scan",
                            "enabled": True,
                            "config": {
                                "projectKey": "fastapi-service",
                                "projectName": "FastAPI Service",
                                "sourceDirectory": "app",
                                "testDirectory": "tests",
                                "pythonVersion": "3.10.5",
                                "coverageReportPath": "coverage.xml",
                                "exclusions": "**/.venv/**,**/tests/**",
                                "scannerConfig": "sonar-scanner",
                            },
                        },
                        {
                            "id": "s_qg",
                            "type": "QualityGate",
                            "name": "Quality Gate",
                            "enabled": True,
                            "config": {"qualityGateTimeout": "5m", "failOnQualityGateError": True},
                        },
                    ],
                },
                {
                    "id": "st_cont",
                    "name": "Containerization",
                    "steps": [
                        {
                            "id": "s_push",
                            "type": "DockerPush",
                            "name": "Push to Harbor",
                            "enabled": True,
                            "config": {
                                "registryUrl": harbor_url,
                                "repository": "team/fastapi-service",
                                "imageName": "fastapi-service",
                                "imageTag": "1.0.0",
                                "credentialsRef": "harbor-credentials",
                                "insecureRegistry": insecure_flag,
                            },
                        }
                    ],
                },
            ],
        }

    jf_https = generate_jenkinsfile_for_branch(_build_cfg("https://harbor.company.com"), "main")
    assert "label 'python-agent-3-10-5'" in jf_https
    assert "withSonarQubeEnv('sonar-server')" in jf_https
    assert "-Dsonar.projectKey=fastapi-service" in jf_https
    assert "-Dsonar.sources=app" in jf_https
    assert "-Dsonar.tests=tests" in jf_https
    assert "-Dsonar.python.version=3.10" in jf_https
    assert "-Dsonar.python.coverage.reportPaths=coverage.xml" in jf_https
    assert "-Dsonar.exclusions=**/.venv/**,**/tests/**" in jf_https
    assert "waitForQualityGate abortPipeline: true" in jf_https
    assert "container('kaniko')" in jf_https
    assert "--destination=harbor.company.com/team/fastapi-service:1.0.0" in jf_https
    assert "trap 'rm -f /kaniko/.docker/config.json' EXIT" in jf_https
    assert "--insecure" not in jf_https
    assert "--skip-tls-verify" not in jf_https

    jf_http = generate_jenkinsfile_for_branch(_build_cfg("http://harbor.internal:8080"), "main")
    assert "--destination=harbor.internal:8080/team/fastapi-service:1.0.0" in jf_http
    assert "--insecure" in jf_http
    assert "--skip-tls-verify" not in jf_http


def test_multibranch_distinct_python_versions_per_branch():
    cfg = {
        "name": "Polyglot Python Service",
        "identifier": "poly_py",
        "pipelineType": "Multibranch",
        "agentMode": "predefined",
        "multibranchConfig": {
            "selectedBranches": ["main", "feature/py313"],
            "branchConfigs": {
                "main": {
                    "branch": "main",
                    "language": "Python",
                    "buildTool": "Poetry",
                    "runtimeVersion": "3.10.5",
                    "poetryVersion": "1.8.5",
                    "stages": [
                        {
                            "id": "st_b_main",
                            "name": "Build",
                            "steps": [
                                {
                                    "id": "d_main",
                                    "type": "PythonDependencyInstall",
                                    "name": "Poetry Install",
                                    "enabled": True,
                                    "config": {
                                        "pythonVersion": "3.10.5",
                                        "dependencyManager": "Poetry",
                                        "poetryVersion": "1.8.5",
                                        "manifestFile": "pyproject.toml",
                                    },
                                }
                            ],
                        }
                    ],
                },
                "feature/py313": {
                    "branch": "feature/py313",
                    "language": "Python",
                    "buildTool": "pip",
                    "runtimeVersion": "3.13",
                    "stages": [
                        {
                            "id": "st_b_feat",
                            "name": "Build",
                            "steps": [
                                {
                                    "id": "d_feat",
                                    "type": "PythonDependencyInstall",
                                    "name": "Pip Install",
                                    "enabled": True,
                                    "config": {
                                        "pythonVersion": "3.13",
                                        "dependencyManager": "pip",
                                        "manifestFile": "requirements.txt",
                                    },
                                }
                            ],
                        }
                    ],
                },
            },
        },
    }

    jf_main = generate_jenkinsfile_for_branch(cfg, "main")
    jf_feat = generate_jenkinsfile_for_branch(cfg, "feature/py313")

    assert "label 'python-agent-3-10-5'" in jf_main
    assert "POETRY_VERSION = '1.8.5'" in jf_main
    assert "label 'python-agent-3-13'" in jf_feat
    assert "pip install -r requirements.txt" in jf_feat
    assert "POETRY_VERSION" not in jf_feat
    assert get_python_agent_label("3.10.5") == "python-agent-3-10-5"


def test_dynamic_kubernetes_agent_provisioning_and_recalculation():
    cfg = {
        "name": "Dynamic App",
        "identifier": "dynamic_app",
        "pipelineType": "SingleBranch",
        "singleBranch": "main",
        "stages": [
            {
                "id": "st_build",
                "name": "Build & Scan",
                "steps": [
                    {
                        "id": "s_py_deps",
                        "type": "PythonDependencyInstall",
                        "name": "Install Deps",
                        "enabled": True,
                        "config": {"pythonVersion": "3.11", "dependencyManager": "pip"},
                    },
                    {
                        "id": "s_py_test",
                        "type": "PythonUnitTests",
                        "name": "Run Pytest",
                        "enabled": True,
                        "config": {"dependencyManager": "pip"},
                    },
                    {
                        "id": "s_trivy",
                        "type": "TrivyFSScan",
                        "name": "Trivy Scan",
                        "enabled": True,
                        "config": {"target": "."},
                    },
                    {
                        "id": "s_custom_cmd",
                        "type": "ExecuteCommand",
                        "name": "Run Trivy Summary",
                        "enabled": True,
                        "config": {
                            "command": "trivy --version",
                            "containerMode": "existing",
                            "existingContainerName": "trivy",
                        },
                    },
                ],
            }
        ],
    }

    jf_initial = generate_jenkinsfile_for_branch(cfg, "main")
    assert "defaultContainer 'jnlp'" in jf_initial
    assert "- name: jnlp" in jf_initial
    assert "- name: python" in jf_initial
    assert "image: python:3.11-slim" in jf_initial
    assert "- name: trivy" in jf_initial
    assert "workingDir: /home/jenkins/agent" in jf_initial
    assert jf_initial.count("- name: python") == 1
    assert "- name: maven" not in jf_initial
    assert "- name: node" not in jf_initial
    assert "container('python')" in jf_initial
    assert "container('trivy')" in jf_initial

    # Remove TrivyFSScan: trivy must still be kept because s_custom_cmd references it!
    cfg_kept_dep = {
        **cfg,
        "stages": [
            {
                **cfg["stages"][0],
                "steps": [s for s in cfg["stages"][0]["steps"] if s["id"] != "s_trivy"],
            }
        ],
    }
    jf_kept_dep = generate_jenkinsfile_for_branch(cfg_kept_dep, "main")
    assert "- name: trivy" in jf_kept_dep

    # Remove s_custom_cmd as well: now trivy has no dependents and must be removed, keeping jnlp + python!
    cfg_no_trivy = {
        **cfg,
        "stages": [
            {
                **cfg["stages"][0],
                "steps": [s for s in cfg_kept_dep["stages"][0]["steps"] if s["id"] != "s_custom_cmd"],
            }
        ],
    }
    jf_no_trivy = generate_jenkinsfile_for_branch(cfg_no_trivy, "main")
    assert "- name: trivy" not in jf_no_trivy
    assert "- name: python" in jf_no_trivy
    assert "- name: jnlp" in jf_no_trivy


def test_dynamic_multibranch_branch_specific_pods():
    cfg = {
        "name": "Polyglot Monorepo",
        "identifier": "polyglot_mono",
        "pipelineType": "Multibranch",
        "multibranchConfig": {
            "selectedBranches": ["main", "frontend"],
            "branchConfigs": {
                "main": {
                    "branch": "main",
                    "language": "Java",
                    "buildTool": "Maven",
                    "stages": [
                        {
                            "id": "st_j",
                            "name": "Java Build",
                            "steps": [
                                {
                                    "id": "mvn",
                                    "type": "MavenBuild",
                                    "name": "Maven Build",
                                    "enabled": True,
                                    "config": {"jdkVersion": "17"},
                                }
                            ],
                        }
                    ],
                },
                "frontend": {
                    "branch": "frontend",
                    "language": "Node.js",
                    "buildTool": "npm",
                    "stages": [
                        {
                            "id": "st_n",
                            "name": "Node Build",
                            "steps": [
                                {
                                    "id": "npm",
                                    "type": "NpmInstall",
                                    "name": "NPM Install",
                                    "enabled": True,
                                    "config": {"nodeVersion": "20"},
                                }
                            ],
                        }
                    ],
                },
            },
        },
    }

    jf_main = generate_jenkinsfile_for_branch(cfg, "main")
    jf_fe = generate_jenkinsfile_for_branch(cfg, "frontend")

    assert "- name: maven" in jf_main
    assert "maven:3.9-eclipse-temurin-17" in jf_main
    assert "container('maven')" in jf_main
    assert "- name: node" not in jf_main

    assert "- name: node" in jf_fe
    assert "node:20-bookworm-slim" in jf_fe
    assert "container('node')" in jf_fe
    assert "- name: maven" not in jf_fe


def test_dynamic_container_validation_errors():
    cfg_conflict = {
        "name": "Invalid Conflict",
        "identifier": "invalid_conflict",
        "pipelineType": "SingleBranch",
        "singleBranch": "main",
        "stages": [
            {
                "id": "st_1",
                "name": "Custom",
                "steps": [
                    {
                        "id": "c1",
                        "type": "ExecuteCommand",
                        "name": "One",
                        "enabled": True,
                        "config": {
                            "containerMode": "custom",
                            "customContainer": {"name": "toolbox", "image": "alpine:3.19"},
                        },
                    },
                    {
                        "id": "c2",
                        "type": "ExecuteCommand",
                        "name": "Two",
                        "enabled": True,
                        "config": {
                            "containerMode": "custom",
                            "customContainer": {"name": "toolbox", "image": "ubuntu:22.04"},
                        },
                    },
                ],
            }
        ],
    }

    with pytest.raises(ValueError) as exc:
        generate_jenkinsfile_for_branch(cfg_conflict, "main")
    assert "Conflicting images" in str(exc.value)

