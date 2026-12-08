from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from app.models.pipeline import Pipeline, PublishedArtifactRecord
from app.models.subscription import Subscription
from app.services.ai.providers.jenkins import fetch_jenkins_context
from app.services.ai.sanitizer import sanitize_dict
from app.services.instance_resolver import resolve_nexus_instance_optional
from app.services.nexus_service import NexusClient


def fetch_nexus_context(
    db: Session,
    sub: Subscription,
    pipeline: Optional[Pipeline] = None,
    branch: str = "main",
    build_number: Optional[int] = None,
    repository_name: Optional[str] = None,
    artifact_id: Optional[str] = None,
) -> Dict[str, Any]:
    nexus_cfg = resolve_nexus_instance_optional(db, sub.id, require_active=False)
    repos: List[Dict[str, Any]] = []
    search_items: List[Dict[str, Any]] = []
    nexus_error: Optional[str] = None

    if nexus_cfg:
        client = NexusClient(nexus_cfg)
        try:
            repos = client.list_repositories()
            if repository_name or artifact_id:
                search_items = client.search_all_components(
                    repository=repository_name,
                    name=artifact_id,
                    max_pages=2,
                )[:20]
        except Exception as exc:
            nexus_error = f"Nexus API unavailable: {exc}"
    else:
        nexus_error = "Nexus instance is not provisioned for this subscription."

    rec_q = db.query(PublishedArtifactRecord).filter(
        PublishedArtifactRecord.subscription_id == sub.id
    )
    if pipeline:
        rec_q = rec_q.filter(PublishedArtifactRecord.pipeline_id == pipeline.id)
    if branch:
        rec_q = rec_q.filter(PublishedArtifactRecord.branch == branch)
    if build_number is not None:
        rec_q = rec_q.filter(PublishedArtifactRecord.build_number == build_number)
    if artifact_id:
        rec_q = rec_q.filter(PublishedArtifactRecord.artifact_id == artifact_id)

    records = rec_q.order_by(PublishedArtifactRecord.build_number.desc()).limit(10).all()

    # If build_number was explicitly requested for a pipeline without artifact records, attach Jenkins stage/log hints
    jenkins_snippet = None
    if pipeline and build_number is not None and not records:
        j_ctx = fetch_jenkins_context(db, sub, pipeline, branch, build_number)
        jenkins_snippet = {
            "build_status": j_ctx.get("result"),
            "failed_stage": j_ctx.get("failed_stage"),
            "log_excerpt": j_ctx.get("log_excerpt"),
        }

    return sanitize_dict(
        {
            "available": bool(nexus_cfg and not nexus_error) or bool(records),
            "error": nexus_error,
            "nexus_service_url": nexus_cfg.service_url if nexus_cfg else None,
            "repositories": [
                {"name": r.get("name"), "format": r.get("format"), "type": r.get("type")}
                for r in repos[:25]
            ],
            "published_artifacts": [
                {
                    "pipeline_id": r.pipeline_id,
                    "branch": r.branch,
                    "build_number": r.build_number,
                    "commit_sha": r.commit_sha,
                    "repository": r.repository,
                    "group_id": r.group_id,
                    "artifact_id": r.artifact_id,
                    "version": r.version,
                    "resolved_version": r.resolved_version,
                    "packaging": r.packaging,
                    "file_size_bytes": r.file_size_bytes,
                    "checksums": r.checksums_json or {},
                    "download_url": r.primary_download_url,
                }
                for r in records
            ],
            "searched_components": [
                {
                    "repository": c.get("repository"),
                    "group": c.get("group"),
                    "name": c.get("name"),
                    "version": c.get("version"),
                    "format": c.get("format"),
                }
                for c in search_items
            ],
            "jenkins_publish_context": jenkins_snippet,
        }
    )
