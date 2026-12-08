import base64
import hashlib
import ssl
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

import httpx
import yaml
from fastapi import HTTPException, status

from app.config import get_settings
from app.security import validate_external_url

settings = get_settings()


def _decode_b64_pem(b64_val: Optional[str]) -> Optional[str]:
    if not b64_val or not b64_val.strip():
        return None
    try:
        return base64.b64decode(b64_val.strip()).decode("utf-8")
    except Exception:
        return None


def parse_kubeconfig_yaml(
    kubeconfig_yaml: str, selected_context: Optional[str] = None
) -> Dict[str, Any]:
    """
    Safely parse kubeconfig YAML with multi-context selection.
    Explicitly rejects unsafe `exec` / external command credential plugins.
    """
    try:
        doc = yaml.safe_load(kubeconfig_yaml) or {}
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid kubeconfig YAML syntax: {exc}",
        ) from exc

    if not isinstance(doc, dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Kubeconfig must be a YAML mapping.",
        )

    contexts = doc.get("contexts") or []
    clusters = doc.get("clusters") or []
    users = doc.get("users") or []
    if not isinstance(contexts, list) or not isinstance(clusters, list) or not isinstance(users, list):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Kubeconfig missing contexts, clusters, or users lists.",
        )

    ctx_names = [str(c.get("name")) for c in contexts if isinstance(c, dict) and c.get("name")]
    target_ctx_name = selected_context or doc.get("current-context") or (ctx_names[0] if ctx_names else None)
    if not target_ctx_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Kubeconfig contains no usable context.",
        )

    ctx_entry = next(
        (c for c in contexts if isinstance(c, dict) and c.get("name") == target_ctx_name),
        None,
    )
    if not ctx_entry:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Kubeconfig context '{target_ctx_name}' not found. Available: {', '.join(ctx_names)}",
        )

    ctx_obj = ctx_entry.get("context") or {}
    cluster_name = ctx_obj.get("cluster")
    user_name = ctx_obj.get("user")
    default_ns = ctx_obj.get("namespace")

    cluster_entry = next(
        (c for c in clusters if isinstance(c, dict) and c.get("name") == cluster_name),
        None,
    )
    user_entry = next(
        (u for u in users if isinstance(u, dict) and u.get("name") == user_name),
        None,
    )
    if not cluster_entry:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Kubeconfig cluster '{cluster_name}' referenced by context '{target_ctx_name}' was not found.",
        )

    cluster_cfg = cluster_entry.get("cluster") or {}
    server = str(cluster_cfg.get("server") or "").strip()
    if not server:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Kubeconfig cluster entry is missing 'server' endpoint.",
        )
    validate_external_url(server, allow_http=False, allow_private=False)

    tls_skip = bool(cluster_cfg.get("insecure-skip-tls-verify", False))
    ca_data_b64 = cluster_cfg.get("certificate-authority-data")
    ca_pem = _decode_b64_pem(ca_data_b64)

    user_cfg = (user_entry or {}).get("user") or {}
    if user_cfg.get("exec"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Kubeconfig 'exec' credential plugins (e.g. aws/gcloud/az CLI helpers) are blocked "
                "for server-side security. Export or bind a scoped Service Account bearer token or static client certificate instead."
            ),
        )
    if user_cfg.get("auth-provider"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Kubeconfig 'auth-provider' helpers are not permitted. Provide a scoped Service Account bearer token or client certificate."
            ),
        )

    token = str(user_cfg.get("token") or "").strip()
    client_cert_b64 = user_cfg.get("client-certificate-data")
    client_key_b64 = user_cfg.get("client-key-data")

    if not token and not (client_cert_b64 and client_key_b64):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Kubeconfig user must provide a bearer token or client certificate/key data.",
        )

    ca_fp = (
        f"sha256:{hashlib.sha256(ca_pem.encode('utf-8')).hexdigest()[:16]}"
        if ca_pem
        else None
    )

    return {
        "contexts": ctx_names,
        "selected_context": target_ctx_name,
        "server": server,
        "default_namespace": default_ns,
        "tls_verify": not tls_skip,
        "ca_pem": ca_pem,
        "ca_data_b64": ca_data_b64 or "",
        "ca_fingerprint": ca_fp,
        "bearer_token": token,
        "client_cert_b64": client_cert_b64 or "",
        "client_key_b64": client_key_b64 or "",
        "auth_mode": "ServiceAccountToken" if token else "ClientCertificate",
    }


