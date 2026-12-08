import secrets
from functools import lru_cache
from typing import List
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_NAME: str = "Harness CI/CD SaaS Platform API"
    ENVIRONMENT: str = "development"

    DATABASE_URL: str = "postgresql+psycopg2://cicd_user:cicd_pass@localhost:5432/cicd_saas"
    REDIS_URL: str = "redis://localhost:6379/0"
    CELERY_BROKER_URL: str = "redis://localhost:6379/0"
    CELERY_RESULT_BACKEND: str = "redis://localhost:6379/1"

    # Security: never hardcode static production signing keys; ephemeral dev fallback if unset
    JWT_SECRET_KEY: str = ""
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 480
    COOKIE_SECURE: bool = False
    SESSION_COOKIE_NAME: str = "cicd_session"
    SECRET_ENCRYPTION_KEY: str = ""

    # Vault (optional)
    VAULT_ADDR: str = ""
    VAULT_TOKEN: str = ""
    VAULT_MOUNT_POINT: str = "secret"

    # Public & CORS URLs
    PUBLIC_BASE_URL: str = "http://localhost:3000"
    FRONTEND_URL: str = "http://localhost:3000"
    CORS_ORIGINS: str = "http://localhost:3000,http://127.0.0.1:3000"

    # Optional initial admin bootstrap
    PLATFORM_ADMIN_USERNAME: str = ""
    PLATFORM_ADMIN_EMAIL: str = ""
    PLATFORM_ADMIN_PASSWORD: str = ""

    # Provider Ansible Automation
    ANSIBLE_PROJECT_DIR: str = "../ansible-automation"
    ANSIBLE_INVENTORY_PATH: str = "../ansible-automation/inventory/hosts.ini"
    ANSIBLE_PLAYBOOK_PATH: str = "site.yml"
    ANSIBLE_PRIVATE_KEY_PATH: str = ""
    ANSIBLE_VAULT_PASSWORD_FILE: str = ""
    ANSIBLE_HOST_KEY_CHECKING: str = "False"
    PROVISIONING_TIMEOUT: int = 1800
    BOOTSTRAP_OUTPUT_DIR: str = "/tmp/devforge-bootstrap"

    # Provider Infra
    PROVIDER_INFRA_MODE: str = "kubernetes"
    PROVIDER_CLUSTER_ID: str = "provider-cluster-01"
    PROVIDER_TOOL_SERVICE_TYPE: str = "NodePort"
    PROVIDER_TOOL_HOST: str = ""
    PROVIDER_INTERNAL_ALLOWLIST: str = "jenkins,argocd,sonarqube,nexus,svc.cluster.local"
    ARGOCD_TLS_VERIFY: bool = True

    # Optional GitHub App
    GITHUB_APP_ID: str = ""
    GITHUB_APP_PRIVATE_KEY_PATH: str = ""

    # HTTP Client Timeouts
    EXTERNAL_API_TIMEOUT_SECONDS: float = 20.0

    # AI Copilot / vLLM Settings
    AI_ENABLED: bool = True
    AI_BASE_URL: str = ""
    AI_MODEL: str = "Qwen2.5-Coder-7B-Instruct"
    AI_API_KEY: str = ""
    AI_TEMPERATURE: float = 0.2
    AI_MAX_OUTPUT_TOKENS: int = 2048
    AI_CONTEXT_WINDOW: int = 16000
    AI_REQUEST_TIMEOUT: float = 180.0
    AI_MAX_CONCURRENT_REQUESTS: int = 1
    AI_PER_USER_CONCURRENT_REQUESTS: int = 1
    AI_RATE_LIMIT_PER_MINUTE: int = 20
    AI_HEALTH_CHECK_CACHE_SECONDS: int = 15
    AI_MAX_UPLOAD_FILE_BYTES: int = 262144

    _ephemeral_jwt_secret: str = ""

    @property
    def jwt_signing_key(self) -> str:
        if self.JWT_SECRET_KEY and not self.JWT_SECRET_KEY.startswith("CHANGE_ME"):
            return self.JWT_SECRET_KEY
        if not self._ephemeral_jwt_secret:
            object.__setattr__(self, "_ephemeral_jwt_secret", secrets.token_urlsafe(48))
        return self._ephemeral_jwt_secret

    @property
    def cors_origin_list(self) -> List[str]:
        origins = [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]
        if self.FRONTEND_URL and self.FRONTEND_URL not in origins:
            origins.append(self.FRONTEND_URL)
        return origins


@lru_cache
def get_settings() -> Settings:
    return Settings()
