import hashlib
import re
from typing import Any, Dict, List, Optional

import yaml
from fastapi import HTTPException, status

_DNS_LABEL_RE = re.compile(r"^[a-z0-9]([-a-z0-9]*[a-z0-9])?$")
_SECRET_ENV_KEY_RE = re.compile(
    r"(password|passwd|secret|token|private_key|api_key|apikey|access_key|auth_key)",
    re.IGNORECASE,
)


def is_valid_dns_label(value: str, max_len: int = 63) -> bool:
    v = (value or "").strip()
    return 1 <= len(v) <= max_len and bool(_DNS_LABEL_RE.match(v))


def _sanitize_container_ports(ports: Any) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    if not isinstance(ports, list):
        return out
    for idx, p in enumerate(ports):
        if isinstance(p, int):
            out.append({"name": f"http-{idx}" if idx else "http", "containerPort": p, "protocol": "TCP"})
        elif isinstance(p, dict):
            cport = int(p.get("containerPort") or p.get("port") or 8080)
            out.append(
                {
                    "name": str(p.get("name") or (f"port-{idx}" if idx else "http"))[:15],
                    "containerPort": cport,
                    "protocol": str(p.get("protocol") or "TCP").upper(),
                }
            )
    return out


def _build_probes(probe_cfg: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    if not isinstance(probe_cfg, dict):
        return {}
    result: Dict[str, Any] = {}
    for key in ("livenessProbe", "readinessProbe", "startupProbe"):
        p = probe_cfg.get(key)
        if not isinstance(p, dict) or not p.get("enabled", True):
            continue
        p_type = p.get("type") or "httpGet"
        entry: Dict[str, Any] = {
            "initialDelaySeconds": int(p.get("initialDelaySeconds", 15)),
            "periodSeconds": int(p.get("periodSeconds", 10)),
            "timeoutSeconds": int(p.get("timeoutSeconds", 3)),
            "failureThreshold": int(p.get("failureThreshold", 3)),
        }
        if p_type == "httpGet":
            entry["httpGet"] = {
                "path": str(p.get("path") or "/healthz"),
                "port": int(p.get("port") or 8080),
            }
        elif p_type == "tcpSocket":
            entry["tcpSocket"] = {"port": int(p.get("port") or 8080)}
        elif p_type == "exec":
            cmd = p.get("command") or ["true"]
            entry["exec"] = {"command": cmd if isinstance(cmd, list) else [str(cmd)]}
        result[key] = entry
    return result


def _build_resources(res_cfg: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    cfg = res_cfg or {}
    requests: Dict[str, str] = {}
    limits: Dict[str, str] = {}
    if cfg.get("cpuRequest"):
        requests["cpu"] = str(cfg["cpuRequest"])
    if cfg.get("memoryRequest"):
        requests["memory"] = str(cfg["memoryRequest"])
    if cfg.get("cpuLimit"):
        limits["cpu"] = str(cfg["cpuLimit"])
    if cfg.get("memoryLimit"):
        limits["memory"] = str(cfg["memoryLimit"])
    gpu_count = cfg.get("gpuCount")
    if gpu_count and int(gpu_count) > 0:
        gpu_vendor = str(cfg.get("gpuResource") or "nvidia.com/gpu")
        requests[gpu_vendor] = str(int(gpu_count))
        limits[gpu_vendor] = str(int(gpu_count))
    out: Dict[str, Any] = {}
    if requests:
        out["requests"] = requests
    if limits:
        out["limits"] = limits
    return out


def _validate_no_inline_secrets(spec: Dict[str, Any]) -> None:
    env_vars = spec.get("envVars") or []
    for item in env_vars:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        value = str(item.get("value") or "")
        is_secret_ref = bool(item.get("secretName") or item.get("secretKey") or item.get("valueFrom"))
        if name and value and not is_secret_ref and _SECRET_ENV_KEY_RE.search(name):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"Inline plaintext secret detected for env var '{name}'. "
                    "GitOps repositories must reference Kubernetes Secrets via SecretKeyRef/ExternalSecrets, never plaintext values."
                ),
            )


