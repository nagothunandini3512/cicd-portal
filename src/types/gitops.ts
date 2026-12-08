export type ArgoHealthStatus =
  | 'Healthy'
  | 'Progressing'
  | 'Degraded'
  | 'Suspended'
  | 'Missing'
  | 'Unknown';

export type ArgoSyncStatus = 'Synced' | 'OutOfSync' | 'Unknown';

export type GitOpsRepoType = 'Git' | 'Helm' | 'OCI';

export type GitOpsRepoAuthMethod =
  | 'Public'
  | 'UsernamePassword'
  | 'PersonalAccessToken'
  | 'SSHKey'
  | 'GitHubApp'
  | 'ExistingCredential';

export type GitOpsConnectionStatus = 'Connected' | 'Failed' | 'Unverified' | 'Pending';

export interface GitOpsRepository {
  id: string;
  name: string;
  type: GitOpsRepoType;
  url: string;
  authMethod: GitOpsRepoAuthMethod;
  associatedProjectId: string;
  connectionStatus: GitOpsConnectionStatus;
  lastCheckedAt: string;
  lastCheckMessage?: string;
  credentialRefId?: string;
  credentialLabel?: string;
  maskedSecretPreview?: string;
  githubAppMeta?: {
    appId: string;
    installationId: string;
    hasPrivateKey: boolean;
  };
  tlsSkipVerify?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type KubernetesDistribution =
  | 'RKE2'
  | 'Kubeadm'
  | 'EKS'
  | 'AKS'
  | 'GKE'
  | 'OpenShift'
  | 'Other';

export type ClusterConnectionMethod = 'Kubeconfig' | 'ApiCredentials';

export interface ClusterValidationChecks {
  connectivity: 'Passed' | 'Failed' | 'Pending';
  authentication: 'Passed' | 'Failed' | 'Pending';
  permissions: 'Passed' | 'Failed' | 'Pending';
  checkedAt?: string;
  message?: string;
}

export interface GitOpsCluster {
  id: string;
  name: string;
  distribution: KubernetesDistribution;
  description?: string;
  apiEndpoint: string;
  kubernetesVersion: string;
  connectionMethod: ClusterConnectionMethod;
  selectedContext?: string;
  allowedNamespaces: string[];
  tlsVerify: boolean;
  hasCaCertificate: boolean;
  caFingerprint?: string;
  authModeLabel: string;
  leastPrivilegeServiceAccount: string;
  connectionStatus: 'Connected' | 'Unreachable' | 'AuthFailed' | 'PermissionDenied' | 'Pending';
  lastCheckedAt: string;
  lastError?: string;
  validationChecks: ClusterValidationChecks;
  isProviderControlPlane?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type LogicalEnvironmentType =
  | 'Development'
  | 'QA'
  | 'Testing'
  | 'Staging'
  | 'Pre-Production'
  | 'Production'
  | 'Custom';

export interface EnvironmentClusterBinding {
  clusterId: string;
  namespace: string;
}

export interface GitOpsSyncPolicyConfig {
  mode: 'Manual' | 'Automatic';
  autoPrune: boolean;
  selfHeal: boolean;
  allowEmpty: boolean;
  syncOptions: {
    createNamespace: boolean;
    serverSideApply: boolean;
    applyOutOfSyncOnly: boolean;
    pruneLast: boolean;
    respectIgnoreDifferences: boolean;
    skipDryRunOnMissingResource: boolean;
    force: boolean;
    replace: boolean;
    prunePropagationPolicy: 'foreground' | 'background' | 'orphan';
  };
  retry?: {
    enabled: boolean;
    limit: number;
    backoffDuration: string;
    backoffFactor: number;
    maxDuration: string;
  };
}

export interface GitOpsEnvironment {
  id: string;
  name: string;
  type: LogicalEnvironmentType;
  customTypeName?: string;
  description: string;
  projectId: string;
  clusterBindings: EnvironmentClusterBinding[];
  defaultNamespace?: string;
  defaultSyncPolicy?: GitOpsSyncPolicyConfig;
  createdAt: string;
  updatedAt: string;
}

export type DeploymentSourceType =
  | 'KubernetesYAML'
  | 'HelmGit'
  | 'HelmRepo'
  | 'OciHelm'
  | 'Kustomize'
  | 'MultiSource'
  | 'GeneratedConfig';

export interface GeneratedDeploymentSpec {
  outputFormat: 'KubernetesYAML' | 'HelmChart';
  targetRepoId: string;
  targetBranch: string;
  targetPath: string;
  commitMode: 'DirectCommit' | 'PullRequest';
  appName: string;
  imageRepository: string;
  imageTag: string;
  containerPort: number;
  replicas: number;
  cpuRequest: string;
  cpuLimit: string;
  memoryRequest: string;
  memoryLimit: string;
  serviceType: 'ClusterIP' | 'NodePort' | 'LoadBalancer';
  servicePort: number;
  configMapVars: { key: string; value: string }[];
  secretRefs: { secretName: string; envKey: string; secretKey: string }[];
  imagePullSecretName?: string;
  enableIngress: boolean;
  ingressHost?: string;
  ingressTlsSecret?: string;
  enableProbes: boolean;
  livenessPath: string;
  readinessPath: string;
  enablePvc: boolean;
  pvcSize?: string;
  pvcMountPath?: string;
  enableHpa: boolean;
  hpaMinReplicas?: number;
  hpaMaxReplicas?: number;
  hpaTargetCpu?: number;
  lastGeneratedCommitSha?: string;
  lastPrUrl?: string;
}

export interface GitOpsApplicationSourceItem {
  id: string;
  sourceKind: 'KubernetesYAML' | 'HelmGit' | 'HelmRepo' | 'OciHelm' | 'Kustomize';
  repoId: string;
  repoUrl: string;
  targetRevision: string;
  path?: string;
  directoryRecurse?: boolean;
  chart?: string;
  releaseName?: string;
  valueFiles?: string[];
  helmValuesYaml?: string;
  helmParameters?: { name: string; value: string }[];
  ignoreMissingValueFiles?: boolean;
  kustomizeNamePrefix?: string;
  kustomizeNameSuffix?: string;
  kustomizeImages?: string[];
  kustomizeCommonLabels?: { key: string; value: string }[];
  kustomizeCommonAnnotations?: { key: string; value: string }[];
  ref?: string;
}

export interface GitOpsResourceNode {
  id: string;
  uid: string;
  group: string;
  version: string;
  kind:
    | 'Application'
    | 'Deployment'
    | 'StatefulSet'
    | 'DaemonSet'
    | 'Job'
    | 'CronJob'
    | 'ReplicaSet'
    | 'Pod'
    | 'Service'
    | 'Ingress'
    | 'ConfigMap'
    | 'Secret'
    | 'PersistentVolumeClaim'
    | 'HorizontalPodAutoscaler'
    | 'ServiceAccount';
  name: string;
  namespace: string;
  healthStatus: ArgoHealthStatus;
  syncStatus: ArgoSyncStatus;
  parentIds: string[];
  createdAt: string;
  summary: string;
  images?: string[];
  readyReplicas?: string;
  nodeName?: string;
  podPhase?: string;
  desiredManifest: string;
  liveManifest: string;
  events: GitOpsEventRecord[];
  redactedSecretKeys?: string[];
}

export interface GitOpsEventRecord {
  id: string;
  type: 'Normal' | 'Warning';
  reason: string;
  objectKind: string;
  objectName: string;
  message: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
}

export interface GitOpsRevisionHistoryItem {
  id: string;
  revision: string;
  shortRevision: string;
  author: string;
  message: string;
  deployedAt: string;
  status: 'Succeeded' | 'Failed' | 'Running';
  triggeredBy: 'Manual Sync' | 'Auto Sync' | 'CI-to-CD Trigger' | 'Rollback' | 'ApplicationSet';
  imageTag?: string;
}

export interface GitOpsApplication {
  id: string;
  name: string;
  microserviceGroup: string;
  description: string;
  projectId: string;
  environmentId: string;
  clusterId: string;
  namespace: string;
  labels: { key: string; value: string }[];
  annotations: { key: string; value: string }[];
  sourceType: DeploymentSourceType;
  sources: GitOpsApplicationSourceItem[];
  generatedSpec?: GeneratedDeploymentSpec;
  syncPolicy: GitOpsSyncPolicyConfig;
  healthStatus: ArgoHealthStatus;
  syncStatus: ArgoSyncStatus;
  currentRevision: string;
  targetRevision: string;
  lastSyncedAt: string;
  lastRefreshedAt: string;
  managedByApplicationSetId?: string;
  managedByApplicationSetName?: string;
  containerRegistryId?: string;
  imagePullSecretName?: string;
  ciToCdLinkId?: string;
  resources: GitOpsResourceNode[];
  events: GitOpsEventRecord[];
  history: GitOpsRevisionHistoryItem[];
  podLogs: Record<string, string[]>;
  createdAt: string;
  updatedAt: string;
}

export type ApplicationSetGeneratorType = 'List' | 'Cluster' | 'Git' | 'Matrix';

export interface GitOpsApplicationSet {
  id: string;
  name: string;
  description: string;
  projectId: string;
  generatorType: ApplicationSetGeneratorType;
  listElements: {
    envName: string;
    environmentId: string;
    clusterId: string;
    namespace: string;
    valuesFile?: string;
  }[];
  clusterSelectorLabels?: { key: string; value: string }[];
  gitGeneratorConfig?: {
    repoId: string;
    revision: string;
    directoryPaths: string[];
  };
  matrixConfig?: {
    gitRepoId: string;
    gitRevision: string;
    directoryPaths: string[];
    clusterLabelKey: string;
    clusterLabelValue: string;
  };
  templateSourceType: 'KubernetesYAML' | 'HelmGit' | 'HelmRepo' | 'Kustomize';
  templateRepoId: string;
  templateRevision: string;
  templatePathOrChart: string;
  syncPolicy: GitOpsSyncPolicyConfig;
  generatedApplicationIds: string[];
  status: 'Active' | 'Progressing' | 'Degraded';
  createdAt: string;
  updatedAt: string;
}

export interface GitOpsResourceRule {
  group: string;
  kind: string;
}

export interface GitOpsProjectRole {
  id: string;
  name: string;
  description: string;
  groups: string[];
  canCreateApps: boolean;
  canUpdateApps: boolean;
  canDeleteApps: boolean;
  canSyncApps: boolean;
}

export interface GitOpsAppProject {
  id: string;
  name: string;
  tenantOrg: string;
  description: string;
  allowedRepoIds: string[];
  allowAllProjectRepos: boolean;
  allowedDestinations: {
    clusterId: string;
    namespacePattern: string;
  }[];
  clusterResourceWhitelist: GitOpsResourceRule[];
  clusterResourceBlacklist: GitOpsResourceRule[];
  namespaceResourceBlacklist: GitOpsResourceRule[];
  roles: GitOpsProjectRole[];
  enforceTenantIsolation: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GitOpsContainerRegistry {
  id: string;
  name: string;
  registryUrl: string;
  projectId: string;
  imagePullSecretName: string;
  authType: 'UsernamePassword' | 'Token' | 'ReusedCIConnector';
  reusedConnectorId?: string;
  usernamePreview?: string;
  maskedSecretPreview: string;
  status: 'Connected' | 'Unverified';
  lastVerifiedAt: string;
}

export interface CiToCdLink {
  id: string;
  name: string;
  ciPipelineId: string;
  ciPipelineName: string;
  gitopsApplicationId: string;
  gitopsApplicationName: string;
  environmentId: string;
  imageRepository: string;
  tagStrategy: 'CommitShortSha' | 'BranchAndBuild' | 'SemVer';
  gitopsRepoId: string;
  gitopsBranch: string;
  targetFilePath: string;
  manifestOrValuesKey: string;
  updateMethod: 'DirectCommit' | 'PullRequest';
  requireApproval: boolean;
  enabled: boolean;
  lastTriggeredAt?: string;
  lastImageTag?: string;
  lastCommitOrPr?: string;
}

export interface GitOpsDeploymentRecord {
  id: string;
  applicationId: string;
  applicationName: string;
  projectId: string;
  environmentId: string;
  environmentName: string;
  clusterId: string;
  clusterName: string;
  namespace: string;
  revision: string;
  imageTag?: string;
  triggerSource: 'Manual Sync' | 'Auto Sync' | 'CI-to-CD Trigger' | 'Rollback' | 'ApplicationSet';
  actor: string;
  status: 'Succeeded' | 'Failed' | 'InProgress';
  message: string;
  startedAt: string;
  finishedAt?: string;
  durationMs: number;
}

export type GitOpsAuditCategory =
  | 'Application'
  | 'ApplicationSet'
  | 'Environment'
  | 'Cluster'
  | 'Repository'
  | 'Project'
  | 'Registry'
  | 'CI-to-CD'
  | 'Security';

export interface GitOpsAuditLog {
  id: string;
  timestamp: string;
  actor: string;
  category: GitOpsAuditCategory;
  action: string;
  target: string;
  projectId?: string;
  outcome: 'Allowed' | 'Blocked' | 'Failed';
  details: string;
}

export interface GitOpsState {
  mode: 'argo-cd-control-plane' | 'simulated-control-plane';
  controlPlaneClusterName: string;
  argoCdControlPlaneVersion: string;
  projects: GitOpsAppProject[];
  repositories: GitOpsRepository[];
  clusters: GitOpsCluster[];
  environments: GitOpsEnvironment[];
  applications: GitOpsApplication[];
  applicationSets: GitOpsApplicationSet[];
  containerRegistries: GitOpsContainerRegistry[];
  ciToCdLinks: CiToCdLink[];
  deployments: GitOpsDeploymentRecord[];
  auditLogs: GitOpsAuditLog[];
}

// ---------------------------------------------------------------------------
// Enterprise CD Platform Types (/api/cd/*)
// ---------------------------------------------------------------------------

export type CDRBACRole =
  | 'PlatformAdmin'
  | 'CDProjectAdmin'
  | 'CDReleaseManager'
  | 'CDOperator'
  | 'CDDeveloper'
  | 'CDViewer';

export interface CDEnvironmentPolicy {
  environmentId?: string;
  syncMode: 'Manual' | 'Automatic';
  requireManualApproval: boolean;
  minApprovals: number;
  authorizedApproverRoles: string[];
  authorizedApproverUserIds: string[];
  preventSelfApproval: boolean;
  allowedCiBranches: string[];
  allowedVersionPatterns: string[];
  requireSonarQubeQG: boolean;
  trivyMaxCritical: number | null;
  trivyMaxHigh: number | null;
  blockOnTrivySecrets: boolean;
  allowedRegistries: string[];
  requireImmutableDigests: boolean;
  autoPrune: boolean;
  selfHeal: boolean;
  enforceDeploymentWindows: boolean;
  rollbackPolicy: Record<string, unknown>;
}

export interface CDOverviewSummary {
  role: CDRBACRole | string;
  argoInstance: {
    provisioned: boolean;
    instanceId?: string;
    namespace?: string;
    serviceUrl?: string;
    status?: string;
    version?: string;
    liveReachable?: boolean;
    liveError?: string;
  };
  onboarding: {
    instanceProvisioned: boolean;
    repositoryConnected: boolean;
    clusterRegistered: boolean;
    environmentConfigured: boolean;
    applicationDeployed: boolean;
    completedSteps: number;
    totalSteps: number;
    isOperational: boolean;
  };
  metrics: {
    totalRepositories: number;
    totalClusters: number;
    totalEnvironments: number;
    totalApplications: number;
    healthyApps: number;
    degradedApps: number;
    progressingApps: number;
    syncedApps: number;
    outOfSyncApps: number;
    pendingApprovals: number;
    activeFreezeWindows: number;
    failedDeployments: number;
  };
  applications: GitOpsApplication[];
  recentDeployments: {
    id: string;
    applicationId: string;
    applicationName: string;
    environmentId?: string;
    environmentName?: string;
    clusterName?: string;
    namespace?: string;
    revision?: string;
    status: string;
    triggerSource: string;
    actor: string;
    isExternalDrift?: boolean;
    failureSummary?: string;
    startedAt: string;
  }[];
}

export interface CDRepoDiscoveryResult {
  provider: string;
  default_branch?: string;
  branches: string[];
  tags: string[];
  recent_commits?: { sha: string; message: string; author?: string; date?: string }[];
  files?: string[];
  detected?: {
    helm_charts?: string[];
    values_files?: string[];
    kustomize_dirs?: string[];
    yaml_dirs?: string[];
  };
  charts?: { name: string; version: string; description?: string }[];
  warning?: string;
}

export interface CDClusterLiveDetails {
  cluster: GitOpsCluster & {
    k8sVersion?: string;
    capabilities?: Record<string, unknown>;
    labels?: Record<string, string>;
    prometheusUrl?: string;
  };
  live: {
    namespaces: { name: string; status: string; createdAt?: string }[];
    nodes: { name: string; status: string; kubeletVersion?: string; cpu?: string; memory?: string; roles?: string[] }[];
    storage_classes: { name: string; provisioner?: string; isDefault?: boolean }[];
    events: { type: string; reason: string; message: string; namespace?: string; object?: string; lastSeen?: string }[];
    errors?: string[];
  };
  applications: GitOpsApplication[];
}

export interface CDDeploymentTemplate {
  id: string;
  slug: string;
  name: string;
  category: string;
  workloadType: string;
  description: string;
  version: string;
  isBuiltin: boolean;
  isShared: boolean;
  allowedProjectIds: string[];
  spec: Record<string, unknown>;
  variables: string[];
  createdBy: string;
  updatedAt: string;
}

export interface CDContainerRegistry {
  id: string;
  name: string;
  registryType: string;
  registryUrl: string;
  projectId: string;
  imagePullSecretName: string;
  authType: string;
  status: string;
  reusedFromPlatform?: boolean;
  toolInstanceId?: string;
  lastVerifiedAt?: string;
  createdAt?: string;
}

export interface CDRelease {
  id: string;
  name: string;
  versionTag: string;
  projectId: string;
  applicationId?: string;
  pipelineId?: string;
  pipelineName?: string;
  buildNumber?: number;
  imageRepository: string;
  imageTag: string;
  imageDigest?: string;
  gitRepoUrl: string;
  gitBranch: string;
  gitCommitSha?: string;
  sonarqubeStatus?: string;
  sonarqubeSummary?: Record<string, unknown>;
  trivySummary?: Record<string, unknown>;
  manifestHash: string;
  createdBy: string;
  createdAt: string;
}

export interface CDReleasePromotion {
  id: string;
  releaseId: string;
  sourceEnvironmentId?: string;
  targetEnvironmentId: string;
  targetApplicationId?: string;
  status: string;
  approvalRequestId?: string;
  policyEvaluation: Record<string, unknown>;
  prUrl?: string;
  commitSha?: string;
  triggeredBy: string;
  createdAt: string;
  completedAt?: string;
}

export interface CDApprovalDecisionItem {
  id: string;
  reviewerUserId?: string;
  reviewerUsername: string;
  reviewerRole?: string;
  decision: string;
  comment: string;
  createdAt?: string;
  decidedAt?: string;
}

export interface CDApprovalRequest {
  id: string;
  projectId: string;
  environmentId: string;
  applicationId?: string;
  releaseId?: string;
  promotionId?: string;
  actionType: string;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Cancelled' | 'Invalidated';
  requestedBy?: string;
  requestedByUsername?: string;
  requestedByUserId: string;
  requiredApprovals?: number;
  minApprovals?: number;
  currentApprovals?: number;
  approvedCount?: number;
  targetDigest?: string;
  manifestHash?: string;
  reason: string;
  policySnapshot: Record<string, unknown>;
  decisions: CDApprovalDecisionItem[];
  createdAt: string;
  decidedAt?: string;
}

export interface CDOperation {
  id: string;
  operationType: string;
  status: string;
  requestedBy: string;
  errorMessage?: string;
  result: Record<string, unknown>;
  createdAt: string;
  finishedAt?: string;
}

export interface CDDeploymentWindow {
  id: string;
  projectId: string;
  environmentId?: string;
  name: string;
  windowType: 'allow' | 'freeze';
  cronSchedule: string;
  duration: string;
  timezoneName: string;
  applicationsPattern: string;
  namespaces: string[];
  manualSyncOverride: boolean;
  isActive: boolean;
  reason: string;
  createdBy: string;
}

export interface CDProjectRBACBinding {
  id: string;
  projectId: string;
  userId?: string;
  username?: string;
  groupName?: string;
  role: CDRBACRole;
  createdBy: string;
  createdAt: string;
}

export interface CDNotificationConfig {
  id: string;
  projectId: string;
  name: string;
  channelType: 'Email' | 'Slack' | 'Teams' | 'Webhook';
  endpointOrRecipients: string;
  events: string[];
  enabled: boolean;
  hasSecret: boolean;
  createdAt: string;
}

export interface CDNotificationDelivery {
  id: string;
  configId: string;
  eventType: string;
  targetResource: string;
  status: string;
  httpStatus?: number;
  attempts: number;
  errorMessage?: string;
  lastAttemptAt: string;
}

export interface CDDeploymentEventItem {
  id: string;
  phase: string;
  status: string;
  message: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface CDCopilotAnalysisResponse {
  analysis: {
    id: string;
    summary?: string;
    root_cause?: string;
    recommendations?: string[];
    suggested_fix?: string;
    patch_yaml?: string;
    raw_response?: string;
    created_at?: string;
  };
  requiresHumanConfirmation: boolean;
}

