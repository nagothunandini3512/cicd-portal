from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class CDRepositoryUpsert(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=150)
    type: str = Field(pattern=r"^(Git|Helm|OCI)$")
    provider: Optional[str] = None
    url: str = Field(min_length=4, max_length=512)
    authMethod: str = "Public"
    associatedProjectId: str = "default"
    description: str = ""
    username: Optional[str] = None
    rawSecretInput: Optional[str] = None
    customCaPem: Optional[str] = None
    sshKnownHosts: Optional[str] = None
    proxyUrl: Optional[str] = None
    tlsSkipVerify: bool = False


class CDRepositoryRotateSecret(BaseModel):
    authMethod: Optional[str] = None
    username: Optional[str] = None
    rawSecretInput: str = Field(min_length=1)


class CDRepositoryDiscoverRequest(BaseModel):
    ref: Optional[str] = None
    pathPrefix: str = ""


class CDClusterKubeconfigParseRequest(BaseModel):
    kubeconfigYaml: str = Field(min_length=10)
    selectedContext: Optional[str] = None


class CDClusterUpsert(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=150)
    distribution: str = "EKS"
    description: str = ""
    apiEndpoint: str = Field(min_length=8, max_length=512)
    connectionMethod: str = "ApiCredentials"
    selectedContext: Optional[str] = None
    allowedNamespaces: List[str] = Field(default_factory=list)
    tlsVerify: bool = True
    caCertificate: Optional[str] = None
    bearerToken: Optional[str] = None
    kubeconfigYaml: Optional[str] = None
    prometheusUrl: Optional[str] = None
    labels: Dict[str, str] = Field(default_factory=dict)
    leastPrivilegeServiceAccount: str = "argocd-central-deployer"
    config: Dict[str, Any] = Field(default_factory=dict)


class CDClusterRotateCredentials(BaseModel):
    bearerToken: Optional[str] = None
    caCertificate: Optional[str] = None
    kubeconfigYaml: Optional[str] = None


class CDEnvironmentPolicyUpsert(BaseModel):
    syncMode: str = "Manual"
    requireManualApproval: bool = False
    minApprovals: int = Field(default=1, ge=1, le=10)
    authorizedApproverRoles: List[str] = Field(default_factory=list)
    authorizedApproverUserIds: List[str] = Field(default_factory=list)
    preventSelfApproval: bool = True
    allowedCiBranches: List[str] = Field(default_factory=list)
    allowedVersionPatterns: List[str] = Field(default_factory=list)
    requireSonarQubeQG: bool = False
    trivyMaxCritical: Optional[int] = None
    trivyMaxHigh: Optional[int] = None
    blockOnTrivySecrets: bool = True
    allowedRegistries: List[str] = Field(default_factory=list)
    requireImmutableDigests: bool = False
    autoPrune: bool = False
    selfHeal: bool = False
    enforceDeploymentWindows: bool = False
    rollbackPolicy: Dict[str, Any] = Field(default_factory=dict)


class CDApplicationUpdate(BaseModel):
    name: Optional[str] = None
    projectId: Optional[str] = None
    environmentId: Optional[str] = None
    clusterId: Optional[str] = None
    namespace: Optional[str] = None
    sourceType: Optional[str] = None
    sources: Optional[List[Dict[str, Any]]] = None
    syncPolicy: Optional[Dict[str, Any]] = None
    ignoreDifferences: Optional[List[Dict[str, Any]]] = None
    managedNamespaces: Optional[List[str]] = None
    targetRevision: Optional[str] = None
    labels: Optional[List[Dict[str, str]]] = None
    annotations: Optional[List[Dict[str, str]]] = None
    description: Optional[str] = None


class CDSyncRequest(BaseModel):
    prune: bool = False
    dryRun: bool = False
    revision: Optional[str] = None
    resources: Optional[List[Dict[str, Any]]] = None
    syncOptions: List[str] = Field(default_factory=list)
    approvalRequestId: Optional[str] = None
    asyncMode: bool = False
    idempotencyKey: Optional[str] = None


class CDBulkAppActionRequest(BaseModel):
    applicationIds: List[str] = Field(min_length=1)
    action: str = Field(pattern=r"^(sync|refresh|delete)$")
    prune: bool = False
    cascade: bool = True


class CDRollbackRequest(BaseModel):
    revisionId: Optional[str] = None
    gitRepoId: Optional[str] = None
    targetBranch: str = "main"
    targetRevision: Optional[str] = None
    pauseAutoSync: bool = True
    mode: str = "Auto"  # Auto | ArgoHistory | GitRevert


class CDRolloutActionRequest(BaseModel):
    resourceName: str
    namespace: Optional[str] = None
    group: str = "argoproj.io"
    kind: str = "Rollout"
    version: str = "v1alpha1"
    actionName: str = Field(pattern=r"^(promote|promote-full|pause|resume|abort|retry)$")


class CDManifestGenerateRequest(BaseModel):
    spec: Dict[str, Any]
    outputFormat: str = Field(default="k8s", pattern=r"^(k8s|helm|kustomize)$")
    basePath: str = ""


