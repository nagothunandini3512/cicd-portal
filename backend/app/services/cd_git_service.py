import base64
import hashlib
import uuid
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote, urlparse

import httpx
import yaml
from fastapi import HTTPException, status

from app.config import get_settings
from app.security import validate_external_url
from app.services.github_service import (
    _github_headers,
    commit_jenkinsfile_or_open_pr,
    get_file_sha_if_exists,
    get_repository_file_content,
    list_repository_branches,
    list_repository_commits,
    list_repository_tree,
    parse_github_owner_repo,
)

settings = get_settings()
GITHUB_API_BASE = "https://api.github.com"


def detect_git_provider(url: str) -> str:
    lower = (url or "").strip().lower()
    if lower.startswith("oci://"):
        return "oci"
    if "github.com" in lower:
        return "github"
    if "gitlab.com" in lower or "/gitlab" in lower:
        return "gitlab"
    if "bitbucket.org" in lower:
        return "bitbucket"
    if "dev.azure.com" in lower or "visualstudio.com" in lower:
        return "azure_devops"
    return "generic_git"


def discover_repository(
    *,
    repo_url: str,
    repo_type: str,
    auth_method: str = "Public",
    token: Optional[str] = None,
    username: Optional[str] = None,
    ref: Optional[str] = None,
    path_prefix: str = "",
) -> Dict[str, Any]:
    """
    Auto-discovers repository branches, tags, commits, file tree, and detected
    GitOps deployment structures (Helm Chart.yaml, values*.yaml, kustomization.yaml, K8s YAML).
    """
    clean_url = repo_url.strip()
    if repo_type == "Helm":
        return _discover_helm_repo(clean_url, username=username, token=token)
    if repo_type == "OCI" or clean_url.startswith("oci://"):
        return _discover_oci_repo(clean_url, username=username, token=token)

    validate_external_url(clean_url, allow_http=True, allow_private=False)
    provider = detect_git_provider(clean_url)
    if provider == "github":
        return _discover_github_git_repo(
            clean_url, token=token, ref=ref, path_prefix=path_prefix
        )
    if provider == "gitlab":
        return _discover_gitlab_repo(
            clean_url, token=token, ref=ref, path_prefix=path_prefix
        )

    return {
        "provider": provider,
        "repo_type": repo_type,
        "url": clean_url,
        "empty": False,
        "branches": [{"name": ref or "main", "commit_sha": "", "protected": False}],
        "tags": [],
        "commits": [],
        "tree": [],
        "detected": {
            "helm_charts": [],
            "value_files": [],
            "kustomize_dirs": [],
            "manifest_dirs": [],
        },
        "note": (
            f"Deep browser discovery uses native GitHub/GitLab APIs; "
            f"Argo CD repo-server handles direct reconciliation for {provider}."
        ),
    }


def _discover_github_git_repo(
    repo_url: str,
    *,
    token: Optional[str],
    ref: Optional[str],
    path_prefix: str,
) -> Dict[str, Any]:
    owner, repo = parse_github_owner_repo(repo_url)
    headers = (
        _github_headers(token)
        if token
        else {
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "DevForge-CICD-SaaS/1.0",
        }
    )

    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        repo_meta_resp = client.get(f"{GITHUB_API_BASE}/repos/{owner}/{repo}", headers=headers)
        if repo_meta_resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"GitHub repository inspection failed (HTTP {repo_meta_resp.status_code}).",
            )
        repo_meta = repo_meta_resp.json()
        default_branch = str(repo_meta.get("default_branch") or "main")
        target_ref = ref or default_branch

        branches_resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/branches",
            params={"per_page": 50},
            headers=headers,
        )
        branches = []
        if branches_resp.status_code == 200:
            for b in branches_resp.json() or []:
                branches.append(
                    {
                        "name": b.get("name"),
                        "commit_sha": (b.get("commit") or {}).get("sha") or "",
                        "protected": bool(b.get("protected", False)),
                    }
                )

        tags_resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/tags",
            params={"per_page": 30},
            headers=headers,
        )
        tags = (
            [{"name": t.get("name"), "commit_sha": (t.get("commit") or {}).get("sha") or ""} for t in tags_resp.json()]
            if tags_resp.status_code == 200
            else []
        )

        is_empty = len(branches) == 0 and repo_meta.get("size", 0) == 0
        if is_empty:
            return {
                "provider": "github",
                "repo_type": "Git",
                "url": repo_url,
                "default_branch": default_branch,
                "active_ref": target_ref,
                "empty": True,
                "branches": [],
                "tags": [],
                "commits": [],
                "tree": [],
                "detected": {
                    "helm_charts": [],
                    "value_files": [],
                    "kustomize_dirs": [],
                    "manifest_dirs": [],
                },
            }

        commits: List[Dict[str, Any]] = []
        try:
            commits_resp = client.get(
                f"{GITHUB_API_BASE}/repos/{owner}/{repo}/commits",
                params={"sha": target_ref, "per_page": 15},
                headers=headers,
            )
            if commits_resp.status_code == 200:
                for c in commits_resp.json() or []:
                    cm = c.get("commit") or {}
                    au = cm.get("author") or {}
                    commits.append(
                        {
                            "sha": c.get("sha") or "",
                            "short_sha": str(c.get("sha") or "")[:7],
                            "message": str(cm.get("message") or "").splitlines()[0],
                            "author": au.get("name") or (c.get("author") or {}).get("login") or "",
                            "date": au.get("date") or "",
                        }
                    )
        except Exception:
            pass

        tree: List[Dict[str, Any]] = []
        tree_resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/git/trees/{quote(target_ref, safe='')}",
            params={"recursive": "1"},
            headers=headers,
        )
        if tree_resp.status_code == 200:
            raw_tree = (tree_resp.json() or {}).get("tree") or []
            clean_prefix = path_prefix.strip("/")
            for item in raw_tree:
                p = str(item.get("path") or "")
                if clean_prefix and not (p == clean_prefix or p.startswith(clean_prefix + "/")):
                    continue
                tree.append(
                    {
                        "path": p,
                        "type": item.get("type") or "blob",
                        "size": int(item.get("size") or 0),
                        "sha": item.get("sha") or "",
                    }
                )
                if len(tree) >= 400:
                    break

    detected = _classify_gitops_tree(tree)
    return {
        "provider": "github",
        "repo_type": "Git",
        "url": repo_url,
        "default_branch": default_branch,
        "active_ref": target_ref,
        "empty": False,
        "branches": branches,
        "tags": tags,
        "commits": commits,
        "tree": tree,
        "detected": detected,
    }


