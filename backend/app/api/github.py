from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.gitops import AuditLog
from app.models.pipeline import GitHubConnection
from app.models.subscription import Subscription
from app.models.user import User
from app.schemas.github import (
    GitHubBranchOut,
    GitHubConnectionCreateRequest,
    GitHubConnectionResponse,
    GitHubConnectionTestRequest,
    GitHubDetectStackOut,
    GitHubRepositoryOut,
)
from app.security import get_current_user, mask_secret, require_active_subscription
from app.services.credential_service import retrieve_secret, store_secret
from app.services.github_service import (
    detect_repository_stack,
    list_accessible_repositories,
    list_repository_branches,
    parse_github_owner_repo,
    test_github_repo_access,
    verify_github_token,
)

router = APIRouter(prefix="/api/github", tags=["GitHub Integration"])


def _get_connection_token(db: Session, sub_id: str, conn_id: str) -> tuple[GitHubConnection, str]:
    conn = (
        db.query(GitHubConnection)
        .filter(GitHubConnection.id == conn_id, GitHubConnection.subscription_id == sub_id)
        .first()
    )
    if not conn:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="GitHub connection not found.")
    sec = retrieve_secret(db, sub_id, conn.credential_reference)
    token = sec.get("access_token") or sec.get("token") or ""
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Stored GitHub token missing.")
    return conn, token


@router.get("/connections", response_model=list[GitHubConnectionResponse])
def list_connections(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(GitHubConnection)
        .filter(GitHubConnection.subscription_id == sub.id)
        .order_by(GitHubConnection.created_at.desc())
        .all()
    )
    results = []
    for r in rows:
        masked = "••••••••"
        try:
            sec = retrieve_secret(db, sub.id, r.credential_reference)
            masked = mask_secret(sec.get("access_token") or "")
        except Exception:
            pass
        results.append(
            GitHubConnectionResponse(
                id=r.id,
                connection_name=r.connection_name,
                authentication_type=r.authentication_type,
                github_username=r.github_username,
                scopes_summary=r.scopes_summary,
                connection_status=r.connection_status,
                masked_token=masked,
                created_at=r.created_at,
            )
        )
    return results


@router.post("/connections", response_model=GitHubConnectionResponse, status_code=status.HTTP_201_CREATED)
def create_connection(
    req: GitHubConnectionCreateRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not req.access_token:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="GitHub Personal Access Token is required.")

    gh_user_info = {"login": None, "scopes": ""}
    conn_status = "Connected"
    if req.test_connection:
        gh_user_info = verify_github_token(req.access_token)

    cred_ref = store_secret(
        db=db,
        subscription_id=sub.id,
        secret_type="github_pat",
        payload={"access_token": req.access_token},
        metadata={"connection_name": req.connection_name},
    )
    conn = GitHubConnection(
        subscription_id=sub.id,
        connection_name=req.connection_name,
        authentication_type=req.authentication_type,
        credential_reference=cred_ref,
        installation_id=req.installation_id,
        github_username=gh_user_info.get("login"),
        scopes_summary=gh_user_info.get("scopes"),
        connection_status=conn_status,
    )
    db.add(conn)
    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="GitHub",
            action=f"Connected GitHub account '{gh_user_info.get('login') or req.connection_name}'",
            target=req.connection_name,
            outcome="Allowed",
        )
    )
    db.commit()
    db.refresh(conn)
    return GitHubConnectionResponse(
        id=conn.id,
        connection_name=conn.connection_name,
        authentication_type=conn.authentication_type,
        github_username=conn.github_username,
        scopes_summary=conn.scopes_summary,
        connection_status=conn.connection_status,
        masked_token=mask_secret(req.access_token),
        created_at=conn.created_at,
    )


@router.post("/connections/test")
def test_connection(
    req: GitHubConnectionTestRequest,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    token = req.access_token
    if not token and req.connection_id:
        _, token = _get_connection_token(db, sub.id, req.connection_id)
    if not token:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Provide connection_id or access_token.")

    info = verify_github_token(token)
    repo_check = None
    if req.repo_url:
        repo_data = test_github_repo_access(token, req.repo_url)
        repo_check = {"full_name": repo_data.get("full_name"), "default_branch": repo_data.get("default_branch")}
    return {"status": "ok", "user": info, "repository": repo_check}


@router.delete("/connections/{connection_id}", status_code=status.HTTP_200_OK)
def delete_connection(
    connection_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    conn = (
        db.query(GitHubConnection)
        .filter(GitHubConnection.id == connection_id, GitHubConnection.subscription_id == sub.id)
        .first()
    )
    if not conn:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="GitHub connection not found.")
    db.delete(conn)
    db.commit()
    return {"status": "deleted", "id": connection_id}


@router.get("/repositories", response_model=list[GitHubRepositoryOut])
def list_repositories(
    connection_id: str = Query(...),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    _, token = _get_connection_token(db, sub.id, connection_id)
    return list_accessible_repositories(token)


@router.get("/branches", response_model=list[GitHubBranchOut])
def list_branches(
    connection_id: str = Query(...),
    repo_url: str = Query(...),
    jenkinsfile_path: str = Query("Jenkinsfile"),
    application_directory: str = Query("./"),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    _, token = _get_connection_token(db, sub.id, connection_id)
    owner, repo = parse_github_owner_repo(repo_url)
    return list_repository_branches(
        token,
        owner,
        repo,
        jenkinsfile_path=jenkinsfile_path,
        application_directory=application_directory,
    )


@router.get("/detect-stack", response_model=GitHubDetectStackOut)
def detect_stack(
    connection_id: str = Query(...),
    repo_url: str = Query(...),
    branch: str = Query("main"),
    application_directory: str = Query("./"),
    jenkinsfile_path: str | None = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    _, token = _get_connection_token(db, sub.id, connection_id)
    owner, repo = parse_github_owner_repo(repo_url)
    return detect_repository_stack(
        token,
        owner,
        repo,
        branch=branch,
        application_directory=application_directory,
        jenkinsfile_path=jenkinsfile_path,
    )

