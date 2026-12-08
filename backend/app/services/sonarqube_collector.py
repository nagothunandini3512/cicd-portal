import json
import logging
import re
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterator, List, Optional, Tuple
from urllib.parse import parse_qs, quote, unquote, urlparse

import httpx
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.build_reports import (
    BuildExecutionSnapshot,
    BuildSonarQubeIssue,
    BuildSonarQubeReport,
)
from app.models.pipeline import Pipeline
from app.models.subscription import Subscription
from app.services.instance_resolver import (
    ResolvedSonarQubeClientConfig,
    resolve_jenkins_instance,
    resolve_sonarqube_instance_optional,
)
from app.services.jenkins_service import JenkinsClient

logger = logging.getLogger(__name__)
settings = get_settings()

_LOCAL_LOCKS_GUARD = threading.Lock()
_LOCAL_LOCKS: Dict[str, threading.Lock] = {}

_CE_TASK_URL_RE = re.compile(r"api/ce/task\?id=([A-Za-z0-9_-]+)")
_CE_TASK_META_RE = re.compile(
    r"\[DEVFORGE_SONAR_META\]\s+stepKey=([^\s]+)\s+projectKey=([^\s]*)\s+ceTaskId=([^\s]*)\s+gitCommit=([^\s]*)(?:\s+scanExitCode=([^\s]+))?"
)
_SONAR_DASHBOARD_RE = re.compile(r"dashboard(?:/index)?\?id=([^&\s'\"]+)")
_SONAR_PROP_PK_RE = re.compile(r"-Dsonar\.projectKey=([^\s'\"]+)")

RATING_MAP = {
    "1": "A",
    "1.0": "A",
    "2": "B",
    "2.0": "B",
    "3": "C",
    "3.0": "C",
    "4": "D",
    "4.0": "D",
    "5": "E",
    "5.0": "E",
}

OVERALL_METRIC_CANDIDATES = [
    "alert_status",
    "bugs",
    "reliability_issues",
    "vulnerabilities",
    "security_issues",
    "code_smells",
    "maintainability_issues",
    "violations",
    "security_hotspots",
    "security_hotspots_reviewed",
    "security_review_rating",
    "coverage",
    "line_coverage",
    "branch_coverage",
    "uncovered_lines",
    "uncovered_conditions",
    "lines_to_cover",
    "tests",
    "test_errors",
    "test_failures",
    "skipped_tests",
    "test_success_density",
    "test_execution_time",
    "duplicated_lines_density",
    "duplicated_lines",
    "duplicated_blocks",
    "duplicated_files",
    "sqale_index",
    "sqale_debt_ratio",
    "reliability_remediation_effort",
    "security_remediation_effort",
    "ncloc",
    "lines",
    "files",
    "functions",
    "classes",
    "statements",
    "complexity",
    "cognitive_complexity",
    "reliability_rating",
    "security_rating",
    "sqale_rating",
]

NEW_CODE_METRIC_CANDIDATES = [
    "new_violations",
    "new_bugs",
    "new_reliability_issues",
    "new_vulnerabilities",
    "new_security_issues",
    "new_code_smells",
    "new_maintainability_issues",
    "new_security_hotspots",
    "new_security_hotspots_reviewed",
    "new_security_review_rating",
    "new_coverage",
    "new_line_coverage",
    "new_branch_coverage",
    "new_uncovered_lines",
    "new_uncovered_conditions",
    "new_lines_to_cover",
    "new_duplicated_lines_density",
    "new_duplicated_lines",
    "new_duplicated_blocks",
    "new_technical_debt",
    "new_sqale_debt_ratio",
    "new_lines",
    "new_reliability_rating",
    "new_security_rating",
    "new_maintainability_rating",
]


def _parse_dt(val: Optional[str]) -> Optional[datetime]:
    if not val:
        return None
    try:
        cleaned = str(val).strip()
        if cleaned.endswith("Z"):
            cleaned = cleaned[:-1] + "+00:00"
        # Handle SonarQube +0000 timezone format (e.g. 2026-12-03T01:00:00+0000)
        if re.search(r"[+-]\d{4}$", cleaned):
            cleaned = cleaned[:-2] + ":" + cleaned[-2:]
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def _format_sonar_datetime(dt: Optional[datetime]) -> Optional[str]:
    if not dt:
        return None
    utc_dt = dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return utc_dt.strftime("%Y-%m-%dT%H:%M:%S+0000")


def _pick_closest_history_entry(
    history_entries: List[Dict[str, Any]],
    target_dt: Optional[datetime],
    exact_date_str: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    if not history_entries:
        return None
    if exact_date_str:
        for entry in history_entries:
            if str(entry.get("date") or "").strip() == str(exact_date_str).strip():
                return entry
    if not target_dt:
        return history_entries[-1]
    target_utc = target_dt.astimezone(timezone.utc) if target_dt.tzinfo else target_dt.replace(tzinfo=timezone.utc)
    best_entry: Optional[Dict[str, Any]] = None
    best_diff: Optional[float] = None
    for entry in history_entries:
        entry_dt = _parse_dt(entry.get("date"))
        if not entry_dt:
            continue
        diff = abs((entry_dt.astimezone(timezone.utc) - target_utc).total_seconds())
        if best_diff is None or diff <= best_diff:
            best_diff = diff
            best_entry = entry
    return best_entry or history_entries[-1]


def _report_has_any_metrics(report: BuildSonarQubeReport) -> bool:
    ov = report.overall_metrics_json or (report.overview_json or {}).get("overall") or {}
    if not isinstance(ov, dict):
        return False
    check_keys = (
        "bugs",
        "vulnerabilities",
        "code_smells",
        "security_hotspots",
        "coverage",
        "duplicated_lines_density",
        "technical_debt_minutes",
        "lines_of_code",
        "total_lines",
        "files",
        "reliability_rating",
        "security_rating",
        "maintainability_rating",
        "security_review_rating",
    )
    return any(ov.get(k) is not None for k in check_keys)


def _to_number(val: Any) -> Optional[float]:
    if val is None or val == "":
        return None
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, str):
        s = val.strip()
        if s.startswith("{"):
            try:
                parsed = json.loads(s)
                if isinstance(parsed, dict) and "total" in parsed:
                    return float(parsed["total"])
            except Exception:
                return None
        try:
            return float(s)
        except Exception:
            return None
    if isinstance(val, dict) and "total" in val:
        return _to_number(val.get("total"))
    return None


def _to_int(val: Any) -> Optional[int]:
    num = _to_number(val)
    if num is None:
        return None
    return int(round(num))


def _to_rating(val: Any) -> Optional[str]:
    if val is None or val == "":
        return None
    s = str(val).strip().upper()
    if s in ("A", "B", "C", "D", "E"):
        return s
    return RATING_MAP.get(s)


def _format_minutes_duration(minutes_val: Any) -> Optional[str]:
    mins = _to_int(minutes_val)
    if mins is None:
        return None
    if mins == 0:
        return "0min"
    days, rem = divmod(mins, 480)  # SonarQube uses 8h workdays
    hours, rem_mins = divmod(rem, 60)
    parts: List[str] = []
    if days:
        parts.append(f"{days}d")
    if hours:
        parts.append(f"{hours}h")
    if rem_mins or not parts:
        parts.append(f"{rem_mins}min")
    return " ".join(parts)


@contextmanager
def _project_branch_lock(lock_key: str) -> Iterator[None]:
    redis_lock = None
    try:
        import redis  # type: ignore

        r = redis.Redis.from_url(settings.REDIS_URL, socket_connect_timeout=1.0, socket_timeout=2.0)
        redis_lock = r.lock(f"devforge:sonar:{lock_key}", timeout=45, blocking_timeout=8)
        acquired = redis_lock.acquire(blocking=True)
        if acquired:
            try:
                yield
                return
            finally:
                try:
                    redis_lock.release()
                except Exception:
                    pass
    except Exception:
        pass

    with _LOCAL_LOCKS_GUARD:
        lock = _LOCAL_LOCKS.get(lock_key)
        if lock is None:
            lock = threading.Lock()
            _LOCAL_LOCKS[lock_key] = lock
    lock.acquire()
    try:
        yield
    finally:
        lock.release()


def sanitize_step_key(raw_id: Any, index: int) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", str(raw_id or "").strip()).strip("_")
    return cleaned or f"scan_{index}"


def get_effective_stages_for_branch(pipeline: Pipeline, branch: str) -> List[Dict[str, Any]]:
    cfg = pipeline.pipeline_configuration or {}
    mb_cfg = cfg.get("multibranchConfig") or {}
    b_cfg = pipeline.branch_configuration or {}
    for container in (b_cfg.get("branchConfigs"), mb_cfg.get("branchConfigs")):
        if isinstance(container, dict):
            br = container.get(branch) or {}
            if isinstance(br, dict) and isinstance(br.get("stages"), list):
                return br["stages"]
    return cfg.get("stages") or []