def validate_manifest_spec(spec: Dict[str, Any]) -> List[str]:
    warnings: List[str] = []
    name = str(spec.get("name") or spec.get("appName") or "").strip()
    namespace = str(spec.get("namespace") or "default").strip()
    workload_kind = str(spec.get("workloadKind") or "Deployment").strip()

    if not is_valid_dns_label(name):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Workload metadata.name '{name}' must match RFC 1123 DNS label (lowercase alphanumeric and '-').",
        )
    if not is_valid_dns_label(namespace):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Target namespace '{namespace}' must match RFC 1123 DNS label.",
        )

    _validate_no_inline_secrets(spec)

    if not spec.get("image"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Container image repository is required.",
        )

    hpa = spec.get("hpa") or {}
    if isinstance(hpa, dict) and hpa.get("enabled") and workload_kind not in ("Deployment", "StatefulSet", "Rollout"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"HorizontalPodAutoscaler cannot target workload kind '{workload_kind}'. Use Deployment, StatefulSet, or Rollout.",
        )

    if workload_kind == "CronJob" and not str(spec.get("cronSchedule") or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="CronJob workload requires a valid cronSchedule expression.",
        )

    strat_cfg = spec.get("strategy")
    if isinstance(strat_cfg, dict) and strat_cfg.get("type"):
        strat_type = str(strat_cfg["type"]).strip()
        if strat_type not in ("RollingUpdate", "Recreate"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported Deployment strategy '{strat_type}'. Use RollingUpdate or Recreate.",
            )

    res = spec.get("resources") or {}
    if not res.get("memoryLimit") or not res.get("cpuLimit"):
        warnings.append("Missing CPU/memory limits; cluster LimitRange defaults will apply.")

    return warnings