def _build_ssl_verify(tls_verify: bool = True, ca_pem: Optional[str] = None) -> Any:
    if not tls_verify:
        return False
    if ca_pem and ca_pem.strip():
        return ssl.create_default_context(cadata=ca_pem)
    return True


def _k8s_headers(bearer_token: Optional[str]) -> Dict[str, str]:
    headers = {"Accept": "application/json", "Content-Type": "application/json"}
    if bearer_token:
        headers["Authorization"] = f"Bearer {bearer_token}"
    return headers


def validate_kubernetes_cluster(
    *,
    api_endpoint: str,
    bearer_token: Optional[str] = None,
    ca_pem: Optional[str] = None,
    tls_verify: bool = True,
    allowed_namespaces: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """
    Validate live Kubernetes API reachability, TLS, authentication, K8s version,
    SelfSubjectAccessReview namespace permissions, resource discovery, and Argo Rollouts CRD.
    """
    validate_external_url(api_endpoint, allow_http=False, allow_private=False)
    base = api_endpoint.rstrip("/")
    verify = _build_ssl_verify(tls_verify=tls_verify, ca_pem=ca_pem)
    headers = _k8s_headers(bearer_token)
    checked_at = datetime.now(timezone.utc).isoformat()

    checks: Dict[str, Any] = {
        "connectivity": "Pending",
        "authentication": "Pending",
        "tls": "Verified" if tls_verify else "SkipVerify",
        "permissions": "Pending",
        "checkedAt": checked_at,
        "message": "",
    }
    capabilities: Dict[str, Any] = {
        "argo_rollouts_installed": False,
        "storage_classes": [],
        "gpu_nodes": 0,
        "prometheus_configured": False,
    }
    k8s_version = "Unknown"
    status_label = "Unreachable"

    try:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS, verify=verify) as client:
            ver_resp = client.get(f"{base}/version", headers=headers)
            if ver_resp.status_code in (401, 403):
                # Some clusters allow unauthenticated /version or deny it; probe /api to confirm auth
                checks["connectivity"] = "Passed"
                checks["authentication"] = "Failed"
                checks["message"] = f"Kubernetes API authentication rejected (HTTP {ver_resp.status_code})."
                return {
                    "connection_status": "AuthFailed",
                    "k8s_version": k8s_version,
                    "validation_checks": checks,
                    "capabilities": capabilities,
                }
            if ver_resp.status_code >= 400:
                checks["connectivity"] = "Failed"
                checks["message"] = f"Kubernetes API returned HTTP {ver_resp.status_code} on /version."
                return {
                    "connection_status": "Unreachable",
                    "k8s_version": k8s_version,
                    "validation_checks": checks,
                    "capabilities": capabilities,
                }

            ver_data = ver_resp.json()
            k8s_version = str(ver_data.get("gitVersion") or f"{ver_data.get('major', '1')}.{ver_data.get('minor', '0')}")
            checks["connectivity"] = "Passed"

            # Verify auth identity using SelfSubjectReview / /api/v1
            probe_resp = client.get(f"{base}/api/v1", headers=headers)
            if probe_resp.status_code == 401:
                checks["authentication"] = "Failed"
                checks["message"] = "Bearer token / credentials rejected (HTTP 401 Unauthorized)."
                return {
                    "connection_status": "AuthFailed",
                    "k8s_version": k8s_version,
                    "validation_checks": checks,
                    "capabilities": capabilities,
                }
            checks["authentication"] = "Passed"

            # SelfSubjectAccessReview check across target namespaces
            target_ns_list = [n for n in (allowed_namespaces or ["default"]) if n and n != "*"] or ["default"]
            denied_ns: List[str] = []
            for ns in target_ns_list[:8]:
                ssar_body = {
                    "apiVersion": "authorization.k8s.io/v1",
                    "kind": "SelfSubjectAccessReview",
                    "spec": {
                        "resourceAttributes": {
                            "namespace": ns,
                            "verb": "create",
                            "group": "apps",
                            "resource": "deployments",
                        }
                    },
                }
                ssar_resp = client.post(
                    f"{base}/apis/authorization.k8s.io/v1/selfsubjectaccessreviews",
                    headers=headers,
                    json=ssar_body,
                )
                if ssar_resp.status_code < 400:
                    allowed = bool((ssar_resp.json().get("status") or {}).get("allowed", False))
                    if not allowed:
                        denied_ns.append(ns)
                elif ssar_resp.status_code == 403:
                    denied_ns.append(ns)

            if denied_ns:
                checks["permissions"] = "Failed"
                checks["message"] = (
                    f"Service account lacks deployment create permission in namespace(s): {', '.join(denied_ns)}"
                )
                status_label = "PermissionDenied"
            else:
                checks["permissions"] = "Passed"
                checks["message"] = f"Validated Kubernetes {k8s_version} connectivity, auth, and namespace RBAC."
                status_label = "Connected"

            # Optional CRD & StorageClass discovery
            try:
                sc_resp = client.get(f"{base}/apis/storage.k8s.io/v1/storageclasses", headers=headers)
                if sc_resp.status_code == 200:
                    capabilities["storage_classes"] = [
                        it.get("metadata", {}).get("name")
                        for it in (sc_resp.json().get("items") or [])
                        if it.get("metadata", {}).get("name")
                    ]
            except Exception:
                pass

            try:
                rollout_resp = client.get(
                    f"{base}/apis/apiextensions.k8s.io/v1/customresourcedefinitions/rollouts.argoproj.io",
                    headers=headers,
                )
                capabilities["argo_rollouts_installed"] = rollout_resp.status_code == 200
            except Exception:
                pass

            try:
                nodes_resp = client.get(f"{base}/api/v1/nodes", headers=headers)
                if nodes_resp.status_code == 200:
                    gpu_count = 0
                    for n in nodes_resp.json().get("items") or []:
                        alloc = (n.get("status") or {}).get("allocatable") or {}
                        if any(k.endswith("/gpu") and str(alloc[k]) not in ("0", "") for k in alloc):
                            gpu_count += 1
                    capabilities["gpu_nodes"] = gpu_count
            except Exception:
                pass

    except ssl.SSLError as exc:
        checks["connectivity"] = "Failed"
        checks["tls"] = "Failed"
        checks["message"] = f"TLS verification failed: {exc}"
        return {
            "connection_status": "Unreachable",
            "k8s_version": k8s_version,
            "validation_checks": checks,
            "capabilities": capabilities,
        }
    except Exception as exc:
        checks["connectivity"] = "Failed"
        checks["message"] = f"Kubernetes API unreachable: {exc}"
        return {
            "connection_status": "Unreachable",
            "k8s_version": k8s_version,
            "validation_checks": checks,
            "capabilities": capabilities,
        }

    return {
        "connection_status": status_label,
        "k8s_version": k8s_version,
        "validation_checks": checks,
        "capabilities": capabilities,
    }


