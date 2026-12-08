from typing import Any, Dict, List, Optional
from sqlalchemy.orm import Session

from app.models.gitops import CDDeploymentTemplate
from app.services.cd_manifest_service import generate_manifest_bundle


BUILTIN_CD_TEMPLATES: List[Dict[str, Any]] = [
    {
        "slug": "spring-boot",
        "name": "Spring Boot Microservice",
        "category": "Backend",
        "workload_type": "Deployment",
        "description": "Production JVM Spring Boot deployment with Actuator liveness/readiness probes and ClusterIP service.",
        "spec_json": {
            "workloadKind": "Deployment",
            "replicas": 2,
            "image": "ghcr.io/example/spring-service",
            "imageTag": "1.0.0",
            "ports": [{"name": "http", "containerPort": 8080, "protocol": "TCP"}],
            "resources": {"cpuRequest": "250m", "memoryRequest": "512Mi", "cpuLimit": "1000m", "memoryLimit": "1Gi"},
            "probes": {
                "livenessProbe": {"enabled": True, "type": "httpGet", "path": "/actuator/health/liveness", "port": 8080, "initialDelaySeconds": 30},
                "readinessProbe": {"enabled": True, "type": "httpGet", "path": "/actuator/health/readiness", "port": 8080, "initialDelaySeconds": 20},
            },
            "service": {"enabled": True, "type": "ClusterIP", "port": 8080},
        },
        "variables_json": ["name", "namespace", "image", "imageTag", "replicas"],
    },
    {
        "slug": "flask",
        "name": "Python Flask API",
        "category": "Backend",
        "workload_type": "Deployment",
        "description": "Gunicorn + Flask HTTP service with health checks and non-root security context.",
        "spec_json": {
            "workloadKind": "Deployment",
            "replicas": 2,
            "image": "ghcr.io/example/flask-api",
            "imageTag": "1.0.0",
            "ports": [{"name": "http", "containerPort": 5000, "protocol": "TCP"}],
            "resources": {"cpuRequest": "100m", "memoryRequest": "256Mi", "cpuLimit": "500m", "memoryLimit": "512Mi"},
            "probes": {
                "livenessProbe": {"enabled": True, "type": "httpGet", "path": "/healthz", "port": 5000},
                "readinessProbe": {"enabled": True, "type": "httpGet", "path": "/readyz", "port": 5000},
            },
            "service": {"enabled": True, "type": "ClusterIP", "port": 5000},
        },
        "variables_json": ["name", "namespace", "image", "imageTag"],
    },
    {
        "slug": "fastapi",
        "name": "FastAPI Service",
        "category": "Backend",
        "workload_type": "Deployment",
        "description": "High-concurrency Uvicorn FastAPI service with HPA autoscaling and /health probe.",
        "spec_json": {
            "workloadKind": "Deployment",
            "replicas": 2,
            "image": "ghcr.io/example/fastapi-service",
            "imageTag": "1.0.0",
            "ports": [{"name": "http", "containerPort": 8000, "protocol": "TCP"}],
            "resources": {"cpuRequest": "150m", "memoryRequest": "256Mi", "cpuLimit": "1000m", "memoryLimit": "1Gi"},
            "hpa": {"enabled": True, "minReplicas": 2, "maxReplicas": 8, "targetCpuUtilization": 75},
            "probes": {
                "livenessProbe": {"enabled": True, "type": "httpGet", "path": "/health", "port": 8000},
                "readinessProbe": {"enabled": True, "type": "httpGet", "path": "/health", "port": 8000},
            },
            "service": {"enabled": True, "type": "ClusterIP", "port": 8000},
        },
        "variables_json": ["name", "namespace", "image", "imageTag"],
    },
    {
        "slug": "nodejs",
        "name": "Node.js Express/Nest API",
        "category": "Backend",
        "workload_type": "Deployment",
        "description": "Node.js runtime microservice with graceful shutdown and HTTP health checks.",
        "spec_json": {
            "workloadKind": "Deployment",
            "replicas": 2,
            "image": "ghcr.io/example/node-api",
            "imageTag": "1.0.0",
            "ports": [{"name": "http", "containerPort": 3000, "protocol": "TCP"}],
            "resources": {"cpuRequest": "100m", "memoryRequest": "256Mi", "cpuLimit": "500m", "memoryLimit": "512Mi"},
            "probes": {
                "livenessProbe": {"enabled": True, "type": "httpGet", "path": "/healthz", "port": 3000},
                "readinessProbe": {"enabled": True, "type": "httpGet", "path": "/healthz", "port": 3000},
            },
            "service": {"enabled": True, "type": "ClusterIP", "port": 3000},
        },
        "variables_json": ["name", "namespace", "image", "imageTag"],
    },
    {
        "slug": "react",
        "name": "React SPA Frontend",
        "category": "Frontend",
        "workload_type": "Deployment",
        "description": "Static React SPA served by non-root Nginx with Ingress routing.",
        "spec_json": {
            "workloadKind": "Deployment",
            "replicas": 2,
            "image": "ghcr.io/example/react-app",
            "imageTag": "1.0.0",
            "ports": [{"name": "http", "containerPort": 8080, "protocol": "TCP"}],
            "resources": {"cpuRequest": "50m", "memoryRequest": "64Mi", "cpuLimit": "250m", "memoryLimit": "256Mi"},
            "probes": {"readinessProbe": {"enabled": True, "type": "httpGet", "path": "/", "port": 8080}},
            "service": {"enabled": True, "type": "ClusterIP", "port": 80},
            "ingress": {"enabled": True, "host": "app.example.com", "path": "/"},
        },
        "variables_json": ["name", "namespace", "image", "imageTag", "ingress.host"],
    },
    {
        "slug": "angular",
        "name": "Angular Enterprise SPA",
        "category": "Frontend",
        "workload_type": "Deployment",
        "description": "Angular production bundle served via Nginx on unprivileged port 8080.",
        "spec_json": {
            "workloadKind": "Deployment",
            "replicas": 2,
            "image": "ghcr.io/example/angular-portal",
            "imageTag": "1.0.0",
            "ports": [{"name": "http", "containerPort": 8080, "protocol": "TCP"}],
            "resources": {"cpuRequest": "50m", "memoryRequest": "64Mi", "cpuLimit": "250m", "memoryLimit": "256Mi"},
            "service": {"enabled": True, "type": "ClusterIP", "port": 80},
        },
        "variables_json": ["name", "namespace", "image", "imageTag"],
    },
    {
        "slug": "nginx-static",
        "name": "Nginx Static / Reverse Proxy",
        "category": "Frontend",
        "workload_type": "Deployment",
        "description": "Hardened read-only rootfs Nginx static asset server with ConfigMap mount support.",
        "spec_json": {
            "workloadKind": "Deployment",
            "replicas": 2,
            "image": "nginxinc/nginx-unprivileged",
            "imageTag": "1.27-alpine",
            "ports": [{"name": "http", "containerPort": 8080, "protocol": "TCP"}],
            "resources": {"cpuRequest": "50m", "memoryRequest": "64Mi", "cpuLimit": "200m", "memoryLimit": "128Mi"},
            "service": {"enabled": True, "type": "ClusterIP", "port": 80},
        },
        "variables_json": ["name", "namespace", "image", "imageTag"],
    },
    {
        "slug": "generic-container",
        "name": "Generic Container Workload",
        "category": "Core",
        "workload_type": "Deployment",
        "description": "Flexible containerized workload with PDB, HPA, probes, and configurable service.",
        "spec_json": {
            "workloadKind": "Deployment",
            "replicas": 2,
            "image": "ghcr.io/example/service",
            "imageTag": "latest",
            "ports": [{"name": "http", "containerPort": 8080, "protocol": "TCP"}],
            "resources": {"cpuRequest": "100m", "memoryRequest": "128Mi", "cpuLimit": "500m", "memoryLimit": "512Mi"},
            "service": {"enabled": True, "type": "ClusterIP", "port": 8080},
            "pdb": {"enabled": True, "minAvailable": 1},
        },
        "variables_json": ["name", "namespace", "image", "imageTag"],
    },
    {
        "slug": "stateful-app",
        "name": "Stateful Service + Persistent Storage",
        "category": "Data",
        "workload_type": "StatefulSet",
        "description": "StatefulSet workload with VolumeClaimTemplate, headless Service, and PDB.",
        "spec_json": {
            "workloadKind": "StatefulSet",
            "replicas": 3,
            "image": "ghcr.io/example/stateful-node",
            "imageTag": "1.0.0",
            "ports": [{"name": "tcp", "containerPort": 5432, "protocol": "TCP"}],
            "resources": {"cpuRequest": "250m", "memoryRequest": "512Mi", "cpuLimit": "1000m", "memoryLimit": "2Gi"},
            "storage": {"enabled": True, "mountPath": "/var/lib/data", "size": "20Gi", "accessMode": "ReadWriteOnce"},
            "service": {"enabled": True, "type": "ClusterIP", "port": 5432},
            "pdb": {"enabled": True, "minAvailable": 2},
        },
        "variables_json": ["name", "namespace", "image", "imageTag", "storage.size"],
    },
    {
        "slug": "background-worker",
        "name": "Queue / Celery Background Worker",
        "category": "Async",
        "workload_type": "Deployment",
        "description": "Headless consumer worker with ConfigMap/Secret references and no public Service.",
        "spec_json": {
            "workloadKind": "Deployment",
            "replicas": 2,
            "image": "ghcr.io/example/worker",
            "imageTag": "1.0.0",
            "ports": [],
            "resources": {"cpuRequest": "200m", "memoryRequest": "256Mi", "cpuLimit": "1000m", "memoryLimit": "1Gi"},
            "service": {"enabled": False},
        },
        "variables_json": ["name", "namespace", "image", "imageTag", "replicas"],
    },
    {
        "slug": "k8s-job",
        "name": "Kubernetes One-Off Job / Migration",
        "category": "Batch",
        "workload_type": "Job",
        "description": "Batch Job template suited for schema migrations or pre-sync verification hooks.",
        "spec_json": {
            "workloadKind": "Job",
            "replicas": 1,
            "image": "ghcr.io/example/db-migrate",
            "imageTag": "1.0.0",
            "backoffLimit": 2,
            "resources": {"cpuRequest": "100m", "memoryRequest": "128Mi", "cpuLimit": "500m", "memoryLimit": "512Mi"},
            "service": {"enabled": False},
        },
        "variables_json": ["name", "namespace", "image", "imageTag"],
    },
    {
        "slug": "k8s-cronjob",
        "name": "Kubernetes Scheduled CronJob",
        "category": "Batch",
        "workload_type": "CronJob",
        "description": "Scheduled recurring batch job with Forbid concurrency policy.",
        "spec_json": {
            "workloadKind": "CronJob",
            "replicas": 1,
            "cronSchedule": "0 2 * * *",
            "concurrencyPolicy": "Forbid",
            "image": "ghcr.io/example/nightly-sync",
            "imageTag": "1.0.0",
            "resources": {"cpuRequest": "100m", "memoryRequest": "128Mi", "cpuLimit": "500m", "memoryLimit": "512Mi"},
            "service": {"enabled": False},
        },
        "variables_json": ["name", "namespace", "image", "imageTag", "cronSchedule"],
    },
    {
        "slug": "gpu-workload",
        "name": "GPU Compute Workload",
        "category": "AI / GPU",
        "workload_type": "Deployment",
        "description": "GPU-accelerated Deployment requesting nvidia.com/gpu with GPU tolerations.",
        "spec_json": {
            "workloadKind": "Deployment",
            "replicas": 1,
            "image": "nvcr.io/nvidia/pytorch:24.07-py3",
            "imageTag": "24.07-py3",
            "ports": [{"name": "http", "containerPort": 8080, "protocol": "TCP"}],
            "resources": {"cpuRequest": "1000m", "memoryRequest": "4Gi", "cpuLimit": "4000m", "memoryLimit": "16Gi", "gpuCount": 1, "gpuResource": "nvidia.com/gpu"},
            "tolerations": [{"key": "nvidia.com/gpu", "operator": "Exists", "effect": "NoSchedule"}],
            "service": {"enabled": True, "type": "ClusterIP", "port": 8080},
        },
        "variables_json": ["name", "namespace", "image", "resources.gpuCount"],
    },
    {
        "slug": "ai-inference-service",
        "name": "AI Model / vLLM Inference Service",
        "category": "AI / GPU",
        "workload_type": "Deployment",
        "description": "Dedicated LLM/ML model serving Deployment with GPU allocation, PVC model cache, and extended startup probe.",
        "spec_json": {
            "workloadKind": "Deployment",
            "replicas": 1,
            "image": "vllm/vllm-openai",
            "imageTag": "latest",
            "ports": [{"name": "http", "containerPort": 8000, "protocol": "TCP"}],
            "resources": {"cpuRequest": "2000m", "memoryRequest": "8Gi", "cpuLimit": "8000m", "memoryLimit": "32Gi", "gpuCount": 1, "gpuResource": "nvidia.com/gpu"},
            "storage": {"enabled": True, "mountPath": "/models", "size": "100Gi", "accessMode": "ReadWriteOnce"},
            "probes": {
                "startupProbe": {"enabled": True, "type": "httpGet", "path": "/health", "port": 8000, "initialDelaySeconds": 30, "failureThreshold": 30},
                "readinessProbe": {"enabled": True, "type": "httpGet", "path": "/health", "port": 8000, "initialDelaySeconds": 10},
            },
            "tolerations": [{"key": "nvidia.com/gpu", "operator": "Exists", "effect": "NoSchedule"}],
            "service": {"enabled": True, "type": "ClusterIP", "port": 8000},
        },
        "variables_json": ["name", "namespace", "image", "imageTag", "storage.size"],
    },
]