def build_kubernetes_objects(spec: Dict[str, Any]) -> List[Dict[str, Any]]:
    validate_manifest_spec(spec)

    name = str(spec.get("name") or spec.get("appName")).strip()
    namespace = str(spec.get("namespace") or "default").strip()
    workload_kind = str(spec.get("workloadKind") or "Deployment").strip()
    image_repo = str(spec.get("image") or "").strip()
    image_tag = str(spec.get("imageTag") or "latest").strip()
    image_digest = str(spec.get("imageDigest") or "").strip()
    full_image = f"{image_repo}@{image_digest}" if image_digest else (image_repo if ":" in image_repo or "@" in image_repo else f"{image_repo}:{image_tag}")
    replicas = int(spec.get("replicas", 2))
    labels = {"app.kubernetes.io/name": name, "app.kubernetes.io/managed-by": "argocd"}
    if isinstance(spec.get("labels"), dict):
        labels.update({str(k): str(v) for k, v in spec["labels"].items() if k})

    annotations = {str(k): str(v) for k, v in (spec.get("annotations") or {}).items() if k}
    ports = _sanitize_container_ports(spec.get("ports") or [{"name": "http", "containerPort": int(spec.get("containerPort") or 8080)}])

    # Env vars & secret/configmap references
    env_entries: List[Dict[str, Any]] = []
    for item in spec.get("envVars") or []:
        if not isinstance(item, dict) or not item.get("name"):
            continue
        if item.get("secretName"):
            env_entries.append(
                {
                    "name": str(item["name"]),
                    "valueFrom": {
                        "secretKeyRef": {
                            "name": str(item["secretName"]),
                            "key": str(item.get("secretKey") or item["name"]),
                        }
                    },
                }
            )
        elif item.get("configMapName"):
            env_entries.append(
                {
                    "name": str(item["name"]),
                    "valueFrom": {
                        "configMapKeyRef": {
                            "name": str(item["configMapName"]),
                            "key": str(item.get("configMapKey") or item["name"]),
                        }
                    },
                }
            )
        else:
            env_entries.append({"name": str(item["name"]), "value": str(item.get("value") or "")})

    env_from: List[Dict[str, Any]] = []
    config_data = spec.get("configMapData") or {}
    if isinstance(config_data, dict) and config_data:
        env_from.append({"configMapRef": {"name": f"{name}-config"}})
    for sec_ref in spec.get("secretRefNames") or []:
        if str(sec_ref).strip():
            env_from.append({"secretRef": {"name": str(sec_ref).strip()}})

    sec_ctx_cfg = spec.get("securityContext") or {}
    container_sec_ctx = {
        "allowPrivilegeEscalation": bool(sec_ctx_cfg.get("allowPrivilegeEscalation", False)),
        "readOnlyRootFilesystem": bool(sec_ctx_cfg.get("readOnlyRootFilesystem", False)),
        "runAsNonRoot": bool(sec_ctx_cfg.get("runAsNonRoot", True)),
        "capabilities": {"drop": ["ALL"]},
    }
    pod_sec_ctx: Dict[str, Any] = {"runAsNonRoot": bool(sec_ctx_cfg.get("runAsNonRoot", True))}
    if sec_ctx_cfg.get("fsGroup"):
        pod_sec_ctx["fsGroup"] = int(sec_ctx_cfg["fsGroup"])
    if sec_ctx_cfg.get("runAsUser"):
        pod_sec_ctx["runAsUser"] = int(sec_ctx_cfg["runAsUser"])

    volume_mounts: List[Dict[str, Any]] = []
    volumes: List[Dict[str, Any]] = []
    pvc_cfg = spec.get("storage") or {}
    use_pvc = bool(pvc_cfg.get("enabled") and pvc_cfg.get("mountPath"))
    if use_pvc:
        vol_name = str(pvc_cfg.get("volumeName") or f"{name}-data")
        volume_mounts.append({"name": vol_name, "mountPath": str(pvc_cfg["mountPath"])})
        if workload_kind != "StatefulSet":
            volumes.append(
                {
                    "name": vol_name,
                    "persistentVolumeClaim": {"claimName": f"{name}-pvc"},
                }
            )

    primary_container: Dict[str, Any] = {
        "name": name,
        "image": full_image,
        "imagePullPolicy": str(spec.get("imagePullPolicy") or "IfNotPresent"),
        "securityContext": container_sec_ctx,
    }
    if ports:
        primary_container["ports"] = ports
    if spec.get("command"):
        primary_container["command"] = spec["command"] if isinstance(spec["command"], list) else [str(spec["command"])]
    if spec.get("args"):
        primary_container["args"] = spec["args"] if isinstance(spec["args"], list) else [str(spec["args"])]
    if env_entries:
        primary_container["env"] = env_entries
    if env_from:
        primary_container["envFrom"] = env_from
    res_block = _build_resources(spec.get("resources"))
    if res_block:
        primary_container["resources"] = res_block
    if volume_mounts:
        primary_container["volumeMounts"] = volume_mounts
    primary_container.update(_build_probes(spec.get("probes")))

    containers: List[Dict[str, Any]] = [primary_container]
    for extra in spec.get("sidecarContainers") or []:
        if isinstance(extra, dict) and extra.get("name") and extra.get("image"):
            containers.append(extra)

    pod_spec: Dict[str, Any] = {
        "securityContext": pod_sec_ctx,
        "containers": containers,
    }
    if spec.get("initContainers"):
        pod_spec["initContainers"] = spec["initContainers"]
    if spec.get("serviceAccountName"):
        pod_spec["serviceAccountName"] = str(spec["serviceAccountName"])
    if spec.get("imagePullSecretName"):
        pod_spec["imagePullSecrets"] = [{"name": str(spec["imagePullSecretName"])}]
    if volumes:
        pod_spec["volumes"] = volumes
    if spec.get("nodeSelector"):
        pod_spec["nodeSelector"] = spec["nodeSelector"]
    if spec.get("tolerations"):
        pod_spec["tolerations"] = spec["tolerations"]
    if spec.get("affinity"):
        pod_spec["affinity"] = spec["affinity"]

    objects: List[Dict[str, Any]] = []

    if isinstance(config_data, dict) and config_data:
        objects.append(
            {
                "apiVersion": "v1",
                "kind": "ConfigMap",
                "metadata": {"name": f"{name}-config", "namespace": namespace, "labels": labels},
                "data": {str(k): str(v) for k, v in config_data.items()},
            }
        )

    pod_template = {
        "metadata": {"labels": labels, **({"annotations": annotations} if annotations else {})},
        "spec": pod_spec,
    }

    if workload_kind == "Rollout":
        rollout_cfg = spec.get("rollout") or {}
        strategy_type = str(rollout_cfg.get("strategy") or "canary").lower()
        if strategy_type == "bluegreen":
            strategy_obj = {
                "blueGreen": {
                    "activeService": name,
                    "previewService": f"{name}-preview",
                    "autoPromotionEnabled": bool(rollout_cfg.get("autoPromotionEnabled", False)),
                }
            }
        else:
            steps = rollout_cfg.get("steps") or [{"setWeight": 20}, {"pause": {}}, {"setWeight": 50}, {"pause": {"duration": "2m"}}]
            strategy_obj = {"canary": {"steps": steps}}
        objects.append(
            {
                "apiVersion": "argoproj.io/v1alpha1",
                "kind": "Rollout",
                "metadata": {"name": name, "namespace": namespace, "labels": labels},
                "spec": {
                    "replicas": replicas,
                    "selector": {"matchLabels": {"app.kubernetes.io/name": name}},
                    "template": pod_template,
                    "strategy": strategy_obj,
                },
            }
        )
    elif workload_kind == "StatefulSet":
        ss_spec: Dict[str, Any] = {
            "serviceName": name,
            "replicas": replicas,
            "selector": {"matchLabels": {"app.kubernetes.io/name": name}},
            "template": pod_template,
        }
        if use_pvc:
            vct: Dict[str, Any] = {
                "metadata": {"name": str(pvc_cfg.get("volumeName") or f"{name}-data")},
                "spec": {
                    "accessModes": [str(pvc_cfg.get("accessMode") or "ReadWriteOnce")],
                    "resources": {"requests": {"storage": str(pvc_cfg.get("size") or "10Gi")}},
                },
            }
            if pvc_cfg.get("storageClassName"):
                vct["spec"]["storageClassName"] = str(pvc_cfg["storageClassName"])
            ss_spec["volumeClaimTemplates"] = [vct]
        objects.append(
            {
                "apiVersion": "apps/v1",
                "kind": "StatefulSet",
                "metadata": {"name": name, "namespace": namespace, "labels": labels},
                "spec": ss_spec,
            }
        )
    elif workload_kind == "DaemonSet":
        objects.append(
            {
                "apiVersion": "apps/v1",
                "kind": "DaemonSet",
                "metadata": {"name": name, "namespace": namespace, "labels": labels},
                "spec": {
                    "selector": {"matchLabels": {"app.kubernetes.io/name": name}},
                    "template": pod_template,
                },
            }
        )
    elif workload_kind == "Job":
        job_pod_spec = dict(pod_spec)
        job_pod_spec.setdefault("restartPolicy", "OnFailure")
        objects.append(
            {
                "apiVersion": "batch/v1",
                "kind": "Job",
                "metadata": {"name": name, "namespace": namespace, "labels": labels},
                "spec": {
                    "backoffLimit": int(spec.get("backoffLimit", 3)),
                    "template": {"metadata": {"labels": labels}, "spec": job_pod_spec},
                },
            }
        )
    elif workload_kind == "CronJob":
        job_pod_spec = dict(pod_spec)
        job_pod_spec.setdefault("restartPolicy", "OnFailure")
        objects.append(
            {
                "apiVersion": "batch/v1",
                "kind": "CronJob",
                "metadata": {"name": name, "namespace": namespace, "labels": labels},
                "spec": {
                    "schedule": str(spec.get("cronSchedule") or "0 * * * *"),
                    "concurrencyPolicy": str(spec.get("concurrencyPolicy") or "Forbid"),
                    "jobTemplate": {
                        "spec": {
                            "template": {"metadata": {"labels": labels}, "spec": job_pod_spec},
                        }
                    },
                },
            }
        )
    else:
        strat_cfg = spec.get("strategy") or {}
        strat_type = (
            str(strat_cfg.get("type") if isinstance(strat_cfg, dict) else strat_cfg or "RollingUpdate").strip()
            or "RollingUpdate"
        )
        if strat_type == "Recreate":
            deploy_strategy: Dict[str, Any] = {"type": "Recreate"}
        else:
            deploy_strategy = {"type": "RollingUpdate"}
            ru_cfg = strat_cfg.get("rollingUpdate") if isinstance(strat_cfg, dict) else None
            if isinstance(ru_cfg, dict):
                ru_obj: Dict[str, Any] = {}
                if ru_cfg.get("maxSurge") not in (None, ""):
                    ru_obj["maxSurge"] = ru_cfg["maxSurge"]
                if ru_cfg.get("maxUnavailable") not in (None, ""):
                    ru_obj["maxUnavailable"] = ru_cfg["maxUnavailable"]
                if ru_obj:
                    deploy_strategy["rollingUpdate"] = ru_obj

        objects.append(
            {
                "apiVersion": "apps/v1",
                "kind": "Deployment",
                "metadata": {"name": name, "namespace": namespace, "labels": labels},
                "spec": {
                    "replicas": replicas,
                    "selector": {"matchLabels": {"app.kubernetes.io/name": name}},
                    "strategy": deploy_strategy,
                    "template": pod_template,
                },
            }
        )

    if use_pvc and workload_kind != "StatefulSet":
        pvc_spec: Dict[str, Any] = {
            "accessModes": [str(pvc_cfg.get("accessMode") or "ReadWriteOnce")],
            "resources": {"requests": {"storage": str(pvc_cfg.get("size") or "10Gi")}},
        }
        if pvc_cfg.get("storageClassName"):
            pvc_spec["storageClassName"] = str(pvc_cfg["storageClassName"])
        objects.append(
            {
                "apiVersion": "v1",
                "kind": "PersistentVolumeClaim",
                "metadata": {"name": f"{name}-pvc", "namespace": namespace, "labels": labels},
                "spec": pvc_spec,
            }
        )

    svc_cfg = spec.get("service") or {}
    if svc_cfg.get("enabled", workload_kind in ("Deployment", "StatefulSet", "Rollout")):
        svc_ports = [
            {
                "name": p["name"],
                "port": int(svc_cfg.get("port") or p["containerPort"]),
                "targetPort": p["containerPort"],
                "protocol": p["protocol"],
            }
            for p in (ports or [{"name": "http", "containerPort": 8080, "protocol": "TCP"}])
        ]
        objects.append(
            {
                "apiVersion": "v1",
                "kind": "Service",
                "metadata": {"name": name, "namespace": namespace, "labels": labels},
                "spec": {
                    "type": str(svc_cfg.get("type") or "ClusterIP"),
                    "selector": {"app.kubernetes.io/name": name},
                    "ports": svc_ports,
                },
            }
        )

    ing_cfg = spec.get("ingress") or {}
    if isinstance(ing_cfg, dict) and ing_cfg.get("enabled") and ing_cfg.get("host"):
        svc_port = int(svc_cfg.get("port") or (ports[0]["containerPort"] if ports else 80))
        ing_obj: Dict[str, Any] = {
            "apiVersion": "networking.k8s.io/v1",
            "kind": "Ingress",
            "metadata": {"name": f"{name}-ingress", "namespace": namespace, "labels": labels},
            "spec": {
                "ingressClassName": str(ing_cfg.get("ingressClassName") or "nginx"),
                "rules": [
                    {
                        "host": str(ing_cfg["host"]),
                        "http": {
                            "paths": [
                                {
                                    "path": str(ing_cfg.get("path") or "/"),
                                    "pathType": "Prefix",
                                    "backend": {"service": {"name": name, "port": {"number": svc_port}}},
                                }
                            ]
                        },
                    }
                ],
            },
        }
        if ing_cfg.get("tlsEnabled", True) and ing_cfg.get("tlsSecretName"):
            ing_obj["spec"]["tls"] = [
                {"hosts": [str(ing_cfg["host"])], "secretName": str(ing_cfg["tlsSecretName"])}
            ]
        objects.append(ing_obj)

    hpa_cfg = spec.get("hpa") or {}
    if isinstance(hpa_cfg, dict) and hpa_cfg.get("enabled"):
        api_ver = "argoproj.io/v1alpha1" if workload_kind == "Rollout" else "apps/v1"
        objects.append(
            {
                "apiVersion": "autoscaling/v2",
                "kind": "HorizontalPodAutoscaler",
                "metadata": {"name": f"{name}-hpa", "namespace": namespace, "labels": labels},
                "spec": {
                    "scaleTargetRef": {"apiVersion": api_ver, "kind": workload_kind, "name": name},
                    "minReplicas": int(hpa_cfg.get("minReplicas", 2)),
                    "maxReplicas": int(hpa_cfg.get("maxReplicas", 10)),
                    "metrics": [
                        {
                            "type": "Resource",
                            "resource": {
                                "name": "cpu",
                                "target": {
                                    "type": "Utilization",
                                    "averageUtilization": int(hpa_cfg.get("targetCpuUtilization", 75)),
                                },
                            },
                        }
                    ],
                },
            }
        )

    pdb_cfg = spec.get("pdb") or {}
    if isinstance(pdb_cfg, dict) and pdb_cfg.get("enabled"):
        pdb_spec: Dict[str, Any] = {"selector": {"matchLabels": {"app.kubernetes.io/name": name}}}
        if pdb_cfg.get("minAvailable") is not None:
            pdb_spec["minAvailable"] = pdb_cfg["minAvailable"]
        else:
            pdb_spec["maxUnavailable"] = pdb_cfg.get("maxUnavailable", 1)
        objects.append(
            {
                "apiVersion": "policy/v1",
                "kind": "PodDisruptionBudget",
                "metadata": {"name": f"{name}-pdb", "namespace": namespace, "labels": labels},
                "spec": pdb_spec,
            }
        )

    return objects


