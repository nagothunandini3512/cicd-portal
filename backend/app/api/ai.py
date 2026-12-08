from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import get_db
from app.models.ai_analysis import AIAnalysis
from app.models.build_reports import BuildTrivyReport
from app.models.gitops import GitOpsApplicationRecord
from app.models.pipeline import GitHubConnection, Pipeline, PipelineExecutionRecord
from app.models.subscription import Subscription
from app.models.user import User
from app.schemas.ai import (
    AIArgoCdAnalyzeRequest,
    AIBuildAnalyzeRequest,
    AICancelRequest,
    AIChatRequest,
    AICodeApplyRequest,
    AICodeGenerateRequest,
    AICodeProposeRequest,
    AIContextResolveRequest,
    AIConversationCreateRequest,
    AIConversationUpdateRequest,
    AIEntitlementUpdateRequest,
    AIHarborAnalyzeRequest,
    AINexusAnalyzeRequest,
    AIPipelineGenerateRequest,
    AIPipelineRefineRequest,
    AISonarQubeAnalyzeRequest,
    AITrivyAnalyzeRequest,
)
from app.services.ai.build_analyzer import (
    analyze_argocd,
    analyze_harbor,
    analyze_jenkins_build,
    analyze_nexus,
    analyze_sonarqube,
    analyze_trivy,
    serialize_analysis,
)
from app.services.ai.chat_service import (
    create_conversation,
    get_owned_conversation,
    list_conversations,
    serialize_conversation,
    stream_chat_turn,
)
from app.services.ai.code_assistant import (
    apply_approved_code_patch,
    generate_code_response,
    propose_code_patch,
)
from app.services.ai.context_builder import AIContextBuilder
from app.services.ai.llm_client import vllm_client
from app.services.ai.pipeline_generator import generate_ai_pipeline
from app.services.ai.providers.git import resolve_github_token_for_repo
from app.services.ai.providers.trivy import collect_trivy_reports_for_build
from app.services.ai.sanitizer import sanitize_trivy_secrets, validate_uploaded_file
from app.services.ai.usage_tracker import (
    check_ai_entitlement,
    get_or_create_entitlement,
    get_usage_summary,
)
from app.services.github_service import (
    get_repository_file_content,
    list_accessible_repositories,
    list_repository_commits,
    list_repository_tree,
    parse_github_owner_repo,
)
from app.security import get_current_user, require_active_subscription, require_platform_admin

settings = get_settings()
router = APIRouter(tags=["AI Copilot"])


@router.get("/api/ai/health")
async def ai_health(
    force: bool = Query(False),
    current_user: User = Depends(get_current_user),
):
    return await vllm_client.check_health(force=force)


