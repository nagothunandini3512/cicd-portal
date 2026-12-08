import asyncio
import json
import re
import uuid
from typing import Any, AsyncIterator, Dict, List, Optional

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.ai_conversation import AIConversation
from app.models.ai_message import AIMessage
from app.models.subscription import Subscription
from app.models.user import User
from app.services.ai.context_builder import AIContextBuilder
from app.services.ai.context_router import route_context_sources, select_prompt_category
from app.services.ai.llm_client import vllm_client
from app.services.ai.prompt_manager import get_system_prompt
from app.services.ai.sanitizer import mask_secrets
from app.services.ai.token_manager import prepare_conversation_messages
from app.services.ai.usage_tracker import check_ai_entitlement, record_ai_usage


def _derive_title(prompt: str) -> str:
    cleaned = re.sub(r"\s+", " ", mask_secrets(prompt or "")).strip()
    if not cleaned:
        return "New Conversation"
    if len(cleaned) <= 60:
        return cleaned
    return cleaned[:57].rstrip() + "..."


def get_owned_conversation(
    db: Session,
    sub: Subscription,
    user: User,
    conversation_id: str,
) -> AIConversation:
    conv = (
        db.query(AIConversation)
        .filter(
            AIConversation.id == conversation_id,
            AIConversation.subscription_id == sub.id,
            AIConversation.user_id == user.id,
        )
        .first()
    )
    if not conv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")
    return conv


def list_conversations(
    db: Session,
    sub: Subscription,
    user: User,
    search: Optional[str] = None,
) -> List[AIConversation]:
    q = db.query(AIConversation).filter(
        AIConversation.subscription_id == sub.id,
        AIConversation.user_id == user.id,
        AIConversation.is_archived.is_(False),
    )
    if search and search.strip():
        pattern = f"%{search.strip()}%"
        q = q.filter(AIConversation.title.ilike(pattern))
    return q.order_by(AIConversation.updated_at.desc()).all()


def create_conversation(
    db: Session,
    sub: Subscription,
    user: User,
    title: Optional[str] = None,
    mode: str = "general",
    context_refs: Optional[Dict[str, Any]] = None,
) -> AIConversation:
    settings = get_settings()
    conv = AIConversation(
        subscription_id=sub.id,
        user_id=user.id,
        title=(title or "New Conversation")[:200],
        mode=mode or "general",
        model_name=settings.AI_MODEL,
        context_refs_json=context_refs or {},
    )
    db.add(conv)
    db.commit()
    db.refresh(conv)
    return conv


def serialize_conversation(conv: AIConversation, include_messages: bool = False) -> Dict[str, Any]:
    out: Dict[str, Any] = {
        "id": conv.id,
        "subscription_id": conv.subscription_id,
        "user_id": conv.user_id,
        "title": conv.title,
        "mode": conv.mode,
        "model_name": conv.model_name,
        "context_refs": conv.context_refs_json or {},
        "summary_text": conv.summary_text,
        "created_at": conv.created_at.isoformat() if conv.created_at else None,
        "updated_at": conv.updated_at.isoformat() if conv.updated_at else None,
    }
    if include_messages:
        out["messages"] = [
            {
                "id": m.id,
                "conversation_id": m.conversation_id,
                "role": m.role,
                "content": m.content,
                "context_refs": m.context_refs_json or {},
                "sources_used": m.sources_used_json or [],
                "attachments": m.attachments_json or [],
                "model_name": m.model_name,
                "prompt_tokens": m.prompt_tokens,
                "completion_tokens": m.completion_tokens,
                "total_tokens": m.total_tokens,
                "usage_source": m.usage_source,
                "latency_ms": m.latency_ms,
                "status": m.status,
                "created_at": m.created_at.isoformat() if m.created_at else None,
            }
            for m in (conv.messages or [])
        ]
    return out


