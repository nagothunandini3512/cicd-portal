import json
import ssl
import time
from typing import Any, Dict, Iterator, List, Optional
from urllib.parse import quote

import httpx
import yaml
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.gitops import AuditLog
from app.services.instance_resolver import resolve_argocd_instance

settings = get_settings()

_SECRET_REDACT_KEYS = {"data", "stringData"}


def sanitize_manifest_secrets(manifest: Any) -> Any:
    """
    Redact Kubernetes Secret values (`data`, `stringData`) and sensitive credential
    fields from manifests or diffs before returning them in API responses.
    """
    if isinstance(manifest, str):
        try:
            docs = list(yaml.safe_load_all(manifest))
        except Exception:
            return manifest
        changed = False
        cleaned_docs = []
        for doc in docs:
            if isinstance(doc, dict) and str(doc.get("kind") or "").lower() == "secret":
                changed = True
                cleaned_docs.append(_redact_secret_dict(doc))
            else:
                cleaned_docs.append(doc)
        if not changed:
            return manifest
        return yaml.safe_dump_all(cleaned_docs, sort_keys=False)

    if isinstance(manifest, dict):
        if str(manifest.get("kind") or "").lower() == "secret":
            return _redact_secret_dict(manifest)
        return manifest
    return manifest


def _redact_secret_dict(doc: Dict[str, Any]) -> Dict[str, Any]:
    copy_doc = json.loads(json.dumps(doc))
    for k in _SECRET_REDACT_KEYS:
        if isinstance(copy_doc.get(k), dict):
            copy_doc[k] = {sub_k: "<REDACTED>" for sub_k in copy_doc[k].keys()}
    metadata = copy_doc.get("metadata")
    if isinstance(metadata, dict) and isinstance(metadata.get("annotations"), dict):
        ann = metadata["annotations"]
        if "kubectl.kubernetes.io/last-applied-configuration" in ann:
            ann["kubectl.kubernetes.io/last-applied-configuration"] = "<REDACTED_SECRET_ANNOTATION>"
    return copy_doc