@router.post("/api/ai/upload")
async def upload_file_for_ai(
    file: UploadFile = File(...),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    check_ai_entitlement(db, sub.id, feature="ai_chat")
    raw = await file.read()
    clean_name, masked_content = validate_uploaded_file(
        file.filename or "attachment.txt",
        raw,
        max_bytes=settings.AI_MAX_UPLOAD_FILE_BYTES,
    )
    return {
        "filename": clean_name,
        "size": len(raw),
        "content": masked_content,
    }


@router.post("/api/ai/chat")
async def ai_chat_stream(
    req: AIChatRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    attachments = [a.model_dump() for a in req.attachments]
    if req.stream:
        return StreamingResponse(
            stream_chat_turn(
                db=db,
                sub=sub,
                user=user,
                prompt=req.prompt,
                conversation_id=req.conversation_id,
                mode=req.mode,
                context_refs=req.context_refs,
                attachments=attachments,
                regenerate_from_message_id=req.regenerate_from_message_id,
                edit_message_id=req.edit_message_id,
                request_id=req.request_id,
            ),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    # Collect SSE frames when non-streaming requested
    final_payload: Dict[str, Any] = {}
    async for raw_frame in stream_chat_turn(
        db=db,
        sub=sub,
        user=user,
        prompt=req.prompt,
        conversation_id=req.conversation_id,
        mode=req.mode,
        context_refs=req.context_refs,
        attachments=attachments,
        regenerate_from_message_id=req.regenerate_from_message_id,
        edit_message_id=req.edit_message_id,
        request_id=req.request_id,
    ):
        if raw_frame.startswith("data: "):
            import json

            evt = json.loads(raw_frame[6:].strip())
            if evt.get("type") == "error":
                raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=evt.get("detail"))
            if evt.get("type") in ("done", "cancelled"):
                final_payload = evt
    return final_payload


@router.post("/api/ai/chat/cancel")
def cancel_ai_chat(
    req: AICancelRequest,
    user: User = Depends(get_current_user),
):
    cancelled = vllm_client.cancel_request(req.request_id, user.id)
    return {"cancelled": cancelled, "request_id": req.request_id, "status": "Request Cancelled" if cancelled else "Not Active"}


@router.get("/api/ai/conversations")
def list_ai_conversations(
    search: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rows = list_conversations(db, sub, user, search=search)
    return {"conversations": [serialize_conversation(c) for c in rows]}


@router.post("/api/ai/conversations")
def create_ai_conversation(
    req: AIConversationCreateRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    conv = create_conversation(db, sub, user, title=req.title, mode=req.mode, context_refs=req.context_refs)
    return {"conversation": serialize_conversation(conv, include_messages=True)}


@router.get("/api/ai/conversations/{conversation_id}")
def get_ai_conversation(
    conversation_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    conv = get_owned_conversation(db, sub, user, conversation_id)
    return {"conversation": serialize_conversation(conv, include_messages=True)}


@router.patch("/api/ai/conversations/{conversation_id}")
def update_ai_conversation(
    conversation_id: str,
    req: AIConversationUpdateRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    conv = get_owned_conversation(db, sub, user, conversation_id)
    if req.title is not None:
        conv.title = req.title.strip()[:200]
    if req.context_refs is not None:
        conv.context_refs_json = req.context_refs
    db.commit()
    db.refresh(conv)
    return {"conversation": serialize_conversation(conv)}


@router.delete("/api/ai/conversations/{conversation_id}")
def delete_ai_conversation(
    conversation_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    conv = get_owned_conversation(db, sub, user, conversation_id)
    db.delete(conv)
    db.commit()
    return {"deleted": True, "id": conversation_id}


@router.get("/api/ai/context/options")
def get_ai_context_options(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    gh_conns = (
        db.query(GitHubConnection)
        .filter(GitHubConnection.subscription_id == sub.id)
        .order_by(GitHubConnection.created_at.desc())
        .all()
    )
    repositories: List[Dict[str, Any]] = []
    for conn in gh_conns:
        try:
            tok = resolve_github_token_for_repo(db, sub.id, conn.id)
            if tok:
                for r in list_accessible_repositories(tok):
                    r["github_connection_id"] = conn.id
                    repositories.append(r)
        except Exception:
            continue

    pipelines = (
        db.query(Pipeline)
        .filter(Pipeline.subscription_id == sub.id)
        .order_by(Pipeline.updated_at.desc())
        .all()
    )
    pipeline_options = []
    for p in pipelines:
        execs = (
            db.query(PipelineExecutionRecord)
            .filter(
                PipelineExecutionRecord.subscription_id == sub.id,
                PipelineExecutionRecord.pipeline_id == p.id,
            )
            .order_by(PipelineExecutionRecord.started_at.desc())
            .limit(15)
            .all()
        )
        bcfg = p.branch_configuration or {}
        branches = bcfg.get("selectedBranches") or ([bcfg.get("branch")] if bcfg.get("branch") else ["main"])
        pipeline_options.append(
            {
                "id": p.id,
                "name": p.pipeline_name,
                "identifier": p.identifier,
                "pipeline_type": p.pipeline_type,
                "repository_url": p.repository_url,
                "github_connection_id": p.github_connection_id,
                "branches": branches,
                "builds": [
                    {
                        "id": e.id,
                        "build_number": e.build_number,
                        "branch": e.branch,
                        "status": e.status,
                        "started_at": e.started_at.isoformat() if e.started_at else None,
                    }
                    for e in execs
                    if e.build_number is not None
                ],
            }
        )

    argo_apps = (
        db.query(GitOpsApplicationRecord)
        .filter(GitOpsApplicationRecord.subscription_id == sub.id)
        .order_by(GitOpsApplicationRecord.updated_at.desc())
        .all()
    )

    return {
        "repositories": repositories,
        "pipelines": pipeline_options,
        "argocd_applications": [
            {
                "id": a.id,
                "name": a.name,
                "sync_status": a.sync_status,
                "health_status": a.health_status,
                "namespace": a.namespace,
                "repo_url": a.repo_url or (((a.config_json or {}).get("sources") or [{}])[0].get("repoUrl") or ""),
            }
            for a in argo_apps
        ],
    }


@router.post("/api/ai/context/resolve")
async def resolve_ai_context(
    req: AIContextResolveRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    builder = AIContextBuilder(db, sub, user)
    normalized, sources_used, _ = await builder.build_context(
        prompt=req.prompt,
        context_refs=req.context_refs,
        mode=req.mode,
    )
    return {"normalized": normalized, "sources_used": sources_used}


@router.get("/api/ai/git/tree")
def ai_git_tree(
    repository_url: str = Query(...),
    ref: str = Query("main"),
    path_prefix: str = Query(""),
    github_connection_id: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    token = resolve_github_token_for_repo(db, sub.id, github_connection_id)
    if not token:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Connect a GitHub account first.")
    owner, repo = parse_github_owner_repo(repository_url)
    tree = list_repository_tree(token, owner, repo, ref=ref, path_prefix=path_prefix)
    return {"repository": f"{owner}/{repo}", "ref": ref, "tree": tree}


@router.get("/api/ai/git/file")
def ai_git_file(
    repository_url: str = Query(...),
    file_path: str = Query(...),
    ref: str = Query("main"),
    github_connection_id: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    token = resolve_github_token_for_repo(db, sub.id, github_connection_id)
    if not token:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Connect a GitHub account first.")
    owner, repo = parse_github_owner_repo(repository_url)
    return get_repository_file_content(token, owner, repo, file_path, ref=ref)


@router.get("/api/ai/git/commits")
def ai_git_commits(
    repository_url: str = Query(...),
    branch: str = Query("main"),
    github_connection_id: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    token = resolve_github_token_for_repo(db, sub.id, github_connection_id)
    if not token:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Connect a GitHub account first.")
    owner, repo = parse_github_owner_repo(repository_url)
    return {"commits": list_repository_commits(token, owner, repo, branch=branch)}


@router.post("/api/ai/pipelines/generate")
async def ai_generate_pipeline(
    req: AIPipelineGenerateRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return await generate_ai_pipeline(
        db=db,
        sub=sub,
        user=user,
        prompt=req.prompt,
        repository_url=req.repository_url,
        github_connection_id=req.github_connection_id,
        branch=req.branch,
    )


@router.post("/api/ai/pipelines/refine")
async def ai_refine_pipeline(
    req: AIPipelineRefineRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return await generate_ai_pipeline(
        db=db,
        sub=sub,
        user=user,
        prompt=req.prompt,
        repository_url=req.repository_url,
        github_connection_id=req.github_connection_id,
        branch=req.branch,
        current_config=req.current_config,
    )


@router.post("/api/ai/builds/{pipeline_id}/analyze")
async def ai_analyze_build(
    pipeline_id: str,
    req: AIBuildAnalyzeRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # Accept either a pipeline_id + build_number OR an execution_record_id passed as build_id
    build_num = req.build_number
    target_pipeline_id = pipeline_id
    target_branch = req.branch
    pipe = db.query(Pipeline).filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id).first()
    if not pipe:
        exec_rec = (
            db.query(PipelineExecutionRecord)
            .filter(PipelineExecutionRecord.id == pipeline_id, PipelineExecutionRecord.subscription_id == sub.id)
            .first()
        )
        if not exec_rec or exec_rec.build_number is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Build or pipeline not found.")
        target_pipeline_id = exec_rec.pipeline_id
        build_num = exec_rec.build_number
        target_branch = target_branch or exec_rec.branch
    elif build_num is None:
        latest = (
            db.query(PipelineExecutionRecord)
            .filter(
                PipelineExecutionRecord.pipeline_id == pipe.id,
                PipelineExecutionRecord.subscription_id == sub.id,
            )
            .order_by(PipelineExecutionRecord.started_at.desc())
            .first()
        )
        build_num = (latest.build_number if latest and latest.build_number else 1)
        target_branch = target_branch or (latest.branch if latest else "main")

    analysis = await analyze_jenkins_build(
        db=db,
        sub=sub,
        user=user,
        pipeline_id=target_pipeline_id,
        build_number=int(build_num or 1),
        branch=target_branch,
        stage_name=req.stage_name,
        question=req.question,
    )
    return {"analysis": serialize_analysis(analysis)}


@router.post("/api/ai/sonarqube/analyze")
async def ai_analyze_sonarqube(
    req: AISonarQubeAnalyzeRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    analysis = await analyze_sonarqube(
        db=db,
        sub=sub,
        user=user,
        pipeline_id=req.pipeline_id,
        build_number=req.build_number,
        branch=req.branch,
        issue_key=req.issue_key,
        question=req.question,
    )
    return {"analysis": serialize_analysis(analysis)}


@router.post("/api/ai/nexus/analyze")
async def ai_analyze_nexus(
    req: AINexusAnalyzeRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    analysis = await analyze_nexus(
        db=db,
        sub=sub,
        user=user,
        pipeline_id=req.pipeline_id,
        branch=req.branch,
        build_number=req.build_number,
        repository_name=req.repository_name,
        artifact_id=req.artifact_id,
        question=req.question,
    )
    return {"analysis": serialize_analysis(analysis)}


@router.post("/api/ai/trivy/analyze")
async def ai_analyze_trivy(
    req: AITrivyAnalyzeRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    analysis = await analyze_trivy(
        db=db,
        sub=sub,
        user=user,
        pipeline_id=req.pipeline_id,
        build_number=req.build_number,
        branch=req.branch,
        cve_id=req.cve_id,
        question=req.question,
    )
    return {"analysis": serialize_analysis(analysis)}


@router.post("/api/ai/harbor/analyze")
async def ai_analyze_harbor(
    req: AIHarborAnalyzeRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    analysis = await analyze_harbor(
        db=db,
        sub=sub,
        user=user,
        pipeline_id=req.pipeline_id,
        branch=req.branch,
        build_number=req.build_number,
        repository_path=req.repository_path,
        image_tag=req.image_tag,
        question=req.question,
    )
    return {"analysis": serialize_analysis(analysis)}


@router.post("/api/ai/argocd/analyze")
async def ai_analyze_argocd(
    req: AIArgoCdAnalyzeRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    analysis = await analyze_argocd(
        db=db,
        sub=sub,
        user=user,
        application_id=req.application_id,
        application_name=req.application_name,
        question=req.question,
    )
    return {"analysis": serialize_analysis(analysis)}


@router.get("/api/ai/analyses")
def list_recent_ai_analyses(
    analysis_type: Optional[str] = Query(None),
    pipeline_id: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    q = db.query(AIAnalysis).filter(AIAnalysis.subscription_id == sub.id)
    if analysis_type:
        q = q.filter(AIAnalysis.analysis_type == analysis_type)
    if pipeline_id:
        q = q.filter(AIAnalysis.pipeline_id == pipeline_id)
    rows = q.order_by(AIAnalysis.created_at.desc()).limit(30).all()
    return {"analyses": [serialize_analysis(a) for a in rows]}


@router.post("/api/ai/code/generate")
async def ai_code_generate(
    req: AICodeGenerateRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return await generate_code_response(
        db=db,
        sub=sub,
        user=user,
        prompt=req.prompt,
        task_type=req.task_type,
        context_refs=req.context_refs,
        attachments=[a.model_dump() for a in req.attachments],
    )


@router.post("/api/ai/code/propose")
async def ai_code_propose(
    req: AICodeProposeRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return await propose_code_patch(
        db=db,
        sub=sub,
        user=user,
        repository_url=req.repository_url,
        branch=req.branch,
        selected_files=req.selected_files,
        instruction=req.instruction,
        github_connection_id=req.github_connection_id,
        commit_id=req.commit_id,
    )


@router.post("/api/ai/code/apply")
def ai_code_apply(
    req: AICodeApplyRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return apply_approved_code_patch(
        db=db,
        sub=sub,
        user=user,
        repository_url=req.repository_url,
        base_branch=req.base_branch,
        patches=[p.model_dump() for p in req.patches],
        title=req.title,
        explanation=req.explanation,
        approved=req.approved,
        github_connection_id=req.github_connection_id,
        expected_shas=req.expected_shas,
        feature_branch=req.feature_branch,
    )


@router.get("/api/ai/usage")
def ai_usage(
    days: int = Query(30, ge=1, le=365),
    subscription_id: Optional[str] = Query(None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if user.role == "admin":
        if subscription_id:
            return get_usage_summary(db, subscription_id=subscription_id, days=days)
        return get_usage_summary(db, subscription_id=None, days=days)

    sub = (
        db.query(Subscription)
        .filter(Subscription.user_id == user.id)
        .order_by(Subscription.created_at.desc())
        .first()
    )
    if not sub:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Subscription not found.")
    return get_usage_summary(db, subscription_id=sub.id, days=days)


@router.get("/api/ai/entitlements")
def list_ai_entitlements(
    admin: User = Depends(require_platform_admin),
    db: Session = Depends(get_db),
):
    subs = db.query(Subscription).order_by(Subscription.created_at.desc()).all()
    items = []
    for s in subs:
        ent = get_or_create_entitlement(db, s.id)
        items.append(
            {
                "subscription_id": s.id,
                "user_id": s.user_id,
                "status": s.status,
                "plan": s.plan,
                "ai_enabled": ent.ai_enabled,
                "features": ent.features_json,
                "monthly_token_limit": ent.monthly_token_limit,
                "daily_request_limit": ent.daily_request_limit,
            }
        )
    return {"entitlements": items}


@router.put("/api/ai/entitlements")
def update_ai_entitlements(
    req: AIEntitlementUpdateRequest,
    admin: User = Depends(require_platform_admin),
    db: Session = Depends(get_db),
):
    sub = db.query(Subscription).filter(Subscription.id == req.subscription_id).first()
    if not sub:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Subscription not found.")
    ent = get_or_create_entitlement(db, sub.id)
    if req.ai_enabled is not None:
        ent.ai_enabled = req.ai_enabled
    if req.features is not None:
        merged = dict(ent.features_json or {})
        merged.update(req.features)
        ent.features_json = merged
    if req.monthly_token_limit is not None:
        ent.monthly_token_limit = req.monthly_token_limit
    if req.daily_request_limit is not None:
        ent.daily_request_limit = req.daily_request_limit
    db.commit()
    db.refresh(ent)
    return {
        "subscription_id": sub.id,
        "ai_enabled": ent.ai_enabled,
        "features": ent.features_json,
        "monthly_token_limit": ent.monthly_token_limit,
        "daily_request_limit": ent.daily_request_limit,
    }


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/trivy")
def get_build_trivy_report(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    refresh: bool = Query(False),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not pipeline:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    bcfg = pipeline.branch_configuration or {}
    target_branch = branch or bcfg.get("branch") or (bcfg.get("selectedBranches") or ["main"])[0]
    reports = collect_trivy_reports_for_build(db, sub, pipeline, target_branch, build_number, force_refresh=refresh)
    return {
        "pipeline_id": pipeline.id,
        "branch": target_branch,
        "build_number": build_number,
        "reports": [
            {
                "id": r.id,
                "scan_type": r.scan_type,
                "target": r.target,
                "image_digest": r.image_digest,
                "artifact_path": r.report_artifact_path,
                "summary": r.summary_json or {},
                "vulnerabilities": r.vulnerabilities_json or [],
                "misconfigurations": r.misconfigurations_json or [],
                "secrets_redacted": sanitize_trivy_secrets(r.secrets_redacted_json or []),
                "collected_at": r.collected_at.isoformat() if r.collected_at else None,
            }
            for r in reports
        ],
    }