def fetch_cluster_live_details(
    *,
    api_endpoint: str,
    bearer_token: Optional[str] = None,
    ca_pem: Optional[str] = None,
    tls_verify: bool = True,
    allowed_namespaces: Optional[List[str]] = None,
) -> Dict[str, Any]:
    validate_external_url(api_endpoint, allow_http=False, allow_private=False)
    base = api_endpoint.rstrip("/")
    verify = _build_ssl_verify(tls_verify=tls_verify, ca_pem=ca_pem)
    headers = _k8s_headers(bearer_token)

    namespaces: List[Dict[str, Any]] = []
    nodes: List[Dict[str, Any]] = []
    events: List[Dict[str, Any]] = []
    storage_classes: List[str] = []
    errors: List[str] = []

    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS, verify=verify) as client:
        # Namespaces
        try:
            ns_resp = client.get(f"{base}/api/v1/namespaces", headers=headers)
            if ns_resp.status_code == 200:
                for it in ns_resp.json().get("items") or []:
                    meta = it.get("metadata") or {}
                    st = it.get("status") or {}
                    namespaces.append(
                        {
                            "name": meta.get("name"),
                            "phase": st.get("phase") or "Active",
                            "labels": meta.get("labels") or {},
                            "createdAt": meta.get("creationTimestamp"),
                        }
                    )
            else:
                # Fallback: inspect allowed namespaces directly (least-privilege)
                for ns in allowed_namespaces or []:
                    if ns == "*":
                        continue
                    one = client.get(f"{base}/api/v1/namespaces/{quote(ns, safe='')}", headers=headers)
                    if one.status_code == 200:
                        it = one.json()
                        namespaces.append(
                            {
                                "name": (it.get("metadata") or {}).get("name") or ns,
                                "phase": (it.get("status") or {}).get("phase") or "Active",
                                "labels": (it.get("metadata") or {}).get("labels") or {},
                                "createdAt": (it.get("metadata") or {}).get("creationTimestamp"),
                            }
                        )
        except Exception as exc:
            errors.append(f"Namespaces query failed: {exc}")

        # Nodes
        try:
            n_resp = client.get(f"{base}/api/v1/nodes", headers=headers)
            if n_resp.status_code == 200:
                for n in n_resp.json().get("items") or []:
                    meta = n.get("metadata") or {}
                    st = n.get("status") or {}
                    info = st.get("nodeInfo") or {}
                    conds = st.get("conditions") or []
                    ready = next((c.get("status") for c in conds if c.get("type") == "Ready"), "Unknown")
                    nodes.append(
                        {
                            "name": meta.get("name"),
                            "ready": ready == "True",
                            "kubeletVersion": info.get("kubeletVersion"),
                            "osImage": info.get("osImage"),
                            "capacity": st.get("capacity") or {},
                            "allocatable": st.get("allocatable") or {},
                            "labels": meta.get("labels") or {},
                        }
                    )
        except Exception as exc:
            errors.append(f"Nodes query failed: {exc}")

        # StorageClasses
        try:
            sc_resp = client.get(f"{base}/apis/storage.k8s.io/v1/storageclasses", headers=headers)
            if sc_resp.status_code == 200:
                storage_classes = [
                    it.get("metadata", {}).get("name")
                    for it in (sc_resp.json().get("items") or [])
                    if it.get("metadata", {}).get("name")
                ]
        except Exception:
            pass

        # Cluster Events (first 40 recent)
        try:
            ev_resp = client.get(
                f"{base}/api/v1/events",
                params={"limit": "40"},
                headers=headers,
            )
            if ev_resp.status_code == 200:
                for ev in (ev_resp.json().get("items") or [])[:40]:
                    inv = ev.get("involvedObject") or {}
                    events.append(
                        {
                            "type": ev.get("type") or "Normal",
                            "reason": ev.get("reason") or "",
                            "objectKind": inv.get("kind") or "",
                            "objectName": inv.get("name") or "",
                            "namespace": inv.get("namespace") or (ev.get("metadata") or {}).get("namespace") or "",
                            "message": ev.get("message") or "",
                            "count": ev.get("count") or 1,
                            "lastSeen": ev.get("lastTimestamp") or ev.get("eventTime") or "",
                        }
                    )
        except Exception as exc:
            errors.append(f"Events query failed: {exc}")

    return {
        "namespaces": namespaces,
        "nodes": nodes,
        "storage_classes": storage_classes,
        "events": events,
        "errors": errors,
    }


