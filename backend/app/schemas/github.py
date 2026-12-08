from datetime import datetime
from typing import Optional
from pydantic import BaseModel, Field


class GitHubConnectionCreateRequest(BaseModel):
    connection_name: str = Field(min_length=2, max_length=128)
    authentication_type: str = Field(default="pat", pattern=r"^(pat|github_app)$")
    access_token: Optional[str] = Field(default=None, min_length=8)
    installation_id: Optional[str] = None
    test_connection: bool = True


class GitHubConnectionTestRequest(BaseModel):
    connection_id: Optional[str] = None
    access_token: Optional[str] = None
    repo_url: Optional[str] = None


class GitHubConnectionResponse(BaseModel):
    id: str
    connection_name: str
    authentication_type: str
    github_username: Optional[str] = None
    scopes_summary: Optional[str] = None
    connection_status: str
    masked_token: str = "••••••••"
    created_at: datetime


class GitHubRepositoryOut(BaseModel):
    id: int
    name: str
    full_name: str
    html_url: str
    clone_url: str
    default_branch: str
    private: bool
    permissions: dict


class GitHubBranchOut(BaseModel):
    name: str
    commit_sha: str
    protected: bool
    has_jenkinsfile: bool = False
    detected_build_file: Optional[str] = None
    detected_language: str = "Java"
    detected_build_tool: str = "Maven"
    detected_runtime: str = "21"


class GitHubDetectStackOut(BaseModel):
    branch: str
    application_directory: str = "./"
    jenkinsfile_path: str = "Jenkinsfile"
    has_jenkinsfile: bool = False
    detected_build_file: Optional[str] = None
    detected_language: str = "Java"
    detected_build_tool: str = "Maven"
    detected_runtime: str = "21"

