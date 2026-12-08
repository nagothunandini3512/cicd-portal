import { apiDownload, apiRequest, streamSseEvents } from '../apiClient';
import {
  CDApprovalRequest,
  CDClusterLiveDetails,
  CDContainerRegistry,
  CDCopilotAnalysisResponse,
  CDDeploymentEventItem,
  CDDeploymentTemplate,
  CDDeploymentWindow,
  CDEnvironmentPolicy,
  CDNotificationConfig,
  CDNotificationDelivery,
  CDOperation,
  CDOverviewSummary,
  CDProjectRBACBinding,
  CDRelease,
  CDReleasePromotion,
  CDRepoDiscoveryResult,
  GitOpsApplication,
  GitOpsCluster,
  GitOpsDeploymentRecord,
  GitOpsRepository,
} from '../../types/gitops';

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') {
      qs.set(k, String(v));
    }
  });
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export const cdApi = {
  // 1. Overview & Onboarding
  getOverview(filters?: {
    projectId?: string;
    environmentId?: string;
    clusterId?: string;
    health?: string;
    sync?: string;
  }): Promise<CDOverviewSummary> {
    return apiRequest<CDOverviewSummary>(`/api/cd/overview${buildQuery(filters || {})}`);
  },

  // 2. Repositories & Auto-Discovery
  listRepositories(): Promise<GitOpsRepository[]> {
    return apiRequest<GitOpsRepository[]>('/api/cd/repositories');
  },
  upsertRepository(payload: {
    id?: string;
    name: string;
    type: 'Git' | 'Helm' | 'OCI';
    provider?: string;
    url: string;
    authMethod: string;
    associatedProjectId?: string;
    description?: string;
    username?: string;
    rawSecretInput?: string;
    customCaPem?: string;
    sshKnownHosts?: string;
    proxyUrl?: string;
    tlsSkipVerify?: boolean;
  }): Promise<GitOpsRepository> {
    return apiRequest<GitOpsRepository>('/api/cd/repositories', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  rotateRepositorySecret(
    repoId: string,
    payload: { authMethod?: string; username?: string; rawSecretInput: string }
  ): Promise<{ status: string; id: string }> {
    return apiRequest(`/api/cd/repositories/${repoId}/rotate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  testRepository(repoId: string): Promise<{ ok: boolean; details: Record<string, unknown> }> {
    return apiRequest(`/api/cd/repositories/${repoId}/test`, { method: 'POST' });
  },
  discoverRepository(
    repoId: string,
    payload?: { ref?: string; pathPrefix?: string }
  ): Promise<CDRepoDiscoveryResult> {
    return apiRequest<CDRepoDiscoveryResult>(`/api/cd/repositories/${repoId}/discover`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },
  fetchRepositoryFile(
    repoId: string,
    path: string,
    ref = 'main'
  ): Promise<{ path: string; ref: string; content: string; sha?: string }> {
    return apiRequest(`/api/cd/repositories/${repoId}/file${buildQuery({ path, ref })}`);
  },
  deleteRepository(repoId: string, force = false): Promise<{ status: string; id: string }> {
    return apiRequest(`/api/cd/repositories/${repoId}${buildQuery({ force })}`, {
      method: 'DELETE',
    });
  },

  // 3. Clusters & Cluster Details
  parseKubeconfig(kubeconfigYaml: string, selectedContext?: string): Promise<{
    contexts: { contextName: string; clusterName: string; userName: string; server: string; namespace?: string }[];
    selectedContext: string;
    server: string;
    defaultNamespace?: string;
    tlsVerify: boolean;
    caFingerprint?: string;
    authMode: string;
    hasToken: boolean;
  }> {
    return apiRequest('/api/cd/clusters/parse-kubeconfig', {
      method: 'POST',
      body: JSON.stringify({ kubeconfigYaml, selectedContext }),
    });
  },
  listClusters(): Promise<GitOpsCluster[]> {
    return apiRequest<GitOpsCluster[]>('/api/cd/clusters');
  },
  upsertCluster(
    payload: {
      id?: string;
      name: string;
      distribution: string;
      description?: string;
      apiEndpoint: string;
      connectionMethod: string;
      selectedContext?: string;
      allowedNamespaces: string[];
      tlsVerify: boolean;
      caCertificate?: string;
      bearerToken?: string;
      kubeconfigYaml?: string;
      prometheusUrl?: string;
      labels?: Record<string, string>;
      leastPrivilegeServiceAccount?: string;
      config?: Record<string, unknown>;
    },
    validateLive = false
  ): Promise<GitOpsCluster> {
    return apiRequest<GitOpsCluster>(
      `/api/cd/clusters${buildQuery({ validate_live: validateLive })}`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },
  rotateClusterCredentials(
    clusterId: string,
    payload: { bearerToken?: string; caCertificate?: string; kubeconfigYaml?: string }
  ): Promise<{ status: string; id: string }> {
    return apiRequest(`/api/cd/clusters/${clusterId}/rotate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  validateCluster(clusterId: string): Promise<{
    connection_status: string;
    k8s_version?: string;
    validation_checks: Record<string, unknown>;
    capabilities: Record<string, unknown>;
  }> {
    return apiRequest(`/api/cd/clusters/${clusterId}/validate`, { method: 'POST' });
  },
  getClusterDetails(clusterId: string): Promise<CDClusterLiveDetails> {
    return apiRequest<CDClusterLiveDetails>(`/api/cd/clusters/${clusterId}/details`);
  },
  deleteCluster(clusterId: string, force = false): Promise<{ status: string; id: string }> {
    return apiRequest(`/api/cd/clusters/${clusterId}${buildQuery({ force })}`, {
      method: 'DELETE',
    });
  },

  // 4. Environments & Policies
  listEnvironments(): Promise<any[]> {
    return apiRequest('/api/cd/environments');
  },
  getEnvironmentPolicy(envId: string): Promise<CDEnvironmentPolicy> {
    return apiRequest<CDEnvironmentPolicy>(`/api/cd/environments/${envId}/policy`);
  },
  updateEnvironmentPolicy(
    envId: string,
    policy: CDEnvironmentPolicy
  ): Promise<CDEnvironmentPolicy> {
    return apiRequest<CDEnvironmentPolicy>(`/api/cd/environments/${envId}/policy`, {
      method: 'PUT',
      body: JSON.stringify(policy),
    });
  },
  deleteEnvironment(envId: string): Promise<{ status: string; id: string }> {
    return apiRequest(`/api/cd/environments/${envId}`, { method: 'DELETE' });
  },

  // 5. Applications & Deep Lifecycle Operations
  listApplications(filters?: {
    projectId?: string;
    environmentId?: string;
    clusterId?: string;
    health?: string;
    sync?: string;
    search?: string;
  }): Promise<GitOpsApplication[]> {
    return apiRequest<GitOpsApplication[]>(`/api/cd/applications${buildQuery(filters || {})}`);
  },
  createApplication(payload: Record<string, unknown>): Promise<GitOpsApplication> {
    return apiRequest<GitOpsApplication>('/api/cd/applications', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateApplication(appId: string, payload: Record<string, unknown>): Promise<GitOpsApplication> {
    return apiRequest<GitOpsApplication>(`/api/cd/applications/${appId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
  bulkApplicationAction(payload: {
    applicationIds: string[];
    action: 'sync' | 'refresh' | 'delete';
    prune?: boolean;
    cascade?: boolean;
  }): Promise<{ results: { id: string; status: string; detail?: string }[] }> {
    return apiRequest('/api/cd/applications/bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  syncApplication(
    appId: string,
    payload?: {
      prune?: boolean;
      dryRun?: boolean;
      revision?: string;
      resources?: { group?: string; kind: string; name: string; namespace?: string }[];
      syncOptions?: string[];
      approvalRequestId?: string;
      asyncMode?: boolean;
      idempotencyKey?: string;
    }
  ): Promise<{
    status: string;
    operationId?: string;
    approvalRequest?: CDApprovalRequest;
    message?: string;
    violations?: string[];
  }> {
    return apiRequest(`/api/cd/applications/${appId}/sync`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },
  refreshApplication(
    appId: string,
    hard = false
  ): Promise<{ healthStatus: string; syncStatus: string }> {
    return apiRequest(`/api/cd/applications/${appId}/refresh${buildQuery({ hard })}`, {
      method: 'POST',
    });
  },
  terminateApplicationOperation(appId: string): Promise<{ status: string }> {
    return apiRequest(`/api/cd/applications/${appId}/terminate`, { method: 'POST' });
  },
  rollbackApplication(
    appId: string,
    payload: {
      revisionId?: string;
      gitRepoId?: string;
      targetBranch?: string;
      targetRevision?: string;
      pauseAutoSync?: boolean;
      mode?: 'Auto' | 'ArgoHistory' | 'GitRevert';
    }
  ): Promise<Record<string, unknown>> {
    return apiRequest(`/api/cd/applications/${appId}/rollback`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  getDeletePreview(appId: string): Promise<{
    applicationId: string;
    applicationName: string;
    managedByApplicationSet: boolean;
    resourceCount: number;
    resources: { kind: string; name: string; namespace: string }[];
  }> {
    return apiRequest(`/api/cd/applications/${appId}/delete-preview`);
  },
  deleteApplication(
    appId: string,
    cascade = true,
    propagationPolicy: 'foreground' | 'background' | 'orphan' = 'foreground'
  ): Promise<{ status: string; id: string; cascade: boolean }> {
    return apiRequest(
      `/api/cd/applications/${appId}${buildQuery({ cascade, propagationPolicy })}`,
      { method: 'DELETE' }
    );
  },
  getApplicationTree(appId: string): Promise<{ nodes: any[]; orphans?: any[] }> {
    return apiRequest(`/api/cd/applications/${appId}/tree`);
  },
  getApplicationResources(appId: string): Promise<{ items: any[] }> {
    return apiRequest(`/api/cd/applications/${appId}/resources`);
  },
  getApplicationManifests(appId: string, revision?: string): Promise<Record<string, unknown>> {
    return apiRequest(`/api/cd/applications/${appId}/manifests${buildQuery({ revision })}`);
  },
  getApplicationDiff(appId: string): Promise<{
    applicationId: string;
    applicationName: string;
    resources: {
      kind: string;
      name: string;
      namespace: string;
      group: string;
      modified: boolean;
      desired: string;
      live: string;
    }[];
  }> {
    return apiRequest(`/api/cd/applications/${appId}/diff`);
  },
  getApplicationLogs(
    appId: string,
    params: {
      pod_name: string;
      container?: string;
      namespace?: string;
      tail_lines?: number;
      previous?: boolean;
      since_seconds?: number;
    }
  ): Promise<{ logs: string }> {
    return apiRequest(`/api/cd/applications/${appId}/logs${buildQuery(params)}`);
  },
  streamAppLogs(
    appId: string,
    params: {
      pod_name: string;
      container?: string;
      namespace?: string;
      tail_lines?: number;
      previous?: boolean;
    },
    onEvent: (payload: { line?: string; eof?: boolean; error?: string }) => void,
    onError?: (err: Error) => void
  ): () => void {
    return streamSseEvents(
      `/api/cd/applications/${appId}/logs/stream${buildQuery(params)}`,
      onEvent,
      onError
    );
  },
  getApplicationEvents(appId: string): Promise<{ items: any[] }> {
    return apiRequest(`/api/cd/applications/${appId}/events`);
  },
  getApplicationMetrics(appId: string): Promise<{
    configured: boolean;
    message?: string;
    metrics?: Record<string, unknown>;
  }> {
    return apiRequest(`/api/cd/applications/${appId}/metrics`);
  },
  runRolloutAction(
    appId: string,
    payload: {
      resourceName: string;
      namespace?: string;
      group?: string;
      kind?: string;
      version?: string;
      actionName: 'promote' | 'promote-full' | 'pause' | 'resume' | 'abort' | 'retry';
    }
  ): Promise<{ status: string; action: string; result: unknown }> {
    return apiRequest(`/api/cd/applications/${appId}/rollout/action`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  listApplicationOperations(appId: string): Promise<CDOperation[]> {
    return apiRequest<CDOperation[]>(`/api/cd/applications/${appId}/operations`);
  },

  // 6. Visual Manifest Builder & 14 CD Templates
  generateManifests(payload: {
    spec: Record<string, unknown>;
    outputFormat: 'k8s' | 'helm' | 'kustomize';
    basePath?: string;
  }): Promise<{ outputFormat: string; files: { path: string; content: string }[]; warnings?: string[] }> {
    return apiRequest('/api/cd/manifests/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  commitManifests(payload: {
    repositoryId: string;
    branch: string;
    spec: Record<string, unknown>;
    outputFormat: 'k8s' | 'helm' | 'kustomize';
    basePath?: string;
    commitMode: 'DirectCommit' | 'PullRequest';
    commitMessage?: string;
    prTitle?: string;
  }): Promise<{
    bundle: { outputFormat: string; files: { path: string; content: string }[] };
    git: { mode: string; commit_sha?: string; pr_url?: string; branch?: string };
  }> {
    return apiRequest('/api/cd/manifests/commit', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  listTemplates(projectId?: string): Promise<CDDeploymentTemplate[]> {
    return apiRequest<CDDeploymentTemplate[]>(
      `/api/cd/templates${buildQuery({ projectId })}`
    );
  },
  upsertTemplate(payload: {
    id?: string;
    name: string;
    slug?: string;
    category: string;
    workloadType: string;
    description: string;
    version: string;
    isShared: boolean;
    allowedProjectIds: string[];
    spec: Record<string, unknown>;
    variables?: string[];
  }): Promise<CDDeploymentTemplate> {
    return apiRequest<CDDeploymentTemplate>('/api/cd/templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  cloneTemplate(tplId: string, name?: string): Promise<CDDeploymentTemplate> {
    return apiRequest<CDDeploymentTemplate>(
      `/api/cd/templates/${tplId}/clone${buildQuery({ name })}`,
      { method: 'POST' }
    );
  },
  renderTemplate(
    tplId: string,
    payload: {
      appName: string;
      namespace: string;
      outputFormat: 'k8s' | 'helm' | 'kustomize';
      overrides?: Record<string, unknown>;
    }
  ): Promise<{ files: { path: string; content: string }[] }> {
    return apiRequest(`/api/cd/templates/${tplId}/render`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  deleteTemplate(tplId: string): Promise<{ status: string; id: string }> {
    return apiRequest(`/api/cd/templates/${tplId}`, { method: 'DELETE' });
  },

  // 7. ApplicationSets
  previewApplicationSet(payload: {
    name: string;
    projectId: string;
    generatorType: string;
    listElements?: any[];
    clusterSelectorLabels?: { key: string; value: string }[];
    gitGeneratorConfig?: Record<string, unknown>;
    matrixConfig?: Record<string, unknown>;
    templateRepoId?: string;
    templateRevision?: string;
    templatePathOrChart?: string;
  }): Promise<{
    count: number;
    generatedApplications: { appName: string; cluster: string; namespace: string; parameters: Record<string, unknown> }[];
  }> {
    return apiRequest('/api/cd/applicationsets/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  createApplicationSet(payload: Record<string, unknown>): Promise<any> {
    return apiRequest('/api/cd/applicationsets', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  deleteApplicationSet(asetId: string, cascade = true): Promise<{ status: string; id: string; cascade: boolean }> {
    return apiRequest(`/api/cd/applicationsets/${asetId}${buildQuery({ cascade })}`, {
      method: 'DELETE',
    });
  },

  // 8. Registries & CI/CD Integration
  listRegistries(): Promise<CDContainerRegistry[]> {
    return apiRequest<CDContainerRegistry[]>('/api/cd/registries');
  },
  upsertRegistry(payload: {
    id?: string;
    name: string;
    registryType: string;
    registryUrl: string;
    projectId: string;
    imagePullSecretName: string;
    authType: string;
    username?: string;
    passwordOrToken?: string;
    reusedConnectorId?: string;
    tlsVerify?: boolean;
  }): Promise<CDContainerRegistry> {
    return apiRequest<CDContainerRegistry>('/api/cd/registries', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  inspectRegistryTags(regId: string, repository: string): Promise<{
    registryUrl: string;
    repository: string;
    artifacts?: { digest: string; tags: string[]; pushTime?: string; scanOverview?: Record<string, unknown> }[];
    tags?: string[];
  }> {
    return apiRequest(`/api/cd/registries/${regId}/tags${buildQuery({ repository })}`);
  },
  deleteRegistry(regId: string): Promise<{ status: string; id: string }> {
    return apiRequest(`/api/cd/registries/${regId}`, { method: 'DELETE' });
  },
  listCiPipelines(): Promise<{
    id: string;
    name: string;
    pipelineType: string;
    repositoryUrl: string;
    status: string;
    latestBuild: {
      buildNumber?: number;
      branch?: string;
      status?: string;
      sonarqubeQG?: string;
      trivySummary?: Record<string, unknown>;
    };
  }[]> {
    return apiRequest('/api/cd/ci-pipelines');
  },
  deleteCiCdLink(linkId: string): Promise<{ status: string; id: string }> {
    return apiRequest(`/api/cd/ci-cd-links/${linkId}`, { method: 'DELETE' });
  },

  // 9. Releases, Promotions & Approvals
  listReleases(): Promise<CDRelease[]> {
    return apiRequest<CDRelease[]>('/api/cd/releases');
  },
  createRelease(payload: {
    name: string;
    versionTag: string;
    projectId: string;
    applicationId?: string;
    pipelineId?: string;
    buildNumber?: number;
    branch?: string;
    imageRepository?: string;
    imageTag?: string;
    imageDigest?: string;
    gitRepoUrl?: string;
    gitCommitSha?: string;
    configSnapshot?: Record<string, unknown>;
  }): Promise<CDRelease> {
    return apiRequest<CDRelease>('/api/cd/releases', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  compareReleases(fromId: string, toId: string): Promise<{
    from: Record<string, unknown>;
    to: Record<string, unknown>;
    digestChanged: boolean;
    manifestHashChanged: boolean;
    configDiff: { from: Record<string, unknown>; to: Record<string, unknown> };
  }> {
    return apiRequest(`/api/cd/releases/compare${buildQuery({ fromId, toId })}`);
  },
  listPromotions(): Promise<CDReleasePromotion[]> {
    return apiRequest<CDReleasePromotion[]>('/api/cd/promotions');
  },
  promoteRelease(
    releaseId: string,
    payload: {
      sourceEnvironmentId?: string;
      targetEnvironmentId: string;
      targetApplicationId?: string;
      updateGit?: boolean;
      repositoryId?: string;
      targetBranch?: string;
      targetFilePath?: string;
      manifestOrValuesKey?: string;
      commitMode?: 'DirectCommit' | 'PullRequest';
      approvalRequestId?: string;
    }
  ): Promise<{
    status: string;
    promotionId: string;
    approvalRequest?: CDApprovalRequest;
    prUrl?: string;
    commitSha?: string;
  }> {
    return apiRequest(`/api/cd/releases/${releaseId}/promote`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  listApprovals(statusFilter?: string): Promise<CDApprovalRequest[]> {
    return apiRequest<CDApprovalRequest[]>(
      `/api/cd/approvals${buildQuery({ status: statusFilter })}`
    );
  },
  decideApproval(
    approvalId: string,
    decision: 'Approved' | 'Rejected',
    comment = ''
  ): Promise<CDApprovalRequest> {
    return apiRequest<CDApprovalRequest>(`/api/cd/approvals/${approvalId}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision, comment }),
    });
  },
  cancelApproval(approvalId: string): Promise<CDApprovalRequest> {
    return apiRequest<CDApprovalRequest>(`/api/cd/approvals/${approvalId}/cancel`, {
      method: 'POST',
    });
  },

  // 10. Projects, RBAC, Deployment Windows, History, Audit Logs, Notifications, AI Copilot
  deleteProject(projectId: string, force = false): Promise<{ status: string; id: string }> {
    return apiRequest(`/api/cd/projects/${projectId}${buildQuery({ force })}`, {
      method: 'DELETE',
    });
  },
  listRbacBindings(): Promise<CDProjectRBACBinding[]> {
    return apiRequest<CDProjectRBACBinding[]>('/api/cd/rbac-bindings');
  },
  upsertRbacBinding(payload: {
    id?: string;
    projectId: string;
    userId?: string;
    username?: string;
    groupName?: string;
    role: string;
  }): Promise<CDProjectRBACBinding> {
    return apiRequest<CDProjectRBACBinding>('/api/cd/rbac-bindings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  deleteRbacBinding(bindingId: string): Promise<{ status: string; id: string }> {
    return apiRequest(`/api/cd/rbac-bindings/${bindingId}`, { method: 'DELETE' });
  },
  listWindows(): Promise<CDDeploymentWindow[]> {
    return apiRequest<CDDeploymentWindow[]>('/api/cd/windows');
  },
  upsertWindow(payload: {
    id?: string;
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
  }): Promise<CDDeploymentWindow> {
    return apiRequest<CDDeploymentWindow>('/api/cd/windows', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  deleteWindow(windowId: string): Promise<{ status: string; id: string }> {
    return apiRequest(`/api/cd/windows/${windowId}`, { method: 'DELETE' });
  },
  listHistory(filters?: {
    applicationId?: string;
    environmentId?: string;
    status?: string;
  }): Promise<(GitOpsDeploymentRecord & { isExternalDrift?: boolean; failureSummary?: string; operationId?: string; previousRevision?: string })[]> {
    return apiRequest(`/api/cd/history${buildQuery(filters || {})}`);
  },
  listHistoryEvents(historyId: string): Promise<CDDeploymentEventItem[]> {
    return apiRequest<CDDeploymentEventItem[]>(`/api/cd/history/${historyId}/events`);
  },
  listAuditLogs(filters?: { category?: string; actor?: string; outcome?: string }): Promise<any[]> {
    return apiRequest(`/api/cd/audit-logs${buildQuery(filters || {})}`);
  },
  exportAuditLogs(format: 'csv' | 'json'): Promise<void> {
    return apiDownload(`/api/cd/audit-logs/export${buildQuery({ format })}`, `cd-audit-logs.${format}`);
  },
  listNotifications(): Promise<CDNotificationConfig[]> {
    return apiRequest<CDNotificationConfig[]>('/api/cd/notifications');
  },
  upsertNotification(payload: {
    id?: string;
    projectId: string;
    name: string;
    channelType: 'Email' | 'Slack' | 'Teams' | 'Webhook';
    endpointOrRecipients: string;
    signingSecretOrToken?: string;
    events: string[];
    enabled: boolean;
  }): Promise<CDNotificationConfig> {
    return apiRequest<CDNotificationConfig>('/api/cd/notifications', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  deleteNotification(configId: string): Promise<{ status: string; id: string }> {
    return apiRequest(`/api/cd/notifications/${configId}`, { method: 'DELETE' });
  },
  testNotification(configId: string): Promise<CDNotificationDelivery> {
    return apiRequest<CDNotificationDelivery>(`/api/cd/notifications/${configId}/test`, {
      method: 'POST',
    });
  },
  listNotificationDeliveries(): Promise<CDNotificationDelivery[]> {
    return apiRequest<CDNotificationDelivery[]>('/api/cd/notifications/deliveries');
  },
  retryNotificationDelivery(deliveryId: string): Promise<CDNotificationDelivery> {
    return apiRequest<CDNotificationDelivery>(
      `/api/cd/notifications/deliveries/${deliveryId}/retry`,
      { method: 'POST' }
    );
  },
  analyzeWithCopilot(payload: {
    applicationId: string;
    question?: string;
    action?: 'diagnose' | 'explain_diff' | 'propose_fix' | 'summarize_promotion' | 'generate_manifests';
    targetEnvironmentId?: string;
  }): Promise<CDCopilotAnalysisResponse> {
    return apiRequest<CDCopilotAnalysisResponse>('/api/cd/copilot/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