def _discover_gitlab_repo(
    repo_url: str,
    *,
    token: Optional[str],
    ref: Optional[str],
    path_prefix: str,
) -> Dict[str, Any]:
    parsed = urlparse(repo_url)
    project_path = parsed.path.strip("/").removesuffix(".git")
    api_base = f"{parsed.scheme}://{parsed.netloc}/api/v4"
    encoded_proj = quote(project_path, safe="")
    headers = {"PRIVATE-TOKEN": token} if token else {}

    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        proj_resp = client.get(f"{api_base}/projects/{encoded_proj}", headers=headers)
        if proj_resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"GitLab repository inspection failed (HTTP {proj_resp.status_code}).",
            )
        proj = proj_resp.json()
        default_branch = str(proj.get("default_branch") or "main")
        target_ref = ref or default_branch

        br_resp = client.get(
            f"{api_base}/projects/{encoded_proj}/repository/branches", headers=headers
        )
        branches = [
            {
                "name": b.get("name"),
                "commit_sha": (b.get("commit") or {}).get("id") or "",
                "protected": bool(b.get("protected", False)),
            }
            for b in (br_resp.json() if br_resp.status_code == 200 else [])
        ]
        tg_resp = client.get(
            f"{api_base}/projects/{encoded_proj}/repository/tags", headers=headers
        )
        tags = [
            {"name": t.get("name"), "commit_sha": (t.get("commit") or {}).get("id") or ""}
            for t in (tg_resp.json() if tg_resp.status_code == 200 else [])
        ]
        cm_resp = client.get(
            f"{api_base}/projects/{encoded_proj}/repository/commits",
            params={"ref_name": target_ref, "per_page": 15},
            headers=headers,
        )
        commits = [
            {
                "sha": c.get("id") or "",
                "short_sha": c.get("short_id") or str(c.get("id") or "")[:7],
                "message": c.get("title") or "",
                "author": c.get("author_name") or "",
                "date": c.get("created_at") or "",
            }
            for c in (cm_resp.json() if cm_resp.status_code == 200 else [])
        ]
        tr_resp = client.get(
            f"{api_base}/projects/{encoded_proj}/repository/tree",
            params={"ref": target_ref, "recursive": "true", "per_page": 100, "path": path_prefix},
            headers=headers,
        )
        tree = [
            {
                "path": it.get("path") or "",
                "type": "tree" if it.get("type") == "tree" else "blob",
                "size": 0,
                "sha": it.get("id") or "",
            }
            for it in (tr_resp.json() if tr_resp.status_code == 200 else [])
        ]

    return {
        "provider": "gitlab",
        "repo_type": "Git",
        "url": repo_url,
        "default_branch": default_branch,
        "active_ref": target_ref,
        "empty": len(branches) == 0,
        "branches": branches,
        "tags": tags,
        "commits": commits,
        "tree": tree,
        "detected": _classify_gitops_tree(tree),
    }


