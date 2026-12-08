import re
from datetime import datetime, timedelta, timezone
from pathlib import PurePosixPath
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models.pipeline import Pipeline, PublishedArtifactRecord
from app.models.subscription import Subscription
from app.services.instance_resolver import (
    resolve_jenkins_instance,
    resolve_nexus_instance_optional,
)
from app.services.jenkins_service import JenkinsClient
from app.services.nexus_service import NexusClient, build_nexus_ui_url

ARTIFACT_STEP_TYPES = {
    "MavenDeployNexus",
    "GradlePublishNexus",
    "UploadGenericArtifact",
    "NodePublish",
    "PythonPackageCreation",
}
ARTIFACT_STAGE_TYPES = {"ArtifactManagement", "artifact_publishing", "artifact_management"}

SNAPSHOT_QUALIFIER_RE = re.compile(r"(\d+\.\d+[^/]*?-\d{8}\.\d{6}-\d+)")
REPO_URL_RE = re.compile(r"https?://[^\s'\"<>]+/repository/([^/\s'\"<>]+)/([^\s'\"<>]+)")
MVN_BUILDING_RE = re.compile(r"\[INFO\]\s+Building\s+([^\s]+)\s+([0-9][^\s]+)")
CHECKOUT_SHA_RE = re.compile(r"Checking out Revision\s+([0-9a-fA-F]{7,40})")
CHECKSUM_EXTS = (".sha1", ".sha256", ".sha512", ".md5", ".asc")


def _parse_iso_dt(val: Optional[str]) -> Optional[datetime]:
    if not val:
        return None
    try:
        cleaned = val.replace("Z", "+00:00")
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def _get_effective_branch_stages(pipeline: Pipeline, branch: str) -> List[Dict[str, Any]]:
    cfg = pipeline.pipeline_configuration or {}
    mb = cfg.get("multibranchConfig") or {}
    overrides = mb.get("branchOverrides") or {}
    if isinstance(overrides, dict):
        br_ov = overrides.get(branch) or {}
        if isinstance(br_ov, dict) and br_ov.get("stages"):
            return br_ov.get("stages") or []

    bcfg = pipeline.branch_configuration or {}
    for src in (bcfg.get("branchConfigs"), mb.get("branchConfigs")):
        if isinstance(src, dict):
            bc = src.get(branch) or {}
            if isinstance(bc, dict) and bc.get("stages"):
                return bc.get("stages") or []

    return cfg.get("stages") or []


def pipeline_has_artifact_publishing(pipeline: Pipeline, branch: str) -> bool:
    stages = _get_effective_branch_stages(pipeline, branch)
    for st in stages:
        if not isinstance(st, dict):
            continue
        if st.get("type") in ARTIFACT_STAGE_TYPES:
            steps = st.get("steps") or []
            if not steps or any(s.get("enabled") is not False for s in steps):
                return True
        for step in st.get("steps") or []:
            if isinstance(step, dict) and step.get("enabled") is not False:
                if step.get("type") in ARTIFACT_STEP_TYPES:
                    return True
    bcfg = pipeline.branch_configuration or {}
    mb = (pipeline.pipeline_configuration or {}).get("multibranchConfig") or {}
    for src in (bcfg.get("branchConfigs"), mb.get("branchConfigs")):
        if isinstance(src, dict):
            bc = src.get(branch) or {}
            ap = bc.get("artifactPublishing") if isinstance(bc, dict) else None
            if isinstance(ap, dict) and ap.get("enabled"):
                return True
    return False


def _configured_nexus_repos(pipeline: Pipeline, branch: str) -> List[str]:
    repos: List[str] = []
    for st in _get_effective_branch_stages(pipeline, branch):
        for step in st.get("steps") or []:
            if not isinstance(step, dict) or step.get("enabled") is False:
                continue
            c = step.get("config") or {}
            for key in ("nexusRepo", "repository", "releaseRepo", "snapshotRepo"):
                val = (c.get(key) or "").strip()
                if val and val not in repos:
                    repos.append(val)
    bcfg = pipeline.branch_configuration or {}
    mb = (pipeline.pipeline_configuration or {}).get("multibranchConfig") or {}
    for src in (bcfg.get("branchConfigs"), mb.get("branchConfigs")):
        if isinstance(src, dict):
            bc = src.get(branch) or {}
            ap = bc.get("artifactPublishing") if isinstance(bc, dict) else None
            if isinstance(ap, dict):
                rn = (ap.get("repositoryName") or "").strip()
                if rn and rn not in repos:
                    repos.append(rn)
    for default_repo in ("maven-releases", "maven-snapshots"):
        if default_repo not in repos:
            repos.append(default_repo)
    return repos


