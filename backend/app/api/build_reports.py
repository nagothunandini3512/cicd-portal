from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.build_reports import (
    BuildExecutionSnapshot,
    BuildSonarQubeIssue,
    BuildSonarQubeReport,
)
from app.models.pipeline import Pipeline, PipelineExecutionRecord
from app.models.subscription import Subscription
from app.security import require_active_subscription
from app.services.instance_resolver import (
    resolve_jenkins_instance,
    resolve_sonarqube_instance_optional,
)
from app.services.jenkins_service import JenkinsClient
from app.services.sonarqube_collector import (
    SonarQubeClient,
    collect_sonarqube_reports_for_build,
    extract_configured_sonar_steps,
    fetch_sonarqube_file_source,
    get_effective_stages_for_branch,
    get_sonarqube_history_for_branch,
)
from app.workers.sonarqube_worker import enqueue_sonarqube_collection

router = APIRouter(tags=["BuildReports"])


def _get_owned_pipeline(db: Session, sub: Subscription, pipeline_id: str) -> Pipeline:
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    return p


def _resolve_target_branch(pipeline: Pipeline, branch: Optional[str]) -> str:
    if branch and branch.strip():
        return branch.strip()
    bcfg = pipeline.branch_configuration or {}
    pcfg = pipeline.pipeline_configuration or {}
    if pipeline.pipeline_type == "Multibranch":
        selected = bcfg.get("selectedBranches") or []
        if selected:
            return str(selected[0])
    return str(bcfg.get("branch") or pcfg.get("singleBranch") or "main")


def _normalize_jenkins_status(details: Dict[str, Any]) -> str:
    if details.get("building"):
        return "Running"
    res = str(details.get("result") or "").upper()
    if res == "SUCCESS":
        return "Success"
    if res == "ABORTED":
        return "Aborted"
    if res in ("FAILURE", "UNSTABLE"):
        return "Failed"
    return res.title() if res else "Pending"


