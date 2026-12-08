from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from slowapi.errors import RateLimitExceeded
from slowapi import _rate_limit_exceeded_handler

from app.api import admin, ai, approvals, artifacts, auth, build_reports, cd, connectors, github, gitops, pipelines, provisioning, subscriptions, templates, webhooks
from app.database import engine
from app.models.ai_analysis import AIAnalysis
from app.models.ai_conversation import AIConversation
from app.models.ai_message import AIMessage
from app.models.ai_usage import AISubscriptionEntitlement, AIUsageRecord
from app.models.approvals import BuildApprovalRecord, JenkinsApproverMapping, NotificationConnector
from app.models.build_reports import BuildExecutionSnapshot, BuildSonarQubeIssue, BuildSonarQubeReport, BuildTrivyReport
from app.models.gitops import (
    CDApprovalDecision,
    CDApprovalRequest,
    CDContainerRegistry,
    CDDeploymentEvent,
    CDDeploymentTemplate,
    CDDeploymentWindow,
    CDEnvironmentPolicy,
    CDNotificationConfig,
    CDNotificationDelivery,
    CDOperation,
    CDProjectRBACBinding,
    CDRelease,
    CDReleasePromotion,
    CDWebhookEvent,
)
from app.models.pipeline import PublishedArtifactRecord
from app.config import get_settings
from app.rate_limit import limiter

settings = get_settings()

app = FastAPI(
    title=settings.APP_NAME,
    version="1.0.0",
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)

app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Requested-With"],
)

app.include_router(auth.router)
app.include_router(subscriptions.router)
app.include_router(provisioning.router)
app.include_router(github.router)
app.include_router(pipelines.router)
app.include_router(webhooks.router)
app.include_router(gitops.router)
app.include_router(cd.router)
app.include_router(templates.router)
app.include_router(admin.router)
app.include_router(artifacts.router)
app.include_router(build_reports.router)
app.include_router(ai.router)
app.include_router(connectors.router)
app.include_router(approvals.router)


@app.on_event("startup")
def _ensure_artifact_tables() -> None:
    PublishedArtifactRecord.__table__.create(bind=engine, checkfirst=True)
    BuildExecutionSnapshot.__table__.create(bind=engine, checkfirst=True)
    BuildSonarQubeReport.__table__.create(bind=engine, checkfirst=True)
    BuildSonarQubeIssue.__table__.create(bind=engine, checkfirst=True)
    BuildTrivyReport.__table__.create(bind=engine, checkfirst=True)
    AIConversation.__table__.create(bind=engine, checkfirst=True)
    AIMessage.__table__.create(bind=engine, checkfirst=True)
    AIAnalysis.__table__.create(bind=engine, checkfirst=True)
    AIUsageRecord.__table__.create(bind=engine, checkfirst=True)
    AISubscriptionEntitlement.__table__.create(bind=engine, checkfirst=True)
    CDEnvironmentPolicy.__table__.create(bind=engine, checkfirst=True)
    CDDeploymentTemplate.__table__.create(bind=engine, checkfirst=True)
    CDContainerRegistry.__table__.create(bind=engine, checkfirst=True)
    CDRelease.__table__.create(bind=engine, checkfirst=True)
    CDReleasePromotion.__table__.create(bind=engine, checkfirst=True)
    CDApprovalRequest.__table__.create(bind=engine, checkfirst=True)
    CDApprovalDecision.__table__.create(bind=engine, checkfirst=True)
    CDOperation.__table__.create(bind=engine, checkfirst=True)
    CDDeploymentEvent.__table__.create(bind=engine, checkfirst=True)
    CDDeploymentWindow.__table__.create(bind=engine, checkfirst=True)
    CDProjectRBACBinding.__table__.create(bind=engine, checkfirst=True)
    CDNotificationConfig.__table__.create(bind=engine, checkfirst=True)
    CDNotificationDelivery.__table__.create(bind=engine, checkfirst=True)
    CDWebhookEvent.__table__.create(bind=engine, checkfirst=True)
    NotificationConnector.__table__.create(bind=engine, checkfirst=True)
    BuildApprovalRecord.__table__.create(bind=engine, checkfirst=True)
    JenkinsApproverMapping.__table__.create(bind=engine, checkfirst=True)


@app.get("/api/health")
def health():
    return {"status": "ok", "service": settings.APP_NAME}