def extract_commit_sha(build_details: Dict[str, Any], console_text: str) -> Optional[str]:
    for act in build_details.get("actions") or []:
        if not isinstance(act, dict):
            continue
        rev = act.get("lastBuiltRevision") or {}
        if isinstance(rev, dict) and rev.get("SHA1"):
            return str(rev["SHA1"])
        by_branch = act.get("buildsByBranchName") or {}
        if isinstance(by_branch, dict):
            for entry in by_branch.values():
                if isinstance(entry, dict):
                    b_rev = entry.get("revision") or {}
                    if isinstance(b_rev, dict) and b_rev.get("SHA1"):
                        return str(b_rev["SHA1"])
    m = CHECKOUT_SHA_RE.search(console_text or "")
    return m.group(1) if m else None


def _packaging_from_filename(filename: str, asset: Dict[str, Any]) -> str:
    m2 = asset.get("maven2") or {}
    ext = (m2.get("extension") or "").strip()
    if ext:
        return ext.upper()
    lower = filename.lower()
    for suffix, label in (
        (".tar.gz", "TAR.GZ"),
        (".tgz", "TGZ"),
        (".war", "WAR"),
        (".jar", "JAR"),
        (".pom", "POM"),
        (".zip", "ZIP"),
        (".whl", "WHL"),
    ):
        if lower.endswith(suffix):
            return label
    part = PurePosixPath(filename).suffix.lstrip(".")
    return part.upper() if part else "FILE"


def _is_auxiliary_file(filename: str) -> bool:
    lower = filename.lower()
    if lower == "maven-metadata.xml" or lower.startswith("maven-metadata.xml."):
        return True
    return any(lower.endswith(ext) for ext in CHECKSUM_EXTS)


def _extract_snapshot_qualifier(filename_or_path: str, asset: Dict[str, Any]) -> Optional[str]:
    m2 = asset.get("maven2") or {}
    m2_ver = str(m2.get("version") or "")
    if re.search(r"-\d{8}\.\d{6}-\d+$", m2_ver):
        return m2_ver
    m = SNAPSHOT_QUALIFIER_RE.search(filename_or_path or "")
    return m.group(1) if m else None


def _parse_maven_path(repo: str, path: str) -> Optional[Dict[str, Any]]:
    clean_path = path.strip("/")
    parts = clean_path.split("/")
    if len(parts) < 4:
        return None
    filename = parts[-1]
    if _is_auxiliary_file(filename):
        return None
    version = parts[-2]
    artifact_id = parts[-3]
    group_id = ".".join(parts[:-3])
    m = SNAPSHOT_QUALIFIER_RE.search(filename)
    return {
        "repository": repo,
        "path": clean_path,
        "filename": filename,
        "group_id": group_id,
        "artifact_id": artifact_id,
        "version": version,
        "snapshot_qualifier": m.group(1) if m else None,
    }


def _extract_upload_candidates_from_console(console_text: str) -> List[Dict[str, Any]]:
    seen = set()
    candidates: List[Dict[str, Any]] = []
    lines = (console_text or "").splitlines()
    has_uploaded_lines = any("uploaded to " in ln.lower() or "uploaded:" in ln.lower() for ln in lines)
    filtered_text = "\n".join(
        ln for ln in lines
        if not ln.lstrip().lower().startswith(("[info] downloading from ", "[info] downloaded from ", "downloading:", "downloaded:"))
        and not (has_uploaded_lines and ln.lstrip().lower().startswith("[info] uploading to "))
    )
    for match in REPO_URL_RE.finditer(filtered_text):
        repo, rel_path = match.group(1), match.group(2).rstrip(".,;)")
        parsed = _parse_maven_path(repo, rel_path)
        if not parsed:
            clean_path = rel_path.strip("/")
            filename = PurePosixPath(clean_path).name
            if not filename or _is_auxiliary_file(filename):
                continue
            parsed = {
                "repository": repo,
                "path": clean_path,
                "filename": filename,
                "group_id": "",
                "artifact_id": PurePosixPath(clean_path).stem,
                "version": "",
                "snapshot_qualifier": None,
            }
        key = (parsed["repository"], parsed["path"])
        if key not in seen:
            seen.add(key)
            candidates.append(parsed)
    return candidates


