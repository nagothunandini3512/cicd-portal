from datetime import datetime
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class PipelineUpsertRequest(BaseModel):
    pipeline_name: str = Field(min_length=1, max_length=150)
    identifier: str = Field(min_length=1, max_length=150)
    pipeline_type: str = Field(default="SingleBranch", pattern=r"^(SingleBranch|Multibranch)$")
    repository_url: str = Field(min_length=8, max_length=512)
    github_connection_id: Optional[str] = None
    jenkinsfile_path: str = Field(default="Jenkinsfile", max_length=255)
    branch_configuration: Dict[str, Any] = Field(default_factory=dict)
    trigger_configuration: Dict[str, Any] = Field(default_factory=dict)
    pipeline_configuration: Dict[str, Any] = Field(default_factory=dict)
    confirmed_overwrite_branches: List[str] = Field(default_factory=list)
    use_pull_request_for_protected: bool = True
    commit_message: Optional[str] = None
    target_branch: Optional[str] = None


class PipelineCreationStepView(BaseModel):
    key: str
    label: str
    status: str
    message: Optional[str] = None


class PipelineCreationTaskResponse(BaseModel):
    id: str
    pipeline_id: str
    status: str
    current_step: str
    steps: List[PipelineCreationStepView]
    metadata: Dict[str, Any] = Field(default_factory=dict)
    error: Optional[str] = None
    created_at: datetime
    updated_at: datetime


class PipelineResponse(BaseModel):
    id: str
    subscription_id: str
    jenkins_instance_id: str
    pipeline_name: str
    identifier: str
    pipeline_type: str
    repository_url: str
    branch_configuration: Dict[str, Any]
    jenkinsfile_path: str
    jenkins_job_path: str
    github_connection_id: Optional[str] = None
    trigger_configuration: Dict[str, Any]
    pipeline_configuration: Dict[str, Any]
    status: str
    pull_request_url: Optional[str] = None
    latest_task_id: Optional[str] = None
    created_at: datetime
    updated_at: datetime


class PipelineCreateAcceptedResponse(BaseModel):
    pipeline: PipelineResponse
    task: PipelineCreationTaskResponse


class RunPipelineRequest(BaseModel):
    branch: str = "main"
    parameters: Dict[str, Any] = Field(default_factory=dict)


class StageTemplateUpsertRequest(BaseModel):
    name: str = Field(min_length=1, max_length=150)
    identifier: Optional[str] = None
    description: str = ""
    application_type: str = "WebApplication"
    infra_provider: Optional[str] = None
    stages: List[Dict[str, Any]] = Field(default_factory=list)
