import difflib
import json
from typing import Any, Dict, List, Optional

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.ai_analysis import AIAnalysis
from app.models.gitops import AuditLog
from app.models.pipeline import GitHubConnection
from app.models.subscription import Subscription
from app.models.user import User
from app.services.ai.context_builder import AIContextBuilder
from app.services.ai.llm_client import vllm_client
from app.services.ai.prompt_manager import get_system_prompt
from app.services.ai.response_validator import (
    complete_structured_with_repair,
    validate_code_patch_payload,
)
from app.services.ai.sanitizer import mask_secrets
from app.services.ai.token_manager import prepare_conversation_messages
from app.services.ai.usage_tracker import check_ai_entitlement, record_ai_usage
from app.services.credential_service import retrieve_secret
from app.services.github_service import (
    apply_code_patch_pr,
    get_repository_file_content,
    parse_github_owner_repo,
)


async def generate_code_response(
    db: Session,
    sub: Subscription,
    user: User,
    prompt: str,
    task_type: str = "general_coding",
    context_refs: Optional[Dict[str, Any]] = None,
    attachments: Optional[List[Dict[str, str]]] = None,
) -> Dict[str, Any]:
    settings = get_settings()
    check_ai_entitlement(db, sub.id, feature="ai_coding_assistant")

    refs = context_refs or {}
    context_text = ""
    sources_used: List[Dict[str, Any]] = []
    if refs:
        builder = AIContextBuilder(db, sub, user)
        _, sources_used, context_text = await builder.build_context(
            prompt=prompt,
            context_refs=refs,
            mode="coding",
        )

    sys_prompt = get_system_prompt(task_type if task_type else "general_coding")
    messages, _, _ = prepare_conversation_messages(
        system_prompt=sys_prompt,
        history_messages=[],
        user_prompt=prompt,
        context_text=context_text,
        attachments=attachments,
        context_window=settings.AI_CONTEXT_WINDOW,
        max_output_tokens=settings.AI_MAX_OUTPUT_TOKENS,
    )

    res = await vllm_client.complete(messages=messages, user_id=user.id)
    content = mask_secrets(res.get("content") or "")
    record_ai_usage(
        db,
        subscription_id=sub.id,
        user_id=user.id,
        feature="ai_coding_assistant",
        model_name=res.get("model") or settings.AI_MODEL,
        prompt_tokens=int(res.get("prompt_tokens") or 0),
        completion_tokens=int(res.get("completion_tokens") or 0),
        total_tokens=int(res.get("total_tokens") or 0),
        usage_source=str(res.get("usage_source") or "estimated"),
        latency_ms=int(res.get("latency_ms") or 0),
        success=True,
        request_id=res.get("request_id"),
    )
    return {
        "content": content,
        "model": res.get("model"),
        "sources_used": sources_used,
        "usage": {
            "prompt_tokens": res.get("prompt_tokens"),
            "completion_tokens": res.get("completion_tokens"),
            "total_tokens": res.get("total_tokens"),
            "usage_source": res.get("usage_source"),
            "latency_ms": res.get("latency_ms"),
        },
    }


def _compute_diff_metrics(original: str, proposed: str, file_path: str) -> Dict[str, Any]:
    orig_lines = original.splitlines(keepends=True)
    prop_lines = proposed.splitlines(keepends=True)
    unified = "".join(
        difflib.unified_diff(
            orig_lines,
            prop_lines,
            fromfile=f"a/{file_path}",
            tofile=f"b/{file_path}",
            lineterm="",
        )
    )
    added = 0
    removed = 0
    matcher = difflib.SequenceMatcher(None, orig_lines, prop_lines)
    modified = 0
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "insert":
            added += j2 - j1
        elif tag == "delete":
            removed += i2 - i1
        elif tag == "replace":
            removed += i2 - i1
            added += j2 - j1
            modified += min(i2 - i1, j2 - j1)
    return {
        "added_lines": added,
        "removed_lines": removed,
        "modified_lines": modified,
        "unified_diff": unified,
    }