def _choose_primary_asset(assets: List[Dict[str, Any]]) -> Dict[str, Any]:
    def score(a: Dict[str, Any]) -> Tuple[int, str]:
        name = PurePosixPath(a.get("path") or a.get("downloadUrl") or "").name.lower()
        if _is_auxiliary_file(name):
            return (90, name)
        if name.endswith(".war"):
            return (0, name)
        if name.endswith(".jar") and not any(
            sfx in name for sfx in ("-sources.jar", "-javadoc.jar", "-tests.jar")
        ):
            return (1, name)
        if any(name.endswith(ext) for ext in (".tgz", ".tar.gz", ".zip", ".whl")):
            return (2, name)
        if name.endswith(".jar"):
            return (3, name)
        if name.endswith(".pom"):
            return (5, name)
        return (4, name)

    return sorted(assets, key=score)[0]


def _serialize_asset(asset: Dict[str, Any]) -> Dict[str, Any]:
    path = str(asset.get("path") or "")
    name = PurePosixPath(path).name or PurePosixPath(urlparse(str(asset.get("downloadUrl") or "")).path).name
    checksum = asset.get("checksum") or {}
    return {
        "id": str(asset.get("id") or ""),
        "path": path,
        "name": name,
        "repository": str(asset.get("repository") or ""),
        "format": str(asset.get("format") or "maven2"),
        "packaging": _packaging_from_filename(name, asset),
        "content_type": str(asset.get("contentType") or "application/octet-stream"),
        "file_size_bytes": int(asset.get("fileSize") or 0),
        "download_url": str(asset.get("downloadUrl") or ""),
        "last_modified": asset.get("lastModified"),
        "checksum": {
            "sha1": checksum.get("sha1") or "",
            "sha256": checksum.get("sha256") or "",
            "md5": checksum.get("md5") or "",
            "sha512": checksum.get("sha512") or "",
        },
        "maven2": asset.get("maven2") or {},
    }


def _collect_group_assets(
    nexus: NexusClient,
    repo: str,
    group_id: str,
    artifact_id: str,
    version: str,
    snapshot_qualifier: Optional[str],
    build_window: Optional[Tuple[datetime, datetime]],
) -> Tuple[Optional[str], List[Dict[str, Any]]]:
    query_ver = snapshot_qualifier or (None if (version or "").endswith("-SNAPSHOT") else (version or None))
    components = nexus.search_all_components(
        repository=repo,
        group=group_id or None,
        name=artifact_id or None,
        version=query_ver,
    )
    component_id: Optional[str] = None
    raw_assets: List[Dict[str, Any]] = []
    if components:
        seen_asset_keys = set()
        for comp in components:
            cid = str(comp.get("id") or "")
            if not component_id and cid:
                component_id = cid
            comp_assets = comp.get("assets") if isinstance(comp.get("assets"), list) else []
            if cid:
                full_comp = nexus.get_component(cid)
                if full_comp and isinstance(full_comp.get("assets"), list):
                    comp_assets = full_comp.get("assets") or comp_assets
            for a in comp_assets:
                akey = str(a.get("id") or a.get("path") or "")
                if akey and akey not in seen_asset_keys:
                    seen_asset_keys.add(akey)
                    raw_assets.append(a)
    if not raw_assets:
        raw_assets = nexus.search_all_assets(
            repository=repo,
            group=group_id or None,
            name=artifact_id or None,
            version=query_ver,
        )
    if version and version.endswith("-SNAPSHOT"):
        raw_assets = [
            a for a in raw_assets
            if f"/{version}/" in str(a.get("path") or "")
            or str((a.get("maven2") or {}).get("version") or "") == (snapshot_qualifier or version)
        ] or raw_assets

    filtered = [
        a for a in raw_assets
        if not PurePosixPath(str(a.get("path") or "")).name.lower().startswith("maven-metadata.xml")
    ]

    if snapshot_qualifier:
        matched = [
            a for a in filtered
            if snapshot_qualifier in str(a.get("path") or "")
            or _extract_snapshot_qualifier(str(a.get("path") or ""), a) == snapshot_qualifier
        ]
        if matched:
            filtered = matched
    elif build_window and version.endswith("-SNAPSHOT"):
        start_dt, end_dt = build_window
        window_matched = []
        for a in filtered:
            lm = _parse_iso_dt(a.get("lastModified"))
            if lm and start_dt <= lm <= end_dt:
                window_matched.append(a)
        if window_matched:
            qualifiers = [
                _extract_snapshot_qualifier(str(a.get("path") or ""), a)
                for a in window_matched
            ]
            qualifiers = [q for q in qualifiers if q]
            if qualifiers:
                chosen_q = sorted(qualifiers)[-1]
                filtered = [
                    a for a in window_matched
                    if _extract_snapshot_qualifier(str(a.get("path") or ""), a) == chosen_q
                ]
            else:
                filtered = window_matched

    return component_id, filtered


