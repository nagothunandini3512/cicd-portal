from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from app.models.build_reports import BuildExecutionSnapshot, BuildSonarQubeReport
from app.models.pipeline import GitHubConnection, Pipeline
from app.models.subscription import Subscription
from app.services.ai.sanitizer import sanitize_dict
from app.services.credential_service import retrieve_secret
from app.services.github_service import get_repository_file_content, parse_github_owner_repo
from app.services.sonarqube_collector import (
    collect_sonarqube_reports_for_build,
    fetch_sonarqube_file_source,
)


def _component_to_repo_path(component_key: str) -> str:
    # SonarQube component keys usually look like "<projectKey>:<relative/path/to/File.java>"
    if ":" in component_key:
        return component_key.split(":", 1)[1].lstrip("/")
    return component_key.lstrip("/")


def fetch_sonarqube_context(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    build_number: Optional[int] = None,
    issue_key: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Retrieves build-pinned SonarQube metrics, quality gate conditions, issues, and
    commit-pinned source code. Never silently substitutes latest scan results for historical builds.
    """
    query = db.query(BuildSonarQubeReport).filter(
        BuildSonarQubeReport.subscription_id == sub.id,
        BuildSonarQubeReport.pipeline_id == pipeline.id,
        BuildSonarQubeReport.branch == branch,
    )
    if build_number is not None:
        query = query.filter(BuildSonarQubeReport.build_number == build_number)
    else:
        query = query.order_by(BuildSonarQubeReport.build_number.desc())

    reports: List[BuildSonarQubeReport] = query.all()

    if not reports and build_number is not None:
        # Check if snapshot is latest build before collecting live from SonarQube
        latest_snap = (
            db.query(BuildExecutionSnapshot)
            .filter(
                BuildExecutionSnapshot.subscription_id == sub.id,
                BuildExecutionSnapshot.pipeline_id == pipeline.id,
                BuildExecutionSnapshot.branch == branch,
            )
            .order_by(BuildExecutionSnapshot.build_number.desc())
            .first()
        )
        is_latest_or_current = latest_snap is None or latest_snap.build_number == build_number
        if is_latest_or_current:
            try:
                reports = collect_sonarqube_reports_for_build(
                    db, sub, pipeline, branch, build_number, build_details=None, console_text=None
                )
            except Exception:
                reports = []

    if not reports:
        return {
            "available": False,
            "historical_snapshot_missing": True,
            "pipeline_id": pipeline.id,
            "branch": branch,
            "build_number": build_number,
            "message": (
                f"Historical SonarQube analysis snapshot for build #{build_number} on branch '{branch}' is unavailable. "
                "Per platform safety rules, the latest SonarQube project status is not substituted."
                if build_number is not None
                else "No SonarQube reports recorded for this pipeline yet."
            ),
        }

    report = reports[0]
    issues = list((report.issues_json or {}).get("items") or [])
    selected_issue = None
    if issue_key:
        selected_issue = next((i for i in issues if str(i.get("key")) == issue_key), None)

    target_issues = [selected_issue] if selected_issue else issues[:20]

    # Fetch source code pinned to the build's commit SHA when available
    affected_sources: List[Dict[str, Any]] = []
    commit_ref = report.commit_id or branch
    if target_issues and pipeline.github_connection_id and pipeline.repository_url:
        gh_conn = (
            db.query(GitHubConnection)
            .filter(
                GitHubConnection.id == pipeline.github_connection_id,
                GitHubConnection.subscription_id == sub.id,
            )
            .first()
        )
        if gh_conn:
            try:
                token = retrieve_secret(db, sub.id, gh_conn.credential_reference).get("access_token") or ""
                owner, repo = parse_github_owner_repo(pipeline.repository_url)
                seen_comps = set()
                for iss in target_issues[:4]:
                    comp = str(iss.get("component") or "")
                    if not comp or comp in seen_comps:
                        continue
                    seen_comps.add(comp)
                    rel_path = _component_to_repo_path(comp)
                    try:
                        file_data = get_repository_file_content(token, owner, repo, rel_path, ref=commit_ref)
                        affected_sources.append(
                            {
                                "path": rel_path,
                                "ref": commit_ref,
                                "sha": file_data.get("sha"),
                                "content": (file_data.get("content") or "")[:6000],
                            }
                        )
                    except Exception:
                        try:
                            sq_src = fetch_sonarqube_file_source(db, sub, report, comp)
                            lines = "\n".join(
                                f"{ln.get('line')}: {ln.get('code', '')}"
                                for ln in (sq_src.get("sources") or [])[:150]
                            )
                            if lines:
                                affected_sources.append(
                                    {"path": rel_path, "ref": f"sonarqube:{report.analysis_id or 'snapshot'}", "content": lines}
                                )
                        except Exception:
                            pass
            except Exception:
                pass

    return sanitize_dict(
        {
            "available": True,
            "pipeline_id": pipeline.id,
            "branch": branch,
            "build_number": report.build_number,
            "commit_id": report.commit_id,
            "project_key": report.project_key,
            "ce_task_id": report.ce_task_id,
            "analysis_id": report.analysis_id,
            "qg_status": report.qg_status,
            "qg_conditions": report.qg_conditions_json or [],
            "measures": report.measures_json or {},
            "issues_total": (report.issues_json or {}).get("total", len(issues)),
            "selected_issue": selected_issue,
            "issues": [
                {
                    "key": i.get("key"),
                    "rule": i.get("rule"),
                    "severity": i.get("severity"),
                    "type": i.get("type"),
                    "component": i.get("component"),
                    "line": i.get("line"),
                    "message": i.get("message"),
                    "effort": i.get("effort"),
                }
                for i in target_issues
            ],
            "hotspots_summary": {
                "total": (report.hotspots_json or {}).get("total", 0),
                "to_review": (report.hotspots_json or {}).get("to_review", 0),
            },
            "affected_sources": affected_sources,
        }
    )
