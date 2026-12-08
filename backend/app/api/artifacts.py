from pathlib import PurePosixPath
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlparse

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.pipeline import Pipeline, PublishedArtifactRecord
from app.models.subscription import Subscription
from app.security import require_active_subscription
from app.services.artifact_mapping_service import (
    get_artifact_version_history,
    get_pipeline_build_artifacts_payload,
    serialize_artifact_record,
)
from app.services.instance_resolver import (
    resolve_nexus_instance,
    resolve_nexus_instance_optional,
)
from app.services.nexus_service import (
    NexusClient,
    build_nexus_ui_url,
    build_sanitized_nexus_html_document,
    build_virtual_entries_from_paths,
    parse_nexus_browse_html,
)

router = APIRouter(tags=["Nexus Artifacts"])


@router.get("/api/artifacts")
def list_subscription_artifacts(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    nexus_cfg = resolve_nexus_instance_optional(db, sub.id, require_active=False)
    rows = (
        db.query(PublishedArtifactRecord)
        .filter(PublishedArtifactRecord.subscription_id == sub.id)
        .order_by(PublishedArtifactRecord.published_at.desc())
        .limit(200)
        .all()
    )
    pipelines = {
        p.id: p.pipeline_name
        for p in db.query(Pipeline).filter(Pipeline.subscription_id == sub.id).all()
    }
    nexus_url = nexus_cfg.service_url if nexus_cfg else ""
    return {
        "nexus": {
            "provisioned": bool(nexus_cfg),
            "service_url": nexus_url,
            "ui_url": build_nexus_ui_url(nexus_url) if nexus_url else "",
        },
        "artifacts": [
            serialize_artifact_record(
                r,
                nexus_url,
                pipelines.get(r.pipeline_id, r.pipeline_id),
                in_nexus=bool(nexus_cfg),
            )
            for r in rows
        ],
    }


@router.get("/api/artifacts/nexus/browse")
def browse_nexus_repository_structure(
    repository: Optional[str] = Query(None),
    path: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    requested_repo = (repository or "").strip()
    requested_path = (path or "").strip("/")
    nexus_cfg = resolve_nexus_instance_optional(db, sub.id, require_active=False)
    nexus_url = nexus_cfg.service_url if nexus_cfg else ""
    nexus_client = NexusClient(nexus_cfg) if nexus_cfg else None

    connected = False
    source = "workspace_snapshot"
    error_msg: Optional[str] = None
    repositories: List[Dict[str, str]] = []
    entries: List[Dict[str, Any]] = []
    raw_html_excerpt: Optional[str] = None

    if nexus_client:
        try:
            r_list = nexus_client.list_repositories()
            connected = True
            repositories = [
                {
                    "name": str(r.get("name")),
                    "format": str(r.get("format") or "raw"),
                    "type": str(r.get("type") or "hosted"),
                }
                for r in r_list
                if r.get("name")
            ]
        except HTTPException as exc:
            error_msg = exc.detail

    if not requested_repo:
        if connected and repositories:
            source = "nexus_rest_api"
            entries = [
                {
                    "name": r["name"],
                    "path": "",
                    "is_dir": True,
                    "last_modified": None,
                    "size_bytes": None,
                    "size_label": "—",
                    "description": f"{r['format']} ({r['type']})",
                    "download_url": f"{nexus_url}/service/rest/repository/browse/{quote(r['name'], safe='')}/",
                }
                for r in repositories
            ]
        else:
            repo_rows = (
                db.query(PublishedArtifactRecord.repository, PublishedArtifactRecord.format)
                .filter(PublishedArtifactRecord.subscription_id == sub.id)
                .distinct()
                .all()
            )
            seen_repos = set()
            for repo_name, fmt in repo_rows:
                if repo_name and repo_name not in seen_repos:
                    seen_repos.add(repo_name)
                    repositories.append({"name": repo_name, "format": fmt or "maven2", "type": "hosted"})
            entries = [
                {
                    "name": r["name"],
                    "path": "",
                    "is_dir": True,
                    "last_modified": None,
                    "size_bytes": None,
                    "size_label": "—",
                    "description": f"{r['format']} ({r['type']})",
                    "download_url": "",
                }
                for r in repositories
            ]

        html_doc = build_sanitized_nexus_html_document(
            repository="",
            current_path="",
            entries=entries,
            source_label="Live Nexus Repositories" if connected else "Workspace Artifact Repositories",
        )
        return {
            "connected": connected,
            "source": source,
            "nexus_url": nexus_url,
            "ui_url": build_nexus_ui_url(nexus_url) if nexus_url else "",
            "repository": "",
            "path": "",
            "parent_path": None,
            "repositories": repositories,
            "entries": entries,
            "html_document": html_doc,
            "raw_html_available": False,
            "raw_html_snippet": None,
            "error": error_msg,
        }

    if nexus_client and connected:
        html_text = nexus_client.fetch_browse_html(requested_repo, requested_path)
        if html_text:
            parsed = parse_nexus_browse_html(html_text, requested_repo, requested_path, nexus_url)
            if parsed or "<table" in html_text.lower():
                source = "nexus_live_html"
                entries = parsed
                raw_html_excerpt = html_text[:16000]

        try:
            raw_assets = nexus_client.search_all_assets(repository=requested_repo, max_pages=4)
            if not entries and raw_assets:
                source = "nexus_rest_api"
                entries = build_virtual_entries_from_paths(
                    [
                        {
                            "path": str(a.get("path") or ""),
                            "size_bytes": a.get("fileSize"),
                            "last_modified": a.get("lastModified"),
                            "download_url": str(a.get("downloadUrl") or ""),
                            "asset_id": str(a.get("id") or ""),
                            "sha1": (a.get("checksum") or {}).get("sha1") or "",
                            "sha256": (a.get("checksum") or {}).get("sha256") or "",
                            "content_type": a.get("contentType") or "",
                        }
                        for a in raw_assets
                    ],
                    requested_repo,
                    requested_path,
                    nexus_url,
                )
            elif entries and raw_assets:
                by_path = {str(a.get("path") or "").strip("/"): a for a in raw_assets}
                for entry in entries:
                    match = by_path.get(str(entry.get("path") or "").strip("/"))
                    if match:
                        entry["asset_id"] = str(match.get("id") or "")
                        if entry.get("size_bytes") is None:
                            entry["size_bytes"] = match.get("fileSize")
                        entry["sha1"] = (match.get("checksum") or {}).get("sha1")
                        entry["sha256"] = (match.get("checksum") or {}).get("sha256")
                        entry["download_url"] = str(match.get("downloadUrl") or entry.get("download_url") or "")
                        entry["content_type"] = match.get("contentType")
        except HTTPException as exc:
            if not error_msg:
                error_msg = exc.detail

    if not entries:
        db_rows = (
            db.query(PublishedArtifactRecord)
            .filter(
                PublishedArtifactRecord.subscription_id == sub.id,
                PublishedArtifactRecord.repository == requested_repo,
            )
            .all()
        )
        path_items: List[Dict[str, Any]] = []
        for r in db_rows:
            assets = r.assets_json if isinstance(r.assets_json, list) else []
            if assets:
                for a in assets:
                    p = str(a.get("path") or "").lstrip("/")
                    if p:
                        path_items.append(
                            {
                                "path": p,
                                "size_bytes": a.get("file_size_bytes"),
                                "last_modified": a.get("last_modified") or (r.published_at.isoformat() if r.published_at else None),
                                "download_url": a.get("download_url") or "",
                                "asset_id": a.get("id") or "",
                                "sha1": (a.get("checksum") or {}).get("sha1"),
                                "sha256": (a.get("checksum") or {}).get("sha256"),
                                "content_type": a.get("content_type"),
                            }
                        )
            elif r.primary_artifact_name:
                g_path = f"{r.group_id.replace('.', '/')}/" if r.group_id else ""
                a_path = f"{r.artifact_id}/" if r.artifact_id else ""
                v_path = f"{r.version}/" if r.version else ""
                path_items.append(
                    {
                        "path": f"{g_path}{a_path}{v_path}{r.primary_artifact_name}",
                        "size_bytes": r.file_size_bytes,
                        "last_modified": r.published_at.isoformat() if r.published_at else None,
                        "download_url": r.primary_download_url or "",
                        "asset_id": r.primary_asset_id or "",
                    }
                )
        if path_items:
            entries = build_virtual_entries_from_paths(path_items, requested_repo, requested_path, nexus_url)

    parts = [p for p in requested_path.split("/") if p]
    parent_path = "/".join(parts[:-1]) if parts else None
    source_label = (
        "Live Nexus HTML Index"
        if source == "nexus_live_html"
        else ("Live Nexus REST Assets" if source == "nexus_rest_api" else "Workspace Artifact Snapshot")
    )
    html_doc = build_sanitized_nexus_html_document(
        repository=requested_repo,
        current_path=requested_path,
        entries=entries,
        source_label=source_label,
    )

    return {
        "connected": connected,
        "source": source,
        "nexus_url": nexus_url,
        "ui_url": build_nexus_ui_url(nexus_url, repository=requested_repo) if nexus_url else "",
        "repository": requested_repo,
        "path": requested_path,
        "parent_path": parent_path,
        "repositories": repositories,
        "entries": entries,
        "html_document": html_doc,
        "raw_html_available": bool(raw_html_excerpt),
        "raw_html_snippet": raw_html_excerpt,
        "error": error_msg,
    }


@router.get("/api/artifacts/nexus/file-preview")
def preview_nexus_file(
    repository: Optional[str] = Query(None),
    path: Optional[str] = Query(None),
    download_url: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    nexus_cfg = resolve_nexus_instance(db, sub.id, require_active=True)
    nexus = NexusClient(nexus_cfg)
    return nexus.fetch_text_preview(
        repository=(repository or "").strip(),
        path=(path or "").strip("/"),
        download_url=(download_url or "").strip(),
    )


@router.get("/api/pipelines/{pipeline_id}/artifacts")
def get_pipeline_artifacts(
    pipeline_id: str,
    branch: Optional[str] = Query(None),
    build_number: Optional[int] = Query(None, ge=1),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not pipeline:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    target_branch = branch or ((pipeline.branch_configuration or {}).get("selectedBranches") or ["main"])[0]
    return get_pipeline_build_artifacts_payload(
        db=db,
        sub=sub,
        pipeline=pipeline,
        branch=target_branch,
        build_number=build_number,
    )


@router.get("/api/pipelines/{pipeline_id}/artifacts/{artifact_id}")
def get_pipeline_artifact_detail(
    pipeline_id: str,
    artifact_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not pipeline:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    rec = (
        db.query(PublishedArtifactRecord)
        .filter(
            PublishedArtifactRecord.id == artifact_id,
            PublishedArtifactRecord.pipeline_id == pipeline.id,
            PublishedArtifactRecord.subscription_id == sub.id,
        )
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Artifact record not found.")

    nexus_cfg = resolve_nexus_instance_optional(db, sub.id, require_active=False)
    in_nexus = False
    if nexus_cfg:
        try:
            nexus = NexusClient(nexus_cfg)
            asset = nexus.get_asset(rec.primary_asset_id) if rec.primary_asset_id else None
            comp = nexus.get_component(rec.component_id) if rec.component_id else None
            in_nexus = bool(asset or comp)
        except HTTPException:
            in_nexus = False

    return serialize_artifact_record(
        rec,
        nexus_cfg.service_url if nexus_cfg else "",
        pipeline.pipeline_name,
        in_nexus=in_nexus,
    )


@router.get("/api/pipelines/{pipeline_id}/artifacts/{artifact_id}/versions")
def list_pipeline_artifact_versions(
    pipeline_id: str,
    artifact_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not pipeline:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    rec = (
        db.query(PublishedArtifactRecord)
        .filter(
            PublishedArtifactRecord.id == artifact_id,
            PublishedArtifactRecord.pipeline_id == pipeline.id,
            PublishedArtifactRecord.subscription_id == sub.id,
        )
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Artifact record not found.")

    return {
        "artifact_id": rec.id,
        "group_id": rec.group_id,
        "artifact_name": rec.artifact_id,
        "versions": get_artifact_version_history(db=db, sub=sub, pipeline=pipeline, record=rec),
    }


@router.get("/api/artifacts/nexus/download")
def download_nexus_artifact(
    asset_id: Optional[str] = Query(None),
    repository: Optional[str] = Query(None),
    path: Optional[str] = Query(None),
    pipeline_id: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    if pipeline_id:
        pipeline = (
            db.query(Pipeline)
            .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
            .first()
        )
        if not pipeline:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    nexus_cfg = resolve_nexus_instance(db, sub.id, require_active=True)
    nexus = NexusClient(nexus_cfg)

    download_url = ""
    filename = "artifact.bin"
    content_type = "application/octet-stream"

    if asset_id and asset_id.strip():
        asset = nexus.get_asset(asset_id.strip())
        if not asset or not asset.get("downloadUrl"):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Artifact is no longer available in Nexus.",
            )
        download_url = str(asset["downloadUrl"])
        filename = (
            PurePosixPath(str(asset.get("path") or "")).name
            or PurePosixPath(urlparse(download_url).path).name
            or "artifact.bin"
        )
        content_type = str(asset.get("contentType") or "application/octet-stream")
    elif repository and path:
        clean_repo = repository.strip()
        clean_path = path.strip("/")
        download_url = f"{nexus.base_url}/repository/{quote(clean_repo, safe='')}/{quote(clean_path, safe='/')}"
        filename = PurePosixPath(clean_path).name or "artifact.bin"
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="asset_id or repository + path is required.",
        )

    return StreamingResponse(
        nexus.iter_asset_bytes(download_url),
        media_type=content_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