def _ensure_build_snapshot(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    build_number: int,
    refresh: bool = False,
) -> tuple[BuildExecutionSnapshot, Optional[Dict[str, Any]], Optional[str]]:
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

    stages_cfg = get_effective_stages_for_branch(pipeline, branch)
    configured_scans, _ = extract_configured_sonar_steps(pipeline, branch)
    cfg_has_sonar = len(configured_scans) > 0 or any(
        str(s.get("type") or "") in ("SonarQubeScan", "QualityGate")
        for st in stages_cfg
        for s in (st.get("steps") or [])
        if s.get("enabled") is not False
    )

    if snap and not refresh and snap.status not in ("Running", "Pending"):
        return snap, {
            "number": snap.build_number,
            "building": False,
            "result": (
                "SUCCESS"
                if snap.status == "Success"
                else ("ABORTED" if snap.status == "Aborted" else "FAILURE")
            ),
            "timestamp": int(snap.started_at.timestamp() * 1000) if snap.started_at else None,
            "duration": snap.duration_ms,
            "url": snap.jenkins_build_url,
            "commit_id": snap.commit_id,
            "commit_message": snap.commit_message,
            "commit_author": snap.commit_author,
            "wfapi_stages": snap.wfapi_stages_json or [],
            "artifacts": snap.artifacts_index_json or [],
        }, None

    build_details: Optional[Dict[str, Any]] = None
    console_text: Optional[str] = None
    try:
        j_cfg = resolve_jenkins_instance(
            db, sub.id, expected_instance_id=pipeline.jenkins_instance_id, require_active=False
        )
        client = JenkinsClient(j_cfg)
        is_mb = pipeline.pipeline_type == "Multibranch"
        build_details = client.get_build_details(
            pipeline.jenkins_job_path, build_number, branch=branch, is_multibranch=is_mb
        )
        try:
            console_text = client.get_build_console(
                pipeline.jenkins_job_path, build_number, branch=branch, is_multibranch=is_mb, start=0
            ).get("text")
        except Exception:
            console_text = None
    except HTTPException:
        if snap:
            return snap, None, None
        raise
    except Exception as exc:
        if snap:
            return snap, None, None
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Failed to fetch Jenkins build #{build_number}: {exc}",
        )

    artifacts = build_details.get("artifacts") or []
    art_paths = [str(a.get("relativePath") or "") for a in artifacts]
    art_has_sonar = any(".devforge/reports/sonar/" in p or p.endswith("report-task.txt") for p in art_paths)

    if not snap:
        snap = BuildExecutionSnapshot(
            subscription_id=sub.id,
            pipeline_id=pipeline.id,
            branch=branch,
            build_number=build_number,
        )
        db.add(snap)

    ts_ms = build_details.get("timestamp")
    dur_ms = int(build_details.get("duration") or 0)
    started_dt = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc) if ts_ms else None
    ended_dt = (
        datetime.fromtimestamp((ts_ms + dur_ms) / 1000.0, tz=timezone.utc)
        if ts_ms and dur_ms and not build_details.get("building")
        else None
    )

    causes = [
        c
        for a in (build_details.get("actions") or [])
        if isinstance(a, dict)
        for c in (a.get("causes") or [])
        if isinstance(c, dict)
    ]
    trigger_desc = str(causes[0].get("shortDescription") or "") if causes else ""
    triggered_by = str(causes[0].get("userName") or "jenkins") if causes else "jenkins"
    trigger_type = "Webhook" if "push" in trigger_desc.lower() or "github" in trigger_desc.lower() else "Manual"

    snap.commit_id = build_details.get("commit_id") or snap.commit_id
    snap.commit_message = build_details.get("commit_message") or snap.commit_message
    snap.commit_author = build_details.get("commit_author") or snap.commit_author
    snap.trigger_type = trigger_type
    snap.triggered_by = triggered_by
    snap.status = _normalize_jenkins_status(build_details)
    snap.duration_ms = dur_ms
    snap.started_at = started_dt
    snap.ended_at = ended_dt
    snap.jenkins_build_url = build_details.get("url")
    snap.has_sonarqube = bool(cfg_has_sonar or art_has_sonar)
    snap.steps_config_json = stages_cfg
    snap.wfapi_stages_json = build_details.get("wfapi_stages") or []
    snap.artifacts_index_json = artifacts

    exec_rec = (
        db.query(PipelineExecutionRecord)
        .filter(
            PipelineExecutionRecord.subscription_id == sub.id,
            PipelineExecutionRecord.pipeline_id == pipeline.id,
            PipelineExecutionRecord.branch == branch,
            PipelineExecutionRecord.build_number == build_number,
        )
        .first()
    )
    if exec_rec:
        exec_rec.status = snap.status
        exec_rec.duration_ms = snap.duration_ms
        exec_rec.commit_id = snap.commit_id or exec_rec.commit_id
        exec_rec.commit_message = snap.commit_message or exec_rec.commit_message
        if snap.ended_at:
            exec_rec.ended_at = snap.ended_at
        snap.execution_record_id = exec_rec.id

    db.commit()
    db.refresh(snap)
    return snap, build_details, console_text


