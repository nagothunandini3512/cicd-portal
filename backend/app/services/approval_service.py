from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models.approvals import BuildApprovalRecord
from app.models.gitops import AuditLog
from app.models.pipeline import Pipeline
from app.models.subscription import Subscription
from app.models.user import User
from app.services.instance_resolver import resolve_jenkins_instance
from app.services.jenkins_service import JenkinsClient
from app.services.notification_connector_service import _resolve_jenkins_username


def _timeout_to_minutes(value: Any, unit: str) -> int:
    try:
        num = max(1, int(value))
    except Exception:
        num = 24
    u = (unit or "HOURS").upper()
    if u.startswith("DAY"):
        return num * 1440
    if u.startswith("HOUR"):
        return num * 60
    return num


def _extract_branch_approval_stages(pipeline_cfg: Dict[str, Any], branch: str) -> List[Dict[str, Any]]:
    mb = pipeline_cfg.get("multibranchConfig") or {}
    branch_cfg = (mb.get("branchConfigs") or {}).get(branch) or {}
    stages = branch_cfg.get("stages") or pipeline_cfg.get("stages") or []
    out: List[Dict[str, Any]] = []
    for st in stages:
        for s in st.get("steps") or []:
            if s.get("enabled") is not False and s.get("type") in (
                "ManualApproval",
                "EnvironmentApproval",
                "DeploymentApproval",
            ):
                c = s.get("config") or {}
                details_raw = c.get("approverDetails") or []
                detail_map: Dict[str, Dict[str, Any]] = {}
                for item in details_raw:
                    if isinstance(item, dict):
                        for k in (item.get("jenkinsUsername"), item.get("username"), item.get("name"), item.get("email"), item.get("userId")):
                            if k:
                                detail_map[str(k)] = item
                                detail_map[str(k).lower()] = item
                approvers = [
                    _resolve_jenkins_username(str(raw), detail_map)
                    for raw in (c.get("approvers") or [])
                    if str(raw).strip()
                ]
                channel = (c.get("approvalChannel") or "email").lower()
                out.append(
                    {
                        "stage_name": st.get("name") or s.get("name") or "Approval",
                        "approval_name": c.get("approvalName") or s.get("name") or st.get("name") or "Manual Approval",
                        "access_mode": c.get("accessMode") or "native_jenkins",
                        "approval_channel": channel,
                        "approval_policy": c.get("approvalPolicy") or ("MinimumN" if int(c.get("minApprovals") or 1) > 1 else "Any"),
                        "min_approvals": max(1, int(c.get("minApprovals") or 1)),
                        "authorized_approvers": approvers,
                        "rejection_strategy": c.get("rejectionStrategy") or "Abort",
                        "timeout_behavior": c.get("timeoutBehavior") or "Abort",
                        "timeout_minutes": _timeout_to_minutes(
                            c.get("timeoutValue") or 24,
                            c.get("timeoutUnit") or "HOURS",
                        ),
                    }
                )
    return out


def to_approval_response(rec: BuildApprovalRecord) -> Dict[str, Any]:
    approved_count = sum(1 for a in (rec.approvals_json or []) if a.get("decision") == "approved")
    total_authorized = len(rec.authorized_approvers_json or [])
    required = (
        total_authorized if rec.approval_policy == "All" and total_authorized > 0 else max(1, rec.min_approvals)
    )
    return {
        "id": rec.id,
        "subscription_id": rec.subscription_id,
        "pipeline_id": rec.pipeline_id,
        "branch": rec.branch,
        "build_number": rec.build_number,
        "stage_name": rec.stage_name,
        "approval_name": rec.approval_name,
        "jenkins_input_id": rec.jenkins_input_id,
        "access_mode": rec.access_mode,
        "approval_channel": rec.approval_channel,
        "approval_policy": rec.approval_policy,
        "min_approvals": rec.min_approvals,
        "required_approvals": required,
        "approved_count": approved_count,
        "authorized_approvers": rec.authorized_approvers_json or [],
        "approvals": rec.approvals_json or [],
        "notification_status": rec.notification_status_json or {},
        "rejection_strategy": rec.rejection_strategy,
        "timeout_behavior": rec.timeout_behavior,
        "timeout_minutes": rec.timeout_minutes,
        "status": rec.status,
        "jenkins_proceed_url": rec.jenkins_proceed_url,
        "jenkins_abort_url": rec.jenkins_abort_url,
        "decided_by": rec.decided_by,
        "decided_at": rec.decided_at.isoformat() if rec.decided_at else None,
        "created_at": rec.created_at.isoformat() if rec.created_at else None,
        "updated_at": rec.updated_at.isoformat() if rec.updated_at else None,
    }