class CDManifestCommitRequest(BaseModel):
    repositoryId: str
    branch: str = "main"
    spec: Dict[str, Any]
    outputFormat: str = Field(default="k8s", pattern=r"^(k8s|helm|kustomize)$")
    basePath: str = ""
    commitMode: str = Field(default="DirectCommit", pattern=r"^(DirectCommit|PullRequest)$")
    commitMessage: Optional[str] = None
    prTitle: Optional[str] = None


class CDTemplateUpsert(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=150)
    slug: Optional[str] = None
    category: str = "Application"
    workloadType: str = "Deployment"
    description: str = ""
    version: str = "1.0.0"
    isShared: bool = True
    allowedProjectIds: List[str] = Field(default_factory=list)
    spec: Dict[str, Any]
    variables: List[str] = Field(default_factory=list)


class CDTemplateRenderRequest(BaseModel):
    appName: str = Field(min_length=1, max_length=63)
    namespace: str = "default"
    outputFormat: str = Field(default="k8s", pattern=r"^(k8s|helm|kustomize)$")
    overrides: Dict[str, Any] = Field(default_factory=dict)


class CDContainerRegistryUpsert(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=150)
    registryType: str = "harbor"
    registryUrl: str = Field(min_length=4, max_length=512)
    projectId: str = "default"
    imagePullSecretName: str = "registry-pull-secret"
    authType: str = "UsernamePassword"
    username: Optional[str] = None
    passwordOrToken: Optional[str] = None
    reusedConnectorId: Optional[str] = None
    tlsVerify: bool = True


class CDReleaseCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=150)
    versionTag: str = Field(min_length=1, max_length=128)
    projectId: str = "default"
    applicationId: Optional[str] = None
    pipelineId: Optional[str] = None
    buildNumber: Optional[int] = None
    branch: str = "main"
    imageRepository: str = ""
    imageTag: str = ""
    imageDigest: Optional[str] = None
    gitRepoUrl: str = ""
    gitCommitSha: Optional[str] = None
    configSnapshot: Dict[str, Any] = Field(default_factory=dict)


class CDReleasePromoteRequest(BaseModel):
    sourceEnvironmentId: Optional[str] = None
    targetEnvironmentId: str
    targetApplicationId: Optional[str] = None
    updateGit: bool = False
    repositoryId: Optional[str] = None
    targetBranch: str = "main"
    targetFilePath: str = "values.yaml"
    manifestOrValuesKey: str = "image.tag"
    commitMode: str = "DirectCommit"
    approvalRequestId: Optional[str] = None


class CDApprovalCreateRequest(BaseModel):
    projectId: str = "default"
    environmentId: str
    applicationId: Optional[str] = None
    releaseId: Optional[str] = None
    promotionId: Optional[str] = None
    actionType: str = "Promote"
    targetDigest: Optional[str] = None
    manifestHash: str = ""
    reason: str = ""


class CDApprovalDecisionRequest(BaseModel):
    decision: str = Field(pattern=r"^(Approved|Rejected|approved|rejected)$")
    comment: str = ""


class CDDeploymentWindowUpsert(BaseModel):
    id: Optional[str] = None
    projectId: str = "default"
    environmentId: Optional[str] = None
    name: str = Field(min_length=1, max_length=150)
    windowType: str = Field(default="freeze", pattern=r"^(allow|freeze)$")
    cronSchedule: str = "* * * * *"
    duration: str = "1h"
    timezoneName: str = "UTC"
    applicationsPattern: str = "*"
    namespaces: List[str] = Field(default_factory=list)
    manualSyncOverride: bool = False
    isActive: bool = True
    reason: str = ""


class CDProjectRBACBindingUpsert(BaseModel):
    id: Optional[str] = None
    projectId: str = "default"
    userId: Optional[str] = None
    username: Optional[str] = None
    groupName: Optional[str] = None
    role: str = Field(
        default="CDDeveloper",
        pattern=r"^(PlatformAdmin|CDProjectAdmin|CDReleaseManager|CDOperator|CDDeveloper|CDViewer)$",
    )


class CDNotificationConfigUpsert(BaseModel):
    id: Optional[str] = None
    projectId: str = "default"
    name: str = Field(min_length=1, max_length=150)
    channelType: str = Field(pattern=r"^(Email|Slack|Teams|Webhook)$")
    endpointOrRecipients: str = Field(min_length=3, max_length=512)
    signingSecretOrToken: Optional[str] = None
    events: List[str] = Field(default_factory=list)
    enabled: bool = True


class CDCopilotAnalyzeRequest(BaseModel):
    applicationId: str
    question: Optional[str] = None
    action: str = "diagnose"  # diagnose | explain_diff | propose_fix | summarize_promotion | generate_manifests
    targetEnvironmentId: Optional[str] = None


class CDApplicationSetPreviewRequest(BaseModel):
    name: str = "preview-set"
    projectId: str = "default"
    generatorType: str = "List"
    listElements: List[Dict[str, Any]] = Field(default_factory=list)
    clusterSelectorLabels: List[Dict[str, str]] = Field(default_factory=list)
    gitGeneratorConfig: Optional[Dict[str, Any]] = None
    matrixConfig: Optional[Dict[str, Any]] = None
    templateRepoId: str = ""
    templateRevision: str = "main"
    templatePathOrChart: str = ""