def _serialize_sonar_report(r: BuildSonarQubeReport, sonar_base_url: str = "") -> Dict[str, Any]:
    ov = r.overall_metrics_json or (r.overview_json or {}).get("overall") or {}
    nc = r.new_code_metrics_json or (r.overview_json or {}).get("new_code") or {}
    isum = r.issue_summary_json or (r.overview_json or {}).get("issue_summary") or {}
    dash_url = r.dashboard_url
    if not dash_url and sonar_base_url and r.project_key:
        dash_url = f"{sonar_base_url.rstrip('/')}/dashboard?id={quote(r.project_key, safe='')}"
        if r.supports_branches and r.sonar_branch:
            dash_url += f"&branch={quote(r.sonar_branch, safe='')}"

    is_latest = bool((r.overview_json or {}).get("is_currently_latest_in_sonarqube", False))
    return {
        "id": r.id,
        "pipeline_id": r.pipeline_id,
        "pipeline_type": r.pipeline_type,
        "branch": r.branch,
        "sonar_branch": r.sonar_branch,
        "build_number": r.build_number,
        "commit_id": r.commit_id,
        "jenkins_build_url": r.jenkins_build_url,
        "step_key": r.step_key,
        "scan_step_id": r.scan_step_id,
        "step_index": r.step_index,
        "step_name": r.step_name,
        "collection_status": r.collection_status,
        "scanner_status": r.scanner_status,
        "qg_status": r.qg_status,
        "qg_name": r.qg_name,
        "abort_pipeline_on_qg_fail": r.abort_pipeline_on_qg_fail,
        "project_key": r.project_key,
        "project_name": r.project_name,
        "ce_task_id": r.ce_task_id,
        "analysis_id": r.analysis_id,
        "dashboard_url": dash_url,
        "native_ui_shows_latest_notice": not is_latest,
        "attribution_source": r.attribution_source,
        "is_snapshot_complete": r.is_snapshot_complete,
        "sonarqube_version": r.sonarqube_version,
        "sonarqube_edition": r.sonarqube_edition,
        "supports_branches": r.supports_branches,
        "supports_new_code": r.supports_new_code,
        "analyzed_at": r.analyzed_at.isoformat() if r.analyzed_at else None,
        "duration_ms": r.duration_ms,
        "error_detail": r.error_detail,
        "overall_metrics": ov,
        "new_code_metrics": nc,
        "issue_summary": isum,
        "overview": r.overview_json or {},
        "qg_conditions": r.qg_conditions_json or [],
        "measures": r.measures_json or {},
        "issues_meta": r.issues_json or {},
        "hotspots": r.hotspots_json or {"total": 0, "to_review": 0, "reviewed": 0, "items": []},
        "coverage_tree": r.coverage_tree_json or {"summary": {}, "directories": []},
        "code_tree": r.code_tree_json or {"total_files": 0, "files": []},
        "rules_cache": r.rules_cache_json or {},
        "collected_at": r.collected_at.isoformat() if r.collected_at else None,
        "updated_at": r.updated_at.isoformat() if r.updated_at else None,
    }


