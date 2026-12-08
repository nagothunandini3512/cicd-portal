import base64
import re
import uuid
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

import httpx
from fastapi import HTTPException, status

from app.config import get_settings
from app.security import validate_external_url

settings = get_settings()
GITHUB_API_BASE = "https://api.github.com"

_OWNER_REPO_RE = re.compile(
    r"(?:https?://[^/]+/|git@[^:]+:)([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?$"
)


def parse_github_owner_repo(repo_url: str) -> Tuple[str, str]:
    cleaned = (repo_url or "").strip()
    m = _OWNER_REPO_RE.search(cleaned)
    if not m:
        # Also allow bare owner/repo if provided
        parts = [p for p in cleaned.split("/") if p]
        if len(parts) == 2 and not cleaned.startswith("http"):
            return parts[0], parts[1].removesuffix(".git")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unable to parse GitHub owner/repository from URL: {repo_url}",
        )
    owner, repo = m.group(1), m.group(2)
    if repo.endswith(".git"):
        repo = repo[:-4]
    return owner, repo


def _github_headers(token: str) -> Dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "DevForge-CICD-SaaS/1.0",
    }


def _raise_github_error(resp: httpx.Response, context: str) -> None:
    try:
        body = resp.json()
        msg = body.get("message") or resp.text
    except Exception:
        msg = resp.text
    code = status.HTTP_502_BAD_GATEWAY
    if resp.status_code == 401:
        code = status.HTTP_401_UNAUTHORIZED
    elif resp.status_code == 403:
        code = status.HTTP_403_FORBIDDEN
    elif resp.status_code == 404:
        code = status.HTTP_404_NOT_FOUND
    elif resp.status_code in (409, 422):
        code = status.HTTP_409_CONFLICT
    raise HTTPException(status_code=code, detail=f"GitHub API error ({context}): {msg}")


def verify_github_token(token: str) -> Dict[str, Any]:
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(f"{GITHUB_API_BASE}/user", headers=_github_headers(token))
        if resp.status_code >= 400:
            _raise_github_error(resp, "verify_token")
        data = resp.json()
        scopes = resp.headers.get("x-oauth-scopes", "")
        return {
            "login": data.get("login"),
            "name": data.get("name"),
            "scopes": scopes or "fine-grained-pat",
        }


def test_github_repo_access(token: str, repo_url: str) -> Dict[str, Any]:
    owner, repo = parse_github_owner_repo(repo_url)
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(f"{GITHUB_API_BASE}/repos/{owner}/{repo}", headers=_github_headers(token))
        if resp.status_code >= 400:
            _raise_github_error(resp, "repo_access")
        data = resp.json()
        perms = data.get("permissions") or {}
        if not perms.get("push", False):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"GitHub token does not have write (push) permission on {owner}/{repo}.",
            )
        return data


def list_accessible_repositories(token: str) -> List[Dict[str, Any]]:
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(
            f"{GITHUB_API_BASE}/user/repos",
            params={"per_page": 100, "sort": "updated", "affiliation": "owner,collaborator,organization_member"},
            headers=_github_headers(token),
        )
        if resp.status_code >= 400:
            _raise_github_error(resp, "list_repos")
        repos = resp.json()
        return [
            {
                "id": r["id"],
                "name": r["name"],
                "full_name": r["full_name"],
                "html_url": r["html_url"],
                "clone_url": r["clone_url"],
                "default_branch": r.get("default_branch", "main"),
                "private": bool(r.get("private", False)),
                "permissions": r.get("permissions") or {},
            }
            for r in repos
        ]


def normalize_application_directory(raw: Optional[str]) -> str:
    val = str(raw or "").strip().replace("\\", "/")
    if not val or val in (".", "./", "/"):
        return "./"
    while val.startswith("./"):
        val = val[2:]
    val = val.strip("/")
    val = re.sub(r"/{2,}", "/", val)
    if not val or val == ".":
        return "./"
    parts = [p for p in val.split("/") if p]
    if any(p in (".", "..") for p in parts) or any(ord(ch) < 32 for ch in val):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid application_directory path: traversal segments or control characters are not allowed.",
        )
    return "/".join(parts)


