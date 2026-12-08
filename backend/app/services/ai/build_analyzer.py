from typing import Any, Dict, Optional

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.ai_analysis import AIAnalysis
from app.models.pipeline import Pipeline
from app.models.subscription import Subscription
from app.models.user import User
from app.services.ai.context_builder import AIContextBuilder
from app.services.ai.llm_client import vllm_client
from app.services.ai.prompt_manager import get_system_prompt
from app.services.ai.sanitizer import mask_secrets
from app.services.ai.token_manager import prepare_conversation_messages
from app.services.ai.usage_tracker import check_ai_entitlement, record_ai_usage


async def _run_domain_analysis(
    db: Session,
    sub: Subscription,
    user: User,
    analysis_type: str,
    feature_flag: str,
    prompt_category: str,
    user_question: str,
    context_refs: Dict[str, Any],
    mode: str,
    target_ref: Optional[str] = None,
) -> AIAnalysis:
    settings = get_settings()
    check_ai_entitlement(db, sub.id, feature=feature_flag)

    builder = AIContextBuilder(db, sub, user)
    normalized_ctx, sources_used, context_text = await builder.build_context(
        prompt=user_question,
        context_refs=context_refs,
        mode=mode,
    )

    system_prompt = get_system_prompt(prompt_category)
    messages, _, _ = prepare_conversation_messages(
        system_prompt=system_prompt,
        history_messages=[],
        user_prompt=user_question,
        context_text=context_text,
        context_window=settings.AI_CONTEXT_WINDOW,
        max_output_tokens=settings.AI_MAX_OUTPUT_TOKENS,
    )

    try:
        res = await vllm_client.complete(messages=messages, user_id=user.id)
    except HTTPException as exc:
        record_ai_usage(
            db,
            subscription_id=sub.id,
            user_id=user.id,
            feature=feature_flag,
            model_name=settings.AI_MODEL,
            success=False,
            error_code=f"http_{exc.status_code}",
        )
        raise

    answer = mask_secrets(res.get("content") or "")
    analysis = AIAnalysis(
        subscription_id=sub.id,
        user_id=user.id,
        analysis_type=analysis_type,
        pipeline_id=normalized_ctx.get("pipeline_id"),
        branch=normalized_ctx.get("branch"),
        build_number=normalized_ctx.get("build_number"),
        target_ref=target_ref,
        commit_id=normalized_ctx.get("git_commit"),
        status="completed",
        summary=answer[:400],
        result_json={
            "markdown": answer,
            "context_summary": {
                "pipeline": normalized_ctx.get("pipeline"),
                "branch": normalized_ctx.get("branch"),
                "build_number": normalized_ctx.get("build_number"),
                "git_commit": normalized_ctx.get("git_commit"),
                "warnings": normalized_ctx.get("warnings") or [],
            },
        },
        sources_used_json=sources_used,
        model_name=res.get("model") or settings.AI_MODEL,
        prompt_tokens=int(res.get("prompt_tokens") or 0),
        completion_tokens=int(res.get("completion_tokens") or 0),
        total_tokens=int(res.get("total_tokens") or 0),
        usage_source=str(res.get("usage_source") or "estimated"),
        latency_ms=int(res.get("latency_ms") or 0),
    )
    db.add(analysis)
    db.commit()
    db.refresh(analysis)

    record_ai_usage(
        db,
        subscription_id=sub.id,
        user_id=user.id,
        feature=feature_flag,
        model_name=analysis.model_name,
        prompt_tokens=analysis.prompt_tokens,
        completion_tokens=analysis.completion_tokens,
        total_tokens=analysis.total_tokens,
        usage_source=analysis.usage_source,
        latency_ms=analysis.latency_ms,
        success=True,
        request_id=res.get("request_id"),
    )
    return analysis


def serialize_analysis(a: AIAnalysis) -> Dict[str, Any]:
    return {
        "id": a.id,
        "analysis_type": a.analysis_type,
        "pipeline_id": a.pipeline_id,
        "branch": a.branch,
        "build_number": a.build_number,
        "target_ref": a.target_ref,
        "commit_id": a.commit_id,
        "status": a.status,
        "summary": a.summary,
        "result": a.result_json or {},
        "sources_used": a.sources_used_json or [],
        "model_name": a.model_name,
        "prompt_tokens": a.prompt_tokens,
        "completion_tokens": a.completion_tokens,
        "total_tokens": a.total_tokens,
        "usage_source": a.usage_source,
        "latency_ms": a.latency_ms,
        "created_at": a.created_at.isoformat() if a.created_at else None,
    }


async def analyze_jenkins_build(
    db: Session,
    sub: Subscription,
    user: User,
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = None,
    stage_name: Optional[str] = None,
    question: Optional[str] = None,
) -> AIAnalysis:
    pipeline = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not pipeline:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    q = question or (
        f"Analyze stage '{stage_name}' in build #{build_number} of pipeline '{pipeline.pipeline_name}'."
        if stage_name
        else f"Troubleshoot build #{build_number} of pipeline '{pipeline.pipeline_name}', identify root cause from logs, and provide step-by-step remediation."
    )
    return await _run_domain_analysis(
        db=db,
        sub=sub,
        user=user,
        analysis_type="build",
        feature_flag="ai_build_analysis",
        prompt_category="build_troubleshooting",
        user_question=q,
        context_refs={
            "pipeline_id": pipeline.id,
            "branch": branch,
            "build_number": build_number,
            "stage_name": stage_name,
            "include_jenkins": True,
            "include_git": True,
        },
        mode="build",
        target_ref=stage_name or f"build#{build_number}",
    )