def generate_manifest_bundle(
    spec: Dict[str, Any],
    output_format: str = "k8s",  # k8s | helm | kustomize
    base_path: str = "",
) -> Dict[str, Any]:
    warnings = validate_manifest_spec(spec)
    objects = build_kubernetes_objects(spec)
    name = str(spec.get("name") or spec.get("appName")).strip()
    env_name = str(spec.get("environment") or "dev").strip().lower()
    prefix = base_path.strip("/") or f"apps/{name}"

    files: List[Dict[str, str]] = []
    fmt = output_format.lower()

    if fmt == "helm":
        values = {
            "replicaCount": int(spec.get("replicas", 2)),
            "image": {
                "repository": str(spec.get("image") or ""),
                "tag": str(spec.get("imageTag") or "latest"),
                "digest": str(spec.get("imageDigest") or ""),
                "pullPolicy": str(spec.get("imagePullPolicy") or "IfNotPresent"),
            },
            "service": {
                "type": str((spec.get("service") or {}).get("type") or "ClusterIP"),
                "port": int((spec.get("service") or {}).get("port") or spec.get("containerPort") or 8080),
            },
            "resources": _build_resources(spec.get("resources")),
            **(
                {"strategy": spec.get("strategy")}
                if isinstance(spec.get("strategy"), dict) and spec.get("strategy")
                else {}
            ),
        }
        chart_yaml = yaml.safe_dump(
            {
                "apiVersion": "v2",
                "name": name,
                "description": str(spec.get("description") or f"GitOps Helm chart for {name}"),
                "type": "application",
                "version": "0.1.0",
                "appVersion": str(spec.get("imageTag") or "1.0.0"),
            },
            sort_keys=False,
        )
        files.append({"path": f"{prefix}/Chart.yaml", "content": chart_yaml})
        files.append({"path": f"{prefix}/values.yaml", "content": yaml.safe_dump(values, sort_keys=False)})
        for obj in objects:
            kind_slug = str(obj["kind"]).lower()
            files.append(
                {
                    "path": f"{prefix}/templates/{kind_slug}.yaml",
                    "content": yaml.safe_dump(obj, sort_keys=False),
                }
            )
    elif fmt == "kustomize":
        base_resources: List[str] = []
        for obj in objects:
            fname = f"{str(obj['kind']).lower()}.yaml"
            base_resources.append(fname)
            files.append(
                {
                    "path": f"{prefix}/base/{fname}",
                    "content": yaml.safe_dump(obj, sort_keys=False),
                }
            )
        files.append(
            {
                "path": f"{prefix}/base/kustomization.yaml",
                "content": yaml.safe_dump(
                    {"apiVersion": "kustomize.config.k8s.io/v1beta1", "kind": "Kustomization", "resources": base_resources},
                    sort_keys=False,
                ),
            }
        )
        files.append(
            {
                "path": f"{prefix}/overlays/{env_name}/kustomization.yaml",
                "content": yaml.safe_dump(
                    {
                        "apiVersion": "kustomize.config.k8s.io/v1beta1",
                        "kind": "Kustomization",
                        "resources": ["../../base"],
                        "commonLabels": {"environment": env_name},
                    },
                    sort_keys=False,
                ),
            }
        )
    else:
        for obj in objects:
            kind_slug = str(obj["kind"]).lower()
            files.append(
                {
                    "path": f"{prefix}/{kind_slug}.yaml",
                    "content": yaml.safe_dump(obj, sort_keys=False),
                }
            )

    combined = yaml.safe_dump_all(objects, sort_keys=False)
    manifest_hash = hashlib.sha256(combined.encode("utf-8")).hexdigest()[:16]
    return {
        "format": fmt,
        "manifest_hash": manifest_hash,
        "warnings": warnings,
        "files": files,
        "combined_yaml": combined,
        "resource_count": len(objects),
    }


