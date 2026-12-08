from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class AIAttachmentInput(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    content: str = Field(default="")


class AIChatRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=32000)
    conversation_id: Optional[str] = None
    mode: str = Field(default="general", max_length=48)
    context_refs: Dict[str, Any] = Field(default_factory=dict)
    attachments: List[AIAttachmentInput] = Field(default_factory=list)
    regenerate_from_message_id: Optional[str] = None
    edit_message_id: Optional[str] = None
    request_id: Optional[str] = None
    stream: bool = True


class AICancelRequest(BaseModel):
    request_id: str = Field(min_length=1, max_length=128)


class AIConversationCreateRequest(BaseModel):
    title: Optional[str] = Field(default=None, max_length=200)
    mode: str = Field(default="general", max_length=48)
    context_refs: Dict[str, Any] = Field(default_factory=dict)


class AIConversationUpdateRequest(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    context_refs: Optional[Dict[str, Any]] = None


class AIContextResolveRequest(BaseModel):
    prompt: str = ""
    mode: str = "general"
    context_refs: Dict[str, Any] = Field(default_factory=dict)


class AIPipelineGenerateRequest(BaseModel):
    prompt: str = Field(min_length=3, max_length=8000)
    repository_url: Optional[str] = None
    github_connection_id: Optional[str] = None
    branch: str = "main"


class AIPipelineRefineRequest(BaseModel):
    prompt: str = Field(min_length=3, max_length=8000)
    current_config: Dict[str, Any] = Field(default_factory=dict)
    repository_url: Optional[str] = None
    github_connection_id: Optional[str] = None
    branch: str = "main"


class AIBuildAnalyzeRequest(BaseModel):
    branch: Optional[str] = None
    build_number: Optional[int] = None
    stage_name: Optional[str] = None
    question: Optional[str] = None


class AISonarQubeAnalyzeRequest(BaseModel):
    pipeline_id: str = Field(min_length=1)
    branch: Optional[str] = None
    build_number: Optional[int] = None
    issue_key: Optional[str] = None
    question: Optional[str] = None


class AINexusAnalyzeRequest(BaseModel):
    pipeline_id: Optional[str] = None
    branch: str = "main"
    build_number: Optional[int] = None
    repository_name: Optional[str] = None
    artifact_id: Optional[str] = None
    question: Optional[str] = None


class AITrivyAnalyzeRequest(BaseModel):
    pipeline_id: str = Field(min_length=1)
    branch: Optional[str] = None
    build_number: Optional[int] = None
    cve_id: Optional[str] = None
    question: Optional[str] = None


class AIHarborAnalyzeRequest(BaseModel):
    pipeline_id: Optional[str] = None
    branch: str = "main"
    build_number: Optional[int] = None
    repository_path: Optional[str] = None
    image_tag: Optional[str] = None
    question: Optional[str] = None


class AIArgoCdAnalyzeRequest(BaseModel):
    application_id: Optional[str] = None
    application_name: Optional[str] = None
    question: Optional[str] = None


class AICodeGenerateRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=24000)
    task_type: str = Field(default="general_coding", max_length=64)
    context_refs: Dict[str, Any] = Field(default_factory=dict)
    attachments: List[AIAttachmentInput] = Field(default_factory=list)


class AICodeProposeRequest(BaseModel):
    repository_url: str = Field(min_length=3)
    branch: str = "main"
    commit_id: Optional[str] = None
    github_connection_id: Optional[str] = None
    selected_files: List[str] = Field(default_factory=list)
    instruction: str = Field(min_length=3, max_length=8000)


class AICodePatchItem(BaseModel):
    file_path: str = Field(min_length=1)
    proposed_content: str
    change_summary: str = ""


class AICodeApplyRequest(BaseModel):
    repository_url: str = Field(min_length=3)
    base_branch: str = "main"
    github_connection_id: Optional[str] = None
    patches: List[AICodePatchItem] = Field(min_length=1)
    title: str = Field(min_length=3, max_length=200)
    explanation: str = ""
    expected_shas: Dict[str, str] = Field(default_factory=dict)
    feature_branch: Optional[str] = None
    approved: bool = False


class AIEntitlementUpdateRequest(BaseModel):
    subscription_id: str = Field(min_length=1)
    ai_enabled: Optional[bool] = None
    features: Optional[Dict[str, bool]] = None
    monthly_token_limit: Optional[int] = Field(default=None, ge=0)
    daily_request_limit: Optional[int] = Field(default=None, ge=0)
