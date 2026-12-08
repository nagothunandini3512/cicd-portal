import json
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from app.models.build_reports import BuildExecutionSnapshot, BuildTrivyReport
from app.models.pipeline import Pipeline
from app.models.subscription import Subscription
from app.services.ai.sanitizer import sanitize_dict, sanitize_trivy_secrets
from app.services.instance_resolver import resolve_jenkins_instance
from app.services.jenkins_service import JenkinsClient


def parse_trivy_json_payload(raw_json_str: str, scan_type: str = "fs") -> Dict[str, Any]:
    data = json.loads(raw_json_str)
    results = data.get("Results") or []
    vulns: List[Dict[str, Any]] = []
    misconfigs: List[Dict[str, Any]] = []
    raw_secrets: List[Dict[str, Any]] = []

    counts_by_sev = {"CRITICAL": 0, "HIGH": 0, "MEDIUM": 0, "LOW": 0, "UNKNOWN": 0}
    for res in results:
        target = str(res.get("Target") or data.get("ArtifactName") or ".")
        for v in res.get("Vulnerabilities") or []:
            sev = str(v.get("Severity") or "UNKNOWN").upper()
            counts_by_sev[sev] = counts_by_sev.get(sev, 0) + 1
            vulns.append(
                {
                    "cve_id": v.get("VulnerabilityID") or "",
                    "pkg_name": v.get("PkgName") or "",
                    "installed_version": v.get("InstalledVersion") or "",
                    "fixed_version": v.get("FixedVersion") or "",
                    "severity": sev,
                    "title": v.get("Title") or "",
                    "description": str(v.get("Description") or "")[:600],
                    "target": target,
                    "references": (v.get("References") or [])[:4],
                }
            )
        for m in res.get("Misconfigurations") or []:
            misconfigs.append(
                {
                    "id": m.get("ID") or m.get("AVDID") or "",
                    "title": m.get("Title") or "",
                    "severity": str(m.get("Severity") or "MEDIUM").upper(),
                    "message": m.get("Message") or "",
                    "resolution": m.get("Resolution") or "",
                    "target": target,
                }
            )
        for s in res.get("Secrets") or []:
            s_copy = dict(s)
            s_copy["Target"] = target
            raw_secrets.append(s_copy)

    # Sort critical/high first
    sev_rank = {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3, "UNKNOWN": 4}
    vulns.sort(key=lambda item: (sev_rank.get(item["severity"], 9), item["cve_id"]))

    digest = None
    repo_digests = ((data.get("Metadata") or {}).get("RepoDigests") or [])
    if repo_digests:
        digest = str(repo_digests[0])

    return {
        "target": str(data.get("ArtifactName") or "."),
        "scan_type": scan_type,
        "image_digest": digest,
        "summary": {
            "total_vulnerabilities": len(vulns),
            "total_misconfigurations": len(misconfigs),
            "total_secrets_detected": len(raw_secrets),
            "severity_counts": counts_by_sev,
        },
        "vulnerabilities": vulns,
        "misconfigurations": misconfigs,
        "secrets_redacted": sanitize_trivy_secrets(raw_secrets),
    }


