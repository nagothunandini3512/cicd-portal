import uuid
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class AIMessage(Base):
    __tablename__ = "ai_messages"

    id: Mapped[str] = mapped_column(
        String(64), primary_key=True, default=lambda: f"aimsg_{uuid.uuid4().hex[:14]}"
    )
    conversation_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("ai_conversations.id", ondelete="CASCADE"), index=True, nullable=False
    )
    subscription_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("subscriptions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    user_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    role: Mapped[str] = mapped_column(String(24), nullable=False)  # system | user | assistant
    content: Mapped[str] = mapped_column(Text, nullable=False)
    context_refs_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    sources_used_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    attachments_json: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    model_name: Mapped[Optional[str]] = mapped_column(String(160), nullable=True)
    prompt_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    completion_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    usage_source: Mapped[str] = mapped_column(String(24), default="actual", nullable=False)  # actual | estimated
    latency_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="completed", nullable=False)  # completed | cancelled | error
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    conversation = relationship("AIConversation", back_populates="messages")