def ensure_builtin_templates_seeded(db: Session, subscription_id: str) -> List[CDDeploymentTemplate]:
    existing = (
        db.query(CDDeploymentTemplate)
        .filter(CDDeploymentTemplate.subscription_id == subscription_id)
        .all()
    )
    by_slug = {t.slug for t in existing}
    created_any = False
    for tpl in BUILTIN_CD_TEMPLATES:
        if tpl["slug"] in by_slug:
            continue
        db.add(
            CDDeploymentTemplate(
                subscription_id=subscription_id,
                slug=tpl["slug"],
                name=tpl["name"],
                category=tpl["category"],
                workload_type=tpl["workload_type"],
                description=tpl["description"],
                version="1.0.0",
                is_builtin=True,
                is_shared=True,
                allowed_project_ids_json=[],
                spec_json=tpl["spec_json"],
                variables_json=tpl["variables_json"],
                created_by="platform",
            )
        )
        created_any = True
    if created_any:
        db.commit()
    return (
        db.query(CDDeploymentTemplate)
        .filter(CDDeploymentTemplate.subscription_id == subscription_id)
        .order_by(CDDeploymentTemplate.is_builtin.desc(), CDDeploymentTemplate.name.asc())
        .all()
    )


def render_template_preview(
    template: CDDeploymentTemplate,
    *,
    app_name: str,
    namespace: str = "default",
    overrides: Optional[Dict[str, Any]] = None,
    output_format: str = "k8s",
) -> Dict[str, Any]:
    merged = dict(template.spec_json or {})
    if overrides:
        for k, v in overrides.items():
            if isinstance(v, dict) and isinstance(merged.get(k), dict):
                merged[k] = {**merged[k], **v}
            else:
                merged[k] = v
    merged["name"] = app_name
    merged["namespace"] = namespace
    return generate_manifest_bundle(merged, output_format=output_format)
