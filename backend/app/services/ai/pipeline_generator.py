import json
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.subscription import Subscription, ToolInstance
from app.models.user import User
from app.services.ai.context_builder import AIContextBuilder
from app.services.ai.prompt_manager import get_system_prompt
from app.services.ai.response_validator import (
    complete_structured_with_repair,
    get_supported_step_types,
    validate_pipeline_generation_payload,
)
from app.services.ai.token_manager import prepare_conversation_messages
from app.services.ai.usage_tracker import check_ai_entitlement, record_ai_usage
from app.services.jenkinsfile_generator import generate_jenkinsfile_for_branch


def _to_platform_pipeline_config(
    validated: Dict[str, Any],
    repository_url: str,
    github_connection_id: Optional[str],
    jenkins_instance_id: Optional[str],
) -> Dict[str, Any]:
    """
    Maps validated AI output cleanly into the exact schema expected by
    PipelineUpsertRequest and jenkinsfile_generator.generate_jenkinsfile_for_branch().
    """
    branches = validated.get("branches") or ["main"]
    primary_branch = branches[0]
    stages = validated.get("stages") or []

    branch_configs = {}
    for br in branches:
        branch_configs[br] = {
            "branch": br,
            "jenkinsfilePath": "Jenkinsfile",
            "stages": stages,
        }

    is_mb = validated.get("pipeline_type") == "Multibranch"
    pipeline_configuration = {
        "name": validated["pipeline_name"],
        "identifier": validated["identifier"],
        "applicationType": validated.get("detected_language", "Java"),
        "buildTool": validated.get("detected_build_tool", "Maven"),
        "runtimeVersion": validated.get("runtime_version", "21"),
        "stages": stages,
        "multibranchConfig": (
            {
                "repoUrl": repository_url,
                "selectedBranches": branches,
                "branchConfigs": branch_configs,
            }
            if is_mb
            else {}
        ),
        "singleBranchRepo": {"repoUrl": repository_url} if not is_mb else {},
        "singleBranch": primary_branch,
    }

    branch_configuration = (
        {
            "selectedBranches": branches,
            "branchConfigs": branch_configs,
        }
        if is_mb
        else {
            "branch": primary_branch,
        }
    )

    jenkinsfile_previews: Dict[str, str] = {}
    for br in branches:
        try:
            jenkinsfile_previews[br] = generate_jenkinsfile_for_branch(pipeline_configuration, br)
        except Exception as exc:
            jenkinsfile_previews[br] = f"// Preview unavailable: {exc}"

    return {
        **validated,
        "jenkins_instance_id": jenkins_instance_id,
        "github_connection_id": github_connection_id,
        "repository_url": repository_url,
        "branch_configuration": branch_configuration,
        "pipeline_configuration": pipeline_configuration,
        "jenkinsfile_previews": jenkinsfile_previews,
    }


async def generate_ai_pipeline(
    db: Session,
    sub: Subscription,
    user: User,
    prompt: str,
    repository_url: Optional[str] = None,
    github_connection_id: Optional[str] = None,
    branch: str = "main",
    current_config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    settings = get_settings()
    check_ai_entitlement(db, sub.id, feature="ai_pipeline_generation")

    # Discover tenant provisioned tool instances so AI knows which integrations exist
    tool_rows = (
        db.query(ToolInstance)
        .filter(ToolInstance.subscription_id == sub.id)
        .all()
    )
    available_tools = [
        {"tool_type": t.tool_type, "instance_name": t.instance_name, "status": t.status}
        for t in tool_rows
    ]
    jenkins_inst = next((t for t in tool_rows if t.tool_type == "jenkins"), None)

    context_text = ""
    sources_used: List[Dict[str, Any]] = []
    if repository_url:
        builder = AIContextBuilder(db, sub, user)
        _, sources_used, context_text = await builder.build_context(
            prompt=prompt,
            context_refs={
                "repository_url": repository_url,
                "github_connection_id": github_connection_id,
                "branch": branch,
                "include_git": True,
            },
            mode="coding",
        )

    supported_steps = sorted(get_supported_step_types())
    extra_instructions = (
        f"\nProvisioned tenant tools: {json.dumps(available_tools)}\n"
        f"Supported platform step types (ONLY use types from this exact list): {json.dumps(supported_steps)}\n"
    )
    if current_config:
        extra_instructions += f"\nCurrent pipeline configuration to refine:\n{json.dumps(current_config, indent=2)[:4000]}\n"

    system_prompt = get_system_prompt("pipeline_generation") + extra_instructions
    messages, _, _ = prepare_conversation_messages(
        system_prompt=system_prompt,
        history_messages=[],
        user_prompt=prompt,
        context_text=context_text,
        context_window=settings.AI_CONTEXT_WINDOW,
        max_output_tokens=settings.AI_MAX_OUTPUT_TOKENS,
    )

    try:
        validated, usage = await complete_structured_with_repair(
            messages=messages,
            user_id=user.id,
            validator=validate_pipeline_generation_payload,
            temperature=0.1,
        )
    except Exception as exc:
        record_ai_usage(
            db,
            subscription_id=sub.id,
            user_id=user.id,
            feature="ai_pipeline_generation",
            model_name=settings.AI_MODEL,
            success=False,
            error_code="pipeline_gen_failed",
        )
        raise

    record_ai_usage(
        db,
        subscription_id=sub.id,
        user_id=user.id,
        feature="ai_pipeline_generation",
        model_name=usage["model"],
        prompt_tokens=usage["prompt_tokens"],
        completion_tokens=usage["completion_tokens"],
        total_tokens=usage["total_tokens"],
        usage_source=usage["usage_source"],
        latency_ms=usage["latency_ms"],
        success=True,
    )

    assembled = _to_platform_pipeline_config(
        validated=validated,
        repository_url=repository_url or "",
        github_connection_id=github_connection_id,
        jenkins_instance_id=jenkins_inst.id if jenkins_inst else None,
    )
    assembled["sources_used"] = sources_used
    assembled["available_tools"] = available_tools
    assembled["usage"] = usage
    return assembled