class ArgoCdClient:
    def __init__(
        self,
        base_url: str,
        api_token: str,
        ca_pem: Optional[str] = None,
        tls_verify: Optional[bool] = None,
        timeout_seconds: Optional[float] = None,
    ):
        self.base_url = base_url.rstrip("/")
        self.timeout = float(timeout_seconds or settings.EXTERNAL_API_TIMEOUT_SECONDS)
        if tls_verify is False:
            self.verify: Any = False
        elif ca_pem and ca_pem.strip():
            ctx = ssl.create_default_context(cadata=ca_pem)
            self.verify = ctx
        else:
            self.verify = settings.ARGOCD_TLS_VERIFY
        self.headers = {
            "Authorization": f"Bearer {api_token}",
            "Content-Type": "application/json",
        }

    def _raise(self, resp: httpx.Response, action: str) -> None:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Argo CD API failure during {action} (HTTP {resp.status_code}): {resp.text[:300]}",
        )

    def _request_with_get_retries(
        self,
        method: str,
        path: str,
        *,
        params: Optional[Dict[str, Any]] = None,
        json_body: Optional[Dict[str, Any]] = None,
        allow_404: bool = False,
        action: str = "",
    ) -> httpx.Response:
        max_attempts = 3 if method.upper() == "GET" else 1
        last_exc: Optional[Exception] = None
        url = f"{self.base_url}{path}"

        for attempt in range(max_attempts):
            try:
                with httpx.Client(timeout=self.timeout, verify=self.verify) as client:
                    resp = client.request(
                        method.upper(),
                        url,
                        headers=self.headers,
                        params=params,
                        json=json_body,
                    )
                if resp.status_code in (502, 503, 504) and attempt + 1 < max_attempts:
                    time.sleep(0.25 * (2**attempt))
                    continue
                if resp.status_code == 404 and allow_404:
                    return resp
                if resp.status_code >= 400:
                    self._raise(resp, action or path)
                return resp
            except HTTPException:
                raise
            except Exception as exc:
                last_exc = exc
                if attempt + 1 < max_attempts:
                    time.sleep(0.25 * (2**attempt))
                    continue
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"Argo CD transport error during {action or path}: {exc}",
                ) from exc
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Argo CD request failed during {action or path}: {last_exc}",
        )

    # ---------------- Version / Settings ----------------

    def get_version(self) -> Dict[str, Any]:
        resp = self._request_with_get_retries("GET", "/api/version", action="get_version")
        return resp.json()

    def get_settings(self) -> Dict[str, Any]:
        resp = self._request_with_get_retries("GET", "/api/v1/settings", action="get_settings")
        return resp.json()

    # ---------------- Repositories ----------------

    def list_repositories(self) -> List[Dict[str, Any]]:
        resp = self._request_with_get_retries("GET", "/api/v1/repositories", action="list_repositories")
        data = resp.json()
        return data.get("items") or [] if isinstance(data, dict) else []

    def register_repository(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "POST",
            "/api/v1/repositories",
            params={"upsert": "true"},
            json_body=payload,
            action="register_repository",
        )
        return resp.json()

    def validate_repository(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "POST",
            "/api/v1/repositories/validate",
            json_body=payload,
            action="validate_repository",
        )
        return resp.json()

    def delete_repository(self, repo_url: str) -> None:
        self._request_with_get_retries(
            "DELETE",
            f"/api/v1/repositories/{quote(repo_url, safe='')}",
            allow_404=True,
            action="delete_repository",
        )

    # ---------------- Clusters ----------------

    def list_clusters(self) -> List[Dict[str, Any]]:
        resp = self._request_with_get_retries("GET", "/api/v1/clusters", action="list_clusters")
        data = resp.json()
        return data.get("items") or [] if isinstance(data, dict) else []

    def get_cluster(self, server_url: str) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "GET",
            f"/api/v1/clusters/{quote(server_url, safe='')}",
            action=f"get_cluster({server_url})",
        )
        return resp.json()

    def register_cluster(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "POST",
            "/api/v1/clusters",
            params={"upsert": "true"},
            json_body=payload,
            action="register_cluster",
        )
        return resp.json()

    def delete_cluster(self, server_url: str) -> None:
        self._request_with_get_retries(
            "DELETE",
            f"/api/v1/clusters/{quote(server_url, safe='')}",
            allow_404=True,
            action="delete_cluster",
        )

    # ---------------- Projects ----------------

    def get_project(self, name: str) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "GET", f"/api/v1/projects/{quote(name, safe='')}", action=f"get_project({name})"
        )
        return resp.json()

    def upsert_project(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "POST",
            "/api/v1/projects",
            json_body={"project": payload, "upsert": True},
            action="upsert_project",
        )
        return resp.json()

    def delete_project(self, name: str) -> None:
        self._request_with_get_retries(
            "DELETE",
            f"/api/v1/projects/{quote(name, safe='')}",
            allow_404=True,
            action=f"delete_project({name})",
        )

    # ---------------- Applications ----------------

    def list_applications(self, project: Optional[str] = None) -> List[Dict[str, Any]]:
        params = {"projects": project} if project else None
        resp = self._request_with_get_retries(
            "GET", "/api/v1/applications", params=params, action="list_applications"
        )
        data = resp.json()
        return data.get("items") or [] if isinstance(data, dict) else []

    def create_or_update_application(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "POST",
            "/api/v1/applications",
            params={"upsert": "true"},
            json_body=payload,
            action="create_application",
        )
        return resp.json()

    def update_application(self, app_name: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "PUT",
            f"/api/v1/applications/{quote(app_name, safe='')}",
            json_body=payload,
            action=f"update_application({app_name})",
        )
        return resp.json()

    def get_application(self, app_name: str, refresh_mode: Optional[str] = None) -> Dict[str, Any]:
        params = {"refresh": refresh_mode} if refresh_mode else None
        resp = self._request_with_get_retries(
            "GET",
            f"/api/v1/applications/{quote(app_name, safe='')}",
            params=params,
            action=f"get_application({app_name})",
        )
        return resp.json()

    def sync_application(
        self,
        app_name: str,
        prune: bool = False,
        dry_run: bool = False,
        revision: Optional[str] = None,
        resources: Optional[List[Dict[str, Any]]] = None,
        sync_options: Optional[List[str]] = None,
        retry_strategy: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        body: Dict[str, Any] = {"prune": prune, "dryRun": dry_run}
        if revision:
            body["revision"] = revision
        if resources:
            body["resources"] = resources
        if sync_options:
            body["syncOptions"] = {"items": sync_options}
        if retry_strategy:
            body["retryStrategy"] = retry_strategy
        resp = self._request_with_get_retries(
            "POST",
            f"/api/v1/applications/{quote(app_name, safe='')}/sync",
            json_body=body,
            action=f"sync_application({app_name})",
        )
        return resp.json()

    def terminate_operation(self, app_name: str) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "DELETE",
            f"/api/v1/applications/{quote(app_name, safe='')}/operation",
            allow_404=True,
            action=f"terminate_operation({app_name})",
        )
        return resp.json() if resp.text else {"terminated": True}

    def rollback_application(self, app_name: str, revision_id: int) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "POST",
            f"/api/v1/applications/{quote(app_name, safe='')}/rollback",
            json_body={"id": revision_id},
            action=f"rollback_application({app_name})",
        )
        return resp.json()

    def delete_application(
        self,
        app_name: str,
        cascade: bool = True,
        propagation_policy: str = "foreground",
    ) -> None:
        params: Dict[str, str] = {"cascade": "true" if cascade else "false"}
        if cascade and propagation_policy in ("foreground", "background", "orphan"):
            params["propagationPolicy"] = propagation_policy
        self._request_with_get_retries(
            "DELETE",
            f"/api/v1/applications/{quote(app_name, safe='')}",
            params=params,
            allow_404=True,
            action=f"delete_application({app_name})",
        )

    def get_resource_tree(self, app_name: str) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "GET",
            f"/api/v1/applications/{quote(app_name, safe='')}/resource-tree",
            action=f"resource_tree({app_name})",
        )
        return resp.json()

    def get_managed_resources(self, app_name: str) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "GET",
            f"/api/v1/applications/{quote(app_name, safe='')}/managed-resources",
            action=f"managed_resources({app_name})",
        )
        data = resp.json()
        # Redact Secret manifests in managed-resources response
        items = data.get("items") or []
        for it in items:
            if str(it.get("kind") or "").lower() == "secret":
                if isinstance(it.get("targetState"), str):
                    it["targetState"] = sanitize_manifest_secrets(it["targetState"])
                if isinstance(it.get("liveState"), str):
                    it["liveState"] = sanitize_manifest_secrets(it["liveState"])
                if isinstance(it.get("normalizedLiveState"), str):
                    it["normalizedLiveState"] = sanitize_manifest_secrets(it["normalizedLiveState"])
                if isinstance(it.get("predictedLiveState"), str):
                    it["predictedLiveState"] = sanitize_manifest_secrets(it["predictedLiveState"])
        return data

    def get_application_manifests(
        self, app_name: str, revision: Optional[str] = None
    ) -> Dict[str, Any]:
        params = {"revision": revision} if revision else None
        resp = self._request_with_get_retries(
            "GET",
            f"/api/v1/applications/{quote(app_name, safe='')}/manifests",
            params=params,
            action=f"manifests({app_name})",
        )
        data = resp.json()
        raw_manifests = data.get("manifests") or []
        data["manifests"] = [sanitize_manifest_secrets(m) for m in raw_manifests]
        return data

    def get_pod_logs(
        self,
        app_name: str,
        pod_name: str,
        container: Optional[str] = None,
        namespace: Optional[str] = None,
        tail_lines: int = 200,
        previous: bool = False,
        since_seconds: Optional[int] = None,
    ) -> str:
        params: Dict[str, Any] = {
            "podName": pod_name,
            "tailLines": str(max(1, min(5000, tail_lines))),
        }
        if container:
            params["container"] = container
        if namespace:
            params["namespace"] = namespace
        if previous:
            params["previous"] = "true"
        if since_seconds:
            params["sinceSeconds"] = str(since_seconds)
        resp = self._request_with_get_retries(
            "GET",
            f"/api/v1/applications/{quote(app_name, safe='')}/logs",
            params=params,
            action=f"pod_logs({app_name}/{pod_name})",
        )
        return resp.text

    def stream_pod_logs(
        self,
        app_name: str,
        pod_name: str,
        container: Optional[str] = None,
        namespace: Optional[str] = None,
        tail_lines: int = 200,
        follow: bool = True,
        previous: bool = False,
    ) -> Iterator[str]:
        params: Dict[str, Any] = {
            "podName": pod_name,
            "tailLines": str(max(1, min(5000, tail_lines))),
            "follow": "true" if follow else "false",
        }
        if container:
            params["container"] = container
        if namespace:
            params["namespace"] = namespace
        if previous:
            params["previous"] = "true"
        with httpx.Client(timeout=None, verify=self.verify) as client:
            with client.stream(
                "GET",
                f"{self.base_url}/api/v1/applications/{quote(app_name, safe='')}/logs",
                headers=self.headers,
                params=params,
            ) as resp:
                if resp.status_code >= 400:
                    raise HTTPException(
                        status_code=status.HTTP_502_BAD_GATEWAY,
                        detail=f"Argo CD log stream failed (HTTP {resp.status_code})",
                    )
                for line in resp.iter_lines():
                    if not line:
                        continue
                    # Argo CD returns JSON lines {"result": {"content": "...", "timeStamp": "..."}}
                    yield line

    def get_events(self, app_name: str) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "GET",
            f"/api/v1/applications/{quote(app_name, safe='')}/events",
            action=f"events({app_name})",
        )
        return resp.json()

    def run_resource_action(
        self,
        app_name: str,
        *,
        namespace: str,
        resource_name: str,
        group: str,
        kind: str,
        version: str,
        action_name: str,
    ) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "POST",
            f"/api/v1/applications/{quote(app_name, safe='')}/resource/actions",
            params={
                "namespace": namespace,
                "resourceName": resource_name,
                "group": group,
                "kind": kind,
                "version": version,
            },
            json_body={"action": action_name},
            action=f"resource_action({app_name}/{kind}/{resource_name}/{action_name})",
        )
        return resp.json() if resp.text else {"ok": True}

    # ---------------- ApplicationSets ----------------

    def list_applicationsets(self) -> List[Dict[str, Any]]:
        resp = self._request_with_get_retries(
            "GET", "/api/v1/applicationsets", action="list_applicationsets"
        )
        data = resp.json()
        return data.get("items") or [] if isinstance(data, dict) else []

    def get_applicationset(self, name: str) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "GET",
            f"/api/v1/applicationsets/{quote(name, safe='')}",
            action=f"get_applicationset({name})",
        )
        return resp.json()

    def upsert_applicationset(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "POST",
            "/api/v1/applicationsets",
            params={"upsert": "true"},
            json_body=payload,
            action="upsert_applicationset",
        )
        return resp.json()

    def delete_applicationset(self, name: str) -> None:
        self._request_with_get_retries(
            "DELETE",
            f"/api/v1/applicationsets/{quote(name, safe='')}",
            allow_404=True,
            action=f"delete_applicationset({name})",
        )

    def generate_applicationset_preview(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        resp = self._request_with_get_retries(
            "POST",
            "/api/v1/applicationsets/generate",
            json_body=payload,
            action="generate_applicationset",
        )
        return resp.json()


def get_tenant_argocd_client(db: Session, subscription_id: str) -> tuple[ArgoCdClient, str]:
    cfg = resolve_argocd_instance(db, subscription_id)
    return ArgoCdClient(cfg.service_url, cfg.api_token), cfg.instance_id


def add_audit_log(
    db: Session,
    subscription_id: str,
    user_id: str,
    actor: str,
    category: str,
    action: str,
    target: str,
    project_id: Optional[str] = None,
    outcome: str = "Allowed",
    details: str = "",
    metadata: Optional[Dict[str, Any]] = None,
) -> None:
    db.add(
        AuditLog(
            subscription_id=subscription_id,
            user_id=user_id,
            actor=actor,
            category=category,
            action=action,
            target=target,
            project_id=project_id,
            outcome=outcome,
            details=details,
            metadata_json=metadata or {},
        )
    )
