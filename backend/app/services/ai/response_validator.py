import json
import re
from typing import Any, Callable, Dict, List, Optional, Tuple, TypeVar

from fastapi import HTTPException, status

from app.services.ai.llm_client import vllm_client
from app.services.ai.sanitizer import mask_secrets
from app.services.jenkinsfile_generator import load_inline_commands

T = TypeVar("T")

_VALID_STAGE_TYPES = {
    "SourceCode",
    "Build",
    "Test",
    "CodeQuality",
    "SecurityScan",
    "ArtifactManagement",
    "Containerization",
    "Deployment",
    "Infrastructure",
    "MLOps",
    "Approval",
    "Custom",
}

_STEP_TYPE_ALIASES: Dict[str, str] = {
    "checkout": "GitCheckout",
    "git_checkout": "GitCheckout",
    "maven_build": "MavenBuild",
    "gradle_build": "GradleBuild",
    "unit_test": "MavenBuild",
    "python_install": "PythonDependencyInstall",
    "python_build": "PythonBuild",
    "python_test": "PythonUnitTests",
    "npm_install": "NpmInstall",
    "yarn_install": "YarnInstall",
    "node_build": "NodeBuild",
    "node_test": "NodeUnitTests",
    "sonarqube_scan": "SonarQubeScan",
    "sonarqube": "SonarQubeScan",
    "quality_gate": "QualityGate",
    "nexus_publish": "MavenDeployNexus",
    "maven_deploy_nexus": "MavenDeployNexus",
    "gradle_publish_nexus": "GradlePublishNexus",
    "trivy_fs_scan": "TrivyFSScan",
    "trivy_image_scan": "TrivyImageScan",
    "image_build": "DockerBuildAndTag",
    "docker_build": "DockerBuildAndTag",
    "harbor_push": "DockerPush",
    "docker_push": "DockerPush",
    "argocd_sync": "ArgoCDSync",
    "kubernetes_deploy": "KubernetesDeploy",
    "helm_deploy": "HelmDeploy",
    "terraform_init": "TerraformInit",
    "terraform_plan": "TerraformPlan",
    "terraform_apply": "TerraformApply",
    "manual_approval": "ManualApproval",
}

_CREDENTIAL_SECRET_VALUE_RE = re.compile(r"(ghp_|github_pat_|-----BEGIN|AKIA[0-9A-Z]{16})")