def to_repo_relative_dir(raw: Optional[str]) -> str:
    norm = normalize_application_directory(raw)
    return "." if norm == "./" else norm


def normalize_jenkinsfile_path(raw: Optional[str], fallback_dir: Optional[str] = "./") -> str:
    val = str(raw or "").strip().replace("\\", "/")
    while val.startswith("./"):
        val = val[2:]
    val = val.lstrip("/")
    val = re.sub(r"/{2,}", "/", val)
    if not val:
        rel_dir = to_repo_relative_dir(fallback_dir)
        return "Jenkinsfile" if rel_dir == "." else f"{rel_dir}/Jenkinsfile"
    parts = [p for p in val.split("/") if p]
    if any(p in (".", "..") for p in parts) or any(ord(ch) < 32 for ch in val):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid jenkinsfile_path: traversal segments or control characters are not allowed.",
        )
    return "/".join(parts)


def derive_jenkinsfile_path(app_dir: Optional[str]) -> str:
    rel_dir = to_repo_relative_dir(app_dir)
    return "Jenkinsfile" if rel_dir == "." else f"{rel_dir}/Jenkinsfile"


def _detect_stack_from_files(
    file_names: List[str],
    app_rel_dir: str = ".",
) -> Tuple[Optional[str], str, str, str]:
    prefix = "" if not app_rel_dir or app_rel_dir == "." else f"{app_rel_dir}/"
    lower_map = {f.lower(): f for f in file_names}
    if "pom.xml" in lower_map:
        return f"{prefix}{lower_map['pom.xml']}", "Java", "Maven", "21"
    if "build.gradle.kts" in lower_map:
        return f"{prefix}{lower_map['build.gradle.kts']}", "Java", "Gradle", "21"
    if "build.gradle" in lower_map:
        return f"{prefix}{lower_map['build.gradle']}", "Java", "Gradle", "21"
    if "pyproject.toml" in lower_map:
        return f"{prefix}{lower_map['pyproject.toml']}", "Python", "Poetry", "3.12"
    if "requirements.txt" in lower_map:
        return f"{prefix}{lower_map['requirements.txt']}", "Python", "pip", "3.11"
    if "package.json" in lower_map:
        tool = "yarn" if "yarn.lock" in lower_map else "npm"
        return f"{prefix}{lower_map['package.json']}", "Node.js", tool, "20"
    tf_files = [f for f in file_names if f.lower().endswith(".tf")]
    if tf_files:
        return f"{prefix}{tf_files[0]}", "Java", "Maven", "Terraform HCL"
    return None, "Java", "Maven", "21"