async def propose_code_patch(
    db: Session,
    sub: Subscription,
    user: User,
    repository_url: str,
    branch: str,
    selected_files: List[str],
    instruction: str,
    github_connection_id: Optional[str] = None,
    commit_id: Optional[str] = None,
) -> Dict[str, Any]:
    settings = get_settings()
    check_ai_entitlement(db, sub.id, feature="ai_repository_assistant")

    gh_q = db.query(GitHubConnection).filter(GitHubConnection.subscription_id == sub.id)
    gh_conn = (
        gh_q.filter(GitHubConnection.id == github_connection_id).first()
        if github_connection_id
        else gh_q.order_by(GitHubConnection.created_at.desc()).first()
    )
    if not gh_conn:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Connected GitHub account is required to generate repository code patches.",
        )

    token = retrieve_secret(db, sub.id, gh_conn.credential_reference).get("access_token") or ""
    owner, repo = parse_github_owner_repo(repository_url)
    ref = (commit_id or branch or "main").strip()

    originals: Dict[str, Dict[str, Any]] = {}
    for fp in selected_files[:5]:
        fdata = get_repository_file_content(token, owner, repo, fp, ref=ref)
        originals[fdata["path"]] = fdata

    if not originals:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Select at least one valid repository file before proposing a patch.",
        )

    builder = AIContextBuilder(db, sub, user)
    _, sources_used, context_text = await builder.build_context(
        prompt=instruction,
        context_refs={
            "repository_url": repository_url,
            "github_connection_id": gh_conn.id,
            "branch": branch,
            "commit_id": commit_id,
            "selected_files": list(originals.keys()),
            "include_git": True,
        },
        mode="coding",
    )

    messages, _, _ = prepare_conversation_messages(
        system_prompt=get_system_prompt("code_patch"),
        history_messages=[],
        user_prompt=instruction,
        context_text=context_text,
        context_window=settings.AI_CONTEXT_WINDOW,
        max_output_tokens=settings.AI_MAX_OUTPUT_TOKENS,
    )

    validated, usage = await complete_structured_with_repair(
        messages=messages,
        user_id=user.id,
        validator=validate_code_patch_payload,
        temperature=0.1,
    )

    enriched_patches: List[Dict[str, Any]] = []
    for p in validated["patches"]:
        fp = p["file_path"]
        orig_entry = originals.get(fp) or {"content": "", "sha": ""}
        orig_content = orig_entry.get("content") or ""
        metrics = _compute_diff_metrics(orig_content, p["proposed_content"], fp)
        enriched_patches.append(
            {
                "file_path": fp,
                "original_sha": orig_entry.get("sha") or "",
                "original_content": orig_content,
                "proposed_content": p["proposed_content"],
                "change_summary": p.get("change_summary") or "",
                **metrics,
            }
        )

    analysis = AIAnalysis(
        subscription_id=sub.id,
        user_id=user.id,
        analysis_type="code_patch",
        branch=branch,
        commit_id=commit_id,
        target_ref=f"{owner}/{repo}",
        status="proposed",
        summary=validated["summary"][:400],
        result_json={
            "repository_url": repository_url,
            "github_connection_id": gh_conn.id,
            "branch": branch,
            "summary": validated["summary"],
            "explanation": validated["explanation"],
            "patches": enriched_patches,
        },
        sources_used_json=sources_used,
        model_name=usage["model"],
        prompt_tokens=usage["prompt_tokens"],
        completion_tokens=usage["completion_tokens"],
        total_tokens=usage["total_tokens"],
        usage_source=usage["usage_source"],
        latency_ms=usage["latency_ms"],
    )
    db.add(analysis)
    db.commit()
    db.refresh(analysis)

    record_ai_usage(
        db,
        subscription_id=sub.id,
        user_id=user.id,
        feature="ai_repository_assistant",
        model_name=usage["model"],
        prompt_tokens=usage["prompt_tokens"],
        completion_tokens=usage["completion_tokens"],
        total_tokens=usage["total_tokens"],
        usage_source=usage["usage_source"],
        latency_ms=usage["latency_ms"],
        success=True,
    )

    return {
        "patch_id": analysis.id,
        "repository_url": repository_url,
        "branch": branch,
        "summary": validated["summary"],
        "explanation": validated["explanation"],
        "patches": enriched_patches,
        "sources_used": sources_used,
        "usage": usage,
    }


def apply_approved_code_patch(
    db: Session,
    sub: Subscription,
    user: User,
    repository_url: str,
    base_branch: str,
    patches: List[Dict[str, Any]],
    title: str,
    explanation: str = "",
    approved: bool = False,
    github_connection_id: Optional[str] = None,
    expected_shas: Optional[Dict[str, str]] = None,
    feature_branch: Optional[str] = None,
) -> Dict[str, Any]:
    if not approved:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Explicit customer approval is required before creating a Pull Request.",
        )

    check_ai_entitlement(db, sub.id, feature="ai_repository_assistant")

    gh_q = db.query(GitHubConnection).filter(GitHubConnection.subscription_id == sub.id)
    gh_conn = (
        gh_q.filter(GitHubConnection.id == github_connection_id).first()
        if github_connection_id
        else gh_q.order_by(GitHubConnection.created_at.desc()).first()
    )
    if not gh_conn:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="GitHub connection not found.")

    token = retrieve_secret(db, sub.id, gh_conn.credential_reference).get("access_token") or ""
    owner, repo = parse_github_owner_repo(repository_url)

    pr_result = apply_code_patch_pr(
        token=token,
        owner=owner,
        repo=repo,
        base_branch=base_branch,
        patches=patches,
        title=title or "AI Copilot Proposed Code Changes",
        explanation=explanation,
        expected_shas=expected_shas,
        feature_branch=feature_branch,
    )

    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="AI Copilot",
            action="Created Pull Request from AI code patch",
            target=f"{owner}/{repo}#{pr_result.get('pr_number')}",
            outcome="Allowed",
            details=f"Branch={pr_result.get('pr_branch')} -> {base_branch}; Files={[p.get('file_path') for p in patches]}",
        )
    )
    db.commit()
    return pr_result
