from typing import Any, Dict, List, Optional, Set


READ_ONLY_TOOL_SCHEMAS: List[Dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "get_jenkins_build_context",
            "description": "Retrieve Jenkins build status, failed stage, and masked error logs for the authorized pipeline build.",
            "parameters": {
                "type": "object",
                "properties": {
                    "pipeline_id": {"type": "string"},
                    "branch": {"type": "string"},
                    "build_number": {"type": "integer"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_sonarqube_analysis",
            "description": "Retrieve build-pinned SonarQube quality gate status, issues, and metrics.",
            "parameters": {
                "type": "object",
                "properties": {"pipeline_id": {"type": "string"}, "build_number": {"type": "integer"}},
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_trivy_vulnerabilities",
            "description": "Retrieve Trivy security scan CVEs and misconfigurations for the build.",
            "parameters": {
                "type": "object",
                "properties": {"pipeline_id": {"type": "string"}, "build_number": {"type": "integer"}},
            },
        },
    },
]


def route_context_sources(
    prompt: str,
    context_refs: Optional[Dict[str, Any]] = None,
    mode: str = "general",
) -> Set[str]:
    """
    Determines which real integration context providers to query based on user prompt,
    explicitly attached context flags, and current page mode.
    """
    refs = context_refs or {}
    sources: Set[str] = set()
    q = (prompt or "").lower()

    # Explicitly attached context toggles
    if refs.get("include_jenkins"):
        sources.add("jenkins")
    if refs.get("include_sonarqube"):
        sources.add("sonarqube")
    if refs.get("include_nexus"):
        sources.add("nexus")
    if refs.get("include_trivy"):
        sources.add("trivy")
    if refs.get("include_harbor"):
        sources.add("harbor")
    if refs.get("include_argocd") or refs.get("argocd_application_id") or refs.get("argocd_application_name"):
        sources.add("argocd")
    if refs.get("include_git") or refs.get("repository_url") or refs.get("selected_files"):
        sources.add("git")
    if refs.get("pipeline_id"):
        sources.add("pipeline_config")

    # Automatic intent classification from prompt
    if any(w in q for w in ("build", "fail", "jenkins", "stage", "console", "log", "pipeline")):
        if refs.get("pipeline_id") or refs.get("build_number"):
            sources.add("jenkins")
    if any(w in q for w in ("sonar", "quality gate", "bug", "code smell", "hotspot", "coverage")):
        if refs.get("pipeline_id") or refs.get("build_number"):
            sources.add("sonarqube")
    if any(w in q for w in ("nexus", "jar", "war", "maven", "artifact", "publish", "deploy", "pom.xml", "401", "403", "404")):
        if refs.get("pipeline_id") or refs.get("artifact_id") or refs.get("nexus_repository"):
            sources.add("nexus")
    if any(w in q for w in ("trivy", "cve", "vulnerab", "security", "misconfig", "base image")):
        if refs.get("pipeline_id") or refs.get("build_number"):
            sources.add("trivy")
        if refs.get("repository_url") or refs.get("pipeline_id"):
            sources.add("git")
    if any(w in q for w in ("harbor", "docker", "kaniko", "image push", "image pull", "registry", "digest", "dockerfile")):
        if refs.get("pipeline_id") or refs.get("harbor_repository"):
            sources.add("harbor")
        if refs.get("repository_url") or refs.get("pipeline_id"):
            sources.add("git")
    if any(w in q for w in ("argocd", "argo", "sync", "outofsync", "degraded", "crashloop", "imagepullbackoff", "kubernetes", "manifest", "helm")):
        if refs.get("argocd_application_id") or refs.get("argocd_application_name") or mode == "argocd":
            sources.add("argocd")
    if any(w in q for w in ("repo", "repository", "code", "explain", "file", "pom.xml", "package.json", "upgrade", "dockerfile", "unit test")):
        if refs.get("repository_url") or refs.get("pipeline_id"):
            sources.add("git")

    # Mode defaults when opened from an integration page
    mode_map = {
        "build": {"jenkins", "pipeline_config"},
        "sonarqube": {"sonarqube", "git"},
        "nexus": {"nexus", "jenkins"},
        "trivy": {"trivy", "git"},
        "harbor": {"harbor", "jenkins"},
        "argocd": {"argocd"},
        "coding": {"git"},
    }
    if mode in mode_map:
        for s in mode_map[mode]:
            if s == "argocd" and not (refs.get("argocd_application_id") or refs.get("argocd_application_name")):
                continue
            if s in ("jenkins", "sonarqube", "trivy", "pipeline_config") and not refs.get("pipeline_id"):
                continue
            sources.add(s)

    return sources


def select_prompt_category(
    prompt: str,
    sources: Set[str],
    mode: str = "general",
) -> str:
    q = (prompt or "").lower()
    if mode == "sonarqube" or "sonarqube" in sources or "quality gate" in q:
        return "sonarqube_analysis"
    if mode == "trivy" or "trivy" in sources or "cve" in q or "vulnerab" in q:
        return "trivy_remediation"
    if mode == "argocd" or "argocd" in sources:
        return "argocd_troubleshooting"
    if mode == "nexus" or ("nexus" in sources and any(w in q for w in ("nexus", "jar", "publish", "artifact", "deploy"))):
        return "nexus_troubleshooting"
    if mode == "harbor" or ("harbor" in sources and any(w in q for w in ("harbor", "push", "registry", "image", "kaniko"))):
        return "harbor_troubleshooting"
    if mode == "build" or "jenkins" in sources:
        return "build_troubleshooting"
    if mode == "code_review" or "review" in q:
        return "code_review"
    if "git" in sources:
        return "repository_analysis"
    return "general_coding"