def _capture_build_artifacts_from_nexus(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    build_details: Dict[str, Any],
    console_text: str,
    nexus: NexusClient,
) -> List[PublishedArtifactRecord]:
    build_num = int(build_details.get("number") or 0)
    if not build_num:
        return []

    commit_sha = extract_commit_sha(build_details, console_text)
    ts_ms = int(build_details.get("timestamp") or 0)
    dur_ms = int(build_details.get("duration") or 0)
    start_dt = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc) - timedelta(seconds=15) if ts_ms else None
    end_dt = (
        datetime.fromtimestamp((ts_ms + max(dur_ms, 10000)) / 1000.0, tz=timezone.utc) + timedelta(minutes=2)
        if ts_ms
        else None
    )
    build_window = (start_dt, end_dt) if start_dt and end_dt else None

    candidates = _extract_upload_candidates_from_console(console_text)
    grouped: Dict[Tuple[str, str, str, str, str], Tuple[Optional[str], List[Dict[str, Any]]]] = {}

    for cand in candidates:
        repo = cand["repository"]
        group_id = cand["group_id"]
        artifact_id = cand["artifact_id"]
        version = cand["version"]
        qual = cand.get("snapshot_qualifier")

        if not group_id or not version:
            found_assets = nexus.search_all_assets(repository=repo, q=cand["filename"])
            exact = [
                a for a in found_assets
                if str(a.get("path") or "").strip("/") == cand["path"]
                or PurePosixPath(str(a.get("path") or "")).name == cand["filename"]
            ]
            if exact:
                m2 = exact[0].get("maven2") or {}
                group_id = str(m2.get("groupId") or group_id)
                artifact_id = str(m2.get("artifactId") or artifact_id)
                version = str(m2.get("version") or version)
                g_key = (repo, group_id, artifact_id, version, qual or "")
                grouped[g_key] = (None, exact)
            continue

        g_key = (repo, group_id, artifact_id, version, qual or "")
        if g_key in grouped:
            continue

        comp_id, assets = _collect_group_assets(
            nexus=nexus,
            repo=repo,
            group_id=group_id,
            artifact_id=artifact_id,
            version=version,
            snapshot_qualifier=qual,
            build_window=build_window,
        )
        if assets and build_window and build_details.get("result") in ("FAILURE", "ABORTED") and not qual:
            w_start = build_window[0] - timedelta(minutes=2)
            w_end = build_window[1] + timedelta(minutes=2)
            assets = [
                a for a in assets
                if (_parse_iso_dt(a.get("lastModified")) is not None)
                and w_start <= _parse_iso_dt(a.get("lastModified")) <= w_end  # type: ignore
            ]
        if assets:
            grouped[g_key] = (comp_id, assets)

    if not grouped and build_window and build_details.get("result") in ("SUCCESS", "UNSTABLE"):
        mvn_matches = MVN_BUILDING_RE.findall(console_text or "")
        configured_repos = _configured_nexus_repos(pipeline, branch) or ["maven-releases", "maven-snapshots"]
        for art_hint, ver_hint in mvn_matches:
            is_snap = ver_hint.endswith("-SNAPSHOT")
            for repo in configured_repos:
                if is_snap and "release" in repo.lower():
                    continue
                if not is_snap and "snapshot" in repo.lower():
                    continue
                q_ver = None if ver_hint.endswith("-SNAPSHOT") else ver_hint
                assets = [
                    a for a in nexus.search_all_assets(repository=repo, name=art_hint, version=q_ver)
                    if not ver_hint.endswith("-SNAPSHOT") or f"/{ver_hint}/" in str(a.get("path") or "")
                ]
                in_window = [
                    a for a in assets
                    if (_parse_iso_dt(a.get("lastModified")) is not None)
                    and build_window[0] <= _parse_iso_dt(a.get("lastModified")) <= build_window[1]  # type: ignore
                ]
                if in_window:
                    m2 = in_window[0].get("maven2") or {}
                    g_id = str(m2.get("groupId") or "")
                    a_id = str(m2.get("artifactId") or art_hint)
                    qual = _extract_snapshot_qualifier(str(in_window[0].get("path") or ""), in_window[0])
                    comp_id, group_assets = _collect_group_assets(
                        nexus=nexus,
                        repo=repo,
                        group_id=g_id,
                        artifact_id=a_id,
                        version=ver_hint,
                        snapshot_qualifier=qual,
                        build_window=build_window,
                    )
                    if group_assets:
                        grouped[(repo, g_id, a_id, ver_hint, qual or "")] = (comp_id, group_assets)

    created_records: List[PublishedArtifactRecord] = []
    for (repo, group_id, artifact_id, version, qual), (comp_id, raw_assets) in grouped.items():
        serialized_assets = [_serialize_asset(a) for a in raw_assets]
        non_checksum_raw = [
            a for a in raw_assets
            if not _is_auxiliary_file(PurePosixPath(str(a.get("path") or "")).name)
        ] or raw_assets
        primary_raw = _choose_primary_asset(non_checksum_raw)
        primary_ser = _serialize_asset(primary_raw)
        resolved_ver = qual or _extract_snapshot_qualifier(primary_ser["path"], primary_raw) or version
        published_dt = _parse_iso_dt(primary_ser.get("last_modified")) or (
            datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc) if ts_ms else datetime.now(timezone.utc)
        )

        existing = (
            db.query(PublishedArtifactRecord)
            .filter(
                PublishedArtifactRecord.subscription_id == sub.id,
                PublishedArtifactRecord.pipeline_id == pipeline.id,
                PublishedArtifactRecord.branch == branch,
                PublishedArtifactRecord.build_number == build_num,
                PublishedArtifactRecord.repository == repo,
                PublishedArtifactRecord.group_id == group_id,
                PublishedArtifactRecord.artifact_id == artifact_id,
                PublishedArtifactRecord.version == version,
                PublishedArtifactRecord.primary_asset_id == primary_ser["id"],
            )
            .first()
        )
        if existing:
            created_records.append(existing)
            continue

        rec = PublishedArtifactRecord(
            subscription_id=sub.id,
            pipeline_id=pipeline.id,
            branch=branch,
            build_number=build_num,
            commit_sha=commit_sha,
            repository=repo,
            format=primary_ser["format"] or "maven2",
            group_id=group_id,
            artifact_id=artifact_id,
            version=version,
            resolved_version=resolved_ver,
            is_snapshot=version.endswith("-SNAPSHOT") or "snapshot" in repo.lower(),
            component_id=comp_id,
            asset_ids_json=[s["id"] for s in serialized_assets if s["id"]],
            primary_asset_id=primary_ser["id"],
            primary_artifact_name=primary_ser["name"],
            packaging=primary_ser["packaging"],
            file_size_bytes=primary_ser["file_size_bytes"],
            artifact_urls_json=[s["download_url"] for s in serialized_assets if s["download_url"]],
            primary_download_url=primary_ser["download_url"],
            checksums_json=primary_ser["checksum"],
            assets_json=serialized_assets,
            published_at=published_dt,
        )
        db.add(rec)
        created_records.append(rec)

    if created_records:
        db.commit()
        for r in created_records:
            db.refresh(r)

    return created_records


