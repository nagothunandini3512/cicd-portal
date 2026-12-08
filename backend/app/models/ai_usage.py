import uuid
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, JSON, String
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class AIUsageRecord(Base):
    __tablename__ = "ai_usage_records"

    id: Mapped[str] = mapped_column(
        String(64), primary_key=True, default=lambda: f"aiuse_{uuid.uuid4().hex[:14]}"
    )
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    user_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    feature: Mapped[str] = mapped_column(
        String(64), index=True, nullable=False
    )  # ai_chat | ai_build_analysis | ai_pipeline_generation | ai_security_analysis | ai_repository_assistant | ai_coding_assistant
    model_name: Mapped[str] = mapped_column(String(160), default="Qwen2.5-Coder-7B-Instruct", nullable=False)
    prompt_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    completion_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    usage_source: Mapped[str] = mapped_column(String(24), default="actual", nullable=False)  # actual | estimated
    latency_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    success: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    error_code: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    request_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class AISubscriptionEntitlement(Base):
    __tablename__ = "ai_subscription_entitlements"

    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), primary_key=True
    )
    ai_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    features_json: Mapped[dict] = mapped_column(
        JSON,
        default=lambda: {
            "ai_chat": True,
            "ai_coding_assistant": True,
            "ai_build_analysis": True,
            "ai_pipeline_generation": True,
            "ai_security_analysis": True,
            "ai_repository_assistant": True,
        },
        nullable=False,
    )
    monthly_token_limit: Mapped[int] = mapped_column(Integer, default=5000000, nullable=False)
    daily_request_limit: Mapped[int] = mapped_column(Integer, default=500, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )
