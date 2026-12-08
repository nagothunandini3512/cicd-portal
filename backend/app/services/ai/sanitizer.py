import re
from pathlib import PurePosixPath
from typing import Any, Dict, List, Optional, Set, Tuple

from fastapi import HTTPException, status

ALLOWED_UPLOAD_EXTENSIONS: Set[str] = {
    ".java",
    ".py",
    ".js",
    ".jsx",
    ".ts",
    ".tsx",
    ".go",
    ".rb",
    ".rs",
    ".json",
    ".yaml",
    ".yml",
    ".xml",
    ".tf",
    ".tfvars",
    ".sh",
    ".bash",
    ".txt",
    ".log",
    ".md",
    ".properties",
    ".conf",
    ".ini",
    ".toml",
    ".gradle",
    ".kts",
    ".groovy",
    ".sql",
    ".env.example",
}

ALLOWED_SPECIAL_FILENAMES: Set[str] = {
    "Dockerfile",
    "Jenkinsfile",
    "pom.xml",
    "package.json",
    "requirements.txt",
    "Makefile",
    "build.gradle",
    "build.gradle.kts",
    "pyproject.toml",
    "Chart.yaml",
    "values.yaml",
}

_SENSITIVE_KEY_NAMES: Set[str] = {
    "password",
    "passwd",
    "passphrase",
    "secret",
    "secrets",
    "token",
    "api_token",
    "apitoken",
    "api_key",
    "apikey",
    "access_token",
    "refresh_token",
    "private_key",
    "ssh_key",
    "client_secret",
    "webhook_secret",
    "credential",
    "credentials",
    "authorization",
    "auth_header",
    "secret_key",
    "encryption_key",
    "vault_token",
    "harbor_password",
    "nexus_password",
    "sonarqube_token",
    "sonar_token",
    "aws_secret_access_key",
    "raw_secret",
    "match",
}

_SECRET_PATTERNS: List[Tuple[re.Pattern[str], str]] = [
    # Private keys
    (
        re.compile(
            r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"
        ),
        "[REDACTED_PRIVATE_KEY]",
    ),
    # GitHub tokens
    (
        re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}\b|\bgithub_pat_[A-Za-z0-9_]{16,}\b"),
        "[REDACTED_GITHUB_TOKEN]",
    ),
    # SonarQube tokens
    (re.compile(r"\b(?:sqp|sqa|squ)_[A-Za-z0-9]{16,}\b"), "[REDACTED_SONAR_TOKEN]"),
    # AWS access keys
    (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), "[REDACTED_AWS_KEY]"),
    # JWTs
    (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"), "[REDACTED_JWT]"),
    # Authorization headers
    (re.compile(r"(Authorization\s*[:=]\s*['\"]?)(?:Bearer|Basic)\s+[^\s'\";]+", re.IGNORECASE), r"\1[REDACTED_AUTH]"),
    (re.compile(r"\bBearer\s+[A-Za-z0-9\-._~+/]{10,}=*", re.IGNORECASE), "Bearer [REDACTED_TOKEN]"),
    (re.compile(r"\bBasic\s+[A-Za-z0-9+/=]{10,}", re.IGNORECASE), "Basic [REDACTED_AUTH]"),
    # Database / service URLs with embedded credentials
    (
        re.compile(r"([a-zA-Z][a-zA-Z0-9+.-]*://[^:\s/@]+:)([^@\s]+)(@[^\s'\"<>]+)"),
        r"\1[REDACTED_PASSWORD]\3",
    ),
    # Key/value assignments for secrets
    (
        re.compile(
            r"((?:password|passwd|passphrase|token|secret|api[_-]?key|private[_-]?key|access[_-]?token|client[_-]?secret|webhook[_-]?secret|aws[_-]?secret[_-]?access[_-]?key|ansible_ssh_pass|vault_password|nexus_pass|sonar_token|docker_pass|harbor_password)\s*[:=]\s*['\"]?)([^\s'\",;}{]+)",
            re.IGNORECASE,
        ),
        r"\1[REDACTED]",
    ),
    # CLI flags carrying secrets (--password xxx, -p xxx, -Dsonar.login=xxx, -Dsonar.token=xxx)
    (
        re.compile(r"((?:--password|-Dsonar\.(?:login|token)|-Dpassword)\s*[=\s]\s*['\"]?)([^\s'\"]+)", re.IGNORECASE),
        r"\1[REDACTED]",
    ),
]


