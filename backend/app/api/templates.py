from typing import Any, Dict, List
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.pipeline import StageTemplateRecord, WorkspaceStateRecord
from app.models.subscription import Subscription
from app.schemas.pipeline import StageTemplateUpsertRequest
from app.security import require_active_subscription

router = APIRouter(tags=["Stage Templates & Workspace"])


class WorkspaceStateUpdate(BaseModel):
    projects: List[Dict[str, Any]] = []
    connectors: List[Dict[str, Any]] = []
    secrets: List[Dict[str, Any]] = []
    triggers: List[Dict[str, Any]] = []
    environments: List[Dict[str, Any]] = []
    infrastructures: List[Dict[str, Any]] = []
    activities: List[Dict[str, Any]] = []


@router.get("/api/stage-templates")
def list_stage_templates(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(StageTemplateRecord)
        .filter(StageTemplateRecord.subscription_id == sub.id)
        .order_by(StageTemplateRecord.created_at.desc())
        .all()
    )
    return [
        {
            "id": r.id,
            "name": r.name,
            "identifier": r.identifier,
            "description": r.description,
            "applicationType": r.application_type,
            "infraProvider": r.infra_provider,
            "stages": r.stages_json,
            "isBuiltIn": r.is_built_in,
            "createdAt": r.created_at.isoformat(),
            "updatedAt": r.updated_at.isoformat(),
        }
        for r in rows
    ]


@router.post("/api/stage-templates", status_code=status.HTTP_201_CREATED)
def create_stage_template(
    req: StageTemplateUpsertRequest,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    ident = req.identifier or req.name.lower().replace(" ", "_")
    rec = StageTemplateRecord(
        subscription_id=sub.id,
        name=req.name,
        identifier=ident,
        description=req.description,
        application_type=req.application_type,
        infra_provider=req.infra_provider,
        stages_json=req.stages,
        is_built_in=False,
    )
    db.add(rec)
    db.commit()
    db.refresh(rec)
    return {
        "id": rec.id,
        "name": rec.name,
        "identifier": rec.identifier,
        "description": rec.description,
        "applicationType": rec.application_type,
        "infraProvider": rec.infra_provider,
        "stages": rec.stages_json,
        "isBuiltIn": rec.is_built_in,
        "createdAt": rec.created_at.isoformat(),
        "updatedAt": rec.updated_at.isoformat(),
    }


@router.put("/api/stage-templates/{template_id}")
def update_stage_template(
    template_id: str,
    req: StageTemplateUpsertRequest,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(StageTemplateRecord)
        .filter(StageTemplateRecord.id == template_id, StageTemplateRecord.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stage template not found.")
    rec.name = req.name
    rec.identifier = req.identifier or rec.identifier
    rec.description = req.description
    rec.application_type = req.application_type
    rec.infra_provider = req.infra_provider
    rec.stages_json = req.stages
    db.commit()
    db.refresh(rec)
    return {
        "id": rec.id,
        "name": rec.name,
        "identifier": rec.identifier,
        "description": rec.description,
        "applicationType": rec.application_type,
        "infraProvider": rec.infra_provider,
        "stages": rec.stages_json,
        "isBuiltIn": rec.is_built_in,
        "createdAt": rec.created_at.isoformat(),
        "updatedAt": rec.updated_at.isoformat(),
    }


@router.delete("/api/stage-templates/{template_id}")
def delete_stage_template(
    template_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(StageTemplateRecord)
        .filter(StageTemplateRecord.id == template_id, StageTemplateRecord.subscription_id == sub.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stage template not found.")
    db.delete(rec)
    db.commit()
    return {"status": "deleted", "id": template_id}


@router.get("/api/workspace/state")
def get_workspace_state(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    ws = db.query(WorkspaceStateRecord).filter(WorkspaceStateRecord.subscription_id == sub.id).first()
    if not ws:
        return {
            "projects": [],
            "connectors": [],
            "secrets": [],
            "triggers": [],
            "environments": [],
            "infrastructures": [],
            "activities": [],
        }
    return {
        "projects": ws.projects_json or [],
        "connectors": ws.connectors_json or [],
        "secrets": ws.secrets_json or [],
        "triggers": ws.triggers_json or [],
        "environments": ws.environments_json or [],
        "infrastructures": ws.infrastructures_json or [],
        "activities": ws.activities_json or [],
    }


@router.put("/api/workspace/state")
def save_workspace_state(
    req: WorkspaceStateUpdate,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    ws = db.query(WorkspaceStateRecord).filter(WorkspaceStateRecord.subscription_id == sub.id).first()
    if not ws:
        ws = WorkspaceStateRecord(subscription_id=sub.id)
        db.add(ws)
    ws.projects_json = req.projects
    ws.connectors_json = req.connectors
    ws.secrets_json = req.secrets
    ws.triggers_json = req.triggers
    ws.environments_json = req.environments
    ws.infrastructures_json = req.infrastructures
    ws.activities_json = req.activities
    db.commit()
    return {"status": "saved"}