def detect_multisource_conflicts(sources: List[Dict[str, Any]]) -> List[str]:
    errors: List[str] = []
    if len(sources) <= 1:
        return errors

    refs_defined = {str(s.get("ref") or "").strip() for s in sources if s.get("ref")}
    seen_targets: Dict[str, int] = {}

    for idx, src in enumerate(sources):
        path = str(src.get("path") or src.get("chart") or "").strip()
        repo = str(src.get("repoUrl") or "").strip()
        if not repo:
            errors.append(f"Source #{idx + 1} is missing repoUrl.")
        value_files = src.get("valueFiles") or []
        if isinstance(value_files, list):
            for vf in value_files:
                vf_str = str(vf)
                if vf_str.startswith("$"):
                    ref_name = vf_str.lstrip("$").split("/", 1)[0]
                    if ref_name not in refs_defined:
                        errors.append(
                            f"Helm valueFile '{vf_str}' references '$ref={ref_name}', which is not declared by any source ref."
                        )
        target_key = f"{repo}::{path}::{src.get('targetRevision') or 'HEAD'}"
        if target_key in seen_targets and not src.get("ref"):
            errors.append(f"Duplicate multi-source entry at index #{idx + 1} ({target_key}).")
        seen_targets[target_key] = idx

    return errors


