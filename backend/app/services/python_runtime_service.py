import os
import re
import time
from typing import Any, Dict, List, Optional, Tuple

import httpx
from fastapi import HTTPException, status

PYTHON_VERSION_RE = re.compile(r"^\d+\.\d+(?:\.\d+)?$")
POETRY_VERSION_RE = re.compile(r"^[A-Za-z0-9._+-]{1,32}$")

_CACHE_TTL_SECONDS = 600
_IMAGE_VALIDATION_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}


def validate_python_version_format(version: str) -> str:
    clean = str(version or "").strip()
    if not clean or not PYTHON_VERSION_RE.match(clean):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Invalid Python runtime version '{version}'. "
                "Specify a valid major.minor or major.minor.patch version such as '3.10', '3.10.5', '3.11', '3.12', or '3.13'."
            ),
        )
    parts = [int(p) for p in clean.split(".")]
    if parts[0] < 3:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported Python major version '{clean}'. Python 3.x is required.",
        )
    return clean


def validate_poetry_version_format(version: str) -> str:
    clean = str(version or "").strip()
    if not clean:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Poetry version is required when Poetry is selected as the Python dependency manager.",
        )
    if not POETRY_VERSION_RE.match(clean):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid Poetry version '{version}'. Use a PEP 440 version such as '1.1.13', '1.8.5', or '2.1.0'.",
        )
    return clean


def get_python_major_minor(version: str) -> str:
    clean = validate_python_version_format(version)
    parts = clean.split(".")
    return f"{parts[0]}.{parts[1]}"


def get_python_image_tag(version: str) -> str:
    clean = validate_python_version_format(version)
    return f"{clean}-slim"


def get_python_image_ref(version: str, registry_image: str = "") -> str:
    tag = get_python_image_tag(version)
    base = (registry_image or os.getenv("PYTHON_BASE_IMAGE_REPOSITORY") or "python").strip().rstrip("/")
    return f"{base}:{tag}"


def get_python_agent_label(version: str) -> str:
    clean = validate_python_version_format(version)
    slug = clean.replace(".", "-")
    return f"python-agent-{slug}"


def verify_python_image_available(version: str, force_refresh: bool = False) -> Dict[str, Any]:
    clean = validate_python_version_format(version)
    tag = get_python_image_tag(clean)
    image_ref = get_python_image_ref(clean)
    agent_label = get_python_agent_label(clean)

    now = time.time()
    if not force_refresh and tag in _IMAGE_VALIDATION_CACHE:
        cached_at, cached_payload = _IMAGE_VALIDATION_CACHE[tag]
        if now - cached_at < _CACHE_TTL_SECONDS:
            return cached_payload

    docker_hub_url = f"https://hub.docker.com/v2/repositories/library/python/tags/{tag}"
    try:
        with httpx.Client(timeout=10.0, follow_redirects=False) as client:
            resp = client.get(docker_hub_url, headers={"Accept": "application/json"})
            if resp.status_code == 200:
                data = resp.json()
                payload = {
                    "valid": True,
                    "version": clean,
                    "major_minor": get_python_major_minor(clean),
                    "tag": tag,
                    "image": image_ref,
                    "agent_label": agent_label,
                    "digest": data.get("digest") or None,
                }
                _IMAGE_VALIDATION_CACHE[tag] = (now, payload)
                return payload
            if resp.status_code == 404:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=(
                        f"Python runtime image '{image_ref}' was not found on Docker Hub. "
                        "Provide a valid released Python version (e.g. '3.10', '3.10.5', '3.11', '3.12', '3.13')."
                    ),
                )
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Docker Hub returned HTTP {resp.status_code} while validating image '{image_ref}'.",
            )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Failed to verify Python runtime image '{image_ref}' against Docker Hub: {exc}",
        )


def clear_python_image_validation_cache() -> None:
    _IMAGE_VALIDATION_CACHE.clear()


