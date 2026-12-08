from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class GitOpsRepositoryCreate(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=150)
    type: str = Field(pattern=r"^(Git|Helm|OCI)$")
    url: str = Field(min_length=4, max_length=512)
    authMethod: str = "Public"
    associatedProjectId: str = "default"
    username: Optional[str] = None
    rawSecretInput: Optional[str] = None
    githubAppMeta: Optional[Dict[str, Any]] = None
    credentialRefId: Optional[str] = None
    tlsSkipVerify: bool = False


class GitOpsRepositoryTest(BaseModel):
    url: str
    type: str = "Git"
    authMethod: str = "Public"
    credentialInput: Optional[str] = None
    username: Optional[str] = None
    tlsSkipVerify: bool = False


class GitOpsClusterCreate(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=150)
    distribution: str = "EKS"
    description: Optional[str] = None
    apiEndpoint: str = Field(min_length=8, max_length=512)
    connectionMethod: str = "ApiCredentials"
    selectedContext: Optional[str] = None
    allowedNamespaces: List[str] = Field(default_factory=list)
    tlsVerify: bool = True
    caCertificate: Optional[str] = None
    bearerToken: Optional[str] = None
    kubeconfigYaml: Optional[str] = None
    leastPrivilegeServiceAccount: str = "argocd-central-deployer"
    config: Dict[str, Any] = Field(default_factory=dict)


class GitOpsEnvironmentUpsert(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=150)
    type: str = "Development"
    customTypeName: Optional[str] = None
    description: str = ""
    projectId: str = "default"
    clusterBindings: List[Dict[str, str]] = Field(default_factory=list)
    defaultNamespace: Optional[str] = None
    defaultSyncPolicy: Optional[Dict[str, Any]] = None


class GitOpsApplicationCreate(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=150)
    microserviceGroup: str = ""
    description: str = ""
    projectId: str = "default"
    environmentId: str
    clusterId: str
    namespace: str = "default"
    labels: List[Dict[str, str]] = Field(default_factory=list)
    annotations: List[Dict[str, str]] = Field(default_factory=list)
    sourceType: str = "KubernetesYAML"
    sources: List[Dict[str, Any]] = Field(default_factory=list)
    generatedSpec: Optional[Dict[str, Any]] = None
    syncPolicy: Dict[str, Any] = Field(default_factory=dict)
    targetRevision: str = "HEAD"


class GitOpsSyncRequest(BaseModel):
    prune: bool = False
    dryRun: bool = False
    revision: Optional[str] = None


class GitOpsRollbackRequest(BaseModel):
    revision_id: str


class GitOpsApplicationSetCreate(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=150)
    description: str = ""
    projectId: str = "default"
    generatorType: str = "List"
    listElements: List[Dict[str, Any]] = Field(default_factory=list)
    clusterSelectorLabels: Optional[List[Dict[str, str]]] = None
    gitGeneratorConfig: Optional[Dict[str, Any]] = None
    matrixConfig: Optional[Dict[str, Any]] = None
    templateSourceType: str = "KubernetesYAML"
    templateRepoId: str
    templateRevision: str = "main"
    templatePathOrChart: str = ""
    syncPolicy: Dict[str, Any] = Field(default_factory=dict)
    generateChildApps: bool = True


class GitOpsProjectUpsert(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=128)
    tenantOrg: str = ""
    description: str = ""
    allowedRepoIds: List[str] = Field(default_factory=list)
    allowAllProjectRepos: bool = True
    allowedDestinations: List[Dict[str, str]] = Field(default_factory=list)
    clusterResourceWhitelist: List[Dict[str, str]] = Field(default_factory=list)
    clusterResourceBlacklist: List[Dict[str, str]] = Field(default_factory=list)
    namespaceResourceBlacklist: List[Dict[str, str]] = Field(default_factory=list)
    roles: List[Dict[str, Any]] = Field(default_factory=list)
    enforceTenantIsolation: bool = True


class CiToCdLinkUpsert(BaseModel):
    id: Optional[str] = None
    name: str
    ciPipelineId: str
    ciPipelineName: str
    gitopsApplicationId: str
    gitopsApplicationName: str
    environmentId: str
    imageRepository: str
    tagStrategy: str = "CommitShortSha"
    gitopsRepoId: str
    gitopsBranch: str = "main"
    targetFilePath: str = "values.yaml"
    manifestOrValuesKey: str = "image.tag"
    updateMethod: str = "DirectCommit"
    requireApproval: bool = False
    enabled: bool = True