def list_repository_branches(
    token: str,
    owner: str,
    repo: str,
    jenkinsfile_path: str = "Jenkinsfile",
    application_directory: str = "./",
) -> List[Dict[str, Any]]:
    app_rel_dir = to_repo_relative_dir(application_directory)
    default_jf = derive_jenkinsfile_path(application_directory)
    clean_jf = normalize_jenkinsfile_path(jenkinsfile_path or default_jf, application_directory)
    contents_subpath = "" if app_rel_dir == "." else quote(app_rel_dir, safe="/")
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/branches",
            params={"per_page": 100},
            headers=_github_headers(token),
        )
        if resp.status_code >= 400:
            _raise_github_error(resp, "list_branches")
        branches = resp.json()

        results: List[Dict[str, Any]] = []
        # Inspect application directory files for up to 20 branches to keep API latency reasonable
        for idx, b in enumerate(branches):
            b_name = b["name"]
            commit_sha = (b.get("commit") or {}).get("sha", "")
            protected = bool(b.get("protected", False))
            has_jf = False
            build_file = None
            lang, tool, runtime = "Java", "Maven", "21"

            if idx < 20:
                tree_resp = client.get(
                    f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{contents_subpath}",
                    params={"ref": b_name},
                    headers=_github_headers(token),
                )
                if tree_resp.status_code == 200 and isinstance(tree_resp.json(), list):
                    names = [item["name"] for item in tree_resp.json() if item.get("name")]
                    build_file, lang, tool, runtime = _detect_stack_from_files(names, app_rel_dir)
                    expected_parent = "" if "/" not in clean_jf else clean_jf.rsplit("/", 1)[0]
                    expected_leaf = clean_jf.rsplit("/", 1)[-1]
                    if (app_rel_dir == "." and expected_parent == "") or (app_rel_dir != "." and expected_parent == app_rel_dir):
                        has_jf = expected_leaf in names
                if not has_jf:
                    jf_resp = client.get(
                        f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{quote(clean_jf, safe='/')}",
                        params={"ref": b_name},
                        headers=_github_headers(token),
                    )
                    has_jf = jf_resp.status_code == 200

            results.append(
                {
                    "name": b_name,
                    "commit_sha": commit_sha,
                    "protected": protected,
                    "has_jenkinsfile": has_jf,
                    "detected_build_file": build_file,
                    "detected_language": lang,
                    "detected_build_tool": tool,
                    "detected_runtime": runtime,
                }
            )
        return results


def detect_repository_stack(
    token: str,
    owner: str,
    repo: str,
    branch: str = "main",
    application_directory: str = "./",
    jenkinsfile_path: Optional[str] = None,
) -> Dict[str, Any]:
    norm_dir = normalize_application_directory(application_directory)
    app_rel_dir = to_repo_relative_dir(norm_dir)
    clean_jf = normalize_jenkinsfile_path(jenkinsfile_path or derive_jenkinsfile_path(norm_dir), norm_dir)
    contents_subpath = "" if app_rel_dir == "." else quote(app_rel_dir, safe="/")
    build_file: Optional[str] = None
    lang, tool, runtime = "Java", "Maven", "21"
    has_jf = False

    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        tree_resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{contents_subpath}",
            params={"ref": branch},
            headers=_github_headers(token),
        )
        if tree_resp.status_code == 200 and isinstance(tree_resp.json(), list):
            names = [item["name"] for item in tree_resp.json() if item.get("name")]
            build_file, lang, tool, runtime = _detect_stack_from_files(names, app_rel_dir)
            expected_parent = "" if "/" not in clean_jf else clean_jf.rsplit("/", 1)[0]
            expected_leaf = clean_jf.rsplit("/", 1)[-1]
            if (app_rel_dir == "." and expected_parent == "") or (app_rel_dir != "." and expected_parent == app_rel_dir):
                has_jf = expected_leaf in names

        if not has_jf:
            jf_resp = client.get(
                f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{quote(clean_jf, safe='/')}",
                params={"ref": branch},
                headers=_github_headers(token),
            )
            has_jf = jf_resp.status_code == 200

    return {
        "branch": branch,
        "application_directory": norm_dir,
        "jenkinsfile_path": clean_jf,
        "has_jenkinsfile": has_jf,
        "detected_build_file": build_file,
        "detected_language": lang,
        "detected_build_tool": tool,
        "detected_runtime": runtime,
    }


def get_file_sha_if_exists(
    token: str,
    owner: str,
    repo: str,
    file_path: str,
    branch: str,
) -> Optional[str]:
    clean_path = normalize_jenkinsfile_path(file_path)
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{quote(clean_path, safe='/')}",
            params={"ref": branch},
            headers=_github_headers(token),
        )
        if resp.status_code == 404:
            return None
        if resp.status_code >= 400:
            _raise_github_error(resp, f"get_file_sha({clean_path}@{branch})")
        data = resp.json()
        return data.get("sha")