async def analyze_sonarqube(
    db: Session,
    sub: Subscription,
    user: User,
    pipeline_id: str,
    build_number: Optional[int] = None,
    branch: Optional[str] = None,
    issue_key: Optional[str] = None,
    question: Optional[str] = None,
) -> AIAnalysis:
    q = question or (
        f"Explain SonarQube issue '{issue_key}', its impact, and provide original vs corrected code remediation using the commit-pinned source."
        if issue_key
        else "Analyze the SonarQube quality gate conditions, issues, bugs, and security hotspots for this build and prioritize fixes."
    )
    return await _run_domain_analysis(
        db=db,
        sub=sub,
        user=user,
        analysis_type="sonarqube",
        feature_flag="ai_security_analysis",
        prompt_category="sonarqube_analysis",
        user_question=q,
        context_refs={
            "pipeline_id": pipeline_id,
            "branch": branch,
            "build_number": build_number,
            "sonarqube_issue_key": issue_key,
            "include_sonarqube": True,
            "include_git": True,
        },
        mode="sonarqube",
        target_ref=issue_key or "quality-gate",
    )


async def analyze_nexus(
    db: Session,
    sub: Subscription,
    user: User,
    pipeline_id: Optional[str] = None,
    branch: str = "main",
    build_number: Optional[int] = None,
    repository_name: Optional[str] = None,
    artifact_id: Optional[str] = None,
    question: Optional[str] = None,
) -> AIAnalysis:
    q = question or (
        "Analyze the Nexus artifact coordinates, repository metadata, and Jenkins publishing logs. "
        "Identify any upload, authentication, repository type, or Maven coordinate issues and explain how to fix them."
    )
    return await _run_domain_analysis(
        db=db,
        sub=sub,
        user=user,
        analysis_type="nexus",
        feature_flag="ai_build_analysis",
        prompt_category="nexus_troubleshooting",
        user_question=q,
        context_refs={
            "pipeline_id": pipeline_id,
            "branch": branch,
            "build_number": build_number,
            "nexus_repository": repository_name,
            "artifact_id": artifact_id,
            "include_nexus": True,
            "include_jenkins": bool(pipeline_id and build_number),
        },
        mode="nexus",
        target_ref=artifact_id or repository_name or "nexus",
    )


async def analyze_trivy(
    db: Session,
    sub: Subscription,
    user: User,
    pipeline_id: str,
    build_number: Optional[int] = None,
    branch: Optional[str] = None,
    cve_id: Optional[str] = None,
    question: Optional[str] = None,
) -> AIAnalysis:
    q = question or (
        f"Explain vulnerability {cve_id} from the Trivy scan, evaluate impact, state the exact fixed version (or state clearly if none is available), and suggest Dockerfile or dependency remediations."
        if cve_id
        else "Analyze all Trivy vulnerabilities, misconfigurations, and redacted secret alerts from this build's archived JSON reports, prioritized by severity and fixability."
    )
    return await _run_domain_analysis(
        db=db,
        sub=sub,
        user=user,
        analysis_type="trivy",
        feature_flag="ai_security_analysis",
        prompt_category="trivy_remediation",
        user_question=q,
        context_refs={
            "pipeline_id": pipeline_id,
            "branch": branch,
            "build_number": build_number,
            "trivy_cve_id": cve_id,
            "include_trivy": True,
            "include_git": True,
        },
        mode="trivy",
        target_ref=cve_id or "trivy-scan",
    )


async def analyze_harbor(
    db: Session,
    sub: Subscription,
    user: User,
    pipeline_id: Optional[str] = None,
    branch: str = "main",
    build_number: Optional[int] = None,
    repository_path: Optional[str] = None,
    image_tag: Optional[str] = None,
    question: Optional[str] = None,
) -> AIAnalysis:
    q = question or (
        "Analyze Harbor registry metadata, image digest/tag, and Jenkins push logs to troubleshoot container build/push/pull issues."
    )
    return await _run_domain_analysis(
        db=db,
        sub=sub,
        user=user,
        analysis_type="harbor",
        feature_flag="ai_build_analysis",
        prompt_category="harbor_troubleshooting",
        user_question=q,
        context_refs={
            "pipeline_id": pipeline_id,
            "branch": branch,
            "build_number": build_number,
            "harbor_repository": repository_path,
            "harbor_image_tag": image_tag,
            "include_harbor": True,
            "include_jenkins": bool(pipeline_id and build_number),
            "include_git": bool(pipeline_id),
        },
        mode="harbor",
        target_ref=repository_path or image_tag or "harbor",
    )


async def analyze_argocd(
    db: Session,
    sub: Subscription,
    user: User,
    application_id: Optional[str] = None,
    application_name: Optional[str] = None,
    question: Optional[str] = None,
) -> AIAnalysis:
    target = application_id or application_name
    q = question or (
        "Analyze ArgoCD application sync status, resource health, Kubernetes events, and failing pod logs. "
        "Distinguish confirmed evidence from potential root causes and propose safe verification/remediation steps."
    )
    return await _run_domain_analysis(
        db=db,
        sub=sub,
        user=user,
        analysis_type="argocd",
        feature_flag="ai_build_analysis",
        prompt_category="argocd_troubleshooting",
        user_question=q,
        context_refs={
            "argocd_application_id": application_id,
            "argocd_application_name": application_name,
            "include_argocd": True,
        },
        mode="argocd",
        target_ref=target or "argocd-app",
    )
