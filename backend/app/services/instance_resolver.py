from dataclasses import dataclass
from typing import Optional
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models.subscription import Subscription, ToolInstance
from app.services.credential_service import retrieve_secret


@dataclass
class ResolvedJenkinsClientConfig:
    instance_id: str
    subscription_id: str
    service_url: str
    username: str
    api_token: str
    namespace: str


@dataclass
class ResolvedArgoCdClientConfig:
    instance_id: str
    subscription_id: str
    service_url: str
    api_token: str
    namespace: str


@dataclass
class ResolvedNexusClientConfig:
    instance_id: str
    subscription_id: str
    service_url: str
    username: str
    api_token: str
    namespace: str
    status: str = ""


@dataclass
class ResolvedSonarQubeClientConfig:
    instance_id: str
    subscription_id: str
    service_url: str
    username: str
    api_token: str
    namespace: str
    version: Optional[str] = None
    status: str = ""


def _assert_active_subscription(db: Session, subscription_id: str) -> Subscription:
    sub = db.query(Subscription).filter(Subscription.id == subscription_id).first()
    if not sub:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Subscription not found.")
    if sub.status != "ACTIVE":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Subscription is {sub.status}; active provisioning is required.",
        )
    return sub


def resolve_jenkins_instance(
    db: Session,
    subscription_id: str,
    expected_instance_id: Optional[str] = None,
    require_active: bool = True,
) -> ResolvedJenkinsClientConfig:
    if require_active:
        _assert_active_subscription(db, subscription_id)

    query = db.query(ToolInstance).filter(
        ToolInstance.subscription_id == subscription_id,
        ToolInstance.tool_type == "jenkins",
    )
    if expected_instance_id:
        query = query.filter(ToolInstance.id == expected_instance_id)

    instance = query.first()
    if not instance:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Dedicated Jenkins instance has not been provisioned for this subscription.",
        )

    secret_data = retrieve_secret(db, subscription_id, instance.credential_reference)
    username = secret_data.get("username") or "cicd-automation"
    api_token = secret_data.get("api_token") or secret_data.get("token") or ""
    if not api_token:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Provisioned Jenkins API token is missing from secret store.",
        )

    return ResolvedJenkinsClientConfig(
        instance_id=instance.id,
        subscription_id=subscription_id,
        service_url=instance.service_url.rstrip("/"),
        username=username,
        api_token=api_token,
        namespace=instance.namespace,
    )


def resolve_argocd_instance(
    db: Session,
    subscription_id: str,
    require_active: bool = True,
) -> ResolvedArgoCdClientConfig:
    if require_active:
        _assert_active_subscription(db, subscription_id)

    instance = (
        db.query(ToolInstance)
        .filter(
            ToolInstance.subscription_id == subscription_id,
            ToolInstance.tool_type == "argocd",
        )
        .first()
    )
    if not instance:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Dedicated Argo CD instance has not been provisioned for this subscription.",
        )

    secret_data = retrieve_secret(db, subscription_id, instance.credential_reference)
    api_token = secret_data.get("api_token") or secret_data.get("token") or ""
    if not api_token:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Provisioned Argo CD API token is missing from secret store.",
        )

    return ResolvedArgoCdClientConfig(
        instance_id=instance.id,
        subscription_id=subscription_id,
        service_url=instance.service_url.rstrip("/"),
        api_token=api_token,
        namespace=instance.namespace,
    )


def resolve_nexus_instance_optional(
    db: Session,
    subscription_id: str,
    require_active: bool = True,
) -> Optional[ResolvedNexusClientConfig]:
    if require_active:
        _assert_active_subscription(db, subscription_id)
    instance = (
        db.query(ToolInstance)
        .filter(
            ToolInstance.subscription_id == subscription_id,
            ToolInstance.tool_type == "nexus",
        )
        .first()
    )
    if not instance:
        return None
    secret_data = retrieve_secret(db, subscription_id, instance.credential_reference)
    username = secret_data.get("username") or "jenkins-publisher"
    api_token = (
        secret_data.get("api_token")
        or secret_data.get("password")
        or secret_data.get("token")
        or ""
    )
    return ResolvedNexusClientConfig(
        instance_id=instance.id,
        subscription_id=subscription_id,
        service_url=instance.service_url.rstrip("/"),
        username=username,
        api_token=api_token,
        namespace=instance.namespace,
        status=instance.status,
    )


def resolve_nexus_instance(
    db: Session,
    subscription_id: str,
    require_active: bool = True,
) -> ResolvedNexusClientConfig:
    cfg = resolve_nexus_instance_optional(
        db,
        subscription_id=subscription_id,
        require_active=require_active,
    )
    if not cfg:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Dedicated Nexus instance has not been provisioned for this subscription.",
        )
    return cfg


def resolve_sonarqube_instance_optional(
    db: Session,
    subscription_id: str,
    require_active: bool = False,
) -> Optional[ResolvedSonarQubeClientConfig]:
    if require_active:
        _assert_active_subscription(db, subscription_id)
    instance = (
        db.query(ToolInstance)
        .filter(
            ToolInstance.subscription_id == subscription_id,
            ToolInstance.tool_type == "sonarqube",
        )
        .first()
    )
    if not instance or not instance.service_url:
        return None
    try:
        secret_data = retrieve_secret(db, subscription_id, instance.credential_reference)
    except HTTPException:
        return None
    username = str(secret_data.get("username") or "").strip()
    api_token = str(
        secret_data.get("api_token")
        or secret_data.get("token")
        or secret_data.get("password")
        or ""
    ).strip()
    if not api_token:
        return None
    return ResolvedSonarQubeClientConfig(
        instance_id=instance.id,
        subscription_id=subscription_id,
        service_url=instance.service_url.rstrip("/"),
        username=username,
        api_token=api_token,
        namespace=instance.namespace,
        version=instance.version,
        status=instance.status,
    )


def resolve_sonarqube_instance(
    db: Session,
    subscription_id: str,
    require_active: bool = True,
) -> ResolvedSonarQubeClientConfig:
    cfg = resolve_sonarqube_instance_optional(
        db,
        subscription_id=subscription_id,
        require_active=require_active,
    )
    if not cfg:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Dedicated SonarQube instance has not been provisioned for this subscription.",
        )
    return cfg