def is_branch_protected(token: str, owner: str, repo: str, branch: str) -> bool:
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/branches/{quote(branch, safe='')}",
            headers=_github_headers(token),
        )
        if resp.status_code >= 400:
            return False
        return bool(resp.json().get("protected", False))


def commit_jenkinsfile_or_open_pr(
    token: str,
    owner: str,
    repo: str,
    branch: str,
    file_path: str,
    content: str,
    commit_message: str,
    overwrite: bool = False,
    use_pr_if_protected: bool = True,
) -> Dict[str, Any]:
    """
    Push Jenkinsfile directly to target branch via GitHub Contents API,
    or open a Pull Request when branch protection prevents direct push.
    Returns dict with keys: mode ('direct' | 'pr' | 'conflict'), commit_sha, pr_url, sha.
    """
    clean_path = normalize_jenkinsfile_path(file_path)
    existing_sha = get_file_sha_if_exists(token, owner, repo, clean_path, branch)
    if existing_sha and not overwrite:
        return {
            "mode": "conflict",
            "existing_sha": existing_sha,
            "commit_sha": None,
            "pr_url": None,
        }

    protected = is_branch_protected(token, owner, repo, branch)
    encoded_b64 = base64.b64encode(content.encode("utf-8")).decode("ascii")

    if not protected:
        payload: Dict[str, Any] = {
            "message": commit_message,
            "content": encoded_b64,
            "branch": branch,
        }
        if existing_sha:
            payload["sha"] = existing_sha

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.put(
                f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{quote(clean_path, safe='/')}",
                headers=_github_headers(token),
                json=payload,
            )
            if resp.status_code in (403, 409, 422) and use_pr_if_protected:
                # Protected or rule-restricted push; fall back to PR branch creation
                protected = True
            elif resp.status_code >= 400:
                _raise_github_error(resp, f"put_contents({clean_path}@{branch})")
            else:
                res_data = resp.json()
                commit_sha = (res_data.get("commit") or {}).get("sha")
                return {
                    "mode": "direct",
                    "commit_sha": commit_sha,
                    "pr_url": None,
                    "file_sha": (res_data.get("content") or {}).get("sha"),
                }

    if not use_pr_if_protected:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Branch '{branch}' is protected and PR fallback is disabled.",
        )

    # Create PR branch from base branch HEAD
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        ref_resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/git/ref/heads/{quote(branch, safe='')}",
            headers=_github_headers(token),
        )
        if ref_resp.status_code >= 400:
            _raise_github_error(ref_resp, f"get_ref({branch})")
        base_sha = (ref_resp.json().get("object") or {}).get("sha")

        pr_branch = f"cicd/jenkinsfile-{uuid.uuid4().hex[:8]}"
        create_ref_resp = client.post(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/git/refs",
            headers=_github_headers(token),
            json={"ref": f"refs/heads/{pr_branch}", "sha": base_sha},
        )
        if create_ref_resp.status_code >= 400:
            _raise_github_error(create_ref_resp, f"create_ref({pr_branch})")

        pr_payload: Dict[str, Any] = {
            "message": commit_message,
            "content": encoded_b64,
            "branch": pr_branch,
        }
        if existing_sha:
            pr_payload["sha"] = existing_sha

        put_resp = client.put(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{quote(clean_path, safe='/')}",
            headers=_github_headers(token),
            json=pr_payload,
        )
        if put_resp.status_code >= 400:
            _raise_github_error(put_resp, f"put_contents_pr({clean_path}@{pr_branch})")
        commit_sha = (put_resp.json().get("commit") or {}).get("sha")

        pr_resp = client.post(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/pulls",
            headers=_github_headers(token),
            json={
                "title": f"ci: add {clean_path} for {branch}",
                "body": f"Automated CI/CD onboarding Pull Request adding `{clean_path}` for branch `{branch}`.",
                "head": pr_branch,
                "base": branch,
            },
        )
        if pr_resp.status_code >= 400:
            _raise_github_error(pr_resp, f"create_pr({pr_branch}->{branch})")
        pr_data = pr_resp.json()
        return {
            "mode": "pr",
            "commit_sha": commit_sha,
            "pr_url": pr_data.get("html_url"),
            "pr_branch": pr_branch,
        }