def sync_and_list_build_approvals(
    db: Session,
    sub: Subscription,
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = None,
) -> List[Dict[str, Any]]:
    pipeline = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not pipeline:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    is_mb = pipeline.pipeline_type == "Multibranch"
    target_branch = branch or ((pipeline.branch_configuration or {}).get("selectedBranches") or ["main"])[0]
    configured_gates = _extract_branch_approval_stages(pipeline.pipeline_configuration or {}, target_branch)

    pending_inputs: List[Dict[str, Any]] = []
    build_details: Dict[str, Any] = {}
    try:
        j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=pipeline.jenkins_instance_id)
        client = JenkinsClient(j_cfg)
        pending_inputs = client.get_pending_input_actions(
            pipeline.jenkins_job_path, build_number, branch=target_branch, is_multibranch=is_mb
        )
        build_details = client.get_build_details(
            pipeline.jenkins_job_path, build_number, branch=target_branch, is_multibranch=is_mb
        )
    except Exception:
        pass

    wf_stages = {str(st.get("name") or ""): st for st in (build_details.get("wfapi_stages") or []) if isinstance(st, dict)}
    build_result = str(build_details.get("result") or "").upper()
    is_building = bool(build_details.get("building", False))

    existing_rows = (
        db.query(BuildApprovalRecord)
        .filter(
            BuildApprovalRecord.subscription_id == sub.id,
            BuildApprovalRecord.pipeline_id == pipeline.id,
            BuildApprovalRecord.branch == target_branch,
            BuildApprovalRecord.build_number == build_number,
        )
        .all()
    )
    by_stage = {r.stage_name: r for r in existing_rows}

    for gate in configured_gates:
        st_name = gate["stage_name"]
        wf_st = wf_stages.get(st_name)
        matched_input = None
        for inp in pending_inputs:
            if not isinstance(inp, dict):
                continue
            matched_input = inp
            break

        rec = by_stage.get(st_name)
        if not rec and (matched_input or wf_st):
            rec = BuildApprovalRecord(
                subscription_id=sub.id,
                pipeline_id=pipeline.id,
                branch=target_branch,
                build_number=build_number,
                stage_name=st_name,
                approval_name=gate["approval_name"],
                access_mode=gate["access_mode"],
                approval_channel=gate["approval_channel"],
                approval_policy=gate["approval_policy"],
                min_approvals=gate["min_approvals"],
                authorized_approvers_json=gate["authorized_approvers"],
                approvals_json=[],
                notification_status_json={
                    "email": "Sent" if gate["approval_channel"] in ("email", "both") else "Disabled",
                    "teams": "Sent" if gate["approval_channel"] in ("teams", "both") else "Disabled",
                },
                rejection_strategy=gate["rejection_strategy"],
                timeout_behavior=gate["timeout_behavior"],
                timeout_minutes=gate["timeout_minutes"],
                status="WaitingApproval" if matched_input else "WaitingApproval",
            )
            db.add(rec)
            by_stage[st_name] = rec

        if rec:
            if matched_input and (wf_st is None or wf_st.get("status") in ("PAUSED_PENDING_INPUT", "IN_PROGRESS")):
                rec.jenkins_input_id = str(matched_input.get("id") or "") or rec.jenkins_input_id
                rec.jenkins_proceed_url = str(matched_input.get("proceedUrl") or "") or rec.jenkins_proceed_url
                rec.jenkins_abort_url = str(matched_input.get("abortUrl") or "") or rec.jenkins_abort_url
                if rec.status not in ("Approved", "Rejected"):
                    rec.status = "WaitingApproval"
            elif wf_st and wf_st.get("status") == "SUCCESS" and rec.status == "WaitingApproval":
                rec.status = "Approved"
                rec.decided_at = rec.decided_at or datetime.now(timezone.utc)
            elif not is_building and build_result in ("ABORTED", "FAILURE") and rec.status == "WaitingApproval":
                rec.status = "Aborted" if build_result == "ABORTED" else "Rejected"
                rec.decided_at = rec.decided_at or datetime.now(timezone.utc)

    # Also expose any Jenkins pendingInputAction whose stage wasn't explicitly matched
    if pending_inputs and not by_stage:
        inp = pending_inputs[0]
        rec = BuildApprovalRecord(
            subscription_id=sub.id,
            pipeline_id=pipeline.id,
            branch=target_branch,
            build_number=build_number,
            stage_name="Manual Approval",
            approval_name=str(inp.get("message") or "Manual Approval"),
            jenkins_input_id=str(inp.get("id") or ""),
            jenkins_proceed_url=str(inp.get("proceedUrl") or ""),
            jenkins_abort_url=str(inp.get("abortUrl") or ""),
            status="WaitingApproval",
        )
        db.add(rec)
        by_stage["Manual Approval"] = rec

    db.commit()
    rows = (
        db.query(BuildApprovalRecord)
        .filter(
            BuildApprovalRecord.subscription_id == sub.id,
            BuildApprovalRecord.pipeline_id == pipeline.id,
            BuildApprovalRecord.branch == target_branch,
            BuildApprovalRecord.build_number == build_number,
        )
        .order_by(BuildApprovalRecord.created_at.asc())
        .all()
    )
    return [to_approval_response(r) for r in rows]