def _verify_record_in_nexus(
    nexus: NexusClient,
    record: PublishedArtifactRecord,
) -> Tuple[bool, Optional[Dict[str, Any]]]:
    try:
        if record.primary_asset_id:
            asset = nexus.get_asset(record.primary_asset_id)
            if asset:
                return True, asset
        if record.component_id:
            comp = nexus.get_component(record.component_id)
            if comp:
                return True, comp
        return False, None
    except HTTPException:
        return False, None


def serialize_artifact_record(
    record: PublishedArtifactRecord,
    nexus_service_url: str,
    pipeline_name: str,
    in_nexus: bool = True,
) -> Dict[str, Any]:
    return {
        "id": record.id,
        "subscription_id": record.subscription_id,
        "pipeline_id": record.pipeline_id,
        "pipeline_name": pipeline_name,
        "branch": record.branch,
        "build_number": record.build_number,
        "commit_sha": record.commit_sha,
        "repository": record.repository,
        "format": record.format,
        "group_id": record.group_id,
        "artifact_id": record.artifact_id,
        "version": record.version,
        "resolved_version": record.resolved_version or record.version,
        "is_snapshot": record.is_snapshot,
        "component_id": record.component_id,
        "primary_asset_id": record.primary_asset_id,
        "artifact_name": record.primary_artifact_name,
        "packaging": record.packaging,
        "file_size_bytes": record.file_size_bytes,
        "download_url": record.primary_download_url,
        "checksums": record.checksums_json or {},
        "related_files": record.assets_json or [],
        "published_at": record.published_at.isoformat() if record.published_at else record.created_at.isoformat(),
        "in_nexus": in_nexus,
        "nexus_ui_url": build_nexus_ui_url(
            nexus_service_url,
            repository=record.repository,
            group_id=record.group_id,
            artifact_id=record.artifact_id,
            version=record.version,
        ) if nexus_service_url else "",
    }