def register_or_ensure_webhook(
    token: str,
    owner: str,
    repo: str,
    webhook_url: str,
    webhook_secret: str,
    events: Optional[List[str]] = None,
) -> str:
    validate_external_url(webhook_url, allow_http=True, allow_private=False)
    target_events = events or ["push", "pull_request"]
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        list_resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/hooks",
            headers=_github_headers(token),
        )
        if list_resp.status_code == 200:
            for hook in list_resp.json():
                cfg = hook.get("config") or {}
                if cfg.get("url") == webhook_url:
                    return str(hook["id"])

        create_resp = client.post(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/hooks",
            headers=_github_headers(token),
            json={
                "name": "web",
                "active": True,
                "events": target_events,
                "config": {
                    "url": webhook_url,
                    "content_type": "json",
                    "secret": webhook_secret,
                    "insecure_ssl": "0",
                },
            },
        )
        if create_resp.status_code >= 400:
            _raise_github_error(create_resp, "create_webhook")
        return str(create_resp.json()["id"])


def delete_repository_webhook(token: str, owner: str, repo: str, hook_id: str) -> None:
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.delete(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/hooks/{hook_id}",
            headers=_github_headers(token),
        )
        if resp.status_code not in (200, 204, 404):
            _raise_github_error(resp, "delete_webhook")


PROTECTED_AI_PUSH_BRANCHES = {"main", "master", "production", "prod"}


def list_repository_commits(
    token: str,
    owner: str,
    repo: str,
    branch: str = "main",
    per_page: int = 20,
) -> List[Dict[str, Any]]:
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/commits",
            params={"sha": branch, "per_page": min(50, max(1, per_page))},
            headers=_github_headers(token),
        )
        if resp.status_code >= 400:
            _raise_github_error(resp, f"list_commits({owner}/{repo}@{branch})")
        out: List[Dict[str, Any]] = []
        for item in resp.json() or []:
            commit_obj = item.get("commit") or {}
            author_obj = commit_obj.get("author") or {}
            out.append(
                {
                    "sha": item.get("sha") or "",
                    "short_sha": str(item.get("sha") or "")[:7],
                    "message": str(commit_obj.get("message") or "").splitlines()[0],
                    "author": author_obj.get("name") or (item.get("author") or {}).get("login") or "",
                    "date": author_obj.get("date") or "",
                }
            )
        return out


def list_repository_tree(
    token: str,
    owner: str,
    repo: str,
    ref: str = "main",
    path_prefix: str = "",
    max_entries: int = 250,
) -> List[Dict[str, Any]]:
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/git/trees/{quote(ref, safe='')}",
            params={"recursive": "1"},
            headers=_github_headers(token),
        )
        if resp.status_code == 404:
            # Fallback to contents endpoint
            c_resp = client.get(
                f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{quote(path_prefix.lstrip('/'))}",
                params={"ref": ref},
                headers=_github_headers(token),
            )
            if c_resp.status_code >= 400:
                _raise_github_error(c_resp, f"list_tree({owner}/{repo}@{ref})")
            items = c_resp.json() if isinstance(c_resp.json(), list) else [c_resp.json()]
            return [
                {
                    "path": it.get("path") or it.get("name") or "",
                    "type": "tree" if it.get("type") == "dir" else "blob",
                    "size": int(it.get("size") or 0),
                    "sha": it.get("sha") or "",
                }
                for it in items[:max_entries]
            ]
        if resp.status_code >= 400:
            _raise_github_error(resp, f"list_tree({owner}/{repo}@{ref})")
        tree = (resp.json() or {}).get("tree") or []
        clean_prefix = path_prefix.strip("/")
        filtered = []
        for entry in tree:
            p = str(entry.get("path") or "")
            if clean_prefix and not (p == clean_prefix or p.startswith(clean_prefix + "/")):
                continue
            filtered.append(
                {
                    "path": p,
                    "type": entry.get("type") or "blob",
                    "size": int(entry.get("size") or 0),
                    "sha": entry.get("sha") or "",
                }
            )
            if len(filtered) >= max_entries:
                break
        return filtered