def _discover_helm_repo(
    repo_url: str, *, username: Optional[str], token: Optional[str]
) -> Dict[str, Any]:
    validate_external_url(repo_url, allow_http=True, allow_private=False)
    index_url = f"{repo_url.rstrip('/')}/index.yaml"
    auth = (username or "helm", token) if token else None
    charts: List[Dict[str, Any]] = []
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS, auth=auth) as client:
        resp = client.get(index_url)
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Failed to fetch Helm repository index.yaml (HTTP {resp.status_code}).",
            )
        idx = yaml.safe_load(resp.text) or {}
        entries = idx.get("entries") or {}
        for chart_name, versions in entries.items():
            ver_list = [str(v.get("version")) for v in (versions or []) if isinstance(v, dict) and v.get("version")]
            latest_desc = (versions[0].get("description") if versions and isinstance(versions[0], dict) else "") or ""
            charts.append(
                {
                    "name": chart_name,
                    "versions": ver_list[:25],
                    "latest": ver_list[0] if ver_list else "",
                    "description": latest_desc,
                }
            )
    return {
        "provider": "helm",
        "repo_type": "Helm",
        "url": repo_url,
        "empty": len(charts) == 0,
        "charts": charts,
        "branches": [],
        "tags": [],
        "commits": [],
        "tree": [],
        "detected": {"helm_charts": [c["name"] for c in charts], "value_files": [], "kustomize_dirs": [], "manifest_dirs": []},
    }


def _discover_oci_repo(
    oci_url: str, *, username: Optional[str], token: Optional[str]
) -> Dict[str, Any]:
    http_url = "https://" + oci_url.removeprefix("oci://")
    validate_external_url(http_url, allow_http=False, allow_private=False)
    parsed = urlparse(http_url)
    host = parsed.netloc
    repo_path = parsed.path.strip("/")
    tags: List[str] = []
    headers: Dict[str, str] = {}
    if token:
        if username:
            b64 = base64.b64encode(f"{username}:{token}".encode("utf-8")).decode("ascii")
            headers["Authorization"] = f"Basic {b64}"
        else:
            headers["Authorization"] = f"Bearer {token}"

    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(f"https://{host}/v2/{repo_path}/tags/list", headers=headers)
        if resp.status_code == 200:
            tags = [str(t) for t in ((resp.json() or {}).get("tags") or [])]

    return {
        "provider": "oci",
        "repo_type": "OCI",
        "url": oci_url,
        "empty": len(tags) == 0,
        "branches": [],
        "tags": [{"name": t} for t in tags],
        "commits": [],
        "tree": [],
        "detected": {"helm_charts": [repo_path], "value_files": [], "kustomize_dirs": [], "manifest_dirs": []},
    }


def _classify_gitops_tree(tree: List[Dict[str, Any]]) -> Dict[str, Any]:
    helm_charts: List[str] = []
    value_files: List[str] = []
    kustomize_dirs: List[str] = []
    manifest_dirs_set = set()

    for entry in tree:
        if entry.get("type") != "blob":
            continue
        path = str(entry.get("path") or "")
        lower = path.lower()
        name = lower.rsplit("/", 1)[-1]
        parent = path.rsplit("/", 1)[0] if "/" in path else "."
        if name == "chart.yaml":
            helm_charts.append(parent)
        elif name.startswith("values") and (name.endswith(".yaml") or name.endswith(".yml")):
            value_files.append(path)
        elif name in ("kustomization.yaml", "kustomization.yml"):
            kustomize_dirs.append(parent)
        elif lower.endswith((".yaml", ".yml")):
            manifest_dirs_set.add(parent)

    return {
        "helm_charts": sorted(set(helm_charts)),
        "value_files": sorted(set(value_files)),
        "kustomize_dirs": sorted(set(kustomize_dirs)),
        "manifest_dirs": sorted(manifest_dirs_set),
    }


def fetch_git_file(
    *,
    repo_url: str,
    file_path: str,
    ref: str = "main",
    token: Optional[str] = None,
) -> Dict[str, Any]:
    validate_external_url(repo_url, allow_http=True, allow_private=False)
    provider = detect_git_provider(repo_url)
    if provider == "github":
        owner, repo = parse_github_owner_repo(repo_url)
        if token:
            return get_repository_file_content(token, owner, repo, file_path, ref=ref)
        clean_path = file_path.lstrip("/")
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{quote(clean_path)}",
                params={"ref": ref},
                headers={"Accept": "application/vnd.github+json", "User-Agent": "DevForge-CICD-SaaS/1.0"},
            )
            if resp.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"File '{clean_path}' not found at ref '{ref}'.",
                )
            data = resp.json()
            decoded = base64.b64decode(data.get("content") or "").decode("utf-8", errors="replace")
            return {"path": data.get("path") or clean_path, "sha": data.get("sha") or "", "ref": ref, "content": decoded}
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail=f"File content preview is currently supported for GitHub repositories (provider={provider}).",
    )