def normalize_argo_sync_policy(sync_policy: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Convert either UI GitOpsSyncPolicyConfig ({mode, autoPrune, selfHeal, allowEmpty, syncOptions: {...}, retry: {...}})
    or native Argo CD syncPolicy ({automated, syncOptions: [...], retry}) into an Argo CD Application spec.syncPolicy dict.
    """
    if not isinstance(sync_policy, dict) or not sync_policy:
        return {}

    # Already native Argo format
    if "automated" in sync_policy or isinstance(sync_policy.get("syncOptions"), list):
        return dict(sync_policy)

    argo_sp: Dict[str, Any] = {}
    mode = str(sync_policy.get("mode") or "Manual").strip()
    if mode == "Automatic":
        argo_sp["automated"] = {
            "prune": bool(sync_policy.get("autoPrune", False)),
            "selfHeal": bool(sync_policy.get("selfHeal", False)),
            "allowEmpty": bool(sync_policy.get("allowEmpty", False)),
        }

    opts_obj = sync_policy.get("syncOptions")
    if isinstance(opts_obj, dict):
        sync_opts: List[str] = []
        flag_map = (
            ("createNamespace", "CreateNamespace=true"),
            ("serverSideApply", "ServerSideApply=true"),
            ("applyOutOfSyncOnly", "ApplyOutOfSyncOnly=true"),
            ("pruneLast", "PruneLast=true"),
            ("respectIgnoreDifferences", "RespectIgnoreDifferences=true"),
            ("skipDryRunOnMissingResource", "SkipDryRunOnMissingResource=true"),
            ("force", "Force=true"),
            ("replace", "Replace=true"),
        )
        for key, label in flag_map:
            if opts_obj.get(key):
                sync_opts.append(label)
        prop_policy = str(opts_obj.get("prunePropagationPolicy") or "").strip()
        if prop_policy in ("foreground", "background", "orphan"):
            sync_opts.append(f"PrunePropagationPolicy={prop_policy}")
        if sync_opts:
            argo_sp["syncOptions"] = sync_opts

    retry_obj = sync_policy.get("retry")
    if isinstance(retry_obj, dict) and retry_obj.get("enabled"):
        argo_sp["retry"] = {
            "limit": int(retry_obj.get("limit", 5)),
            "backoff": {
                "duration": str(retry_obj.get("backoffDuration") or "5s"),
                "factor": int(retry_obj.get("backoffFactor") or 2),
                "maxDuration": str(retry_obj.get("maxDuration") or "3m"),
            },
        }

    return argo_sp


def normalize_argo_source(src: Dict[str, Any], fallback_revision: str = "HEAD") -> Dict[str, Any]:
    """
    Convert frontend GitOpsApplicationSourceItem or raw Argo CD source dict into an Argo CD spec.source item.
    """
    if not isinstance(src, dict):
        return {"repoURL": "", "targetRevision": fallback_revision, "path": "."}

    kind = str(src.get("sourceKind") or "")
    out: Dict[str, Any] = {
        "repoURL": src.get("repoUrl") or src.get("repoURL") or "",
        "targetRevision": src.get("targetRevision") or fallback_revision or "HEAD",
    }
    if src.get("ref"):
        out["ref"] = src["ref"]

    if src.get("chart") or kind in ("HelmRepo", "OciHelm"):
        if src.get("chart"):
            out["chart"] = src["chart"]
        elif src.get("path"):
            out["chart"] = src["path"]
    else:
        out["path"] = src.get("path") or "."

    if src.get("helm"):
        out["helm"] = src["helm"]
    elif kind in ("HelmGit", "HelmRepo", "OciHelm") or src.get("valueFiles") or src.get("helmValuesYaml") or src.get("releaseName"):
        helm_cfg: Dict[str, Any] = {}
        if src.get("releaseName"):
            helm_cfg["releaseName"] = src["releaseName"]
        if src.get("valueFiles"):
            helm_cfg["valueFiles"] = src["valueFiles"]
        if src.get("helmValuesYaml"):
            helm_cfg["values"] = src["helmValuesYaml"]
        if src.get("ignoreMissingValueFiles"):
            helm_cfg["ignoreMissingValueFiles"] = True
        if helm_cfg:
            out["helm"] = helm_cfg

    if src.get("kustomize"):
        out["kustomize"] = src["kustomize"]
    elif kind == "Kustomize" or src.get("kustomizeNamePrefix") or src.get("kustomizeNameSuffix") or src.get("kustomizeImages"):
        kust_cfg: Dict[str, Any] = {}
        if src.get("kustomizeNamePrefix"):
            kust_cfg["namePrefix"] = src["kustomizeNamePrefix"]
        if src.get("kustomizeNameSuffix"):
            kust_cfg["nameSuffix"] = src["kustomizeNameSuffix"]
        if src.get("kustomizeImages"):
            kust_cfg["images"] = src["kustomizeImages"]
        if kust_cfg:
            out["kustomize"] = kust_cfg

    if src.get("directory"):
        out["directory"] = src["directory"]
    elif src.get("directoryRecurse"):
        out["directory"] = {"recurse": True}

    return out