def get_repository_file_content(
    token: str,
    owner: str,
    repo: str,
    file_path: str,
    ref: str = "main",
    max_bytes: int = 180_000,
) -> Dict[str, Any]:
    clean_path = file_path.lstrip("/")
    if not clean_path or ".." in clean_path.split("/"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid repository file path.")
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{quote(clean_path)}",
            params={"ref": ref},
            headers=_github_headers(token),
        )
        if resp.status_code >= 400:
            _raise_github_error(resp, f"get_file({clean_path}@{ref})")
        data = resp.json()
        if isinstance(data, list):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"'{clean_path}' is a directory, not a file.")
        size = int(data.get("size") or 0)
        if size > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"File '{clean_path}' ({size} bytes) exceeds inspection limit ({max_bytes} bytes).",
            )
        raw_b64 = data.get("content") or ""
        try:
            decoded = base64.b64decode(raw_b64).decode("utf-8", errors="replace")
        except Exception:
            decoded = ""
        return {
            "path": data.get("path") or clean_path,
            "sha": data.get("sha") or "",
            "size": size,
            "ref": ref,
            "content": decoded,
        }


def select_relevant_repository_files(
    token: str,
    owner: str,
    repo: str,
    ref: str = "main",
    query: str = "",
    selected_paths: Optional[List[str]] = None,
    max_files: int = 6,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Retrieves tree summary plus only relevant files (explicitly selected files,
    build manifests like pom.xml/package.json/Dockerfile/Jenkinsfile, and
    keyword-matched source paths) instead of loading the entire repo.
    """
    tree = list_repository_tree(token, owner, repo, ref=ref, max_entries=250)
    blobs = [t for t in tree if t.get("type") == "blob"]
    priority_names = {
        "pom.xml",
        "build.gradle",
        "build.gradle.kts",
        "package.json",
        "requirements.txt",
        "pyproject.toml",
        "go.mod",
        "dockerfile",
        "jenkinsfile",
        "chart.yaml",
        "readme.md",
    }

    chosen_paths: List[str] = []
    for p in selected_paths or []:
        clean = p.lstrip("/")
        if clean and clean not in chosen_paths:
            chosen_paths.append(clean)

    keywords = {w.lower() for w in re.findall(r"[A-Za-z0-9_.-]{3,}", query or "")}
    scored: List[Tuple[int, str]] = []
    for entry in blobs:
        p = entry["path"]
        if p in chosen_paths:
            continue
        lower_p = p.lower()
        base = lower_p.rsplit("/", 1)[-1]
        score = 0
        if base in priority_names:
            score += 50
        for kw in keywords:
            if kw in lower_p:
                score += 25
        if any(lower_p.endswith(ext) for ext in (".java", ".py", ".ts", ".js", ".go", ".yaml", ".yml", ".tf")):
            score += 5
        if score > 0:
            scored.append((score, p))

    scored.sort(key=lambda item: (-item[0], len(item[1])))
    for _, path_candidate in scored:
        if len(chosen_paths) >= max_files:
            break
        if path_candidate not in chosen_paths:
            chosen_paths.append(path_candidate)

    files: List[Dict[str, Any]] = []
    for p in chosen_paths[:max_files]:
        try:
            files.append(get_repository_file_content(token, owner, repo, p, ref=ref))
        except HTTPException:
            continue
    return tree, files


def apply_code_patch_pr(
    token: str,
    owner: str,
    repo: str,
    base_branch: str,
    patches: List[Dict[str, Any]],
    title: str,
    explanation: str = "",
    expected_shas: Optional[Dict[str, str]] = None,
    feature_branch: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Validates target file SHA freshness, creates a new non-protected feature branch,
    commits proposed code patches, and opens a GitHub Pull Request.
    NEVER pushes directly to main/master/production.
    """
    if feature_branch and feature_branch.strip().lower() in PROTECTED_AI_PUSH_BRANCHES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Direct AI pushes to protected branch '{feature_branch}' are prohibited. Use a feature branch PR.",
        )

    expected = expected_shas or {}
    file_shas: Dict[str, Optional[str]] = {}
    for p in patches:
        fp = str(p.get("file_path") or "").lstrip("/")
        remote_sha = get_file_sha_if_exists(token, owner, repo, fp, base_branch)
        if fp in expected and expected[fp] and remote_sha != expected[fp]:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"File '{fp}' on branch '{base_branch}' has changed since the patch was generated (SHA mismatch). Refresh and regenerate patch.",
            )
        file_shas[fp] = remote_sha

    pr_branch = (
        re.sub(r"[^A-Za-z0-9/_-]+", "-", feature_branch.strip()).strip("/")
        if feature_branch and feature_branch.strip()
        else f"ai-copilot/patch-{uuid.uuid4().hex[:8]}"
    )
    if pr_branch.lower() in PROTECTED_AI_PUSH_BRANCHES:
        pr_branch = f"ai-copilot/patch-{uuid.uuid4().hex[:8]}"

    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        ref_resp = client.get(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/git/ref/heads/{quote(base_branch, safe='')}",
            headers=_github_headers(token),
        )
        if ref_resp.status_code >= 400:
            _raise_github_error(ref_resp, f"get_ref({base_branch})")
        base_sha = (ref_resp.json().get("object") or {}).get("sha")

        create_ref = client.post(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/git/refs",
            headers=_github_headers(token),
            json={"ref": f"refs/heads/{pr_branch}", "sha": base_sha},
        )
        if create_ref.status_code >= 400:
            _raise_github_error(create_ref, f"create_ref({pr_branch})")

        committed_files: List[Dict[str, Any]] = []
        last_commit_sha = base_sha
        for p in patches:
            fp = str(p.get("file_path") or "").lstrip("/")
            content = str(p.get("proposed_content") or "")
            encoded = base64.b64encode(content.encode("utf-8")).decode("ascii")
            put_body: Dict[str, Any] = {
                "message": f"ai: {p.get('change_summary') or title}",
                "content": encoded,
                "branch": pr_branch,
            }
            if file_shas.get(fp):
                put_body["sha"] = file_shas[fp]
            put_resp = client.put(
                f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{quote(fp)}",
                headers=_github_headers(token),
                json=put_body,
            )
            if put_resp.status_code >= 400:
                _raise_github_error(put_resp, f"put_patch({fp}@{pr_branch})")
            res_json = put_resp.json()
            last_commit_sha = (res_json.get("commit") or {}).get("sha") or last_commit_sha
            committed_files.append({"file_path": fp, "commit_sha": last_commit_sha})

        pr_body = (
            f"### AI DevOps Copilot Proposed Changes\n\n{explanation or title}\n\n"
            f"**Files modified:**\n" + "\n".join(f"- `{c['file_path']}`" for c in committed_files)
        )
        pr_resp = client.post(
            f"{GITHUB_API_BASE}/repos/{owner}/{repo}/pulls",
            headers=_github_headers(token),
            json={
                "title": title[:200],
                "body": pr_body,
                "head": pr_branch,
                "base": base_branch,
            },
        )
        if pr_resp.status_code >= 400:
            _raise_github_error(pr_resp, f"create_pr({pr_branch}->{base_branch})")
        pr_data = pr_resp.json()
        return {
            "pr_branch": pr_branch,
            "base_branch": base_branch,
            "pr_url": pr_data.get("html_url"),
            "pr_number": pr_data.get("number"),
            "commit_sha": last_commit_sha,
            "files": committed_files,
        }