def collect_trivy_reports_for_build(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    build_number: int,
    force_refresh: bool = False,
) -> List[BuildTrivyReport]:
    existing = (
        db.query(BuildTrivyReport)
        .filter(
            BuildTrivyReport.subscription_id == sub.id,
            BuildTrivyReport.pipeline_id == pipeline.id,
            BuildTrivyReport.branch == branch,
            BuildTrivyReport.build_number == build_number,
        )
        .all()
    )
    if existing and not force_refresh:
        return existing

    try:
        j_cfg = resolve_jenkins_instance(
            db, sub.id, expected_instance_id=pipeline.jenkins_instance_id, require_active=False
        )
        j_client = JenkinsClient(j_cfg)
        is_mb = pipeline.pipeline_type == "Multibranch"
        details = j_client.get_build_details(
            pipeline.jenkins_job_path, build_number, branch=branch, is_multibranch=is_mb
        )
    except Exception:
        return existing

    artifacts = details.get("artifacts") or []
    json_artifacts = [
        a for a in artifacts
        if str(a.get("relativePath") or "").lower().endswith(".json")
        and "trivy" in str(a.get("relativePath") or "").lower()
    ]
    if not json_artifacts:
        # Also probe standard filenames archived in Jenkinsfile
        json_artifacts = [
            {"relativePath": "trivy-fs-report.json"},
            {"relativePath": "trivy-image-report.json"},
        ]

    saved: List[BuildTrivyReport] = []
    ref_paths: List[str] = []
    for art in json_artifacts:
        rel_path = str(art.get("relativePath") or "")
        if not rel_path:
            continue
        try:
            raw_content = j_client.get_build_artifact_content(
                pipeline.jenkins_job_path, build_number, rel_path, branch=branch, is_multibranch=is_mb
            )
        except Exception:
            raw_content = None
        if not raw_content:
            continue

        scan_type = "image" if "image" in rel_path.lower() else "fs"
        try:
            parsed = parse_trivy_json_payload(raw_content, scan_type=scan_type)
        except Exception:
            continue

        row = (
            db.query(BuildTrivyReport)
            .filter(
                BuildTrivyReport.subscription_id == sub.id,
                BuildTrivyReport.pipeline_id == pipeline.id,
                BuildTrivyReport.branch == branch,
                BuildTrivyReport.build_number == build_number,
                BuildTrivyReport.scan_type == scan_type,
            )
            .first()
        )
        if not row:
            row = BuildTrivyReport(
                subscription_id=sub.id,
                pipeline_id=pipeline.id,
                branch=branch,
                build_number=build_number,
                scan_type=scan_type,
            )
            db.add(row)

        row.commit_id = details.get("commit_id")
        row.target = parsed["target"]
        row.image_digest = parsed["image_digest"]
        row.report_artifact_path = rel_path
        row.summary_json = parsed["summary"]
        row.vulnerabilities_json = parsed["vulnerabilities"][:200]
        row.misconfigurations_json = parsed["misconfigurations"][:100]
        row.secrets_redacted_json = parsed["secrets_redacted"][:50]
        row.raw_source = "jenkins_artifact"
        ref_paths.append(rel_path)
        saved.append(row)

    if saved:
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
        if snap:
            snap.trivy_report_references = ref_paths
            if not snap.harbor_image_digest:
                snap.harbor_image_digest = next((s.image_digest for s in saved if s.image_digest), None)
        db.commit()
        for r in saved:
            db.refresh(r)
        return saved

    return existing


def fetch_trivy_context(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    build_number: Optional[int] = None,
    cve_id: Optional[str] = None,
) -> Dict[str, Any]:
    if build_number is None:
        latest = (
            db.query(BuildTrivyReport)
            .filter(
                BuildTrivyReport.subscription_id == sub.id,
                BuildTrivyReport.pipeline_id == pipeline.id,
                BuildTrivyReport.branch == branch,
            )
            .order_by(BuildTrivyReport.build_number.desc())
            .first()
        )
        build_number = latest.build_number if latest else None

    reports: List[BuildTrivyReport] = []
    if build_number is not None:
        reports = collect_trivy_reports_for_build(db, sub, pipeline, branch, build_number)

    if not reports:
        return {
            "available": False,
            "pipeline_id": pipeline.id,
            "branch": branch,
            "build_number": build_number,
            "message": (
                f"No archived Trivy JSON report (trivy-fs-report.json / trivy-image-report.json) found for build #{build_number}. "
                "Ensure Trivy scan steps ran and archived JSON reports."
            ),
        }

    all_vulns: List[Dict[str, Any]] = []
    all_misconfigs: List[Dict[str, Any]] = []
    all_secrets: List[Dict[str, Any]] = []
    for rep in reports:
        all_vulns.extend(rep.vulnerabilities_json or [])
        all_misconfigs.extend(rep.misconfigurations_json or [])
        all_secrets.extend(rep.secrets_redacted_json or [])

    selected_cve = None
    if cve_id:
        selected_cve = next((v for v in all_vulns if str(v.get("cve_id")).upper() == cve_id.upper()), None)

    return sanitize_dict(
        {
            "available": True,
            "pipeline_id": pipeline.id,
            "branch": branch,
            "build_number": build_number,
            "reports": [
                {
                    "scan_type": r.scan_type,
                    "target": r.target,
                    "image_digest": r.image_digest,
                    "artifact_path": r.report_artifact_path,
                    "summary": r.summary_json,
                }
                for r in reports
            ],
            "selected_vulnerability": selected_cve,
            "vulnerabilities": ([selected_cve] if selected_cve else all_vulns[:35]),
            "misconfigurations": all_misconfigs[:20],
            "secrets_detected_redacted": sanitize_trivy_secrets(all_secrets[:15]),
        }
    )