def _user_is_authorized_approver(user: User, authorized_list: List[Dict[str, Any]]) -> bool:
    if not authorized_list:
        return True
    if user.role == "admin":
        return True
    user_keys = {
        (user.id or "").lower(),
        (user.username or "").lower(),
        (user.email or "").lower(),
    }
    for entry in authorized_list:
        entry_keys = {
            str(entry.get("user_id") or "").lower(),
            str(entry.get("username") or "").lower(),
            str(entry.get("email") or "").lower(),
            str(entry.get("jenkins_username") or "").lower(),
        }
        if user_keys & {k for k in entry_keys if k}:
            return True
    return False


def decide_build_approval(
    db: Session,
    sub: Subscription,
    user: User,
    pipeline_id: str,
    build_number: int,
    approved: bool,
    branch: Optional[str] = None,
    stage_name: Optional[str] = None,
    comment: str = "",
) -> Dict[str, Any]:
    pipeline = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not pipeline:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    sync_and_list_build_approvals(db, sub, pipeline_id, build_number, branch=branch)
    is_mb = pipeline.pipeline_type == "Multibranch"
    target_branch = branch or ((pipeline.branch_configuration or {}).get("selectedBranches") or ["main"])[0]

    q = db.query(BuildApprovalRecord).filter(
        BuildApprovalRecord.subscription_id == sub.id,
        BuildApprovalRecord.pipeline_id == pipeline.id,
        BuildApprovalRecord.branch == target_branch,
        BuildApprovalRecord.build_number == build_number,
    )
    if stage_name:
        q = q.filter(BuildApprovalRecord.stage_name == stage_name)
    rec = q.order_by(BuildApprovalRecord.created_at.asc()).first()
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Approval gate not found for this build.")

    if rec.status != "WaitingApproval":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Approval gate is already in '{rec.status}' state.",
        )

    if not _user_is_authorized_approver(user, rec.authorized_approvers_json or []):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not an authorized approver for this gate.",
        )

    now = datetime.now(timezone.utc)
    approvals = list(rec.approvals_json or [])
    already_voted = any(
        a.get("user_id") == user.id or a.get("username") == user.username for a in approvals
    )
    if already_voted:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="You have already submitted a decision for this approval gate.",
        )

    approvals.append(
        {
            "user_id": user.id,
            "username": user.username,
            "full_name": user.full_name,
            "decision": "approved" if approved else "rejected",
            "comment": (comment or "").strip(),
            "decided_at": now.isoformat(),
        }
    )
    rec.approvals_json = approvals

    quorum_met = False
    if not approved:
        rec.status = "Rejected"
        rec.decided_by = user.username
        rec.decided_at = now
    else:
        approved_count = sum(1 for a in approvals if a.get("decision") == "approved")
        total_authorized = len(rec.authorized_approvers_json or [])
        if rec.approval_policy == "All" and total_authorized > 0:
            required = total_authorized
        elif rec.approval_policy == "MinimumN":
            required = max(1, rec.min_approvals)
        else:
            required = 1
        if approved_count >= required:
            quorum_met = True
            rec.status = "Approved"
            rec.decided_by = user.username
            rec.decided_at = now

    if not approved or quorum_met:
        input_id = rec.jenkins_input_id
        try:
            j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=pipeline.jenkins_instance_id)
            client = JenkinsClient(j_cfg)
            if not input_id:
                pending = client.get_pending_input_actions(
                    pipeline.jenkins_job_path, build_number, branch=target_branch, is_multibranch=is_mb
                )
                if pending:
                    input_id = str(pending[0].get("id") or "")
            if input_id:
                client.submit_input_action(
                    pipeline.jenkins_job_path,
                    build_number,
                    input_id=input_id,
                    proceed=approved,
                    branch=target_branch,
                    is_multibranch=is_mb,
                )
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Failed to submit Jenkins input gate decision: {exc}",
            )

    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="PipelineApproval",
            action=f"{'Approved' if approved else 'Rejected'} stage '{rec.stage_name}' on build #{build_number}",
            target=f"{pipeline.identifier}@{target_branch}#{build_number}",
            outcome="Allowed",
            details=comment or f"Policy={rec.approval_policy}, Status={rec.status}",
        )
    )
    db.commit()
    db.refresh(rec)
    return to_approval_response(rec)


def list_pending_workspace_approvals(db: Session, sub: Subscription) -> List[Dict[str, Any]]:
    rows = (
        db.query(BuildApprovalRecord)
        .filter(
            BuildApprovalRecord.subscription_id == sub.id,
            BuildApprovalRecord.status == "WaitingApproval",
        )
        .order_by(BuildApprovalRecord.created_at.desc())
        .limit(50)
        .all()
    )
    return [to_approval_response(r) for r in rows]
