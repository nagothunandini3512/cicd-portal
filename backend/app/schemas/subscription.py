from datetime import datetime
from typing import List, Optional
from pydantic import BaseModel, Field


class SubscribeRequest(BaseModel):
    plan: str = Field(default="dedicated-cicd-saas", max_length=64)
    idempotency_key: Optional[str] = Field(default=None, max_length=128)


class ProvisioningStepView(BaseModel):
    key: str
    label: str
    status: str  # Pending | Running | Completed | Failed
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    message: Optional[str] = None


class ProvisioningTaskResponse(BaseModel):
    id: str
    subscription_id: str
    status: str
    current_step: str
    steps: List[ProvisioningStepView]
    sanitized_logs: str
    sanitized_error: Optional[str] = None
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None


class SubscribeResponse(BaseModel):
    subscription_id: str
    provisioning_task_id: str
    status: str
    namespace: str


class ToolAvailabilityResponse(BaseModel):
    tool_type: str
    instance_name: str
    status: str
    version: Optional[str] = None
    service_url: Optional[str] = None
    internal_service_url: Optional[str] = None
    last_health_check: Optional[datetime] = None
    created_at: datetime


class SubscriptionStatusResponse(BaseModel):
    subscription_id: str
    plan: str
    status: str
    namespace: str
    created_at: datetime
    activated_at: Optional[datetime] = None
    latest_task_id: Optional[str] = None
    latest_task_status: Optional[str] = None
    sanitized_error: Optional[str] = None
    tools: List[ToolAvailabilityResponse]