async def stream_chat_turn(
    db: Session,
    sub: Subscription,
    user: User,
    prompt: str,
    conversation_id: Optional[str] = None,
    mode: str = "general",
    context_refs: Optional[Dict[str, Any]] = None,
    attachments: Optional[List[Dict[str, str]]] = None,
    regenerate_from_message_id: Optional[str] = None,
    edit_message_id: Optional[str] = None,
    request_id: Optional[str] = None,
) -> AsyncIterator[str]:
    """
    Runs a full streaming SSE chat turn against Qwen/vLLM with real context retrieval,
    conversation persistence, edit/regenerate support, and usage recording.
    """
    settings = get_settings()
    req_id = request_id or f"aireq_{uuid.uuid4().hex[:12]}"

    check_ai_entitlement(db, sub.id, feature="ai_chat")

    # Resolve or create conversation
    if conversation_id:
        conv = get_owned_conversation(db, sub, user, conversation_id)
    else:
        conv = create_conversation(
            db,
            sub,
            user,
            title=_derive_title(prompt),
            mode=mode,
            context_refs=context_refs,
        )

    merged_refs = dict(conv.context_refs_json or {})
    if context_refs is not None:
        merged_refs = context_refs
        conv.context_refs_json = merged_refs
    if mode:
        conv.mode = mode

    # Handle edit or regenerate by truncating messages from that point onward
    if edit_message_id or regenerate_from_message_id:
        target_id = edit_message_id or regenerate_from_message_id
        msgs = list(conv.messages or [])
        cut_idx = next((idx for idx, m in enumerate(msgs) if m.id == target_id), None)
        if cut_idx is not None:
            to_delete = msgs[cut_idx:] if edit_message_id else msgs[cut_idx:]
            if regenerate_from_message_id and msgs[cut_idx].role == "user":
                prompt = msgs[cut_idx].content
                to_delete = msgs[cut_idx + 1 :]
            for dm in to_delete:
                db.delete(dm)
            db.commit()
            db.refresh(conv)

    masked_prompt = mask_secrets(prompt)
    if conv.title in ("New Conversation", "") and masked_prompt:
        conv.title = _derive_title(masked_prompt)

    # Save user message (unless pure regenerate on existing last user message)
    should_insert_user = True
    if regenerate_from_message_id and conv.messages and conv.messages[-1].role == "user":
        should_insert_user = False

    user_msg = None
    if should_insert_user:
        user_msg = AIMessage(
            conversation_id=conv.id,
            subscription_id=sub.id,
            user_id=user.id,
            role="user",
            content=masked_prompt,
            context_refs_json=merged_refs,
            attachments_json=[
                {"filename": a.get("filename", "file.txt"), "size": len(a.get("content", ""))}
                for a in (attachments or [])
            ],
            status="completed",
        )
        db.add(user_msg)
        db.commit()
        db.refresh(user_msg)

    def _sse(payload: Dict[str, Any]) -> str:
        return f"data: {json.dumps(payload)}\n\n"

    yield _sse(
        {
            "type": "meta",
            "request_id": req_id,
            "conversation": serialize_conversation(conv),
            "user_message_id": user_msg.id if user_msg else None,
        }
    )

    # Emit live retrieval progress steps ONLY for sources actually routed
    routed_sources = route_context_sources(masked_prompt, merged_refs, mode=mode)
    progress_labels = {
        "jenkins": "Retrieving Jenkins build logs",
        "sonarqube": "Retrieving SonarQube analysis",
        "nexus": "Checking Nexus artifacts",
        "trivy": "Inspecting Trivy security report",
        "harbor": "Checking Harbor image metadata",
        "argocd": "Retrieving ArgoCD application state",
        "git": "Reading selected repository files",
    }
    for s in routed_sources:
        if s in progress_labels:
            yield _sse({"type": "progress", "source": s, "message": progress_labels[s]})

    builder = AIContextBuilder(db, sub, user)
    _, sources_used, context_text = await builder.build_context(
        prompt=masked_prompt,
        context_refs=merged_refs,
        mode=mode,
    )

    prompt_cat = select_prompt_category(masked_prompt, routed_sources, mode=mode)
    system_prompt = get_system_prompt(prompt_cat)

    # Prior turns excluding current user message
    db.refresh(conv)
    prior_msgs = [
        {"role": m.role, "content": m.content}
        for m in (conv.messages or [])
        if (not user_msg or m.id != user_msg.id)
    ]

    sanitized_attachments = [
        {"filename": a.get("filename", "attachment.txt"), "content": mask_secrets(a.get("content", ""))}
        for a in (attachments or [])
    ]

    llm_messages, updated_summary, _ = prepare_conversation_messages(
        system_prompt=system_prompt,
        history_messages=prior_msgs,
        user_prompt=masked_prompt,
        context_text=context_text,
        attachments=sanitized_attachments,
        context_window=settings.AI_CONTEXT_WINDOW,
        max_output_tokens=settings.AI_MAX_OUTPUT_TOKENS,
        existing_summary=conv.summary_text,
    )
    if updated_summary and updated_summary != conv.summary_text:
        conv.summary_text = updated_summary
        db.commit()

    yield _sse({"type": "sources", "sources_used": sources_used})
    yield _sse({"type": "progress", "source": "ai", "message": "Analyzing with AI Copilot"})

    final_content = ""
    final_status = "completed"
    final_model = settings.AI_MODEL
    p_tok = 0
    c_tok = 0
    t_tok = 0
    u_src = "estimated"
    latency = 0
    error_code = None

    async for event in vllm_client.stream_chat(
        messages=llm_messages,
        user_id=user.id,
        request_id=req_id,
    ):
        etype = event.get("type")
        if etype in ("status", "delta"):
            yield _sse(event)
        elif etype == "done":
            final_content = mask_secrets(event.get("content") or "")
            final_model = event.get("model") or final_model
            p_tok = int(event.get("prompt_tokens") or 0)
            c_tok = int(event.get("completion_tokens") or 0)
            t_tok = int(event.get("total_tokens") or (p_tok + c_tok))
            u_src = str(event.get("usage_source") or "estimated")
            latency = int(event.get("latency_ms") or 0)
            final_status = "completed"
        elif etype == "cancelled":
            final_content = mask_secrets(event.get("content") or "")
            final_model = event.get("model") or final_model
            p_tok = int(event.get("prompt_tokens") or 0)
            c_tok = int(event.get("completion_tokens") or 0)
            t_tok = int(event.get("total_tokens") or (p_tok + c_tok))
            u_src = "estimated"
            latency = int(event.get("latency_ms") or 0)
            final_status = "cancelled"
            yield _sse(event)
        elif etype == "error":
            final_status = "error"
            error_code = str(event.get("code") or "error")
            latency = int(event.get("latency_ms") or 0)
            record_ai_usage(
                db,
                subscription_id=sub.id,
                user_id=user.id,
                feature="ai_chat",
                model_name=final_model,
                latency_ms=latency,
                success=False,
                error_code=error_code,
                request_id=req_id,
            )
            yield _sse(event)
            return

    if final_content or final_status == "cancelled":
        asst_msg = AIMessage(
            conversation_id=conv.id,
            subscription_id=sub.id,
            user_id=user.id,
            role="assistant",
            content=final_content or "_Generation stopped by user._",
            context_refs_json=merged_refs,
            sources_used_json=sources_used,
            model_name=final_model,
            prompt_tokens=p_tok,
            completion_tokens=c_tok,
            total_tokens=t_tok,
            usage_source=u_src,
            latency_ms=latency,
            status=final_status,
        )
        db.add(asst_msg)
        conv.model_name = final_model
        db.commit()
        db.refresh(asst_msg)

        record_ai_usage(
            db,
            subscription_id=sub.id,
            user_id=user.id,
            feature="ai_chat",
            model_name=final_model,
            prompt_tokens=p_tok,
            completion_tokens=c_tok,
            total_tokens=t_tok,
            usage_source=u_src,
            latency_ms=latency,
            success=(final_status == "completed"),
            error_code=error_code,
            request_id=req_id,
        )

        if final_status == "completed":
            yield _sse(
                {
                    "type": "done",
                    "request_id": req_id,
                    "message_id": asst_msg.id,
                    "conversation_id": conv.id,
                    "content": final_content,
                    "model": final_model,
                    "sources_used": sources_used,
                    "prompt_tokens": p_tok,
                    "completion_tokens": c_tok,
                    "total_tokens": t_tok,
                    "usage_source": u_src,
                    "latency_ms": latency,
                }
            )