def extract_configured_sonar_steps(pipeline: Pipeline, branch: str) -> Tuple[List[Dict[str, Any]], bool]:
    stages = get_effective_stages_for_branch(pipeline, branch)
    cfg = pipeline.pipeline_configuration or {}
    mb_cfg = cfg.get("multibranchConfig") or {}
    b_cfg = pipeline.branch_configuration or {}

    branch_entry: Dict[str, Any] = {}
    for container in (b_cfg.get("branchConfigs"), mb_cfg.get("branchConfigs")):
        if isinstance(container, dict) and isinstance(container.get(branch), dict):
            branch_entry = container[branch]
            break

    sec_override = branch_entry.get("securityOverride") if isinstance(branch_entry.get("securityOverride"), dict) else None
    skip_scan_by_override = bool(sec_override and sec_override.get("enabled") and not sec_override.get("sonarQubeScan"))
    skip_qg_by_override = bool(sec_override and sec_override.get("enabled") and not sec_override.get("sonarQubeQualityGate"))

    scan_steps: List[Dict[str, Any]] = []
    qg_steps: List[Dict[str, Any]] = []

    sonar_idx = 0
    for st in stages:
        for step in (st.get("steps") or []):
            if not isinstance(step, dict) or step.get("enabled") is False:
                continue
            stype = str(step.get("type") or "")
            scfg = step.get("config") or {}
            if stype == "SonarQubeScan" and not skip_scan_by_override:
                default_pk = (
                    scfg.get("projectKey")
                    or (
                        f"{(mb_cfg.get('globalSecurity') or {}).get('sonarQubeProjectKeyPrefix')}-{re.sub(r'[^a-z0-9]+', '-', branch.lower()).strip('-') or 'branch'}"
                        if pipeline.pipeline_type == "Multibranch" and (mb_cfg.get("globalSecurity") or {}).get("sonarQubeProjectKeyPrefix")
                        else pipeline.identifier
                    )
                )
                scan_steps.append(
                    {
                        "step_key": sanitize_step_key(step.get("id"), sonar_idx),
                        "scan_step_id": step.get("id"),
                        "step_index": sonar_idx,
                        "step_name": str(step.get("name") or "SonarQube Scan"),
                        "project_key": str(default_pk or pipeline.identifier),
                        "project_name": str(scfg.get("projectName") or pipeline.pipeline_name or default_pk),
                        "scanner_config": str(scfg.get("scannerConfig") or "sonar-scanner"),
                        "working_directory": str(scfg.get("workingDirectory") or branch_entry.get("workingDirectory") or "."),
                    }
                )
                sonar_idx += 1
            elif stype == "QualityGate" and not skip_qg_by_override:
                qg_steps.append(step)

    abort_on_qg_fail = True
    if qg_steps:
        abort_on_qg_fail = not any(
            (qs.get("config") or {}).get("failOnQualityGateError") is False for qs in qg_steps
        )
    return scan_steps, abort_on_qg_fail


def _parse_report_task_text(raw: str) -> Dict[str, str]:
    parsed: Dict[str, str] = {}
    for line in (raw or "").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip()
        if k in ("projectKey", "serverUrl", "serverVersion", "dashboardUrl", "ceTaskId", "ceTaskUrl"):
            parsed[k] = v
    return parsed