def _determine_ui_state(
    configured_steps: List[Dict[str, Any]],
    snap: BuildExecutionSnapshot,
    selected: Optional[Dict[str, Any]],
) -> str:
    if not configured_steps and not selected:
        return "NO_STEP_CONFIGURED"
    if not selected:
        if snap.status == "Aborted":
            return "ABORTED_BEFORE_SCAN"
        if snap.status == "Running":
            return "PROCESSING"
        return "NOT_EXECUTED"

    cs = str(selected.get("collection_status") or "").upper()
    if cs == "READY":
        return "READY"
    if cs == "PARTIAL":
        return "PARTIAL_DATA"
    if cs == "PROCESSING":
        return "PROCESSING"
    if cs == "ABORTED_BEFORE_SCAN":
        return "ABORTED_BEFORE_SCAN"
    if cs == "NOT_EXECUTED":
        return "NOT_EXECUTED"
    if cs == "UNREACHABLE":
        return "UNREACHABLE"
    if cs == "HISTORICAL_UNAVAILABLE":
        return "HISTORICAL_UNAVAILABLE"
    if cs == "FAILED":
        return "FAILED"
    return "NOT_EXECUTED"


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/summary")
def get_build_summary(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    refresh: bool = Query(False),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = _get_owned_pipeline(db, sub, pipeline_id)
    target_branch = _resolve_target_branch(pipeline, branch)
    snap, build_details, console_text = _ensure_build_snapshot(
        db, sub, pipeline, target_branch, build_number, refresh=refresh
    )

    sonar_rows = (
        db.query(BuildSonarQubeReport)
        .filter(
            BuildSonarQubeReport.subscription_id == sub.id,
            BuildSonarQubeReport.pipeline_id == pipeline.id,
            BuildSonarQubeReport.branch == target_branch,
            BuildSonarQubeReport.build_number == build_number,
        )
        .order_by(BuildSonarQubeReport.step_index.asc())
        .all()
    )

    if (snap.has_sonarqube and (not sonar_rows or refresh)) and build_details is not None:
        sonar_rows = collect_sonarqube_reports_for_build(
            db, sub, pipeline, target_branch, build_number, build_details, console_text, force_refresh=refresh
        )

    has_sonar = bool(snap.has_sonarqube or sonar_rows)

    return {
        "pipeline_id": pipeline.id,
        "pipeline_name": pipeline.pipeline_name,
        "pipeline_type": pipeline.pipeline_type,
        "repository_url": pipeline.repository_url,
        "branch": target_branch,
        "build_number": build_number,
        "commit_id": snap.commit_id,
        "commit_message": snap.commit_message,
        "commit_author": snap.commit_author,
        "trigger_type": snap.trigger_type,
        "triggered_by": snap.triggered_by,
        "status": snap.status,
        "duration_ms": snap.duration_ms,
        "started_at": snap.started_at.isoformat() if snap.started_at else None,
        "ended_at": snap.ended_at.isoformat() if snap.ended_at else None,
        "jenkins_build_url": snap.jenkins_build_url,
        "has_sonarqube": has_sonar,
        "stages_config": snap.steps_config_json or [],
        "wfapi_stages": snap.wfapi_stages_json or [],
        "sonarqube_summary": [
            {
                "step_key": r.step_key,
                "step_name": r.step_name,
                "collection_status": r.collection_status,
                "scanner_status": r.scanner_status,
                "qg_status": r.qg_status,
                "project_key": r.project_key,
            }
            for r in sonar_rows
        ],
    }


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/sonarqube")
def get_build_sonarqube_report(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    refresh: bool = Query(False),
    step_key: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = _get_owned_pipeline(db, sub, pipeline_id)
    target_branch = _resolve_target_branch(pipeline, branch)
    configured_steps, _ = extract_configured_sonar_steps(pipeline, target_branch)

    snap, build_details, console_text = _ensure_build_snapshot(
        db, sub, pipeline, target_branch, build_number, refresh=refresh
    )
    reports = collect_sonarqube_reports_for_build(
        db, sub, pipeline, target_branch, build_number, build_details, console_text, force_refresh=refresh
    )

    if any(r.collection_status == "PROCESSING" for r in reports):
        enqueue_sonarqube_collection(sub.id, pipeline.id, target_branch, build_number, force_refresh=False)

    sonar_cfg = resolve_sonarqube_instance_optional(db, sub.id, require_active=False)
    sonar_url = sonar_cfg.service_url if sonar_cfg else ""
    serialized = [_serialize_sonar_report(r, sonar_base_url=sonar_url) for r in reports]
    selected = (
        next((item for item in serialized if item["step_key"] == step_key), None)
        if step_key
        else (serialized[0] if serialized else None)
    )

    ui_state = _determine_ui_state(configured_steps, snap, selected)
    return {
        "pipeline_id": pipeline.id,
        "pipeline_name": pipeline.pipeline_name,
        "pipeline_type": pipeline.pipeline_type,
        "branch": target_branch,
        "build_number": build_number,
        "ui_state": ui_state,
        "has_sonarqube": bool(snap.has_sonarqube or serialized or configured_steps),
        "configured_scan_steps": configured_steps,
        "jenkins_build": {
            "number": snap.build_number,
            "status": snap.status,
            "duration_ms": snap.duration_ms,
            "started_at": snap.started_at.isoformat() if snap.started_at else None,
            "ended_at": snap.ended_at.isoformat() if snap.ended_at else None,
            "commit_id": snap.commit_id,
            "commit_message": snap.commit_message,
            "triggered_by": snap.triggered_by,
            "url": snap.jenkins_build_url,
        },
        "sonarqube_instance": {
            "configured": bool(sonar_cfg),
            "service_url": sonar_url,
            "version": (selected or {}).get("sonarqube_version") or (sonar_cfg.version if sonar_cfg else None),
            "edition": (selected or {}).get("sonarqube_edition") or "community",
            "supports_branches": bool((selected or {}).get("supports_branches", False)),
            "reachable": ui_state != "UNREACHABLE" if sonar_cfg else False,
        },
        "steps": serialized,
        "selected_report": selected,
    }


@router.post("/api/pipelines/{pipeline_id}/builds/{build_number}/sonarqube/refresh")
def refresh_build_sonarqube_report(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = _get_owned_pipeline(db, sub, pipeline_id)
    target_branch = _resolve_target_branch(pipeline, branch)
    snap, build_details, console_text = _ensure_build_snapshot(
        db, sub, pipeline, target_branch, build_number, refresh=True
    )
    reports = collect_sonarqube_reports_for_build(
        db, sub, pipeline, target_branch, build_number, build_details, console_text, force_refresh=True
    )
    task_id = None
    if any(r.collection_status == "PROCESSING" for r in reports):
        task_id = enqueue_sonarqube_collection(sub.id, pipeline.id, target_branch, build_number, force_refresh=True)
    sonar_cfg = resolve_sonarqube_instance_optional(db, sub.id, require_active=False)
    sonar_url = sonar_cfg.service_url if sonar_cfg else ""
    serialized = [_serialize_sonar_report(r, sonar_base_url=sonar_url) for r in reports]
    return {
        "pipeline_id": pipeline.id,
        "branch": target_branch,
        "build_number": build_number,
        "task_id": task_id,
        "steps": serialized,
        "selected_report": serialized[0] if serialized else None,
    }


def _find_report_for_build(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    build_number: int,
    step_key: Optional[str] = None,
) -> BuildSonarQubeReport:
    q = db.query(BuildSonarQubeReport).filter(
        BuildSonarQubeReport.subscription_id == sub.id,
        BuildSonarQubeReport.pipeline_id == pipeline.id,
        BuildSonarQubeReport.branch == branch,
        BuildSonarQubeReport.build_number == build_number,
    )
    if step_key:
        q = q.filter(BuildSonarQubeReport.step_key == step_key)
    report = q.order_by(BuildSonarQubeReport.step_index.asc()).first()
    if not report:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SonarQube build report not found.")
    return report


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/sonarqube/issues")
def list_build_sonarqube_issues(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    step_key: Optional[str] = Query(None),
    q: Optional[str] = Query(None),
    severity: Optional[str] = Query(None),
    issue_type: Optional[str] = Query(None),
    software_quality: Optional[str] = Query(None),
    issue_status: Optional[str] = Query(None, alias="status"),
    file_path: Optional[str] = Query(None),
    rule: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=100),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = _get_owned_pipeline(db, sub, pipeline_id)
    target_branch = _resolve_target_branch(pipeline, branch)
    report = _find_report_for_build(db, sub, pipeline, target_branch, build_number, step_key=step_key)

    issues_meta = report.issues_json or {}
    if issues_meta.get("available") is False:
        return {
            "available": False,
            "unavailable_reason": issues_meta.get("unavailable_reason")
            or "SonarQube analysis results are not available for this historical build.",
            "total": 0,
            "page": page,
            "page_size": page_size,
            "items": [],
            "facets": {"severities": [], "types": [], "software_qualities": [], "statuses": [], "rules": []},
            "rules_cache": report.rules_cache_json or {},
        }

    base_q = db.query(BuildSonarQubeIssue).filter(
        BuildSonarQubeIssue.report_id == report.id,
        BuildSonarQubeIssue.subscription_id == sub.id,
    )

    # Facets across unfiltered build issues
    all_rows_for_facets = base_q.with_entities(
        BuildSonarQubeIssue.severity,
        BuildSonarQubeIssue.issue_type,
        BuildSonarQubeIssue.software_quality,
        BuildSonarQubeIssue.status,
        BuildSonarQubeIssue.rule,
    ).all()
    facets = {
        "severities": sorted({r[0] for r in all_rows_for_facets if r[0]}),
        "types": sorted({r[1] for r in all_rows_for_facets if r[1]}),
        "software_qualities": sorted({r[2] for r in all_rows_for_facets if r[2]}),
        "statuses": sorted({r[3] for r in all_rows_for_facets if r[3]}),
        "rules": sorted({r[4] for r in all_rows_for_facets if r[4]}),
    }

    filtered = base_q
    if severity:
        filtered = filtered.filter(BuildSonarQubeIssue.severity == severity.upper())
    if issue_type:
        filtered = filtered.filter(BuildSonarQubeIssue.issue_type == issue_type.upper())
    if software_quality:
        filtered = filtered.filter(BuildSonarQubeIssue.software_quality == software_quality.upper())
    if issue_status:
        filtered = filtered.filter(BuildSonarQubeIssue.status == issue_status.upper())
    if file_path:
        filtered = filtered.filter(BuildSonarQubeIssue.file_path.ilike(f"%{file_path.strip()}%"))
    if rule:
        filtered = filtered.filter(BuildSonarQubeIssue.rule == rule.strip())
    if q and q.strip():
        term = f"%{q.strip()}%"
        filtered = filtered.filter(
            or_(
                BuildSonarQubeIssue.message.ilike(term),
                BuildSonarQubeIssue.file_path.ilike(term),
                BuildSonarQubeIssue.rule.ilike(term),
            )
        )

    total = filtered.count()
    rows = (
        filtered.order_by(BuildSonarQubeIssue.severity.asc(), BuildSonarQubeIssue.file_path.asc(), BuildSonarQubeIssue.line.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )

    sonar_cfg = resolve_sonarqube_instance_optional(db, sub.id, require_active=False)
    sonar_url = sonar_cfg.service_url if sonar_cfg else ""
    rules_cache = report.rules_cache_json or {}

    items = []
    for row in rows:
        issue_url = None
        if sonar_url and report.project_key:
            issue_url = f"{sonar_url.rstrip('/')}/project/issues?id={quote(report.project_key, safe='')}&open={quote(row.issue_key, safe='')}"
            if report.supports_branches and report.sonar_branch:
                issue_url += f"&branch={quote(report.sonar_branch, safe='')}"
        items.append(
            {
                "issue_key": row.issue_key,
                "rule": row.rule,
                "rule_details": rules_cache.get(row.rule),
                "severity": row.severity,
                "issue_type": row.issue_type,
                "software_quality": row.software_quality,
                "impact_severity": row.impact_severity,
                "status": row.status,
                "resolution": row.resolution,
                "component": row.component,
                "file_path": row.file_path,
                "line": row.line,
                "message": row.message,
                "effort": row.effort,
                "debt": row.debt,
                "author": row.author,
                "creation_date": row.creation_date,
                "tags": row.tags_json or [],
                "flows": row.flows_json or [],
                "text_range": row.text_range_json or {},
                "sonarqube_url": issue_url,
            }
        )

    return {
        "available": True,
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": items,
        "facets": facets,
        "rules_cache": rules_cache,
    }


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/sonarqube/rules/{rule_key:path}")
def get_build_sonarqube_rule_detail(
    pipeline_id: str,
    build_number: int,
    rule_key: str,
    branch: Optional[str] = Query(None),
    step_key: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = _get_owned_pipeline(db, sub, pipeline_id)
    target_branch = _resolve_target_branch(pipeline, branch)
    report = _find_report_for_build(db, sub, pipeline, target_branch, build_number, step_key=step_key)

    cache = dict(report.rules_cache_json or {})
    if rule_key in cache:
        return cache[rule_key]

    sonar_cfg = resolve_sonarqube_instance_optional(db, sub.id, require_active=False)
    if not sonar_cfg:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="SonarQube instance unavailable.")
    detail = SonarQubeClient(sonar_cfg).get_rule_details(rule_key)
    if not detail:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SonarQube rule details not found.")
    formatted = {
        "key": rule_key,
        "name": detail.get("name"),
        "severity": detail.get("severity"),
        "type": detail.get("type"),
        "langName": detail.get("langName"),
        "htmlDesc": detail.get("htmlDesc"),
        "mdDesc": detail.get("mdDesc"),
        "descriptionSections": detail.get("descriptionSections") or [],
        "remediationFuncDescription": detail.get("remFnType"),
        "sysTags": detail.get("sysTags") or [],
        "tags": detail.get("tags") or [],
    }
    cache[rule_key] = formatted
    report.rules_cache_json = cache
    db.commit()
    return formatted


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/sonarqube/hotspots")
def list_build_sonarqube_hotspots(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    step_key: Optional[str] = Query(None),
    hotspot_status: Optional[str] = Query(None, alias="status"),
    category: Optional[str] = Query(None),
    q: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=100),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = _get_owned_pipeline(db, sub, pipeline_id)
    target_branch = _resolve_target_branch(pipeline, branch)
    report = _find_report_for_build(db, sub, pipeline, target_branch, build_number, step_key=step_key)

    hs_data = report.hotspots_json or {}
    if hs_data.get("available") is False:
        return {
            "available": False,
            "unavailable_reason": hs_data.get("unavailable_reason")
            or "Security Hotspots are not available for this historical build.",
            "total": hs_data.get("total"),
            "reviewed": hs_data.get("reviewed"),
            "to_review": hs_data.get("to_review"),
            "security_review_rating": hs_data.get("security_review_rating"),
            "page": page,
            "page_size": page_size,
            "items": [],
        }

    items: List[Dict[str, Any]] = list(hs_data.get("items") or [])
    if hotspot_status:
        items = [h for h in items if str(h.get("status") or "").upper() == hotspot_status.upper()]
    if category:
        items = [h for h in items if str(h.get("security_category") or "").lower() == category.lower()]
    if q and q.strip():
        term = q.strip().lower()
        items = [
            h
            for h in items
            if term in str(h.get("message") or "").lower()
            or term in str(h.get("file_path") or "").lower()
            or term in str(h.get("security_category") or "").lower()
        ]

    start = (page - 1) * page_size
    paged = items[start : start + page_size]

    sonar_cfg = resolve_sonarqube_instance_optional(db, sub.id, require_active=False)
    sonar_url = sonar_cfg.service_url if sonar_cfg else ""
    for h in paged:
        if sonar_url and report.project_key and h.get("key"):
            h_url = f"{sonar_url.rstrip('/')}/security_hotspots?id={quote(report.project_key, safe='')}&hotspots={quote(str(h['key']), safe='')}"
            if report.supports_branches and report.sonar_branch:
                h_url += f"&branch={quote(report.sonar_branch, safe='')}"
            h["sonarqube_url"] = h_url

    return {
        "available": True,
        "total": hs_data.get("total", len(items)),
        "filtered_total": len(items),
        "reviewed": hs_data.get("reviewed"),
        "to_review": hs_data.get("to_review"),
        "security_review_rating": hs_data.get("security_review_rating"),
        "page": page,
        "page_size": page_size,
        "items": paged,
        "categories": sorted({str(h.get("security_category") or "") for h in (hs_data.get("items") or []) if h.get("security_category")}),
    }


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/sonarqube/source")
def get_build_sonarqube_file_source(
    pipeline_id: str,
    build_number: int,
    component_key: str = Query(..., min_length=1),
    branch: Optional[str] = Query(None),
    step_key: Optional[str] = Query(None),
    from_line: int = Query(1, ge=1),
    to_line: int = Query(200, ge=1),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = _get_owned_pipeline(db, sub, pipeline_id)
    target_branch = _resolve_target_branch(pipeline, branch)
    report = _find_report_for_build(db, sub, pipeline, target_branch, build_number, step_key=step_key)
    try:
        return fetch_sonarqube_file_source(
            db, sub, report, component_key, from_line=from_line, to_line=to_line
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))


@router.get("/api/pipelines/{pipeline_id}/sonarqube/history")
def get_pipeline_sonarqube_history(
    pipeline_id: str,
    branch: Optional[str] = Query(None),
    step_key: Optional[str] = Query(None),
    limit: int = Query(30, ge=1, le=100),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = _get_owned_pipeline(db, sub, pipeline_id)
    target_branch = _resolve_target_branch(pipeline, branch)
    return get_sonarqube_history_for_branch(
        db=db,
        sub=sub,
        pipeline=pipeline,
        branch=target_branch,
        step_key=step_key,
        limit=limit,
    )
