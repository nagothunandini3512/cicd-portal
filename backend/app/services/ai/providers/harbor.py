from typing import Any, Dict, Optional
from urllib.parse import quote

import httpx
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.build_reports import BuildExecutionSnapshot
from app.models.pipeline import Pipeline
from app.models.subscription import Subscription, ToolInstance
from app.services.ai.providers.jenkins import fetch_jenkins_context
from app.services.ai.sanitizer import sanitize_dict
from app.services.credential_service import retrieve_secret

settings = get_settings()


def _resolve_harbor_instance(db: Session, subscription_id: str) -> Optional[Dict[str, str]]:
    inst = (
        db.query(ToolInstance)
        .filter(
            ToolInstance.subscription_id == subscription_id,
            ToolInstance.tool_type == "harbor",
        )
        .first()
    )
    if not inst or not inst.service_url:
        return None
    username = ""
    password = ""
    try:
        sec = retrieve_secret(db, subscription_id, inst.credential_reference)
        username = sec.get("username") or ""
        password = sec.get("password") or sec.get("secret") or sec.get("api_token") or ""
    except Exception:
        pass
    return {
        "instance_id": inst.id,
        "service_url": inst.service_url.rstrip("/"),
        "username": username,
        "password": password,
    }


def fetch_harbor_context(
    db: Session,
    sub: Subscription,
    pipeline: Optional[Pipeline] = None,
    branch: str = "main",
    build_number: Optional[int] = None,
    repository_path: Optional[str] = None,
    image_tag: Optional[str] = None,
) -> Dict[str, Any]:
    harbor_cfg = _resolve_harbor_instance(db, sub.id)
    projects: list = []
    artifact_meta: Optional[Dict[str, Any]] = None
    harbor_error: Optional[str] = None

    snap = None
    if pipeline and build_number is not None:
        snap = (
            db.query(BuildExecutionSnapshot)
            .filter(
                BuildExecutionSnapshot.subscription_id == sub.id,
                BuildExecutionSnapshot.pipeline_id == pipeline.id,
                BuildExecutionSnapshot.branch == branch,
                BuildExecutionSnapshot.build_number == build_number,
            )
            .first()
        )

    effective_tag = image_tag or (snap.harbor_image_tag if snap else None) or (str(build_number) if build_number else None)
    effective_digest = snap.harbor_image_digest if snap else None

    if harbor_cfg:
        auth = (harbor_cfg["username"], harbor_cfg["password"]) if harbor_cfg["password"] else None
        try:
            with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
                p_resp = client.get(f"{harbor_cfg['service_url']}/api/v2.0/projects", params={"page_size": 15}, auth=auth)
                if p_resp.status_code < 400 and isinstance(p_resp.json(), list):
                    projects = [
                        {"name": p.get("name"), "repo_count": p.get("repo_count"), "public": (p.get("metadata") or {}).get("public")}
                        for p in p_resp.json()
                    ]
                if repository_path and "/" in repository_path:
                    proj, repo = repository_path.split("/", 1)
                    ref = effective_digest or effective_tag or "latest"
                    a_resp = client.get(
                        f"{harbor_cfg['service_url']}/api/v2.0/projects/{quote(proj, safe='')}/repositories/{quote(repo, safe='')}/artifacts/{quote(ref, safe='')}",
                        params={"with_scan_overview": "true"},
                        auth=auth,
                    )
                    if a_resp.status_code < 400:
                        ad = a_resp.json()
                        artifact_meta = {
                            "digest": ad.get("digest"),
                            "tags": [t.get("name") for t in (ad.get("tags") or [])],
                            "size": ad.get("size"),
                            "push_time": ad.get("push_time"),
                            "scan_overview": ad.get("scan_overview"),
                        }
        except Exception as exc:
            harbor_error = f"Harbor API unavailable: {exc}"
    else:
        harbor_error = "Harbor instance is not provisioned for this subscription."

    jenkins_snippet = None
    if pipeline and build_number is not None:
        j_ctx = fetch_jenkins_context(db, sub, pipeline, branch, build_number)
        jenkins_snippet = {
            "build_status": j_ctx.get("result"),
            "failed_stage": j_ctx.get("failed_stage"),
            "log_excerpt": j_ctx.get("log_excerpt"),
        }

    return sanitize_dict(
        {
            "available": bool(harbor_cfg and not harbor_error),
            "error": harbor_error,
            "harbor_registry_url": harbor_cfg["service_url"] if harbor_cfg else None,
            "projects": projects,
            "image_tag": effective_tag,
            "image_digest": effective_digest,
            "artifact_metadata": artifact_meta,
            "jenkins_push_context": jenkins_snippet,
        }
    )