def extract_json_object(raw_text: str) -> Dict[str, Any]:
    text = (raw_text or "").strip()
    if not text:
        raise ValueError("Model returned an empty response instead of JSON.")

    # Try fenced code blocks first
    fenced = re.findall(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    for block in fenced:
        candidate = block.strip()
        try:
            parsed = json.loads(candidate)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            continue

    # Direct JSON parse
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    # Balanced braces extraction
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        candidate = text[start : end + 1]
        parsed = json.loads(candidate)
        if isinstance(parsed, dict):
            return parsed

    raise ValueError("Unable to parse a valid JSON object from model output.")


def get_supported_step_types() -> set[str]:
    cmds = load_inline_commands()
    supported = {
        k.split("_")[0] for k in cmds.keys() if not k.startswith("_")
    }
    supported.update(
        {
            "GitCheckout",
            "MavenBuild",
            "GradleBuild",
            "PythonDependencyInstall",
            "PythonBuild",
            "PythonUnitTests",
            "PythonPackageCreation",
            "PythonPublish",
            "NpmInstall",
            "YarnInstall",
            "NodeBuild",
            "NodeUnitTests",
            "NodePackageCreation",
            "NodePublish",
            "TrivyFSScan",
            "TrivyImageScan",
            "SonarQubeScan",
            "QualityGate",
            "SASTScan",
            "SecretDetection",
            "MavenDeployNexus",
            "GradlePublishNexus",
            "UploadGenericArtifact",
            "DownloadGenericArtifact",
            "DockerBuildAndTag",
            "ContainerImageBuild",
            "DockerPush",
            "KubernetesDeploy",
            "HelmDeploy",
            "ArgoCDSync",
            "KubernetesApply",
            "TerraformInit",
            "TerraformFormat",
            "TerraformValidate",
            "TerraformPlan",
            "TerraformApply",
            "AnsiblePlaybook",
            "ManualApproval",
            "ShellScript",
            "CustomBuildScript",
        }
    )
    return supported


def validate_pipeline_generation_payload(raw_json: Dict[str, Any]) -> Dict[str, Any]:
    supported_steps = get_supported_step_types()
    name = str(raw_json.get("pipeline_name") or "ai-generated-pipeline").strip()[:120]
    raw_ident = str(raw_json.get("identifier") or name).lower()
    identifier = re.sub(r"[^a-z0-9-]+", "-", raw_ident).strip("-") or "ai-pipeline"

    ptype_raw = str(raw_json.get("pipeline_type") or "SingleBranch").strip().lower()
    pipeline_type = "Multibranch" if "multi" in ptype_raw else "SingleBranch"

    branches = [
        str(b).strip()
        for b in (raw_json.get("branches") or ["main"])
        if str(b).strip()
    ]
    if not branches:
        branches = ["main"]

    raw_stages = raw_json.get("stages")
    if not isinstance(raw_stages, list) or not raw_stages:
        raise ValueError("Pipeline JSON must contain a non-empty 'stages' list.")

    normalized_stages: List[Dict[str, Any]] = []
    for st_idx, st in enumerate(raw_stages):
        if not isinstance(st, dict):
            continue
        st_name = str(st.get("name") or f"Stage {st_idx + 1}").strip()[:100]
        st_type = str(st.get("type") or "Build").strip()
        if st_type not in _VALID_STAGE_TYPES:
            st_type = "Build"

        raw_steps = st.get("steps") or []
        if not raw_steps and st.get("type"):
            raw_steps = [{"name": st_name, "type": st.get("type"), "config": st.get("config") or {}}]

        normalized_steps: List[Dict[str, Any]] = []
        for step_idx, sp in enumerate(raw_steps):
            if not isinstance(sp, dict):
                continue
            raw_step_type = str(sp.get("type") or "").strip()
            canonical_type = raw_step_type if raw_step_type in supported_steps else _STEP_TYPE_ALIASES.get(raw_step_type.lower())
            if not canonical_type:
                # Try case-insensitive exact match
                canonical_type = next((t for t in supported_steps if t.lower() == raw_step_type.lower()), None)
            if not canonical_type:
                raise ValueError(f"Unsupported pipeline step type generated by model: '{raw_step_type}'.")

            cfg = sp.get("config") if isinstance(sp.get("config"), dict) else {}
            serialized_cfg = json.dumps(cfg)
            if _CREDENTIAL_SECRET_VALUE_RE.search(serialized_cfg):
                raise ValueError("Generated pipeline config contains prohibited secret-like values.")

            normalized_steps.append(
                {
                    "id": str(sp.get("id") or f"step_{st_idx + 1}_{step_idx + 1}"),
                    "name": str(sp.get("name") or canonical_type).strip()[:100],
                    "type": canonical_type,
                    "enabled": sp.get("enabled") is not False,
                    "config": cfg,
                }
            )

        if normalized_steps:
            normalized_stages.append(
                {
                    "id": str(st.get("id") or f"stage_{st_idx + 1}"),
                    "name": st_name,
                    "type": st_type,
                    "steps": normalized_steps,
                }
            )

    if not normalized_stages:
        raise ValueError("No valid pipeline stages were produced after schema validation.")

    return {
        "pipeline_name": name,
        "identifier": identifier,
        "pipeline_type": pipeline_type,
        "detected_language": str(raw_json.get("detected_language") or "Java"),
        "detected_build_tool": str(raw_json.get("detected_build_tool") or "Maven"),
        "runtime_version": str(raw_json.get("runtime_version") or "21"),
        "branches": branches,
        "stages": normalized_stages,
        "required_tools": [str(t) for t in (raw_json.get("required_tools") or ["jenkins"])],
        "missing_inputs": [str(m) for m in (raw_json.get("missing_inputs") or [])],
        "explanation": mask_secrets(str(raw_json.get("explanation") or "")),
    }


def validate_code_patch_payload(raw_json: Dict[str, Any]) -> Dict[str, Any]:
    patches = raw_json.get("patches")
    if not isinstance(patches, list) or not patches:
        raise ValueError("Patch JSON must include a non-empty 'patches' list.")

    cleaned_patches: List[Dict[str, Any]] = []
    for p in patches:
        if not isinstance(p, dict):
            continue
        fp = str(p.get("file_path") or "").strip().lstrip("/")
        if not fp or ".." in fp.split("/") or fp.startswith(".git/"):
            raise ValueError(f"Invalid or unsafe patch file path: '{fp}'.")
        proposed = p.get("proposed_content")
        if not isinstance(proposed, str):
            raise ValueError(f"Patch for '{fp}' must include string 'proposed_content'.")
        if _CREDENTIAL_SECRET_VALUE_RE.search(proposed):
            raise ValueError(f"Proposed code for '{fp}' appears to contain unmasked secret material.")
        cleaned_patches.append(
            {
                "file_path": fp,
                "proposed_content": proposed,
                "change_summary": mask_secrets(str(p.get("change_summary") or "")),
            }
        )

    if not cleaned_patches:
        raise ValueError("No valid file patches found in model response.")

    return {
        "summary": mask_secrets(str(raw_json.get("summary") or "Proposed code changes")),
        "explanation": mask_secrets(str(raw_json.get("explanation") or "")),
        "patches": cleaned_patches,
    }


async def complete_structured_with_repair(
    messages: List[Dict[str, Any]],
    user_id: str,
    validator: Callable[[Dict[str, Any]], T],
    temperature: float = 0.1,
    max_tokens: Optional[int] = None,
) -> Tuple[T, Dict[str, Any]]:
    """
    Calls vLLM and validates structured JSON response. Performs one bounded self-correction
    attempt if the model returns invalid JSON or fails schema validation.
    """
    first_res = await vllm_client.complete(
        messages=messages,
        user_id=user_id,
        temperature=temperature,
        max_tokens=max_tokens,
    )
    total_prompt = first_res["prompt_tokens"]
    total_comp = first_res["completion_tokens"]
    total_latency = first_res["latency_ms"]
    usage_source = first_res["usage_source"]
    model_name = first_res["model"]

    try:
        parsed = extract_json_object(first_res["content"])
        validated = validator(parsed)
        return validated, {
            "model": model_name,
            "prompt_tokens": total_prompt,
            "completion_tokens": total_comp,
            "total_tokens": total_prompt + total_comp,
            "usage_source": usage_source,
            "latency_ms": total_latency,
        }
    except Exception as first_err:
        repair_messages = [
            *messages,
            {"role": "assistant", "content": first_res["content"][:4000]},
            {
                "role": "user",
                "content": (
                    f"Your previous output failed JSON/schema validation with error: {first_err}. "
                    "Return ONLY a valid corrected JSON object matching the exact requested schema, with no extra markdown or commentary."
                ),
            },
        ]
        second_res = await vllm_client.complete(
            messages=repair_messages,
            user_id=user_id,
            temperature=0.05,
            max_tokens=max_tokens,
        )
        total_prompt += second_res["prompt_tokens"]
        total_comp += second_res["completion_tokens"]
        total_latency += second_res["latency_ms"]
        try:
            parsed2 = extract_json_object(second_res["content"])
            validated2 = validator(parsed2)
            return validated2, {
                "model": second_res["model"],
                "prompt_tokens": total_prompt,
                "completion_tokens": total_comp,
                "total_tokens": total_prompt + total_comp,
                "usage_source": second_res["usage_source"],
                "latency_ms": total_latency,
            }
        except Exception as second_err:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"AI returned invalid structured JSON after bounded retry: {second_err}",
            ) from second_err