def query_prometheus_metrics(
    prometheus_url: Optional[str],
    namespace: str,
    app_name: str,
) -> Dict[str, Any]:
    """
    Query real Prometheus metrics when configured for the cluster/workspace.
    Explicitly returns `configured: False` when no Prometheus URL exists (never mock metrics).
    """
    url = (prometheus_url or "").strip()
    if not url:
        return {
            "configured": False,
            "reason": "Prometheus endpoint is not configured for this cluster.",
            "series": {},
        }

    validate_external_url(url, allow_http=True, allow_private=False)
    base = url.rstrip("/")

    queries = {
        "cpu_cores": f'sum(rate(container_cpu_usage_seconds_total{{namespace="{namespace}",pod=~"{app_name}.*"}}[5m]))',
        "memory_bytes": f'sum(container_memory_working_set_bytes{{namespace="{namespace}",pod=~"{app_name}.*"}})',
        "restarts": f'sum(kube_pod_container_status_restarts_total{{namespace="{namespace}",pod=~"{app_name}.*"}})',
    }
    series: Dict[str, Any] = {}
    errors: List[str] = []

    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        for metric_name, promql in queries.items():
            try:
                resp = client.get(f"{base}/api/v1/query", params={"query": promql})
                if resp.status_code >= 400:
                    errors.append(f"{metric_name}: HTTP {resp.status_code}")
                    continue
                payload = resp.json()
                result = ((payload.get("data") or {}).get("result")) or []
                val = float(result[0]["value"][1]) if result and result[0].get("value") else 0.0
                series[metric_name] = round(val, 4)
            except Exception as exc:
                errors.append(f"{metric_name}: {exc}")

    return {
        "configured": True,
        "prometheus_url": base,
        "series": series,
        "errors": errors,
    }