def _build_summary(items: List[Dict[str, Any]]) -> Dict[str, Any]:
    total = len(items)
    snapshots = sum(1 for i in items if i.get("is_snapshot"))
    releases = total - snapshots
    total_size = sum(int(i.get("file_size_bytes") or 0) for i in items)
    latest_ver = None
    if items:
        ordered = sorted(items, key=lambda x: x.get("published_at") or "", reverse=True)
        latest_ver = ordered[0].get("resolved_version") or ordered[0].get("version")
    return {
        "total_artifacts": total,
        "release_artifacts": releases,
        "snapshot_artifacts": snapshots,
        "total_size_bytes": total_size,
        "latest_version": latest_ver,
    }


def get_pipeline_build_artifacts_payload(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    build_number: Optional[int] = None,
) -> Dict[str, Any]:
    nexus_cfg = resolve_nexus_instance_optional(db, sub.id, require_active=False)
    has_publishing_stage = pipeline_has_artifact_publishing(pipeline, branch)

    builds_list: List[Dict[str, Any]] = []
    selected_build: Optional[Dict[str, Any]] = None
    build_details: Optional[Dict[str, Any]] = None
    j_client: Optional[JenkinsClient] = None
    try:
        j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=pipeline.jenkins_instance_id)
        j_client = JenkinsClient(j_cfg)
        is_mb = pipeline.pipeline_type == "Multibranch"
        builds_list = j_client.get_builds(pipeline.jenkins_job_path, branch=branch, is_multibranch=is_mb)
        target_num = build_number or (int(builds_list[0]["number"]) if builds_list else None)
        if target_num:
            selected_build = next((b for b in builds_list if int(b.get("number") or 0) == target_num), None)
            build_details = j_client.get_build_details(
                pipeline.jenkins_job_path, target_num, branch=branch, is_multibranch=is_mb
            )
            if not selected_build:
                selected_build = build_details
    except HTTPException:
        j_client = None

    nexus_client: Optional[NexusClient] = NexusClient(nexus_cfg) if nexus_cfg else None
    nexus_repos: List[Dict[str, Any]] = []
    nexus_available = False
    nexus_error: Optional[str] = None
    if nexus_client:
        try:
            nexus_repos = nexus_client.list_repositories()
            nexus_available = True
        except HTTPException as exc:
            nexus_error = exc.detail

    target_build_num = int((selected_build or {}).get("number") or build_number or 0)

    records: List[PublishedArtifactRecord] = []
    if target_build_num:
        records = (
            db.query(PublishedArtifactRecord)
            .filter(
                PublishedArtifactRecord.subscription_id == sub.id,
                PublishedArtifactRecord.pipeline_id == pipeline.id,
                PublishedArtifactRecord.branch == branch,
                PublishedArtifactRecord.build_number == target_build_num,
            )
            .order_by(PublishedArtifactRecord.published_at.desc())
            .all()
        )

    is_still_building = bool((selected_build or {}).get("building") or (build_details or {}).get("building"))
    if not records and target_build_num and not is_still_building and nexus_client and nexus_available and build_details and j_client:
        try:
            console_res = j_client.get_build_console(
                pipeline.jenkins_job_path,
                target_build_num,
                branch=branch,
                is_multibranch=(pipeline.pipeline_type == "Multibranch"),
                start=0,
            )
            records = _capture_build_artifacts_from_nexus(
                db=db,
                sub=sub,
                pipeline=pipeline,
                branch=branch,
                build_details=build_details,
                console_text=console_res.get("text") or "",
                nexus=nexus_client,
            )
        except HTTPException:
            pass

    nexus_url = nexus_cfg.service_url if nexus_cfg else ""
    serialized_items: List[Dict[str, Any]] = []
    for rec in records:
        in_nexus = True
        if nexus_available and nexus_client:
            in_nexus, _ = _verify_record_in_nexus(nexus_client, rec)
        elif not nexus_cfg or not nexus_available:
            in_nexus = False
        serialized_items.append(
            serialize_artifact_record(rec, nexus_url, pipeline.pipeline_name, in_nexus=in_nexus)
        )

    is_building = bool((selected_build or {}).get("building"))
    build_result = str((selected_build or {}).get("result") or "").upper()
    artifact_stage_failed = False
    artifact_stage_running = False
    for st in (build_details or {}).get("wfapi_stages") or []:
        sname = str(st.get("name") or "").lower()
        sstat = str(st.get("status") or "").upper()
        if any(tok in sname for tok in ("artifact", "nexus", "publish")):
            has_publishing_stage = True
            if sstat in ("FAILED", "ABORTED"):
                artifact_stage_failed = True
            elif sstat == "IN_PROGRESS":
                artifact_stage_running = True

    if not nexus_cfg:
        pub_state = "not_provisioned"
    elif not nexus_available and not serialized_items:
        pub_state = "nexus_unavailable"
    elif serialized_items:
        pub_state = "ready"
    elif not has_publishing_stage:
        pub_state = "not_configured"
    elif is_building or artifact_stage_running:
        pub_state = "in_progress"
    elif artifact_stage_failed or (target_build_num and build_result in ("FAILURE", "ABORTED")):
        pub_state = "failed"
    else:
        pub_state = "no_artifacts"

    commit_sha = (
        records[0].commit_sha
        if records and records[0].commit_sha
        else (extract_commit_sha(build_details, "") if build_details else None)
    )

    return {
        "pipeline_id": pipeline.id,
        "pipeline_name": pipeline.pipeline_name,
        "pipeline_type": pipeline.pipeline_type,
        "branch": branch,
        "publishing_state": pub_state,
        "has_publishing_stage": has_publishing_stage,
        "nexus": {
            "provisioned": bool(nexus_cfg),
            "available": nexus_available,
            "status": "ACTIVE" if nexus_available else ("UNAVAILABLE" if nexus_cfg else "NOT_PROVISIONED"),
            "service_url": nexus_url,
            "ui_url": build_nexus_ui_url(
                nexus_url,
                repository=(
                    serialized_items[0]["repository"]
                    if serialized_items
                    else next(
                        (r for r in _configured_nexus_repos(pipeline, branch) if any(nr.get("name") == r for nr in nexus_repos)),
                        next((nr.get("name") for nr in nexus_repos if nr.get("name") == "maven-snapshots"), None),
                    )
                ),
            ) if nexus_url else "",
            "error": nexus_error,
            "repositories": [
                {
                    "name": r.get("name"),
                    "format": r.get("format"),
                    "type": r.get("type"),
                }
                for r in nexus_repos
                if r.get("format") in ("maven2", "npm", "pypi", "raw", None)
            ],
        },
        "builds": [
            {
                "number": b.get("number"),
                "result": b.get("result"),
                "building": bool(b.get("building")),
                "timestamp": b.get("timestamp"),
                "duration": b.get("duration"),
            }
            for b in builds_list
        ],
        "selected_build": (
            {
                "number": target_build_num,
                "result": build_result or None,
                "building": is_building,
                "timestamp": (selected_build or {}).get("timestamp"),
                "duration": (selected_build or {}).get("duration"),
                "commit_sha": commit_sha,
            }
            if target_build_num
            else None
        ),
        "summary": _build_summary(serialized_items),
        "artifacts": serialized_items,
    }