def commit_files_to_git(
    *,
    repo_url: str,
    branch: str,
    files: List[Dict[str, str]],
    commit_message: str,
    token: str,
    commit_mode: str = "DirectCommit",  # DirectCommit | PullRequest
    pr_title: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Commit one or more generated GitOps files to GitHub directly or via Pull Request.
    """
    validate_external_url(repo_url, allow_http=True, allow_private=False)
    if detect_git_provider(repo_url) != "github":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Automated Git write operations require a connected GitHub repository with write token.",
        )
    owner, repo = parse_github_owner_repo(repo_url)
    target_branch = branch
    pr_url: Optional[str] = None
    pr_number: Optional[int] = None

    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        headers = _github_headers(token)
        if commit_mode == "PullRequest":
            ref_resp = client.get(
                f"{GITHUB_API_BASE}/repos/{owner}/{repo}/git/ref/heads/{quote(branch, safe='')}",
                headers=headers,
            )
            if ref_resp.status_code >= 400:
                raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Cannot resolve base branch '{branch}'.")
            base_sha = (ref_resp.json().get("object") or {}).get("sha")
            target_branch = f"gitops/{uuid.uuid4().hex[:8]}"
            cr_resp = client.post(
                f"{GITHUB_API_BASE}/repos/{owner}/{repo}/git/refs",
                headers=headers,
                json={"ref": f"refs/heads/{target_branch}", "sha": base_sha},
            )
            if cr_resp.status_code >= 400:
                raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Failed to create feature branch for GitOps PR.")

        commit_sha = ""
        committed_paths: List[str] = []
        for f in files:
            fpath = str(f.get("path") or "").lstrip("/")
            content = str(f.get("content") or "")
            existing_sha = get_file_sha_if_exists(token, owner, repo, fpath, target_branch)
            body: Dict[str, Any] = {
                "message": commit_message,
                "content": base64.b64encode(content.encode("utf-8")).decode("ascii"),
                "branch": target_branch,
            }
            if existing_sha:
                body["sha"] = existing_sha
            put_resp = client.put(
                f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{quote(fpath)}",
                headers=headers,
                json=body,
            )
            if put_resp.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"GitHub commit failed for '{fpath}': {put_resp.text[:250]}",
                )
            commit_sha = ((put_resp.json().get("commit") or {}).get("sha")) or commit_sha
            committed_paths.append(fpath)

        if commit_mode == "PullRequest":
            pr_resp = client.post(
                f"{GITHUB_API_BASE}/repos/{owner}/{repo}/pulls",
                headers=headers,
                json={
                    "title": (pr_title or commit_message)[:200],
                    "body": "Automated GitOps manifest update committed:\n" + "\n".join(f"- `{p}`" for p in committed_paths),
                    "head": target_branch,
                    "base": branch,
                },
            )
            if pr_resp.status_code >= 400:
                raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Failed to open GitOps Pull Request.")
            pr_data = pr_resp.json()
            pr_url = pr_data.get("html_url")
            pr_number = pr_data.get("number")

    return {
        "mode": "pr" if commit_mode == "PullRequest" else "direct",
        "branch": target_branch,
        "base_branch": branch,
        "commit_sha": commit_sha,
        "pr_url": pr_url,
        "pr_number": pr_number,
        "files": committed_paths,
    }


def update_git_yaml_key(
    existing_yaml: str,
    key_path: str,
    new_value: Any,
) -> str:
    """
    Safely mutate a dotted YAML key (e.g., 'image.tag' or 'spec.template.spec.containers.0.image')
    using PyYAML without regex corruption.
    """
    docs = list(yaml.safe_load_all(existing_yaml or "{}"))
    if not docs or docs[0] is None:
        docs = [{}]
    target_doc = docs[0]
    parts = [p for p in key_path.split(".") if p]
    if not parts:
        return existing_yaml

    cursor: Any = target_doc
    for part in parts[:-1]:
        if isinstance(cursor, list) and part.isdigit():
            idx = int(part)
            cursor = cursor[idx]
        elif isinstance(cursor, dict):
            if part not in cursor or not isinstance(cursor[part], (dict, list)):
                cursor[part] = {}
            cursor = cursor[part]
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Cannot traverse YAML key path '{key_path}' at '{part}'.",
            )

    leaf = parts[-1]
    if isinstance(cursor, list) and leaf.isdigit():
        cursor[int(leaf)] = new_value
    elif isinstance(cursor, dict):
        cursor[leaf] = new_value
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot set YAML leaf '{leaf}' in path '{key_path}'.",
        )

    if len(docs) == 1:
        return yaml.safe_dump(target_doc, sort_keys=False)
    return yaml.safe_dump_all(docs, sort_keys=False)