class SonarQubeClient:
    def __init__(self, cfg: ResolvedSonarQubeClientConfig):
        self.cfg = cfg
        self.base_url = cfg.service_url.rstrip("/")
        self._timeout = min(float(settings.EXTERNAL_API_TIMEOUT_SECONDS), 20.0)
        self._primary_auth = (cfg.api_token, "")
        self._fallback_auth = (cfg.username, cfg.api_token) if cfg.username else None

    def _get_json(self, path: str, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        clean_params = {k: v for k, v in (params or {}).items() if v is not None and v != ""}
        url = f"{self.base_url}{path}"
        with httpx.Client(timeout=self._timeout) as client:
            resp = client.get(url, params=clean_params, auth=self._primary_auth)
            if resp.status_code == 401 and self._fallback_auth:
                resp = client.get(url, params=clean_params, auth=self._fallback_auth)
            if resp.status_code >= 400:
                raise SonarQubeApiError(resp.status_code, path, resp.text[:300])
            if not resp.text.strip():
                return {}
            try:
                return resp.json()
            except Exception:
                return {"raw": resp.text}

    def _get_text(self, path: str, params: Optional[Dict[str, Any]] = None) -> str:
        clean_params = {k: v for k, v in (params or {}).items() if v is not None and v != ""}
        url = f"{self.base_url}{path}"
        with httpx.Client(timeout=self._timeout) as client:
            resp = client.get(url, params=clean_params, auth=self._primary_auth)
            if resp.status_code == 401 and self._fallback_auth:
                resp = client.get(url, params=clean_params, auth=self._fallback_auth)
            if resp.status_code >= 400:
                raise SonarQubeApiError(resp.status_code, path, resp.text[:300])
            return resp.text.strip()

    def get_system_status(self) -> Dict[str, Any]:
        return self._get_json("/api/system/status")

    def get_server_version(self) -> str:
        return self._get_text("/api/server/version")

    def get_edition_info(self) -> Dict[str, Any]:
        try:
            data = self._get_json("/api/navigation/global")
            edition = data.get("edition") or "community"
            return {"edition": str(edition), "supports_branches": str(edition).lower() != "community"}
        except Exception:
            return {"edition": "community", "supports_branches": False}

    def get_supported_metrics(self) -> Dict[str, Dict[str, Any]]:
        metrics: Dict[str, Dict[str, Any]] = {}
        page = 1
        while page <= 4:
            data = self._get_json("/api/metrics/search", {"p": page, "ps": 500})
            for item in data.get("metrics") or []:
                key = str(item.get("key") or "").strip()
                if key:
                    metrics[key] = {
                        "key": key,
                        "name": item.get("name") or key,
                        "domain": item.get("domain") or "General",
                        "type": item.get("type") or "INT",
                        "description": item.get("description") or "",
                    }
            total = int(data.get("total") or 0)
            if page * 500 >= total or not (data.get("metrics") or []):
                break
            page += 1
        return metrics

    def get_ce_task(self, ce_task_id: str) -> Dict[str, Any]:
        data = self._get_json("/api/ce/task", {"id": ce_task_id, "additionalField": "stacktrace,scannerContext"})
        return data.get("task") or data

    def get_quality_gate_status(self, analysis_id: str) -> Dict[str, Any]:
        data = self._get_json("/api/qualitygates/project_status", {"analysisId": analysis_id})
        return data.get("projectStatus") or data

    def get_project_quality_gate_meta(self, project_key: str) -> Optional[str]:
        try:
            data = self._get_json("/api/qualitygates/get_by_project", {"project": project_key})
            qg = data.get("qualityGate") or {}
            return qg.get("name")
        except Exception:
            return None

    def search_project_analyses(
        self,
        project_key: str,
        branch: Optional[str] = None,
        ps: int = 50,
    ) -> List[Dict[str, Any]]:
        params: Dict[str, Any] = {"project": project_key, "ps": ps}
        if branch:
            params["branch"] = branch
        try:
            data = self._get_json("/api/project_analyses/search", params)
            return data.get("analyses") or []
        except SonarQubeApiError:
            if branch:
                data = self._get_json("/api/project_analyses/search", {"project": project_key, "ps": ps})
                return data.get("analyses") or []
            raise

    def get_component_measures(
        self,
        project_key: str,
        metric_keys: List[str],
        branch: Optional[str] = None,
    ) -> Dict[str, Any]:
        if not metric_keys:
            return {}
        params: Dict[str, Any] = {
            "component": project_key,
            "metricKeys": ",".join(metric_keys),
            "additionalFields": "metrics,period",
        }
        if branch:
            params["branch"] = branch
        return self._get_json("/api/measures/component", params)

    def get_measures_history(
        self,
        project_key: str,
        metric_keys: List[str],
        branch: Optional[str] = None,
        from_iso: Optional[str] = None,
        to_iso: Optional[str] = None,
    ) -> Dict[str, Any]:
        if not metric_keys:
            return {"measures": []}
        merged_measures: List[Dict[str, Any]] = []
        last_paging: Dict[str, Any] = {}
        chunk_size = 15
        for i in range(0, len(metric_keys), chunk_size):
            chunk = metric_keys[i : i + chunk_size]
            params: Dict[str, Any] = {
                "component": project_key,
                "metrics": ",".join(chunk),
                "ps": 100,
            }
            if branch:
                params["branch"] = branch
            if from_iso:
                params["from"] = from_iso
            if to_iso:
                params["to"] = to_iso
            data = self._get_json("/api/measures/search_history", params)
            merged_measures.extend(data.get("measures") or [])
            if data.get("paging"):
                last_paging = data["paging"]
        return {"paging": last_paging, "measures": merged_measures}

    def get_component_tree(
        self,
        project_key: str,
        metric_keys: List[str],
        branch: Optional[str] = None,
        qualifiers: str = "FIL,DIR",
        ps: int = 200,
    ) -> Dict[str, Any]:
        if not metric_keys:
            return {"components": []}
        params: Dict[str, Any] = {
            "component": project_key,
            "metricKeys": ",".join(metric_keys[:15]),
            "qualifiers": qualifiers,
            "ps": ps,
        }
        if branch:
            params["branch"] = branch
        return self._get_json("/api/measures/component_tree", params)

    def search_issues(
        self,
        project_key: str,
        branch: Optional[str] = None,
        max_items: int = 1000,
    ) -> Dict[str, Any]:
        all_issues: List[Dict[str, Any]] = []
        facets: List[Dict[str, Any]] = []
        total = 0
        page = 1
        ps = 100
        use_components_param = True

        while len(all_issues) < max_items:
            params: Dict[str, Any] = {
                "p": page,
                "ps": ps,
                "resolved": "false",
                "facets": "severities,types,impactSoftwareQualities,statuses",
                "additionalFields": "rules",
            }
            if use_components_param:
                params["components"] = project_key
            else:
                params["componentKeys"] = project_key
            if branch:
                params["branch"] = branch

            try:
                data = self._get_json("/api/issues/search", params)
            except SonarQubeApiError as exc:
                if use_components_param and exc.status_code == 400:
                    use_components_param = False
                    params.pop("components", None)
                    params["componentKeys"] = project_key
                    data = self._get_json("/api/issues/search", params)
                else:
                    raise

            total = int(data.get("total") or 0)
            if not facets:
                facets = data.get("facets") or []
            chunk = data.get("issues") or []
            if not chunk:
                break
            all_issues.extend(chunk)
            if page * ps >= total or page >= 10:
                break
            page += 1

        return {"total": total, "issues": all_issues[:max_items], "facets": facets}

    def search_hotspots(
        self,
        project_key: str,
        branch: Optional[str] = None,
        max_items: int = 500,
    ) -> Dict[str, Any]:
        all_hotspots: List[Dict[str, Any]] = []
        total = 0
        page = 1
        ps = 100
        use_project_key_param = True

        while len(all_hotspots) < max_items:
            params: Dict[str, Any] = {"p": page, "ps": ps}
            if use_project_key_param:
                params["projectKey"] = project_key
            else:
                params["project"] = project_key
            if branch:
                params["branch"] = branch
            try:
                data = self._get_json("/api/hotspots/search", params)
            except SonarQubeApiError as exc:
                if use_project_key_param and exc.status_code == 400:
                    use_project_key_param = False
                    params.pop("projectKey", None)
                    params["project"] = project_key
                    data = self._get_json("/api/hotspots/search", params)
                else:
                    raise

            paging = data.get("paging") or {}
            total = int(paging.get("total") or len(data.get("hotspots") or []))
            chunk = data.get("hotspots") or []
            if not chunk:
                break
            all_hotspots.extend(chunk)
            if page * ps >= total or page >= 5:
                break
            page += 1

        return {"total": total, "hotspots": all_hotspots[:max_items]}

    def get_hotspot_detail(self, hotspot_key: str) -> Optional[Dict[str, Any]]:
        try:
            return self._get_json("/api/hotspots/show", {"hotspot": hotspot_key})
        except Exception:
            return None

    def get_rule_details(self, rule_key: str) -> Optional[Dict[str, Any]]:
        try:
            data = self._get_json("/api/rules/show", {"key": rule_key})
            return data.get("rule") or data
        except Exception:
            return None

    def get_source_lines(
        self,
        component_key: str,
        from_line: int = 1,
        to_line: int = 200,
        branch: Optional[str] = None,
    ) -> Dict[str, Any]:
        params: Dict[str, Any] = {
            "key": component_key,
            "from": max(1, from_line),
            "to": max(from_line, to_line),
        }
        if branch:
            params["branch"] = branch
        try:
            data = self._get_json("/api/sources/lines", params)
            return {
                "component": component_key,
                "sources": data.get("sources") or [],
            }
        except SonarQubeApiError:
            params2 = {"key": component_key, "from": max(1, from_line), "to": max(from_line, to_line)}
            data = self._get_json("/api/sources/show", params2)
            raw_sources = data.get("sources") or []
            normalized = []
            for row in raw_sources:
                if isinstance(row, list) and len(row) >= 2:
                    normalized.append({"line": row[0], "code": row[1]})
            return {"component": component_key, "sources": normalized}


class SonarQubeApiError(Exception):
    def __init__(self, status_code: int, path: str, body_preview: str):
        self.status_code = status_code
        self.path = path
        self.body_preview = body_preview
        super().__init__(f"SonarQube API {path} returned HTTP {status_code}")


def _extract_attribution_from_jenkins(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    build_number: int,
    build_details: Optional[Dict[str, Any]],
    console_text: Optional[str],
    configured_steps: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    artifacts = (build_details or {}).get("artifacts") or []
    sonar_artifacts = [
        str(a.get("relativePath") or "")
        for a in artifacts
        if ".devforge/reports/sonar/" in str(a.get("relativePath") or "")
        or str(a.get("relativePath") or "").endswith("report-task.txt")
    ]

    artifact_entries_by_step: Dict[str, Dict[str, Any]] = {}
    if sonar_artifacts:
        try:
            j_cfg = resolve_jenkins_instance(
                db, sub.id, expected_instance_id=pipeline.jenkins_instance_id, require_active=False
            )
            j_client = JenkinsClient(j_cfg)
            is_mb = pipeline.pipeline_type == "Multibranch"
            for rel_path in sonar_artifacts:
                raw_txt = j_client.get_build_artifact_text(
                    pipeline.jenkins_job_path, build_number, rel_path, branch=branch, is_multibranch=is_mb
                )
                if not raw_txt:
                    continue
                # Extract stepKey from ".devforge/reports/sonar/<stepKey>/..."
                parts = rel_path.replace("\\", "/").split("/")
                step_key_from_path = "default"
                if "sonar" in parts:
                    idx = parts.index("sonar")
                    if idx + 1 < len(parts) and parts[idx + 1] not in ("metadata.json", "report-task.txt"):
                        step_key_from_path = parts[idx + 1]
                entry = artifact_entries_by_step.setdefault(step_key_from_path, {"attribution_source": "artifact"})
                if rel_path.endswith("metadata.json"):
                    try:
                        meta = json.loads(raw_txt)
                        if isinstance(meta, dict):
                            entry.update(meta)
                    except Exception:
                        pass
                elif rel_path.endswith("report-task.txt"):
                    rt = _parse_report_task_text(raw_txt)
                    entry["report_task"] = rt
                    for k in ("ceTaskId", "projectKey", "dashboardUrl", "serverUrl", "serverVersion"):
                        if rt.get(k) and not entry.get(k):
                            entry[k] = rt[k]
        except Exception as exc:
            logger.warning("Failed reading Jenkins archived SonarQube artifacts for build #%s: %s", build_number, exc)

    # Extract native Jenkins SonarQube plugin actions (SonarAnalysisAction) attached to build JSON
    action_entries: List[Dict[str, Any]] = []
    for act in (build_details or {}).get("actions") or []:
        if not isinstance(act, dict):
            continue
        cls_name = str(act.get("_class") or "")
        ce_task_from_act = act.get("ceTaskId")
        sonar_url_from_act = act.get("url") or act.get("sonarqubeDashboardUrl")
        if "SonarAnalysisAction" in cls_name or ce_task_from_act:
            if act.get("isSkipped"):
                continue
            pk_from_act = act.get("projectKey")
            if not pk_from_act and sonar_url_from_act:
                parsed_qs = parse_qs(urlparse(str(sonar_url_from_act)).query)
                if parsed_qs.get("id"):
                    pk_from_act = unquote(str(parsed_qs["id"][0]))
            action_entries.append(
                {
                    "ceTaskId": ce_task_from_act,
                    "projectKey": pk_from_act,
                    "dashboardUrl": sonar_url_from_act,
                    "serverUrl": act.get("serverUrl"),
                    "installationName": act.get("installationName"),
                    "attribution_source": "jenkins_action",
                }
            )

    # Parse structured markers + standard SonarScanner console output
    console_entries_by_step: Dict[str, Dict[str, Any]] = {}
    ordered_ce_tasks: List[str] = []
    if console_text:
        for m in _CE_TASK_META_RE.finditer(console_text):
            sk, pk, ce_id, git_sha, scan_rc = m.groups()
            console_entries_by_step[sk] = {
                "stepKey": sk,
                "projectKey": pk or None,
                "ceTaskId": ce_id or None,
                "gitCommit": git_sha or None,
                "scanExitCode": int(scan_rc) if scan_rc and scan_rc.isdigit() else None,
                "attribution_source": "console",
            }
        for m in _CE_TASK_URL_RE.finditer(console_text):
            tid = m.group(1)
            if tid and tid not in ordered_ce_tasks:
                ordered_ce_tasks.append(tid)

    console_pks = [unquote(x) for x in _SONAR_PROP_PK_RE.findall(console_text or "")]
    console_dashboards = [unquote(x) for x in _SONAR_DASHBOARD_RE.findall(console_text or "")]

    # Merge configured steps with discovered Jenkins actions, console tasks, or optional artifacts
    results: List[Dict[str, Any]] = []
    seen_keys: set[str] = set()

    for idx, step_cfg in enumerate(configured_steps):
        sk = step_cfg["step_key"]
        seen_keys.add(sk)
        art = artifact_entries_by_step.get(sk) or (
            next(iter(artifact_entries_by_step.values()), None)
            if len(configured_steps) == 1 and len(artifact_entries_by_step) == 1
            else None
        )
        act_entry = action_entries[idx] if idx < len(action_entries) else None
        con = console_entries_by_step.get(sk)
        merged: Dict[str, Any] = {**step_cfg}

        if art and (art.get("ceTaskId") or art.get("projectKey")):
            merged["attribution_source"] = "artifact"
            merged["ce_task_id"] = art.get("ceTaskId") or (act_entry or {}).get("ceTaskId") or (con or {}).get("ceTaskId")
            merged["project_key"] = art.get("projectKey") or (act_entry or {}).get("projectKey") or step_cfg["project_key"]
            merged["dashboard_url"] = art.get("dashboardUrl") or (act_entry or {}).get("dashboardUrl")
            merged["git_commit"] = art.get("gitCommit") or (build_details or {}).get("commit_id")
            merged["scan_exit_code"] = art.get("scanExitCode")
            merged["report_task_metadata"] = art
        elif act_entry and (act_entry.get("ceTaskId") or act_entry.get("projectKey")):
            merged["attribution_source"] = "jenkins_action"
            merged["ce_task_id"] = act_entry.get("ceTaskId") or (
                ordered_ce_tasks[idx] if idx < len(ordered_ce_tasks) else None
            )
            merged["project_key"] = act_entry.get("projectKey") or (
                console_dashboards[idx] if idx < len(console_dashboards) else (
                    console_pks[idx] if idx < len(console_pks) else step_cfg["project_key"]
                )
            )
            merged["dashboard_url"] = act_entry.get("dashboardUrl")
            merged["git_commit"] = (build_details or {}).get("commit_id")
            merged["report_task_metadata"] = act_entry
        elif con and (con.get("ceTaskId") or con.get("projectKey")):
            merged["attribution_source"] = "console"
            merged["ce_task_id"] = con.get("ceTaskId")
            merged["project_key"] = con.get("projectKey") or step_cfg["project_key"]
            merged["git_commit"] = con.get("gitCommit") or (build_details or {}).get("commit_id")
            merged["scan_exit_code"] = con.get("scanExitCode")
            merged["report_task_metadata"] = con
        elif idx < len(ordered_ce_tasks):
            merged["attribution_source"] = "console"
            merged["ce_task_id"] = ordered_ce_tasks[idx]
            pk_from_console = (
                console_dashboards[idx]
                if idx < len(console_dashboards)
                else (console_pks[idx] if idx < len(console_pks) else None)
            )
            merged["project_key"] = pk_from_console or step_cfg["project_key"]
            merged["git_commit"] = (build_details or {}).get("commit_id")
            merged["report_task_metadata"] = {"ceTaskId": ordered_ce_tasks[idx], "projectKey": merged["project_key"]}
        else:
            merged["attribution_source"] = "none"
            merged["ce_task_id"] = None
            merged["git_commit"] = (build_details or {}).get("commit_id")
            merged["report_task_metadata"] = art or {}

        results.append(merged)

    # Also capture any extra archived sonar artifacts not in current pipeline config (e.g. step removed later)
    for sk, art in artifact_entries_by_step.items():
        if sk in seen_keys:
            continue
        results.append(
            {
                "step_key": sk,
                "scan_step_id": sk,
                "step_index": len(results),
                "step_name": art.get("stepName") or f"SonarQube Scan ({sk})",
                "project_key": art.get("projectKey") or pipeline.identifier,
                "project_name": pipeline.pipeline_name,
                "scanner_config": art.get("scannerConfig") or "sonar-scanner",
                "attribution_source": "artifact",
                "ce_task_id": art.get("ceTaskId"),
                "dashboard_url": art.get("dashboardUrl"),
                "git_commit": art.get("gitCommit") or (build_details or {}).get("commit_id"),
                "scan_exit_code": art.get("scanExitCode"),
                "report_task_metadata": art,
            }
        )

    # If no configured steps exist AND no artifacts existed, check Jenkins actions or console log
    if not results and action_entries:
        for idx, act_entry in enumerate(action_entries):
            if not act_entry.get("ceTaskId"):
                continue
            pk = act_entry.get("projectKey") or pipeline.identifier
            results.append(
                {
                    "step_key": f"scan_{idx}",
                    "scan_step_id": None,
                    "step_index": idx,
                    "step_name": "SonarQube Scan",
                    "project_key": pk,
                    "project_name": pipeline.pipeline_name,
                    "scanner_config": "sonar-scanner",
                    "attribution_source": "jenkins_action",
                    "ce_task_id": act_entry["ceTaskId"],
                    "dashboard_url": act_entry.get("dashboardUrl"),
                    "git_commit": (build_details or {}).get("commit_id"),
                    "report_task_metadata": act_entry,
                }
            )

    if not results and ordered_ce_tasks:
        for idx, tid in enumerate(ordered_ce_tasks):
            pk = (
                console_dashboards[idx]
                if idx < len(console_dashboards)
                else (console_pks[idx] if idx < len(console_pks) else pipeline.identifier)
            )
            results.append(
                {
                    "step_key": f"scan_{idx}",
                    "scan_step_id": None,
                    "step_index": idx,
                    "step_name": "SonarQube Scan",
                    "project_key": pk,
                    "project_name": pipeline.pipeline_name,
                    "scanner_config": "sonar-scanner",
                    "attribution_source": "console",
                    "ce_task_id": tid,
                    "git_commit": (build_details or {}).get("commit_id"),
                    "report_task_metadata": {"ceTaskId": tid, "projectKey": pk},
                }
            )

    return results


def _normalize_qg_status(raw_status: Optional[str]) -> str:
    s = str(raw_status or "").upper()
    if s in ("OK", "PASSED"):
        return "PASSED"
    if s in ("ERROR", "FAILED", "WARN"):
        return "FAILED" if s != "WARN" else "WARN"
    if s in ("PENDING", "IN_PROGRESS"):
        return "PENDING"
    if s in ("UNAVAILABLE", "UNKNOWN"):
        return "UNAVAILABLE"
    return "NOT_EVALUATED"


def _build_structured_metrics(
    raw_measures: Dict[str, Dict[str, Any]],
    supported_metrics: Dict[str, Dict[str, Any]],
) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
    """
    Returns (overall_metrics, new_code_metrics, grouped_measures_payload).
    Missing/unavailable metrics remain None (never fabricated as 0).
    """
    def val(key: str) -> Optional[str]:
        m = raw_measures.get(key)
        if not m:
            return None
        if m.get("value") is not None:
            return str(m["value"])
        period = m.get("period") or {}
        if period.get("value") is not None:
            return str(period["value"])
        for pv in m.get("periods") or []:
            if isinstance(pv, dict) and pv.get("index") == 1 and pv.get("value") is not None:
                return str(pv["value"])
        return None

    bugs = _to_int(val("bugs"))
    if bugs is None:
        bugs = _to_int(val("reliability_issues"))

    vulns = _to_int(val("vulnerabilities"))
    if vulns is None:
        vulns = _to_int(val("security_issues"))

    smells = _to_int(val("code_smells"))
    if smells is None:
        smells = _to_int(val("maintainability_issues"))

    overall = {
        "bugs": bugs,
        "vulnerabilities": vulns,
        "code_smells": smells,
        "violations": _to_int(val("violations")),
        "security_hotspots": _to_int(val("security_hotspots")),
        "security_hotspots_reviewed_pct": _to_number(val("security_hotspots_reviewed")),
        "security_review_rating": _to_rating(val("security_review_rating")),
        "coverage": _to_number(val("coverage")),
        "line_coverage": _to_number(val("line_coverage")),
        "branch_coverage": _to_number(val("branch_coverage")),
        "uncovered_lines": _to_int(val("uncovered_lines")),
        "uncovered_conditions": _to_int(val("uncovered_conditions")),
        "lines_to_cover": _to_int(val("lines_to_cover")),
        "tests": _to_int(val("tests")),
        "test_errors": _to_int(val("test_errors")),
        "test_failures": _to_int(val("test_failures")),
        "skipped_tests": _to_int(val("skipped_tests")),
        "test_success_density": _to_number(val("test_success_density")),
        "test_execution_time_ms": _to_int(val("test_execution_time")),
        "duplicated_lines_density": _to_number(val("duplicated_lines_density")),
        "duplicated_lines": _to_int(val("duplicated_lines")),
        "duplicated_blocks": _to_int(val("duplicated_blocks")),
        "duplicated_files": _to_int(val("duplicated_files")),
        "technical_debt_minutes": _to_int(val("sqale_index")),
        "technical_debt_formatted": _format_minutes_duration(val("sqale_index")),
        "sqale_debt_ratio": _to_number(val("sqale_debt_ratio")),
        "reliability_remediation_effort_min": _to_int(val("reliability_remediation_effort")),
        "security_remediation_effort_min": _to_int(val("security_remediation_effort")),
        "lines_of_code": _to_int(val("ncloc")),
        "total_lines": _to_int(val("lines")),
        "files": _to_int(val("files")),
        "functions": _to_int(val("functions")),
        "classes": _to_int(val("classes")),
        "statements": _to_int(val("statements")),
        "complexity": _to_int(val("complexity")),
        "cognitive_complexity": _to_int(val("cognitive_complexity")),
        "reliability_rating": _to_rating(val("reliability_rating")),
        "security_rating": _to_rating(val("security_rating")),
        "maintainability_rating": _to_rating(val("sqale_rating")),
    }

    new_bugs = _to_int(val("new_bugs"))
    if new_bugs is None:
        new_bugs = _to_int(val("new_reliability_issues"))

    new_vulns = _to_int(val("new_vulnerabilities"))
    if new_vulns is None:
        new_vulns = _to_int(val("new_security_issues"))

    new_smells = _to_int(val("new_code_smells"))
    if new_smells is None:
        new_smells = _to_int(val("new_maintainability_issues"))

    new_code = {
        "new_violations": _to_int(val("new_violations")),
        "new_bugs": new_bugs,
        "new_vulnerabilities": new_vulns,
        "new_code_smells": new_smells,
        "new_security_hotspots": _to_int(val("new_security_hotspots")),
        "new_security_hotspots_reviewed_pct": _to_number(val("new_security_hotspots_reviewed")),
        "new_security_review_rating": _to_rating(val("new_security_review_rating")),
        "new_coverage": _to_number(val("new_coverage")),
        "new_line_coverage": _to_number(val("new_line_coverage")),
        "new_branch_coverage": _to_number(val("new_branch_coverage")),
        "new_uncovered_lines": _to_int(val("new_uncovered_lines")),
        "new_uncovered_conditions": _to_int(val("new_uncovered_conditions")),
        "new_lines_to_cover": _to_int(val("new_lines_to_cover")),
        "new_duplicated_lines_density": _to_number(val("new_duplicated_lines_density")),
        "new_duplicated_lines": _to_int(val("new_duplicated_lines")),
        "new_duplicated_blocks": _to_int(val("new_duplicated_blocks")),
        "new_technical_debt_minutes": _to_int(val("new_technical_debt")),
        "new_technical_debt_formatted": _format_minutes_duration(val("new_technical_debt")),
        "new_sqale_debt_ratio": _to_number(val("new_sqale_debt_ratio")),
        "new_lines": _to_int(val("new_lines")),
        "new_reliability_rating": _to_rating(val("new_reliability_rating")),
        "new_security_rating": _to_rating(val("new_security_rating")),
        "new_maintainability_rating": _to_rating(val("new_maintainability_rating")),
    }

    grouped_specs = [
        (
            "Reliability",
            [
                ("bugs", "Bugs / Reliability Issues", "bugs", "new_bugs", "INT"),
                ("reliability_rating", "Reliability Rating", "reliability_rating", "new_reliability_rating", "RATING"),
                ("reliability_remediation_effort", "Reliability Remediation Effort", "reliability_remediation_effort_min", None, "WORK_DUR"),
            ],
        ),
        (
            "Security",
            [
                ("vulnerabilities", "Vulnerabilities / Security Issues", "vulnerabilities", "new_vulnerabilities", "INT"),
                ("security_rating", "Security Rating", "security_rating", "new_security_rating", "RATING"),
                ("security_hotspots", "Security Hotspots", "security_hotspots", "new_security_hotspots", "INT"),
                ("security_hotspots_reviewed", "Security Hotspots Reviewed", "security_hotspots_reviewed_pct", "new_security_hotspots_reviewed_pct", "PERCENT"),
                ("security_review_rating", "Security Review Rating", "security_review_rating", "new_security_review_rating", "RATING"),
                ("security_remediation_effort", "Security Remediation Effort", "security_remediation_effort_min", None, "WORK_DUR"),
            ],
        ),
        (
            "Maintainability",
            [
                ("code_smells", "Code Smells / Maintainability Issues", "code_smells", "new_code_smells", "INT"),
                ("sqale_rating", "Maintainability Rating", "maintainability_rating", "new_maintainability_rating", "RATING"),
                ("sqale_index", "Technical Debt", "technical_debt_formatted", "new_technical_debt_formatted", "WORK_DUR"),
                ("sqale_debt_ratio", "Technical Debt Ratio", "sqale_debt_ratio", "new_sqale_debt_ratio", "PERCENT"),
            ],
        ),
        (
            "Coverage",
            [
                ("coverage", "Test Coverage", "coverage", "new_coverage", "PERCENT"),
                ("line_coverage", "Line Coverage", "line_coverage", "new_line_coverage", "PERCENT"),
                ("branch_coverage", "Branch Coverage", "branch_coverage", "new_branch_coverage", "PERCENT"),
                ("lines_to_cover", "Lines to Cover", "lines_to_cover", "new_lines_to_cover", "INT"),
                ("uncovered_lines", "Uncovered Lines", "uncovered_lines", "new_uncovered_lines", "INT"),
                ("uncovered_conditions", "Uncovered Conditions", "uncovered_conditions", "new_uncovered_conditions", "INT"),
            ],
        ),
        (
            "Duplications",
            [
                ("duplicated_lines_density", "Duplicated Lines (%)", "duplicated_lines_density", "new_duplicated_lines_density", "PERCENT"),
                ("duplicated_lines", "Duplicated Lines", "duplicated_lines", "new_duplicated_lines", "INT"),
                ("duplicated_blocks", "Duplicated Blocks", "duplicated_blocks", "new_duplicated_blocks", "INT"),
                ("duplicated_files", "Duplicated Files", "duplicated_files", None, "INT"),
            ],
        ),
        (
            "Size & Testing",
            [
                ("ncloc", "Lines of Code", "lines_of_code", "new_lines", "INT"),
                ("lines", "Total Lines", "total_lines", None, "INT"),
                ("files", "Files", "files", None, "INT"),
                ("functions", "Functions", "functions", None, "INT"),
                ("classes", "Classes", "classes", None, "INT"),
                ("statements", "Statements", "statements", None, "INT"),
                ("complexity", "Cyclomatic Complexity", "complexity", None, "INT"),
                ("cognitive_complexity", "Cognitive Complexity", "cognitive_complexity", None, "INT"),
                ("tests", "Unit Tests", "tests", None, "INT"),
                ("test_success_density", "Unit Test Success (%)", "test_success_density", None, "PERCENT"),
                ("test_failures", "Unit Test Failures", "test_failures", None, "INT"),
                ("test_errors", "Unit Test Errors", "test_errors", None, "INT"),
                ("skipped_tests", "Skipped Unit Tests", "skipped_tests", None, "INT"),
                ("test_execution_time", "Unit Test Duration (ms)", "test_execution_time_ms", None, "MILLISEC"),
            ],
        ),
    ]

    groups: List[Dict[str, Any]] = []
    for group_name, entries in grouped_specs:
        rows: List[Dict[str, Any]] = []
        for metric_key, label, overall_field, new_field, mtype in entries:
            ov = overall.get(overall_field)
            nv = new_code.get(new_field) if new_field else None
            if ov is None and nv is None:
                continue
            meta = supported_metrics.get(metric_key) or {}
            rows.append(
                {
                    "metric_key": metric_key,
                    "label": meta.get("name") or label,
                    "type": mtype,
                    "overall_value": ov,
                    "new_code_value": nv,
                }
            )
        groups.append({"group": group_name, "metrics": rows})

    return overall, new_code, {"groups": groups, "raw": raw_measures}


def _normalize_issue_item(
    raw: Dict[str, Any],
    project_key: str,
) -> Dict[str, Any]:
    component = str(raw.get("component") or "")
    file_path = component
    if ":" in component:
        file_path = component.split(":", 1)[1]

    impacts = raw.get("impacts") or []
    software_quality: Optional[str] = None
    impact_severity: Optional[str] = None
    if impacts and isinstance(impacts[0], dict):
        software_quality = impacts[0].get("softwareQuality")
        impact_severity = impacts[0].get("severity")

    text_range = raw.get("textRange") or {}
    line = raw.get("line") or text_range.get("startLine")

    return {
        "issue_key": str(raw.get("key") or uuid.uuid4().hex[:12]),
        "rule": str(raw.get("rule") or ""),
        "severity": str(raw.get("severity") or impact_severity or "INFO").upper(),
        "issue_type": str(raw.get("type") or software_quality or "CODE_SMELL").upper(),
        "software_quality": str(software_quality).upper() if software_quality else None,
        "impact_severity": str(impact_severity).upper() if impact_severity else None,
        "status": str(raw.get("status") or raw.get("issueStatus") or "OPEN").upper(),
        "resolution": raw.get("resolution"),
        "component": component,
        "file_path": file_path,
        "line": int(line) if line is not None else None,
        "message": str(raw.get("message") or ""),
        "effort": raw.get("effort") or raw.get("debt"),
        "debt": raw.get("debt") or raw.get("effort"),
        "author": raw.get("author"),
        "creation_date": raw.get("creationDate"),
        "tags": raw.get("tags") or [],
        "flows": raw.get("flows") or [],
        "text_range": text_range,
        "project": raw.get("project") or project_key,
    }


def _compute_issue_summary(items: List[Dict[str, Any]], total_count: Optional[int]) -> Dict[str, Any]:
    by_severity: Dict[str, int] = {}
    by_type: Dict[str, int] = {}
    by_status: Dict[str, int] = {}
    by_quality: Dict[str, int] = {}
    for item in items:
        sev = str(item.get("severity") or "UNKNOWN").upper()
        itype = str(item.get("issue_type") or "UNKNOWN").upper()
        st = str(item.get("status") or "UNKNOWN").upper()
        sq = item.get("software_quality")
        by_severity[sev] = by_severity.get(sev, 0) + 1
        by_type[itype] = by_type.get(itype, 0) + 1
        by_status[st] = by_status.get(st, 0) + 1
        if sq:
            by_quality[str(sq).upper()] = by_quality.get(str(sq).upper(), 0) + 1
    return {
        "total": total_count if total_count is not None else len(items),
        "by_severity": by_severity,
        "by_type": by_type,
        "by_status": by_status,
        "by_software_quality": by_quality,
    }


def _replace_report_issues(
    db: Session,
    report: BuildSonarQubeReport,
    items: List[Dict[str, Any]],
) -> None:
    db.query(BuildSonarQubeIssue).filter(BuildSonarQubeIssue.report_id == report.id).delete(
        synchronize_session=False
    )
    for item in items:
        db.add(
            BuildSonarQubeIssue(
                report_id=report.id,
                subscription_id=report.subscription_id,
                pipeline_id=report.pipeline_id,
                branch=report.branch,
                build_number=report.build_number,
                issue_key=item["issue_key"],
                rule=item["rule"] or "unknown",
                severity=item.get("severity"),
                issue_type=item.get("issue_type"),
                software_quality=item.get("software_quality"),
                impact_severity=item.get("impact_severity"),
                status=item.get("status"),
                resolution=item.get("resolution"),
                component=item.get("component"),
                file_path=item.get("file_path"),
                line=item.get("line"),
                message=item.get("message") or "",
                effort=item.get("effort"),
                debt=item.get("debt"),
                author=item.get("author"),
                creation_date=item.get("creation_date"),
                tags_json=item.get("tags") or [],
                flows_json=item.get("flows") or [],
                text_range_json=item.get("text_range") or {},
                raw_json=item,
            )
        )


def _format_qg_conditions(
    raw_conditions: List[Dict[str, Any]],
    supported_metrics: Dict[str, Dict[str, Any]],
) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for cond in raw_conditions or []:
        mkey = str(cond.get("metricKey") or "")
        meta = supported_metrics.get(mkey) or {}
        is_new = mkey.startswith("new_") or cond.get("periodIndex") == 1
        c_status = str(cond.get("status") or "OK").upper()
        out.append(
            {
                "metric_key": mkey,
                "metric_name": meta.get("name") or mkey.replace("_", " ").title(),
                "scope": "New Code" if is_new else "Overall Code",
                "actual_value": cond.get("actualValue"),
                "threshold": cond.get("errorThreshold"),
                "comparator": cond.get("comparator"),
                "status": c_status,
                "passed": c_status in ("OK", "PASSED"),
            }
        )
    return out


def _build_native_sonar_url(base_url: str, project_key: str, branch: Optional[str], supports_branches: bool) -> str:
    clean_base = base_url.rstrip("/")
    url = f"{clean_base}/dashboard?id={quote(project_key, safe='')}"
    if supports_branches and branch:
        url += f"&branch={quote(branch, safe='')}"
    return url


def _should_preserve_existing_snapshot(existing: Optional[BuildSonarQubeReport], force_refresh: bool) -> bool:
    if not existing:
        return False
    if existing.collection_status == "READY" and existing.is_snapshot_complete:
        # Already captured an immutable complete build snapshot; only refresh if explicitly asked
        return not force_refresh
    return False


def collect_sonarqube_reports_for_build(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    build_number: int,
    build_details: Optional[Dict[str, Any]],
    console_text: Optional[str],
    force_refresh: bool = False,
) -> List[BuildSonarQubeReport]:
    configured_steps, abort_on_qg_fail = extract_configured_sonar_steps(pipeline, branch)

    existing_reports = (
        db.query(BuildSonarQubeReport)
        .filter(
            BuildSonarQubeReport.subscription_id == sub.id,
            BuildSonarQubeReport.pipeline_id == pipeline.id,
            BuildSonarQubeReport.branch == branch,
            BuildSonarQubeReport.build_number == build_number,
        )
        .order_by(BuildSonarQubeReport.step_index.asc())
        .all()
    )

    if existing_reports and not force_refresh:
        if all(
            r.collection_status in ("READY", "FAILED", "NOT_EXECUTED", "ABORTED_BEFORE_SCAN")
            or (r.collection_status == "PARTIAL" and (_report_has_any_metrics(r) or not r.ce_task_id))
            for r in existing_reports
        ):
            # If build finished and all reports reached a terminal state, return cached DB snapshot immediately!
            if not (build_details or {}).get("building"):
                return existing_reports

    attributions = _extract_attribution_from_jenkins(
        db=db,
        sub=sub,
        pipeline=pipeline,
        branch=branch,
        build_number=build_number,
        build_details=build_details,
        console_text=console_text,
        configured_steps=configured_steps,
    )

    if not attributions:
        # Pipeline has no SonarQube Scan step and build has no SonarQube logs/artifacts
        return existing_reports

    sonar_cfg = resolve_sonarqube_instance_optional(db, sub.id, require_active=False)
    build_status = (
        "Running"
        if (build_details or {}).get("building")
        else str((build_details or {}).get("result") or "UNKNOWN").upper()
    )

    saved_reports: List[BuildSonarQubeReport] = []
    client = SonarQubeClient(sonar_cfg) if sonar_cfg else None

    for attr in attributions:
        step_key = attr["step_key"]
        project_key = str(attr.get("project_key") or pipeline.identifier)
        ce_task_id = attr.get("ce_task_id")

        report = next((r for r in existing_reports if r.step_key == step_key), None)
        if _should_preserve_existing_snapshot(report, force_refresh=False) and not force_refresh:
            saved_reports.append(report)  # type: ignore[arg-type]
            continue

        if not report:
            report = BuildSonarQubeReport(
                subscription_id=sub.id,
                pipeline_id=pipeline.id,
                branch=branch,
                build_number=build_number,
                step_key=step_key,
            )
            db.add(report)

        report.pipeline_type = pipeline.pipeline_type
        report.jenkins_instance_id = pipeline.jenkins_instance_id
        report.jenkins_job_path = pipeline.jenkins_job_path
        report.jenkins_build_url = (build_details or {}).get("url")
        report.scan_step_id = attr.get("scan_step_id")
        report.step_index = int(attr.get("step_index") or 0)
        report.step_name = str(attr.get("step_name") or "SonarQube Scan")
        report.project_key = project_key
        report.project_name = str(attr.get("project_name") or pipeline.pipeline_name)
        report.commit_id = attr.get("git_commit") or (build_details or {}).get("commit_id") or report.commit_id
        report.abort_pipeline_on_qg_fail = abort_on_qg_fail
        report.ce_task_id = ce_task_id or report.ce_task_id
        report.attribution_source = attr.get("attribution_source") or "none"
        report.report_task_metadata_json = attr.get("report_task_metadata") or {}

        # Case 1: Build has no CE Task ID / attribution yet
        if not report.ce_task_id:
            if build_status == "Running":
                report.collection_status = "PROCESSING"
                report.scanner_status = "RUNNING"
                report.qg_status = "PENDING"
                report.error_detail = "Jenkins build is still running; SonarQube analysis will appear once scan completes."
            elif build_status == "ABORTED":
                report.collection_status = "ABORTED_BEFORE_SCAN"
                report.scanner_status = "ABORTED"
                report.qg_status = "UNAVAILABLE"
                report.error_detail = "This build was aborted before SonarQube analysis completed."
            elif attr.get("scan_exit_code") not in (None, 0):
                report.collection_status = "FAILED"
                report.scanner_status = "FAILED"
                report.qg_status = "UNAVAILABLE"
                report.error_detail = "SonarQube analysis failed during scanner execution."
            else:
                report.collection_status = "NOT_EXECUTED"
                report.scanner_status = "NOT_EXECUTED"
                report.qg_status = "NOT_EVALUATED"
                report.error_detail = "SonarQube analysis was not executed for this build."
            db.commit()
            db.refresh(report)
            saved_reports.append(report)
            continue

        # Case 2: SonarQube instance not configured / unreachable
        if not client or not sonar_cfg:
            if not report.is_snapshot_complete:
                report.collection_status = "UNREACHABLE"
                report.qg_status = "UNAVAILABLE"
                report.error_detail = "Unable to connect to the configured SonarQube instance."
            db.commit()
            db.refresh(report)
            saved_reports.append(report)
            continue

        report.sonarqube_instance_id = sonar_cfg.instance_id

        with _project_branch_lock(f"{sub.id}:{project_key}:{branch}"):
            try:
                version = client.get_server_version()
                edition_info = client.get_edition_info()
                supports_branches = bool(edition_info.get("supports_branches"))
                sonar_branch = branch if supports_branches else None
                report.sonarqube_version = version
                report.sonarqube_edition = str(edition_info.get("edition") or "community")
                report.supports_branches = supports_branches
                report.sonar_branch = sonar_branch
                report.dashboard_url = attr.get("dashboard_url") or _build_native_sonar_url(
                    sonar_cfg.service_url, project_key, sonar_branch, supports_branches
                )

                ce_task = client.get_ce_task(report.ce_task_id)
                ce_status = str(ce_task.get("status") or "PENDING").upper()
                report.scanner_status = ce_status
                report.project_key = ce_task.get("componentKey") or project_key
                report.project_name = ce_task.get("componentName") or report.project_name
                report.duration_ms = ce_task.get("executionTimeMs") or report.duration_ms

                if ce_status in ("PENDING", "IN_PROGRESS"):
                    report.collection_status = "PROCESSING"
                    report.qg_status = "PENDING"
                    report.error_detail = None
                    db.commit()
                    db.refresh(report)
                    saved_reports.append(report)
                    continue

                if ce_status in ("FAILED", "CANCELED"):
                    report.collection_status = "FAILED"
                    report.qg_status = "UNAVAILABLE"
                    report.analyzed_at = _parse_dt(ce_task.get("executedAt") or ce_task.get("submittedAt"))
                    report.error_detail = ce_task.get("errorMessage") or "SonarQube analysis failed for this build."
                    db.commit()
                    db.refresh(report)
                    saved_reports.append(report)
                    continue

                # CE Task succeeded -> exact build analysisId
                analysis_id = ce_task.get("analysisId")
                if not analysis_id:
                    report.collection_status = "FAILED"
                    report.qg_status = "UNAVAILABLE"
                    report.error_detail = "SonarQube Compute Engine task completed without an analysisId."
                    db.commit()
                    db.refresh(report)
                    saved_reports.append(report)
                    continue

                # If this exact build snapshot is already completely captured with the same analysis_id
                # AND a newer build already superseded it on SonarQube, keep the immutable snapshot intact!
                already_captured = bool(
                    report.is_snapshot_complete
                    and report.analysis_id == analysis_id
                    and report.collection_status == "READY"
                )

                report.analysis_id = analysis_id
                report.analyzed_at = _parse_dt(ce_task.get("executedAt") or ce_task.get("submittedAt"))

                supported_metrics = client.get_supported_metrics()

                # Always fetch build-exact Quality Gate status via analysisId
                qg_payload = client.get_quality_gate_status(analysis_id)
                report.qg_status = _normalize_qg_status(qg_payload.get("status"))
                report.qg_name = client.get_project_quality_gate_meta(report.project_key or project_key)
                qg_conditions = _format_qg_conditions(qg_payload.get("conditions") or [], supported_metrics)
                report.qg_conditions_json = qg_conditions

                # Verify whether this analysisId is STILL the latest analysis in SonarQube for (projectKey, branch)
                analyses_list = client.search_project_analyses(
                    report.project_key or project_key, branch=sonar_branch, ps=50
                )
                latest_analysis = analyses_list[0] if analyses_list else None
                latest_analysis_id = latest_analysis.get("key") if isinstance(latest_analysis, dict) else None
                matched_analysis = next(
                    (a for a in analyses_list if isinstance(a, dict) and a.get("key") == analysis_id),
                    None,
                )
                matched_analysis_date: Optional[str] = None
                analysis_snapshot_dt: Optional[datetime] = None
                if matched_analysis:
                    if not report.commit_id and matched_analysis.get("revision"):
                        report.commit_id = str(matched_analysis["revision"])
                    if matched_analysis.get("date"):
                        matched_analysis_date = str(matched_analysis["date"])
                        analysis_snapshot_dt = _parse_dt(matched_analysis_date)
                        if not report.analyzed_at:
                            report.analyzed_at = analysis_snapshot_dt

                is_currently_latest = bool(latest_analysis_id is None or latest_analysis_id == analysis_id)

                if already_captured and not is_currently_latest:
                    # Preserve our immutable DB snapshot for issues/measures/hotspots; only ensure overview stays synced
                    report.overview_json = {
                        **(report.overview_json or {}),
                        "qg_status": report.qg_status,
                        "qg_name": report.qg_name,
                        "abort_pipeline_on_qg_fail": report.abort_pipeline_on_qg_fail,
                        "is_currently_latest_in_sonarqube": False,
                    }
                    db.commit()
                    db.refresh(report)
                    saved_reports.append(report)
                    continue

                if is_currently_latest:
                    # This build IS the latest analysis in SonarQube -> safe to capture complete immutable snapshot!
                    avail_keys = set(supported_metrics.keys())
                    wanted = [
                        k for k in (OVERALL_METRIC_CANDIDATES + NEW_CODE_METRIC_CANDIDATES)
                        if not avail_keys or k in avail_keys
                    ]
                    comp_resp = client.get_component_measures(
                        report.project_key or project_key, wanted, branch=sonar_branch
                    )
                    comp = comp_resp.get("component") or {}
                    if comp.get("name"):
                        report.project_name = str(comp["name"])
                    raw_measures = {
                        str(m.get("metric")): m
                        for m in (comp.get("measures") or [])
                        if isinstance(m, dict) and m.get("metric")
                    }
                    overall, new_code, grouped = _build_structured_metrics(raw_measures, supported_metrics)

                    issues_resp = client.search_issues(report.project_key or project_key, branch=sonar_branch)
                    normalized_issues = [
                        _normalize_issue_item(it, report.project_key or project_key)
                        for it in (issues_resp.get("issues") or [])
                    ]
                    issue_summary = _compute_issue_summary(normalized_issues, issues_resp.get("total"))

                    # Cache rule descriptions for top rules referenced in issues
                    rules_cache = dict(report.rules_cache_json or {})
                    unique_rules = list(dict.fromkeys(it["rule"] for it in normalized_issues if it.get("rule")))
                    for rkey in unique_rules[:60]:
                        if rkey not in rules_cache:
                            rdetail = client.get_rule_details(rkey)
                            if rdetail:
                                rules_cache[rkey] = {
                                    "key": rkey,
                                    "name": rdetail.get("name"),
                                    "severity": rdetail.get("severity"),
                                    "type": rdetail.get("type"),
                                    "langName": rdetail.get("langName"),
                                    "htmlDesc": rdetail.get("htmlDesc"),
                                    "mdDesc": rdetail.get("mdDesc"),
                                    "descriptionSections": rdetail.get("descriptionSections") or [],
                                    "remediationFuncDescription": (rdetail.get("debtOverloaded") or rdetail.get("remFnType")),
                                    "sysTags": rdetail.get("sysTags") or [],
                                    "tags": rdetail.get("tags") or [],
                                }

                    hotspots_items: List[Dict[str, Any]] = []
                    hotspots_total = 0
                    try:
                        hs_resp = client.search_hotspots(report.project_key or project_key, branch=sonar_branch)
                        hotspots_total = int(hs_resp.get("total") or 0)
                        for hs in (hs_resp.get("hotspots") or [])[:150]:
                            hs_key = hs.get("key")
                            detail = client.get_hotspot_detail(hs_key) if hs_key and len(hotspots_items) < 40 else None
                            rule_info = (detail or {}).get("rule") or {}
                            comp_str = str(hs.get("component") or "")
                            hotspots_items.append(
                                {
                                    "key": hs_key,
                                    "message": hs.get("message") or "",
                                    "component": comp_str,
                                    "file_path": comp_str.split(":", 1)[1] if ":" in comp_str else comp_str,
                                    "line": hs.get("line"),
                                    "status": str(hs.get("status") or "TO_REVIEW").upper(),
                                    "resolution": hs.get("resolution"),
                                    "security_category": hs.get("securityCategory") or rule_info.get("securityCategory") or "others",
                                    "vulnerability_probability": hs.get("vulnerabilityProbability") or rule_info.get("vulnerabilityProbability") or "MEDIUM",
                                    "author": hs.get("author"),
                                    "creation_date": hs.get("creationDate"),
                                    "rule_key": rule_info.get("key") or hs.get("ruleKey"),
                                    "rule_name": rule_info.get("name"),
                                    "risk_description": rule_info.get("riskDescription"),
                                    "vulnerability_description": rule_info.get("vulnerabilityDescription"),
                                    "fix_recommendations": rule_info.get("fixRecommendations"),
                                }
                            )
                    except Exception as hs_exc:
                        logger.info("Hotspots unavailable on this SonarQube instance/version: %s", hs_exc)

                    reviewed_count = sum(1 for h in hotspots_items if h.get("status") == "REVIEWED")
                    to_review_count = sum(1 for h in hotspots_items if h.get("status") != "REVIEWED")

                    # Component tree for file/directory measures
                    tree_items: List[Dict[str, Any]] = []
                    try:
                        tree_metrics = [
                            k for k in ("ncloc", "coverage", "bugs", "vulnerabilities", "code_smells", "duplicated_lines_density")
                            if not avail_keys or k in avail_keys
                        ]
                        tree_resp = client.get_component_tree(
                            report.project_key or project_key, tree_metrics, branch=sonar_branch, qualifiers="FIL"
                        )
                        for comp_row in (tree_resp.get("components") or [])[:150]:
                            m_map = {
                                m["metric"]: _to_number(m.get("value"))
                                for m in (comp_row.get("measures") or [])
                                if m.get("metric")
                            }
                            tree_items.append(
                                {
                                    "key": comp_row.get("key"),
                                    "path": comp_row.get("path") or comp_row.get("name"),
                                    "language": comp_row.get("language"),
                                    "measures": m_map,
                                }
                            )
                    except Exception:
                        pass

                    report.overall_metrics_json = overall
                    report.new_code_metrics_json = new_code
                    report.measures_json = grouped
                    report.issue_summary_json = issue_summary
                    report.issues_json = {
                        "total": issue_summary["total"],
                        "by_severity": issue_summary["by_severity"],
                        "by_type": issue_summary["by_type"],
                        "by_status": issue_summary["by_status"],
                        "by_software_quality": issue_summary["by_software_quality"],
                        "available": True,
                    }
                    report.hotspots_json = {
                        "total": hotspots_total,
                        "reviewed": reviewed_count,
                        "to_review": to_review_count,
                        "security_review_rating": overall.get("security_review_rating"),
                        "items": hotspots_items,
                        "available": True,
                    }
                    report.code_tree_json = {"total_files": len(tree_items), "files": tree_items}
                    report.rules_cache_json = rules_cache
                    report.is_snapshot_complete = True
                    report.collection_status = "READY"
                    report.error_detail = None
                    report.overview_json = {
                        "qg_status": report.qg_status,
                        "qg_name": report.qg_name,
                        "abort_pipeline_on_qg_fail": report.abort_pipeline_on_qg_fail,
                        "is_currently_latest_in_sonarqube": True,
                        "overall": overall,
                        "new_code": new_code,
                        "issue_summary": issue_summary,
                    }

                    db.flush()
                    _replace_report_issues(db, report, normalized_issues)
                else:
                    # Historical build already superseded in SonarQube before DB capture:
                    # NEVER overwrite with current latest issues/hotspots; use historical search_history + QG analysisId!
                    target_hist_dt = (
                        analysis_snapshot_dt
                        or report.analyzed_at
                        or _parse_dt(ce_task.get("submittedAt"))
                    )
                    hist_from_iso = (
                        _format_sonar_datetime(target_hist_dt - timedelta(minutes=10))
                        if target_hist_dt
                        else None
                    )
                    hist_to_iso = (
                        _format_sonar_datetime(target_hist_dt + timedelta(minutes=10))
                        if target_hist_dt
                        else None
                    )
                    avail_keys = set(supported_metrics.keys())
                    hist_metrics_keys = [
                        k for k in (
                            "bugs",
                            "reliability_issues",
                            "vulnerabilities",
                            "security_issues",
                            "code_smells",
                            "maintainability_issues",
                            "violations",
                            "security_hotspots",
                            "security_hotspots_reviewed",
                            "security_review_rating",
                            "coverage",
                            "line_coverage",
                            "branch_coverage",
                            "lines_to_cover",
                            "uncovered_lines",
                            "duplicated_lines_density",
                            "duplicated_lines",
                            "duplicated_blocks",
                            "sqale_index",
                            "sqale_debt_ratio",
                            "ncloc",
                            "lines",
                            "files",
                            "tests",
                            "reliability_rating",
                            "security_rating",
                            "sqale_rating",
                        )
                        if not avail_keys or k in avail_keys
                    ]
                    raw_hist_measures: Dict[str, Dict[str, Any]] = {}
                    if hist_metrics_keys:
                        mh: Dict[str, Any] = {"measures": []}
                        try:
                            mh = client.get_measures_history(
                                report.project_key or project_key,
                                hist_metrics_keys,
                                branch=sonar_branch,
                                from_iso=hist_from_iso,
                                to_iso=hist_to_iso,
                            )
                        except Exception as hist_exc:
                            logger.info(
                                "Windowed search_history lookup failed for build #%s (%s); retrying without date filter",
                                build_number,
                                hist_exc,
                            )
                            mh = {"measures": []}

                        has_any_hist = any(bool(m_row.get("history")) for m_row in (mh.get("measures") or []))
                        if not has_any_hist and (hist_from_iso or hist_to_iso):
                            try:
                                mh = client.get_measures_history(
                                    report.project_key or project_key,
                                    hist_metrics_keys,
                                    branch=sonar_branch,
                                )
                            except Exception as hist_exc2:
                                logger.warning(
                                    "Unfiltered search_history lookup failed for build #%s: %s",
                                    build_number,
                                    hist_exc2,
                                )
                                mh = {"measures": []}

                        for m_row in mh.get("measures") or []:
                            mkey = m_row.get("metric")
                            h_vals = m_row.get("history") or []
                            if mkey and h_vals:
                                chosen = _pick_closest_history_entry(
                                    h_vals,
                                    target_hist_dt,
                                    exact_date_str=matched_analysis_date,
                                )
                                if chosen and chosen.get("value") is not None:
                                    raw_hist_measures[mkey] = {"metric": mkey, "value": chosen.get("value")}

                    overall, new_code, grouped = _build_structured_metrics(raw_hist_measures, supported_metrics)
                    report.overall_metrics_json = overall
                    report.new_code_metrics_json = new_code
                    report.measures_json = grouped
                    report.issue_summary_json = {"total": None, "by_severity": {}, "by_type": {}, "by_status": {}, "by_software_quality": {}}
                    report.issues_json = {
                        "total": None,
                        "available": False,
                        "unavailable_reason": "SonarQube analysis results are not available for this historical build.",
                        "items": [],
                    }
                    report.hotspots_json = {
                        "total": None,
                        "reviewed": None,
                        "to_review": None,
                        "security_review_rating": overall.get("security_review_rating"),
                        "available": False,
                        "unavailable_reason": "Security Hotspots list was superseded by a newer analysis on SonarQube.",
                        "items": [],
                    }
                    report.attribution_source = "partial_history"
                    report.is_snapshot_complete = False
                    report.collection_status = "PARTIAL"
                    report.error_detail = "Some analysis metrics are unavailable."
                    report.overview_json = {
                        "qg_status": report.qg_status,
                        "qg_name": report.qg_name,
                        "abort_pipeline_on_qg_fail": report.abort_pipeline_on_qg_fail,
                        "is_currently_latest_in_sonarqube": False,
                        "overall": overall,
                        "new_code": new_code,
                        "issue_summary": report.issue_summary_json,
                    }

                db.commit()
                db.refresh(report)
                saved_reports.append(report)

            except (httpx.ConnectError, httpx.TimeoutException, httpx.RequestError) as net_exc:
                logger.warning("SonarQube unreachable while collecting build #%s: %s", build_number, net_exc)
                if not report.is_snapshot_complete:
                    report.collection_status = "UNREACHABLE"
                    report.qg_status = "UNAVAILABLE"
                    report.error_detail = "Unable to connect to the configured SonarQube instance."
                db.commit()
                db.refresh(report)
                saved_reports.append(report)
            except SonarQubeApiError as sq_exc:
                logger.warning("SonarQube API error for build #%s: %s", build_number, sq_exc)
                if not report.is_snapshot_complete:
                    report.collection_status = "FAILED" if sq_exc.status_code != 404 else "HISTORICAL_UNAVAILABLE"
                    report.qg_status = "UNAVAILABLE"
                    report.error_detail = (
                        "SonarQube analysis results are not available for this historical build."
                        if sq_exc.status_code == 404
                        else f"SonarQube returned HTTP {sq_exc.status_code}."
                    )
                db.commit()
                db.refresh(report)
                saved_reports.append(report)

    return saved_reports


def fetch_sonarqube_file_source(
    db: Session,
    sub: Subscription,
    report: BuildSonarQubeReport,
    component_key: str,
    from_line: int = 1,
    to_line: int = 200,
) -> Dict[str, Any]:
    if not report.project_key or (
        component_key != report.project_key and not component_key.startswith(f"{report.project_key}:")
    ):
        raise ValueError("Requested component does not belong to this build's SonarQube project.")

    sonar_cfg = resolve_sonarqube_instance_optional(db, sub.id, require_active=False)
    if not sonar_cfg:
        return {"component": component_key, "sources": [], "available": False, "error": "Unable to connect to the configured SonarQube instance."}

    client = SonarQubeClient(sonar_cfg)
    try:
        res = client.get_source_lines(
            component_key, from_line=from_line, to_line=to_line, branch=report.sonar_branch
        )
        return {**res, "available": True}
    except Exception as exc:
        return {"component": component_key, "sources": [], "available": False, "error": str(exc)}


def get_sonarqube_history_for_branch(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    step_key: Optional[str] = None,
    limit: int = 30,
) -> Dict[str, Any]:
    q = db.query(BuildSonarQubeReport).filter(
        BuildSonarQubeReport.subscription_id == sub.id,
        BuildSonarQubeReport.pipeline_id == pipeline.id,
        BuildSonarQubeReport.branch == branch,
    )
    if step_key:
        q = q.filter(BuildSonarQubeReport.step_key == step_key)

    rows = q.order_by(BuildSonarQubeReport.build_number.desc()).limit(limit).all()
    if not step_key and rows:
        first_sk = rows[0].step_key
        rows = [r for r in rows if r.step_key == first_sk]

    # Match Jenkins build status from BuildExecutionSnapshot
    build_nums = [r.build_number for r in rows]
    snaps_by_num: Dict[int, BuildExecutionSnapshot] = {}
    if build_nums:
        snaps = (
            db.query(BuildExecutionSnapshot)
            .filter(
                BuildExecutionSnapshot.subscription_id == sub.id,
                BuildExecutionSnapshot.pipeline_id == pipeline.id,
                BuildExecutionSnapshot.branch == branch,
                BuildExecutionSnapshot.build_number.in_(build_nums),
            )
            .all()
        )
        snaps_by_num = {s.build_number: s for s in snaps}

    series: List[Dict[str, Any]] = []
    for r in reversed(rows):
        ov = r.overall_metrics_json or (r.overview_json or {}).get("overall") or {}
        snap = snaps_by_num.get(r.build_number)
        series.append(
            {
                "build_number": r.build_number,
                "branch": r.branch,
                "step_key": r.step_key,
                "analysis_id": r.analysis_id,
                "analyzed_at": r.analyzed_at.isoformat() if r.analyzed_at else None,
                "jenkins_status": snap.status if snap else None,
                "qg_status": r.qg_status,
                "collection_status": r.collection_status,
                "commit_id": r.commit_id,
                "bugs": ov.get("bugs"),
                "vulnerabilities": ov.get("vulnerabilities"),
                "code_smells": ov.get("code_smells"),
                "security_hotspots": ov.get("security_hotspots"),
                "coverage": ov.get("coverage"),
                "duplicated_lines_density": ov.get("duplicated_lines_density"),
                "technical_debt_minutes": ov.get("technical_debt_minutes"),
                "technical_debt_formatted": ov.get("technical_debt_formatted"),
                "lines_of_code": ov.get("lines_of_code"),
                "reliability_rating": ov.get("reliability_rating"),
                "security_rating": ov.get("security_rating"),
                "maintainability_rating": ov.get("maintainability_rating"),
            }
        )

    comparison = None
    if len(series) >= 2:
        curr = series[-1]
        prev = series[-2]

        def diff(field: str) -> Optional[float]:
            c_v = curr.get(field)
            p_v = prev.get(field)
            if c_v is None or p_v is None:
                return None
            return round(float(c_v) - float(p_v), 2)

        comparison = {
            "current_build": curr["build_number"],
            "previous_build": prev["build_number"],
            "bugs_delta": diff("bugs"),
            "vulnerabilities_delta": diff("vulnerabilities"),
            "code_smells_delta": diff("code_smells"),
            "coverage_delta": diff("coverage"),
            "duplications_delta": diff("duplicated_lines_density"),
            "technical_debt_delta_min": diff("technical_debt_minutes"),
        }

    return {
        "pipeline_id": pipeline.id,
        "branch": branch,
        "step_key": step_key or (rows[0].step_key if rows else None),
        "series": series,
        "comparison": comparison,
    }