def get_artifact_version_history(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    record: PublishedArtifactRecord,
) -> List[Dict[str, Any]]:
    nexus_cfg = resolve_nexus_instance_optional(db, sub.id, require_active=False)
    if not nexus_cfg:
        return []
    nexus = NexusClient(nexus_cfg)

    db_rows = (
        db.query(PublishedArtifactRecord)
        .filter(
            PublishedArtifactRecord.subscription_id == sub.id,
            PublishedArtifactRecord.pipeline_id == pipeline.id,
            PublishedArtifactRecord.branch == record.branch,
            PublishedArtifactRecord.group_id == record.group_id,
            PublishedArtifactRecord.artifact_id == record.artifact_id,
        )
        .order_by(PublishedArtifactRecord.build_number.desc())
        .all()
    )
    build_by_version: Dict[str, PublishedArtifactRecord] = {}
    for row in db_rows:
        if row.resolved_version:
            build_by_version.setdefault(row.resolved_version, row)
        build_by_version.setdefault(row.version, row)

    try:
        comps = nexus.search_all_components(
            group=record.group_id or None,
            name=record.artifact_id or None,
        )
    except HTTPException:
        comps = []

    history: List[Dict[str, Any]] = []
    seen_keys = set()
    for comp in comps:
        comp_repo = str(comp.get("repository") or "")
        comp_ver = str(comp.get("version") or "")
        comp_id = str(comp.get("id") or "")
        comp_assets = comp.get("assets") if isinstance(comp.get("assets"), list) else []
        if not comp_assets and comp_id:
            full_c = nexus.get_component(comp_id)
            if full_c:
                comp_assets = full_c.get("assets") or []

        comp_assets = [
            a for a in comp_assets
            if not PurePosixPath(str(a.get("path") or "")).name.lower().startswith("maven-metadata.xml")
        ]
        non_aux = [
            a for a in comp_assets
            if not _is_auxiliary_file(PurePosixPath(str(a.get("path") or "")).name)
        ] or comp_assets
        if not non_aux:
            continue

        groups: Dict[str, List[Dict[str, Any]]] = {}
        for a in non_aux:
            q = _extract_snapshot_qualifier(str(a.get("path") or ""), a) or comp_ver
            groups.setdefault(q, []).append(a)

        for ver_key, assets_grp in groups.items():
            dedup_key = (comp_repo, ver_key)
            if dedup_key in seen_keys:
                continue
            seen_keys.add(dedup_key)
            primary = _choose_primary_asset(assets_grp)
            p_ser = _serialize_asset(primary)
            matched_row = build_by_version.get(ver_key) or build_by_version.get(comp_ver)
            is_snap = comp_ver.endswith("-SNAPSHOT") or "snapshot" in comp_repo.lower()
            history.append(
                {
                    "version": ver_key,
                    "base_version": comp_ver,
                    "is_snapshot": is_snap,
                    "repository": comp_repo,
                    "published_at": p_ser.get("last_modified")
                    or (matched_row.published_at.isoformat() if matched_row and matched_row.published_at else None),
                    "build_number": matched_row.build_number if matched_row else None,
                    "commit_sha": matched_row.commit_sha if matched_row else None,
                    "primary_asset_id": p_ser["id"],
                    "artifact_name": p_ser["name"],
                    "file_size_bytes": p_ser["file_size_bytes"],
                    "download_url": p_ser["download_url"],
                    "nexus_ui_url": build_nexus_ui_url(
                        nexus_cfg.service_url,
                        repository=comp_repo,
                        group_id=record.group_id,
                        artifact_id=record.artifact_id,
                        version=comp_ver,
                    ),
                }
            )

    history.sort(key=lambda item: item.get("published_at") or "", reverse=True)
    return history