def mask_secrets(text: Optional[str]) -> str:
    if not text:
        return ""
    masked = str(text)
    for pattern, replacement in _SENSITIVE_KEY_NAMES_AND_PATTERNS():
        masked = pattern.sub(replacement, masked)
    return masked


def _SENSITIVE_KEY_NAMES_AND_PATTERNS() -> List[Tuple[re.Pattern[str], str]]:
    return _SECRET_PATTERNS


def sanitize_dict(data: Any, max_string_len: int = 8000) -> Any:
    if isinstance(data, dict):
        cleaned: Dict[str, Any] = {}
        for k, v in data.items():
            key_lower = str(k).strip().lower()
            if key_lower in _SENSITIVE_KEY_NAMES or any(
                tok in key_lower for tok in ("password", "secret", "private_key", "api_token", "access_token")
            ):
                cleaned[str(k)] = "[REDACTED]"
            else:
                cleaned[str(k)] = sanitize_dict(v, max_string_len=max_string_len)
        return cleaned
    if isinstance(data, list):
        return [sanitize_dict(item, max_string_len=max_string_len) for item in data]
    if isinstance(data, str):
        masked = mask_secrets(data)
        if len(masked) > max_string_len:
            return masked[:max_string_len] + "\n...[TRUNCATED]"
        return masked
    return data


def sanitize_trivy_secrets(secrets_list: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    sanitized: List[Dict[str, Any]] = []
    for item in secrets_list or []:
        if not isinstance(item, dict):
            continue
        sanitized.append(
            {
                "rule_id": item.get("RuleID") or item.get("rule_id") or "",
                "category": item.get("Category") or item.get("category") or "Secret",
                "severity": item.get("Severity") or item.get("severity") or "HIGH",
                "title": item.get("Title") or item.get("title") or "Detected Secret",
                "start_line": item.get("StartLine") or item.get("start_line"),
                "end_line": item.get("EndLine") or item.get("end_line"),
                "target": item.get("Target") or item.get("target") or "",
                "match_redacted": "[REDACTED_SECRET_VALUE]",
            }
        )
    return sanitized


def wrap_untrusted_data(source_label: str, content: str) -> str:
    safe_label = re.sub(r"[^A-Za-z0-9_.:/-]", "_", source_label or "context")
    cleaned = mask_secrets(content)
    # Defang attempts to close the untrusted boundary early
    cleaned = cleaned.replace("</untrusted_context>", "&lt;/untrusted_context&gt;")
    cleaned = cleaned.replace("<untrusted_context", "&lt;untrusted_context")
    return f'<untrusted_context source="{safe_label}">\n{cleaned}\n</untrusted_context>'


def validate_uploaded_file(filename: str, content_bytes: bytes, max_bytes: int = 262144) -> Tuple[str, str]:
    clean_name = PurePosixPath((filename or "attachment.txt").replace("\\", "/")).name
    if not clean_name or clean_name in (".", ".."):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid uploaded filename.")
    if len(content_bytes) > max_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Uploaded file '{clean_name}' exceeds maximum size of {max_bytes // 1024} KB.",
        )
    if b"\x00" in content_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Binary files are not supported ('{clean_name}'). Only text-based source, config, or log files are allowed.",
        )

    suffix = PurePosixPath(clean_name).suffix.lower()
    is_special = clean_name in ALLOWED_SPECIAL_FILENAMES or any(
        clean_name.startswith(prefix) for prefix in ("Dockerfile", "Jenkinsfile")
    )
    if not is_special and suffix not in ALLOWED_UPLOAD_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"File type for '{clean_name}' is not permitted for AI upload.",
        )

    try:
        decoded = content_bytes.decode("utf-8")
    except UnicodeDecodeError:
        decoded = content_bytes.decode("latin-1", errors="replace")

    return clean_name, mask_secrets(decoded)
