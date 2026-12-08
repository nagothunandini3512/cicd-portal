import asyncio
import json
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models.pipeline import Pipeline
from app.models.subscription import Subscription
from app.models.user import User
from app.services.ai.context_router import route_context_sources
from app.services.ai.providers.argocd import fetch_argocd_context
from app.services.ai.providers.git import fetch_git_context
from app.services.ai.providers.harbor import fetch_harbor_context
from app.services.ai.providers.jenkins import fetch_jenkins_context
from app.services.ai.providers.nexus import fetch_nexus_context
from app.services.ai.providers.sonarqube import fetch_sonarqube_context
from app.services.ai.providers.trivy import fetch_trivy_context
from app.services.ai.sanitizer import sanitize_dict, wrap_untrusted_data


class AIContextBuilder:
    """
    Centralized multi-tenant context builder that authorizes every requested resource
    against (user, subscription) and retrieves normalized context from platform providers.
    """

    def __init__(self, db: Session, sub: Subscription, user: User) -> None:
        self.db = db
        self.sub = sub
        self.user = user

    def _resolve_authorized_pipeline(self, pipeline_id: Optional[str]) -> Optional[Pipeline]:
        if not pipeline_id:
            return None
        pipeline = (
            self.db.query(Pipeline)
            .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == self.sub.id)
            .first()
        )
        if not pipeline:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Requested pipeline does not belong to your subscription.",
            )
        return pipeline

    async def build_context(
        self,
        prompt: str,
        context_refs: Optional[Dict[str, Any]] = None,
        mode: str = "general",
    ) -> Tuple[Dict[str, Any], List[Dict[str, Any]], str]:
        refs = dict(context_refs or {})
        pipeline = self._resolve_authorized_pipeline(refs.get("pipeline_id"))
        branch = str(refs.get("branch") or "").strip()
        if not branch and pipeline:
            bcfg = pipeline.branch_configuration or {}
            branch = str(bcfg.get("branch") or (bcfg.get("selectedBranches") or ["main"])[0])
        if not branch:
            branch = "main"

        build_number_raw = refs.get("build_number")
        build_number = int(build_number_raw) if build_number_raw is not None and str(build_number_raw).isdigit() else None
        stage_name = refs.get("stage_name")
        commit_id = refs.get("commit_id")

        sources_needed = route_context_sources(prompt, refs, mode=mode)
        results: Dict[str, Any] = {}
        sources_used: List[Dict[str, Any]] = []
        warnings: List[str] = []

        # Run independent IO-bound fetches concurrently via threads so DB session stays on main loop
        # First retrieve Jenkins synchronously when commit_id or failed stage might inform Git commit pinning
        if "jenkins" in sources_needed and pipeline:
            try:
                j_data = await asyncio.to_thread(
                    fetch_jenkins_context,
                    self.db,
                    self.sub,
                    pipeline,
                    branch,
                    build_number,
                    stage_name,
                )
                results["jenkins"] = j_data
                if not commit_id and j_data.get("commit_id"):
                    commit_id = j_data.get("commit_id")
                if build_number is None and j_data.get("build_number"):
                    build_number = j_data.get("build_number")
                sources_used.append(
                    {
                        "source": "jenkins",
                        "label": f"Jenkins {pipeline.pipeline_name} ({branch}#{build_number or 'latest'})",
                        "available": bool(j_data.get("available")),
                        "detail": j_data.get("error") or f"Status: {j_data.get('result') or 'Unknown'}",
                    }
                )
                if j_data.get("error"):
                    warnings.append(str(j_data["error"]))
            except Exception as exc:
                warnings.append(f"Jenkins retrieval failed: {exc}")

        if "pipeline_config" in sources_needed and pipeline:
            results["pipeline_config"] = sanitize_dict(
                {
                    "id": pipeline.id,
                    "name": pipeline.pipeline_name,
                    "identifier": pipeline.identifier,
                    "pipeline_type": pipeline.pipeline_type,
                    "repository_url": pipeline.repository_url,
                    "branch": branch,
                    "jenkinsfile_path": pipeline.jenkinsfile_path,
                    "status": pipeline.status,
                    "configuration": pipeline.pipeline_configuration or {},
                }
            )
            sources_used.append(
                {
                    "source": "pipeline_config",
                    "label": f"Pipeline Config ({pipeline.pipeline_name})",
                    "available": True,
                }
            )

        if "sonarqube" in sources_needed and pipeline:
            try:
                sq_data = await asyncio.to_thread(
                    fetch_sonarqube_context,
                    self.db,
                    self.sub,
                    pipeline,
                    branch,
                    build_number,
                    refs.get("sonarqube_issue_key"),
                )
                results["sonarqube"] = sq_data
                if not commit_id and sq_data.get("commit_id"):
                    commit_id = sq_data.get("commit_id")
                sources_used.append(
                    {
                        "source": "sonarqube",
                        "label": f"SonarQube ({branch}#{sq_data.get('build_number') or build_number or 'N/A'})",
                        "available": bool(sq_data.get("available")),
                        "detail": sq_data.get("message") or f"QG: {sq_data.get('qg_status')}",
                    }
                )
                if sq_data.get("message"):
                    warnings.append(str(sq_data["message"]))
            except Exception as exc:
                warnings.append(f"SonarQube retrieval failed: {exc}")

        if "nexus" in sources_needed:
            try:
                nx_data = await asyncio.to_thread(
                    fetch_nexus_context,
                    self.db,
                    self.sub,
                    pipeline,
                    branch,
                    build_number,
                    refs.get("nexus_repository"),
                    refs.get("artifact_id"),
                )
                results["nexus"] = nx_data
                sources_used.append(
                    {
                        "source": "nexus",
                        "label": f"Nexus Artifacts ({branch})",
                        "available": bool(nx_data.get("available")),
                        "detail": nx_data.get("error") or f"{len(nx_data.get('published_artifacts') or [])} artifact(s)",
                    }
                )
                if nx_data.get("error"):
                    warnings.append(str(nx_data["error"]))
            except Exception as exc:
                warnings.append(f"Nexus retrieval failed: {exc}")

        if "trivy" in sources_needed and pipeline:
            try:
                tr_data = await asyncio.to_thread(
                    fetch_trivy_context,
                    self.db,
                    self.sub,
                    pipeline,
                    branch,
                    build_number,
                    refs.get("trivy_cve_id"),
                )
                results["trivy"] = tr_data
                sources_used.append(
                    {
                        "source": "trivy",
                        "label": f"Trivy Security ({branch}#{build_number or 'latest'})",
                        "available": bool(tr_data.get("available")),
                        "detail": tr_data.get("message") or f"{len(tr_data.get('vulnerabilities') or [])} vulnerability record(s)",
                    }
                )
                if tr_data.get("message"):
                    warnings.append(str(tr_data["message"]))
            except Exception as exc:
                warnings.append(f"Trivy retrieval failed: {exc}")

        if "harbor" in sources_needed:
            try:
                hb_data = await asyncio.to_thread(
                    fetch_harbor_context,
                    self.db,
                    self.sub,
                    pipeline,
                    branch,
                    build_number,
                    refs.get("harbor_repository"),
                    refs.get("harbor_image_tag"),
                )
                results["harbor"] = hb_data
                sources_used.append(
                    {
                        "source": "harbor",
                        "label": f"Harbor Registry ({hb_data.get('image_tag') or branch})",
                        "available": bool(hb_data.get("available")),
                        "detail": hb_data.get("error") or "Metadata loaded",
                    }
                )
                if hb_data.get("error"):
                    warnings.append(str(hb_data["error"]))
            except Exception as exc:
                warnings.append(f"Harbor retrieval failed: {exc}")

        if "argocd" in sources_needed:
            try:
                ac_data = await asyncio.to_thread(
                    fetch_argocd_context,
                    self.db,
                    self.sub,
                    refs.get("argocd_application_id") or refs.get("argocd_application_name"),
                )
                results["argocd"] = ac_data
                sources_used.append(
                    {
                        "source": "argocd",
                        "label": f"ArgoCD ({ac_data.get('application_name') or 'Application'})",
                        "available": bool(ac_data.get("available")),
                        "detail": ac_data.get("error") or ac_data.get("message") or f"Sync={ac_data.get('sync_status')} Health={ac_data.get('health_status')}",
                    }
                )
                if ac_data.get("error"):
                    warnings.append(str(ac_data["error"]))
            except Exception as exc:
                warnings.append(f"ArgoCD retrieval failed: {exc}")

        if "git" in sources_needed:
            try:
                gt_data = await asyncio.to_thread(
                    fetch_git_context,
                    self.db,
                    self.sub,
                    refs.get("repository_url"),
                    refs.get("github_connection_id"),
                    branch,
                    commit_id,
                    refs.get("selected_files"),
                    prompt,
                    pipeline,
                )
                results["repository"] = gt_data
                sources_used.append(
                    {
                        "source": "git",
                        "label": f"Git ({gt_data.get('repository') or refs.get('repository_url') or 'Repo'}@{str(gt_data.get('ref') or branch)[:12]})",
                        "available": bool(gt_data.get("available")),
                        "detail": gt_data.get("error") or gt_data.get("message") or f"{len(gt_data.get('files') or [])} file(s)",
                    }
                )
                if gt_data.get("error"):
                    warnings.append(str(gt_data["error"]))
            except Exception as exc:
                warnings.append(f"Git retrieval failed: {exc}")

        normalized = {
            "subscription_id": self.sub.id,
            "user": self.user.username,
            "pipeline": pipeline.pipeline_name if pipeline else None,
            "pipeline_id": pipeline.id if pipeline else None,
            "branch": branch,
            "build_number": build_number,
            "git_commit": commit_id,
            "warnings": warnings,
            "context": results,
        }

        formatted_blocks: List[str] = []
        if normalized["pipeline"] or normalized["build_number"] or normalized["git_commit"]:
            meta_line = json.dumps(
                {
                    "pipeline": normalized["pipeline"],
                    "branch": normalized["branch"],
                    "build_number": normalized["build_number"],
                    "git_commit": normalized["git_commit"],
                    "warnings": warnings,
                },
                indent=2,
            )
            formatted_blocks.append(wrap_untrusted_data("platform_metadata", meta_line))

        for key, val in results.items():
            formatted_blocks.append(wrap_untrusted_data(key, json.dumps(val, indent=2)))

        return normalized, sources_used, "\n\n".join(formatted_blocks)
