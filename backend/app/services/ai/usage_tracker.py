from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from fastapi import HTTPException, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.ai_usage import AISubscriptionEntitlement, AIUsageRecord

DEFAULT_AI_FEATURES: Dict[str, bool] = {
    "ai_chat": True,
    "ai_coding_assistant": True,
    "ai_build_analysis": True,
    "ai_pipeline_generation": True,
    "ai_security_analysis": True,
    "ai_repository_assistant": True,
}


def get_or_create_entitlement(db: Session, subscription_id: str) -> AISubscriptionEntitlement:
    ent = (
        db.query(AISubscriptionEntitlement)
        .filter(AISubscriptionEntitlement.subscription_id == subscription_id)
        .first()
    )
    if not ent:
        ent = AISubscriptionEntitlement(
            subscription_id=subscription_id,
            ai_enabled=True,
            features_json=dict(DEFAULT_AI_FEATURES),
            monthly_token_limit=5_000_000,
            daily_request_limit=500,
        )
        db.add(ent)
        db.commit()
        db.refresh(ent)
    return ent


def check_ai_entitlement(
    db: Session,
    subscription_id: str,
    feature: str = "ai_chat",
) -> AISubscriptionEntitlement:
    settings = get_settings()
    if not settings.AI_ENABLED:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="AI Copilot is disabled on this platform.",
        )

    ent = get_or_create_entitlement(db, subscription_id)
    if not ent.ai_enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="AI Copilot is not enabled for your subscription.",
        )

    features = ent.features_json or {}
    if feature in features and features.get(feature) is False:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Subscription does not include entitlement for '{feature}'.",
        )

    now = datetime.now(timezone.utc)
    day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)

    daily_count = (
        db.query(func.count(AIUsageRecord.id))
        .filter(
            AIUsageRecord.subscription_id == subscription_id,
            AIUsageRecord.created_at >= day_start,
        )
        .scalar()
        or 0
    )
    if ent.daily_request_limit > 0 and daily_count >= ent.daily_request_limit:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Daily AI request quota ({ent.daily_request_limit}) reached for this subscription.",
        )

    monthly_tokens = (
        db.query(func.coalesce(func.sum(AIUsageRecord.total_tokens), 0))
        .filter(
            AIUsageRecord.subscription_id == subscription_id,
            AIUsageRecord.created_at >= month_start,
        )
        .scalar()
        or 0
    )
    if ent.monthly_token_limit > 0 and monthly_tokens >= ent.monthly_token_limit:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Monthly AI token quota ({ent.monthly_token_limit}) reached for this subscription.",
        )

    return ent


def record_ai_usage(
    db: Session,
    subscription_id: str,
    user_id: str,
    feature: str,
    model_name: str,
    prompt_tokens: int = 0,
    completion_tokens: int = 0,
    total_tokens: Optional[int] = None,
    usage_source: str = "actual",
    latency_ms: int = 0,
    success: bool = True,
    error_code: Optional[str] = None,
    request_id: Optional[str] = None,
) -> AIUsageRecord:
    tot = total_tokens if total_tokens is not None else (prompt_tokens + completion_tokens)
    rec = AIUsageRecord(
        subscription_id=subscription_id,
        user_id=user_id,
        feature=feature,
        model_name=model_name or get_settings().AI_MODEL,
        prompt_tokens=max(0, int(prompt_tokens or 0)),
        completion_tokens=max(0, int(completion_tokens or 0)),
        total_tokens=max(0, int(tot or 0)),
        usage_source="actual" if usage_source == "actual" else "estimated",
        latency_ms=max(0, int(latency_ms or 0)),
        success=bool(success),
        error_code=error_code,
        request_id=request_id,
    )
    db.add(rec)
    db.commit()
    db.refresh(rec)
    return rec


def get_usage_summary(
    db: Session,
    subscription_id: Optional[str] = None,
    days: int = 30,
) -> Dict[str, Any]:
    since = datetime.now(timezone.utc) - timedelta(days=max(1, days))
    q = db.query(AIUsageRecord).filter(AIUsageRecord.created_at >= since)
    if subscription_id:
        q = q.filter(AIUsageRecord.subscription_id == subscription_id)
    rows = q.all()

    total_requests = len(rows)
    successful_requests = sum(1 for r in rows if r.success)
    failed_requests = total_requests - successful_requests
    input_tokens = sum(r.prompt_tokens for r in rows)
    output_tokens = sum(r.completion_tokens for r in rows)
    total_tokens = sum(r.total_tokens for r in rows)
    actual_tokens = sum(r.total_tokens for r in rows if r.usage_source == "actual")
    estimated_tokens = sum(r.total_tokens for r in rows if r.usage_source != "actual")
    avg_latency_ms = int(sum(r.latency_ms for r in rows) / total_requests) if total_requests else 0

    by_feature: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        bucket = by_feature.setdefault(
            r.feature,
            {"requests": 0, "successful": 0, "failed": 0, "total_tokens": 0},
        )
        bucket["requests"] += 1
        bucket["successful"] += 1 if r.success else 0
        bucket["failed"] += 0 if r.success else 1
        bucket["total_tokens"] += r.total_tokens

    entitlement = get_or_create_entitlement(db, subscription_id) if subscription_id else None
    return {
        "subscription_id": subscription_id,
        "window_days": days,
        "total_requests": total_requests,
        "successful_requests": successful_requests,
        "failed_requests": failed_requests,
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "total_tokens": total_tokens,
        "actual_tokens": actual_tokens,
        "estimated_tokens": estimated_tokens,
        "average_response_time_ms": avg_latency_ms,
        "usage_by_feature": by_feature,
        "entitlement": (
            {
                "ai_enabled": entitlement.ai_enabled,
                "features": entitlement.features_json,
                "monthly_token_limit": entitlement.monthly_token_limit,
                "daily_request_limit": entitlement.daily_request_limit,
            }
            if entitlement
            else None
        ),
    }
