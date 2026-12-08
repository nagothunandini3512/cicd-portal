from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from app.models.pipeline import GitHubConnection, Pipeline
from app.models.subscription import Subscription
from app.services.ai.sanitizer import sanitize_dict
from app.services.credential_service import retrieve_secret
from app.services.github_service import (
    parse_github_owner_repo,
    select_relevant_repository_files,
)


def resolve_github_token_for_repo(
    db: Session,
    subscription_id: str,
    connection_id: Optional[str] = None,
) -> Optional[str]:
    q = db.query(GitHubConnection).filter(GitHubConnection.subscription_id == subscription_id)
    if connection_id:
        conn = q.filter(GitHubConnection.id == connection_id).first()
    else:
        conn = q.order_by(GitHubConnection.created_at.desc()).first()
    if not conn:
        return None
    sec = retrieve_secret(db, subscription_id, conn.credential_reference)
    return sec.get("access_token") or sec.get("token") or None


def fetch_git_context(
    db: Session,
    sub: Subscription,
    repository_url: Optional[str] = None,
    github_connection_id: Optional[str] = None,
    branch: str = "main",
    commit_id: Optional[str] = None,
    selected_files: Optional[List[str]] = None,
    query: str = "",
    pipeline: Optional[Pipeline] = None,
) -> Dict[str, Any]:
    repo_url = repository_url or (pipeline.repository_url if pipeline else None)
    conn_id = github_connection_id or (pipeline.github_connection_id if pipeline else None)
    if not repo_url:
        return {"available": False, "message": "No Git repository URL selected or attached."}

    token = resolve_github_token_for_repo(db, sub.id, conn_id)
    if not token:
        return {
            "available": False,
            "repository_url": repo_url,
            "message": "No connected GitHub credential found for this subscription.",
        }

    # Pin retrieval to exact build commit SHA when provided
    ref = (commit_id or branch or "main").strip()
    try:
        owner, repo = parse_github_owner_repo(repo_url)
        tree, files = select_relevant_repository_files(
            token=token,
            owner=owner,
            repo=repo,
            ref=ref,
            query=query,
            selected_paths=selected_files,
            max_files=6,
        )
        return sanitize_dict(
            {
                "available": True,
                "repository": f"{owner}/{repo}",
                "repository_url": repo_url,
                "ref": ref,
                "branch": branch,
                "commit_id": commit_id,
                "tree_paths": [t.get("path") for t in tree[:120]],
                "files": [
                    {
                        "path": f.get("path"),
                        "sha": f.get("sha"),
                        "ref": f.get("ref"),
                        "content": (f.get("content") or "")[:7000],
                    }
                    for f in files
                ],
            }
        )
    except Exception as exc:
        return {
            "available": False,
            "repository_url": repo_url,
            "ref": ref,
            "error": f"Failed retrieving repository files: {exc}",
        }