def _collect_branch_python_versions(
    stages: List[Dict[str, Any]],
    branch_cfg: Optional[Dict[str, Any]] = None,
) -> List[str]:
    versions: List[str] = []
    seen = set()

    def _add(ver: Any) -> None:
        raw = str(ver or "").strip()
        if raw and raw not in seen:
            seen.add(raw)
            versions.append(raw)

    active_steps = [
        step
        for st in (stages or [])
        for step in (st.get("steps") or [])
        if step.get("enabled") is not False
    ]
    for step in active_steps:
        stype = step.get("type") or ""
        cfg = step.get("config") or {}
        if stype.startswith("Python"):
            if cfg.get("pythonVersion"):
                _add(cfg.get("pythonVersion"))
            elif branch_cfg and branch_cfg.get("runtimeVersion"):
                _add(branch_cfg.get("runtimeVersion"))
        elif stype == "SonarQubeScan" and cfg.get("pythonVersion"):
            # SonarQube pythonVersion may be major.minor; keep branch runtime if patch matches
            if not (branch_cfg and str(branch_cfg.get("language") or "").lower() == "python"):
                _add(cfg.get("pythonVersion"))

    if branch_cfg:
        lang = str(branch_cfg.get("language") or "").lower()
        tool = str(branch_cfg.get("buildTool") or "").lower()
        if lang == "python" or tool in ("pip", "poetry"):
            if branch_cfg.get("runtimeVersion"):
                _add(branch_cfg.get("runtimeVersion"))

    return versions


def validate_and_collect_pipeline_python_runtimes(
    pipeline_cfg: Dict[str, Any],
    branch_cfg_root: Optional[Dict[str, Any]] = None,
    pipeline_type: str = "SingleBranch",
    target_branch: Optional[str] = None,
    verify_registry: bool = True,
) -> List[Dict[str, Any]]:
    """
    Validates all Python runtime versions and mandatory Poetry versions configured
    in the pipeline (SingleBranch or selected branches of Multibranch), and optionally
    verifies Docker Hub availability for each distinct Python image tag.
    """
    mb = (pipeline_cfg or {}).get("multibranchConfig") or branch_cfg_root or {}
    collected_versions: List[str] = []
    seen_versions = set()

    def _inspect_stages(stages: List[Dict[str, Any]], br_cfg: Optional[Dict[str, Any]]) -> None:
        for st in (stages or []):
            for step in (st.get("steps") or []):
                if step.get("enabled") is False:
                    continue
                if step.get("type") == "PythonDependencyInstall":
                    cfg = step.get("config") or {}
                    mgr = str(cfg.get("dependencyManager") or "pip").strip()
                    if mgr == "Poetry":
                        validate_poetry_version_format(str(cfg.get("poetryVersion") or ""))
        for ver in _collect_branch_python_versions(stages, br_cfg):
            clean = validate_python_version_format(ver)
            if clean not in seen_versions:
                seen_versions.add(clean)
                collected_versions.append(clean)

    if pipeline_type == "Multibranch" and isinstance(mb, dict):
        selected = mb.get("selectedBranches") or []
        branch_configs = mb.get("branchConfigs") or {}
        branches = [target_branch] if (target_branch and target_branch in branch_configs) else selected
        if not branches and branch_configs:
            branches = list(branch_configs.keys())
        for br in branches:
            br_cfg = branch_configs.get(br) or {}
            br_stages = br_cfg.get("stages") or []
            _inspect_stages(br_stages, br_cfg)
    else:
        single_stages = (pipeline_cfg or {}).get("stages") or []
        _inspect_stages(single_stages, branch_cfg_root or {})

    validated: List[Dict[str, Any]] = []
    for ver in collected_versions:
        if verify_registry:
            validated.append(verify_python_image_available(ver))
        else:
            validated.append(
                {
                    "valid": True,
                    "version": ver,
                    "major_minor": get_python_major_minor(ver),
                    "tag": get_python_image_tag(ver),
                    "image": get_python_image_ref(ver),
                    "agent_label": get_python_agent_label(ver),
                }
            )
    return validated
