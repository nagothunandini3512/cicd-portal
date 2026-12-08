import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  ActivityEvent,
  ApplicationType,
  Connector,
  EnvironmentItem,
  InfraProvider,
  InfrastructureItem,
  KeyValuePair,
  NotificationConnectorRecord,
  Pipeline,
  PipelineExecution,
  PipelineTemplate,
  RepositoryItem,
  SecretItem,
  StageTemplate,
  TriggerItem,
} from '../types/cicd';
import { createEmptyProject, getInitialState, PlatformState } from '../services/storageService';
import {
  generateExecutableJenkinsfile,
  ProvisioningPipelineResult,
  triggerJenkinsReindex,
} from '../services/jenkinsMultibranchService';
import { cloneStagesForImport, createEmptyStageTemplate } from '../data/stageTemplates';
import { createId, slugifyIdentifier } from '../utils/formatters';
import { apiRequest, streamSseEvents } from '../services/apiClient';
import { useAuth } from './AuthContext';
import { DEFAULT_PIPELINE_SETTINGS } from '../data/mockData';
import {
  deriveJenkinsfilePath,
  findPipelineJenkinsfileConflicts,
  getPipelineEffectiveAppDir,
  normalizeApplicationDirectory,
  normalizeJenkinsfilePath,
} from '../utils/appDirectory';
import { resolveDynamicKubernetesPodSpec } from '../utils/agentContainers';

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info' | 'warning';
  title: string;
  description?: string;
}

export interface RunPipelinePayload {
  branch: string;
  commitId: string;
  environment: string;
  namespace: string;
  dryRun: boolean;
  runtimeVariables: KeyValuePair[];
  triggerType?: PipelineExecution['triggerType'];
}

export interface GitHubConnectionItem {
  id: string;
  connection_name: string;
  authentication_type: string;
  github_username?: string | null;
  scopes_summary?: string | null;
  connection_status: string;
  masked_token: string;
  created_at: string;
}

export interface PipelineTaskStepView {
  key: string;
  label: string;
  status: string;
  message?: string | null;
}

export interface PipelineCreationTaskView {
  id: string;
  pipeline_id: string;
  status: string;
  current_step: string;
  steps: PipelineTaskStepView[];
  metadata: Record<string, any>;
  error?: string | null;
  created_at: string;
  updated_at: string;
}

interface BackendPipelineResponse {
  id: string;
  subscription_id: string;
  jenkins_instance_id: string;
  pipeline_name: string;
  identifier: string;
  pipeline_type: string;
  repository_url: string;
  branch_configuration: Record<string, any>;
  jenkinsfile_path: string;
  jenkins_job_path: string;
  github_connection_id?: string | null;
  trigger_configuration: Record<string, any>;
  pipeline_configuration: Record<string, any>;
  status: string;
  pull_request_url?: string | null;
  latest_task_id?: string | null;
  created_at: string;
  updated_at: string;
}

interface BackendExecutionRecord {
  id: string;
  pipeline_id: string;
  build_number?: number | null;
  queue_id?: string | null;
  branch: string;
  trigger_type: string;
  triggered_by: string;
  status: string;
  duration_ms: number;
  started_at: string;
  ended_at?: string | null;
}

interface AppContextValue {
  state: PlatformState;
  activeProject: PlatformState['projects'][number];
  setActiveProjectId: (projectId: string) => void;
  toasts: ToastMessage[];
  addToast: (toast: Omit<ToastMessage, 'id'>) => void;
  dismissToast: (id: string) => void;

  // Backend sync & GitHub PAT / Notification Connectors
  githubConnections: GitHubConnectionItem[];
  refreshGithubConnections: () => Promise<void>;
  notificationConnectors: NotificationConnectorRecord[];
  refreshNotificationConnectors: () => Promise<NotificationConnectorRecord[]>;
  syncNotificationConnectorToJenkins: (connectorId: string) => Promise<NotificationConnectorRecord>;
  createGithubConnection: (payload: {
    connection_name: string;
    access_token: string;
  }) => Promise<GitHubConnectionItem>;
  testGithubConnection: (payload: {
    connection_id?: string;
    access_token?: string;
    repo_url?: string;
  }) => Promise<any>;
  deleteGithubConnection: (connectionId: string) => Promise<void>;

  activePipelineTask: PipelineCreationTaskView | null;
  retryActivePipelineTask: (confirmedOverwriteBranches?: string[]) => Promise<void>;
  dismissPipelineTask: () => void;
  refreshWorkspaceData: () => Promise<void>;

  // Global modals
  isCreateWizardOpen: boolean;
  setCreateWizardOpen: (open: boolean) => void;
  runModalPipeline: Pipeline | null;
  runModalBranch: string | null;
  openRunModal: (pipeline: Pipeline, branch?: string) => void;
  closeRunModal: () => void;

  // Pipeline CRUD
  createPipeline: (pipeline: Pipeline) => void;
  updatePipeline: (pipeline: Pipeline) => void;
  saveAndProvisionPipeline: (
    pipeline: Pipeline,
    confirmedOverwriteBranches?: string[],
    targetBranch?: string
  ) => ProvisioningPipelineResult;
  saveAndProvisionPipelineAsync: (
    pipeline: Pipeline,
    confirmedOverwriteBranches?: string[],
    targetBranch?: string
  ) => Promise<ProvisioningPipelineResult>;
  deletePipeline: (pipelineId: string) => void;
  clonePipeline: (pipelineId: string) => Pipeline | null;
  savePipelineAsTemplate: (pipeline: Pipeline, category: PipelineTemplate['category']) => void;
  createStageTemplate: (params: {
    name: string;
    description: string;
    applicationType?: ApplicationType;
    infraProvider?: InfraProvider;
  }) => StageTemplate;
  upsertStageTemplate: (template: StageTemplate) => StageTemplate;
  renameStageTemplate: (templateId: string, name: string, description?: string) => StageTemplate | null;
  duplicateStageTemplate: (templateId: string) => StageTemplate | null;
  deleteStageTemplate: (templateId: string) => void;
  reindexMultibranchPipeline: (pipelineId: string, simulatedNewBranch?: string) => void;

  // Execution engine
  startExecution: (pipeline: Pipeline, payload: RunPipelinePayload) => Promise<PipelineExecution | null>;
  abortExecution: (executionId: string) => Promise<void>;
  approveExecutionStep: (
    executionId: string,
    approved: boolean,
    comment?: string,
    stageName?: string
  ) => Promise<void>;

  // Resources CRUD
  upsertConnector: (connector: Connector) => void;
  deleteConnector: (connectorId: string) => void;
  upsertSecret: (secret: SecretItem) => void;
  deleteSecret: (secretId: string) => void;
  upsertTrigger: (trigger: TriggerItem) => void;
  deleteTrigger: (triggerId: string) => void;
  upsertEnvironment: (env: EnvironmentItem) => void;
  upsertInfrastructure: (infra: InfrastructureItem) => void;
  deleteInfrastructure: (infraId: string) => void;
  addRepository: (repo: RepositoryItem) => void;
  updateProjectSettings: (projectId: string, patch: Partial<PlatformState['projects'][number]>) => void;
  resetAllData: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function mapBackendPipelineToUi(
  row: BackendPipelineResponse,
  orgId: string,
  projectId: string,
  ownerName: string
): Pipeline {
  const cfg = row.pipeline_configuration || {};
  const bCfg = row.branch_configuration || {};
  const isMultibranch = row.pipeline_type === 'Multibranch';

  return {
    id: row.id,
    name: row.pipeline_name,
    identifier: row.identifier,
    description: cfg.description || '',
    projectId: cfg.projectId || projectId,
    orgId: cfg.orgId || orgId,
    applicationType: cfg.applicationType || 'WebApplication',
    infraProvider: cfg.infraProvider,
    infraAwsDefaults: cfg.infraAwsDefaults,
    pipelineMode: isMultibranch ? 'Multibranch' : 'SingleBranch',
    agentMode: cfg.agentMode || bCfg.agentMode,
    agentConfig: cfg.agentConfig || bCfg.agentConfig,
    applicationDirectory: normalizeApplicationDirectory(
      cfg.applicationDirectory || bCfg.applicationDirectory || './'
    ),
    singleBranch: !isMultibranch ? bCfg.branch || cfg.singleBranch || 'main' : undefined,
    singleBranchRepo: !isMultibranch
      ? {
          provider: 'GitHub',
          repoUrl: row.repository_url,
          applicationDirectory: normalizeApplicationDirectory(
            cfg.applicationDirectory || bCfg.applicationDirectory || './'
          ),
          connectorId: row.github_connection_id || '',
          githubConnectionId: row.github_connection_id || undefined,
          credentialsRef: cfg.credentialsRef || '',
          branch: bCfg.branch || cfg.singleBranch || 'main',
          jenkinsfilePath: row.jenkinsfile_path || 'Jenkinsfile',
          detectedBuildFile: bCfg.detectedBuildFile || cfg.detectedBuildFile,
          detectedLanguage: bCfg.detectedLanguage || cfg.detectedLanguage,
          detectedBuildTool: bCfg.detectedBuildTool || cfg.detectedBuildTool,
          detectedRuntime: bCfg.detectedRuntime || cfg.detectedRuntime,
        }
      : undefined,
    multibranchConfig: isMultibranch
      ? {
          provider: 'GitHub',
          repoUrl: row.repository_url,
          applicationDirectory: normalizeApplicationDirectory(
            cfg.applicationDirectory || bCfg.applicationDirectory || './'
          ),
          connectorId: row.github_connection_id || '',
          githubConnectionId: row.github_connection_id || undefined,
          credentialsRef: cfg.credentialsRef || '',
          defaultJenkinsfilePath: row.jenkinsfile_path || 'Jenkinsfile',
          discoveredBranches: bCfg.discoveredBranches || [],
          selectedBranches: bCfg.selectedBranches || [],
          includePattern: bCfg.includePattern || '*',
          excludePattern: bCfg.excludePattern || '',
          futureBranchDiscovery: bCfg.futureBranchDiscovery ?? true,
          futureBranchPatterns: bCfg.futureBranchPatterns || ['feature/*', 'release/*'],
          defaultTemplateIds: bCfg.defaultTemplateIds || [],
          globalSecurity: bCfg.globalSecurity || cfg.globalSecurity,
          containerization: bCfg.containerization || cfg.containerization,
          sharedStages: bCfg.sharedStages || [],
          infraProvider: cfg.infraProvider,
          infraAwsDefaults: cfg.infraAwsDefaults,
          branchConfigs: bCfg.branchConfigs || {},
        }
      : undefined,
    jenkinsJobId: row.jenkins_job_path,
    githubConnectionId: row.github_connection_id || undefined,
    pullRequestUrl: row.pull_request_url || undefined,
    backendSynced: true,
    currentConfigVersion: cfg.currentConfigVersion || 1,
    configVersions: cfg.configVersions || [],
    generatedJenkinsfiles: cfg.generatedJenkinsfiles || {},
    store: 'Git',
    gitSource: {
      connectorId: row.github_connection_id || '',
      repoUrl: row.repository_url,
      branch: !isMultibranch
        ? bCfg.branch || 'main'
        : (bCfg.selectedBranches || [])[0] || 'main',
      yamlPath: row.jenkinsfile_path || 'Jenkinsfile',
    },
    tags: cfg.tags || [isMultibranch ? 'multibranch' : 'single-branch', 'github'],
    stages: cfg.stages || [],
    variables: cfg.variables || [],
    settings: cfg.settings || JSON.parse(JSON.stringify(DEFAULT_PIPELINE_SETTINGS)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSavedAt: row.updated_at,
    createdBy: cfg.createdBy || ownerName,
  };
}

function mapBackendExecutionToUi(
  rec: BackendExecutionRecord,
  pipelines: Pipeline[],
  projectId: string
): PipelineExecution {
  const matchedPipe = pipelines.find((p) => p.id === rec.pipeline_id);
  const rawStatus = (rec.status || '').toLowerCase();
  const mappedStatus: PipelineExecution['status'] =
    rawStatus === 'success' || rawStatus === 'succeeded'
      ? 'Success'
      : rawStatus === 'failed' || rawStatus === 'failure'
      ? 'Failed'
      : rawStatus === 'aborted'
      ? 'Aborted'
      : rawStatus === 'waitingapproval' || rawStatus === 'waiting_approval' || rawStatus === 'paused_pending_input'
      ? 'WaitingApproval'
      : 'Running';

  return {
    id: rec.id,
    executionNumber: rec.build_number ?? 1,
    pipelineId: rec.pipeline_id,
    pipelineName: matchedPipe?.name || rec.pipeline_id,
    projectId: matchedPipe?.projectId || projectId,
    status: mappedStatus,
    triggerType: rec.trigger_type === 'GitHub Webhook' ? 'GitHub Webhook' : 'Manual',
    triggeredBy: rec.triggered_by || 'Tenant User',
    branch: rec.branch || 'main',
    commitId: rec.queue_id ? String(rec.queue_id).slice(0, 8) : 'HEAD',
    commitMessage: `Jenkins build dispatched${rec.queue_id ? ` (queue #${rec.queue_id})` : ''}`,
    environment: 'Default',
    namespace: 'tenant-workspace',
    dryRun: false,
    runtimeVariables: [],
    startedAt: rec.started_at,
    endedAt: rec.ended_at || undefined,
    durationMs: rec.duration_ms || 0,
    stages: [],
  };
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, hasActiveSubscription } = useAuth();
  const [state, setState] = useState<PlatformState>(() => getInitialState());
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [isCreateWizardOpen, setCreateWizardOpen] = useState(false);
  const [runModalPipeline, setRunModalPipeline] = useState<Pipeline | null>(null);
  const [runModalBranch, setRunModalBranch] = useState<string | null>(null);
  const [githubConnections, setGithubConnections] = useState<GitHubConnectionItem[]>([]);
  const [notificationConnectors, setNotificationConnectors] = useState<NotificationConnectorRecord[]>([]);
  const [activePipelineTask, setActivePipelineTask] = useState<PipelineCreationTaskView | null>(null);

  const sseStopRef = useRef<(() => void) | null>(null);
  const workspaceLoadedRef = useRef(false);

  const actorName = user?.full_name || user?.username || 'Tenant User';

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addToast = useCallback(
    (toast: Omit<ToastMessage, 'id'>) => {
      const id = createId('toast');
      setToasts((prev) => [...prev, { ...toast, id }]);
      window.setTimeout(() => {
        dismissToast(id);
      }, 4800);
    },
    [dismissToast]
  );

  const persistWorkspacePatch = useCallback(
    async (nextState: PlatformState) => {
      if (!hasActiveSubscription) return;
      try {
        await apiRequest('/api/workspace/state', {
          method: 'PUT',
          body: JSON.stringify({
            projects: nextState.projects,
            connectors: nextState.connectors.filter(
              (c) => c.type !== 'EmailSMTP' && c.type !== 'MicrosoftTeams'
            ),
            secrets: nextState.secrets,
            triggers: nextState.triggers,
            environments: nextState.environments,
            infrastructures: nextState.infrastructures,
            activities: nextState.activities,
          }),
        });
      } catch (err: any) {
        addToast({
          type: 'error',
          title: 'Workspace Sync Failed',
          description: err?.message || 'Unable to persist workspace configuration to backend.',
        });
      }
    },
    [addToast, hasActiveSubscription]
  );

  const mapNotificationConnectorToUi = useCallback(
    (rec: NotificationConnectorRecord): Connector => ({
      id: rec.id,
      name: rec.name,
      identifier: rec.identifier,
      type: rec.ui_type,
      description: rec.description || '',
      status: rec.status || 'Unverified',
      lastTestedAt: rec.last_tested_at || rec.updated_at || rec.created_at,
      config: {
        ...(rec.smtp_host ? { url: `${rec.smtp_host}:${rec.smtp_port || 587}`, smtpHost: rec.smtp_host } : {}),
        ...(rec.from_email ? { fromEmail: rec.from_email } : {}),
        ...(rec.team_name ? { teamName: rec.team_name } : {}),
        ...(rec.channel_name ? { channelName: rec.channel_name } : {}),
        ...(rec.webhook_host_hint ? { url: rec.webhook_host_hint } : {}),
        ...(rec.jenkins_credential_id ? { jenkinsCredentialId: rec.jenkins_credential_id } : {}),
        ...(rec.is_active_smtp ? { isActiveSmtp: 'true' } : {}),
        ...(rec.jenkins_sync_status ? { jenkinsSyncStatus: rec.jenkins_sync_status } : {}),
      },
      createdAt: rec.created_at,
    }),
    []
  );

  const refreshNotificationConnectors = useCallback(async (): Promise<NotificationConnectorRecord[]> => {
    if (!hasActiveSubscription) {
      setNotificationConnectors([]);
      return [];
    }
    const list = await apiRequest<NotificationConnectorRecord[]>('/api/connectors/notifications');
    setNotificationConnectors(list);
    setState((prev) => {
      const others = prev.connectors.filter(
        (c) => c.type !== 'EmailSMTP' && c.type !== 'MicrosoftTeams'
      );
      return {
        ...prev,
        connectors: [...list.map(mapNotificationConnectorToUi), ...others],
      };
    });
    return list;
  }, [hasActiveSubscription, mapNotificationConnectorToUi]);

  const syncNotificationConnectorToJenkins = useCallback(
    async (connectorId: string): Promise<NotificationConnectorRecord> => {
      const updated = await apiRequest<NotificationConnectorRecord>(
        `/api/connectors/notifications/${connectorId}/sync-jenkins`,
        { method: 'POST' }
      );
      await refreshNotificationConnectors();
      addToast({
        type: updated.jenkins_sync_status === 'Synced' ? 'success' : 'warning',
        title:
          updated.jenkins_sync_status === 'Synced'
            ? 'Synced to Tenant Jenkins'
            : 'Jenkins Sync Completed with Warning',
        description:
          updated.jenkins_sync_error ||
          `${updated.name} synchronized with your Jenkins controller.`,
      });
      return updated;
    },
    [addToast, refreshNotificationConnectors]
  );

  const refreshGithubConnections = useCallback(async () => {
    if (!hasActiveSubscription) {
      setGithubConnections([]);
      return;
    }
    const list = await apiRequest<GitHubConnectionItem[]>('/api/github/connections');
    setGithubConnections(list);
  }, [hasActiveSubscription]);

  const refreshWorkspaceData = useCallback(async () => {
    if (!hasActiveSubscription || !user) {
      workspaceLoadedRef.current = false;
      setGithubConnections([]);
      setNotificationConnectors([]);
      setState(
        getInitialState({
          orgName: user?.organization,
          ownerName: user?.full_name || user?.username,
          ownerEmail: user?.email,
        })
      );
      return;
    }

    try {
      const [wsRes, pipesRes, tplRes, execsRes, ghRes, notifRes] = await Promise.all([
        apiRequest<Partial<PlatformState>>('/api/workspace/state'),
        apiRequest<BackendPipelineResponse[]>('/api/pipelines'),
        apiRequest<StageTemplate[]>('/api/stage-templates'),
        apiRequest<BackendExecutionRecord[]>('/api/executions'),
        apiRequest<GitHubConnectionItem[]>('/api/github/connections'),
        apiRequest<NotificationConnectorRecord[]>('/api/connectors/notifications').catch(() => []),
      ]);

      const defaultProj = createEmptyProject({
        orgName: user.organization,
        ownerName: actorName,
        ownerEmail: user.email,
      });
      const projects =
        Array.isArray(wsRes.projects) && wsRes.projects.length > 0
          ? wsRes.projects
          : [defaultProj];
      const primaryProj = projects[0];

      const mappedPipelines = pipesRes.map((row) =>
        mapBackendPipelineToUi(row, primaryProj.orgId, primaryProj.id, actorName)
      );
      const mappedExecutions = execsRes.map((rec) =>
        mapBackendExecutionToUi(rec, mappedPipelines, primaryProj.id)
      );
      const existingNonNotifConnectors = (wsRes.connectors || []).filter(
        (c) => c.type !== 'EmailSMTP' && c.type !== 'MicrosoftTeams'
      );

      setGithubConnections(ghRes);
      setNotificationConnectors(notifRes);
      setState({
        projects,
        activeProjectId: primaryProj.id,
        pipelines: mappedPipelines,
        executions: mappedExecutions,
        connectors: [...notifRes.map(mapNotificationConnectorToUi), ...existingNonNotifConnectors],
        secrets: wsRes.secrets || [],
        triggers: wsRes.triggers || [],
        environments: wsRes.environments || [],
        infrastructures: wsRes.infrastructures || [],
        repositories: [],
        artifacts: [],
        templates: [],
        stageTemplates: tplRes || [],
        delegates: [],
        activities: wsRes.activities || [],
        jenkinsJobs: [],
      });
      workspaceLoadedRef.current = true;
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Failed to Load Workspace Data',
        description: err?.message || 'Unable to connect to DevForge platform API.',
      });
    }
  }, [actorName, addToast, hasActiveSubscription, mapNotificationConnectorToUi, user]);

  useEffect(() => {
    refreshWorkspaceData();
    return () => {
      if (sseStopRef.current) {
        sseStopRef.current();
        sseStopRef.current = null;
      }
    };
  }, [refreshWorkspaceData]);

  const logActivity = useCallback(
    (action: string, target: string, targetType: ActivityEvent['targetType']) => {
      const event: ActivityEvent = {
        id: createId('act'),
        actor: actorName,
        action,
        target,
        targetType,
        timestamp: new Date().toISOString(),
      };
      setState((prev) => {
        const next = {
          ...prev,
          activities: [event, ...prev.activities].slice(0, 30),
        };
        if (workspaceLoadedRef.current) persistWorkspacePatch(next);
        return next;
      });
    },
    [actorName, persistWorkspacePatch]
  );

  const activeProject =
    state.projects.find((p) => p.id === state.activeProjectId) ||
    state.projects[0] ||
    createEmptyProject({
      orgName: user?.organization,
      ownerName: actorName,
      ownerEmail: user?.email,
    });

  const setActiveProjectId = useCallback((projectId: string) => {
    setState((prev) => ({ ...prev, activeProjectId: projectId }));
  }, []);

  const createGithubConnection = useCallback(
    async (payload: { connection_name: string; access_token: string }) => {
      const created = await apiRequest<GitHubConnectionItem>('/api/github/connections', {
        method: 'POST',
        body: JSON.stringify({
          connection_name: payload.connection_name,
          authentication_type: 'pat',
          access_token: payload.access_token,
          test_connection: true,
        }),
      });
      setGithubConnections((prev) => [created, ...prev]);
      addToast({
        type: 'success',
        title: 'GitHub Account Connected',
        description: `${created.connection_name} (${created.github_username || 'Verified'})`,
      });
      return created;
    },
    [addToast]
  );

  const testGithubConnection = useCallback(
    async (payload: { connection_id?: string; access_token?: string; repo_url?: string }) => {
      return apiRequest('/api/github/connections/test', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    []
  );

  const deleteGithubConnection = useCallback(
    async (connectionId: string) => {
      await apiRequest(`/api/github/connections/${connectionId}`, { method: 'DELETE' });
      setGithubConnections((prev) => prev.filter((c) => c.id !== connectionId));
      addToast({ type: 'info', title: 'GitHub Connection Removed' });
    },
    [addToast]
  );

  const subscribeToPipelineTask = useCallback(
    (taskId: string) => {
      if (sseStopRef.current) {
        sseStopRef.current();
      }
      sseStopRef.current = streamSseEvents(
        `/api/pipeline-tasks/${taskId}/events`,
        (payload) => {
          if (payload?.task) {
            const task = payload.task as PipelineCreationTaskView;
            setActivePipelineTask(task);
            if (task.status === 'COMPLETED') {
              refreshWorkspaceData();
              addToast({
                type: 'success',
                title: 'Pipeline Synchronized with Jenkins & GitHub',
                description: 'Jenkinsfile pushed and dedicated Jenkins job indexed.',
              });
            } else if (task.status === 'PENDING_PR') {
              refreshWorkspaceData();
              addToast({
                type: 'info',
                title: 'Protected Branch Pull Request Created',
                description:
                  task.metadata?.pull_request_url ||
                  'Review and merge the opened Pull Request to finalize Jenkinsfile setup.',
              });
            } else if (task.status === 'CONFLICT') {
              addToast({
                type: 'warning',
                title: 'Existing Jenkinsfile Conflict Detected',
                description: 'Confirmation is required before overwriting existing Jenkinsfile(s).',
              });
            } else if (task.status === 'FAILED') {
              addToast({
                type: 'error',
                title: 'Pipeline Provisioning Failed',
                description: task.error || 'Inspect step status banner for details.',
              });
            }
          }
        },
        (err) => {
          addToast({
            type: 'error',
            title: 'Task Stream Disconnected',
            description: err.message,
          });
        }
      );
    },
    [addToast, refreshWorkspaceData]
  );

  const retryActivePipelineTask = useCallback(
    async (confirmedOverwriteBranches: string[] = []) => {
      if (!activePipelineTask) return;
      const updated = await apiRequest<PipelineCreationTaskView>(
        `/api/pipeline-tasks/${activePipelineTask.id}/retry`,
        {
          method: 'POST',
          body: JSON.stringify({
            confirmed_overwrite_branches: confirmedOverwriteBranches,
          }),
        }
      );
      setActivePipelineTask(updated);
      subscribeToPipelineTask(updated.id);
    },
    [activePipelineTask, subscribeToPipelineTask]
  );

  const dismissPipelineTask = useCallback(() => {
    if (sseStopRef.current) {
      sseStopRef.current();
      sseStopRef.current = null;
    }
    setActivePipelineTask(null);
  }, []);

  const createPipeline = useCallback(
    (pipeline: Pipeline) => {
      setState((prev) => ({
        ...prev,
        pipelines: [pipeline, ...prev.pipelines],
      }));
      logActivity(
        pipeline.multibranchConfig ? 'created multibranch pipeline draft' : 'created pipeline draft',
        pipeline.name,
        'Pipeline'
      );
      addToast({
        type: 'info',
        title: 'Pipeline Draft Ready',
        description: `Compose stages in Pipeline Studio for ${pipeline.name}, then click Save to push Jenkinsfile & configure Jenkins.`,
      });
    },
    [addToast, logActivity]
  );

  const updatePipeline = useCallback(
    (pipeline: Pipeline) => {
      const updated = {
        ...pipeline,
        updatedAt: new Date().toISOString(),
        lastSavedAt: new Date().toISOString(),
      };
      setState((prev) => ({
        ...prev,
        pipelines: prev.pipelines.map((p) => (p.id === updated.id ? updated : p)),
      }));
    },
    []
  );

  const saveAndProvisionPipelineAsync = useCallback(
    async (
      pipeline: Pipeline,
      confirmedOverwriteBranches: string[] = [],
      targetBranch?: string
    ): Promise<ProvisioningPipelineResult> => {
      const isMb = Boolean(pipeline.multibranchConfig);
      const repoUrl =
        pipeline.multibranchConfig?.repoUrl ||
        pipeline.singleBranchRepo?.repoUrl ||
        pipeline.gitSource?.repoUrl ||
        '';
      const githubConnId =
        pipeline.githubConnectionId ||
        pipeline.multibranchConfig?.githubConnectionId ||
        pipeline.singleBranchRepo?.githubConnectionId ||
        pipeline.gitSource?.connectorId ||
        githubConnections[0]?.id ||
        null;

      if (!repoUrl.trim()) {
        const msg = 'Repository URL is required before saving to GitHub & Jenkins.';
        addToast({ type: 'error', title: 'Missing Repository URL', description: msg });
        throw new Error(msg);
      }
      if (!githubConnId) {
        const msg = 'Connect a GitHub Personal Access Token before pushing Jenkinsfiles.';
        addToast({ type: 'error', title: 'GitHub PAT Required', description: msg });
        throw new Error(msg);
      }

      const appDir = getPipelineEffectiveAppDir(pipeline);
      const jfPath = normalizeJenkinsfilePath(
        isMb
          ? pipeline.multibranchConfig?.defaultJenkinsfilePath || deriveJenkinsfilePath(appDir)
          : pipeline.singleBranchRepo?.jenkinsfilePath ||
              pipeline.gitSource?.yamlPath ||
              deriveJenkinsfilePath(appDir)
      );

      const singleBranchName =
        targetBranch ||
        pipeline.singleBranch ||
        pipeline.singleBranchRepo?.branch ||
        pipeline.gitSource?.branch ||
        'main';

      // Prevent cross-pipeline Jenkinsfile path conflicts on same repository + branch + path
      const candidateTargets =
        isMb && pipeline.multibranchConfig
          ? (targetBranch
              ? [targetBranch]
              : pipeline.multibranchConfig.selectedBranches || ['main']
            ).map((b) => ({
              branch: b,
              jenkinsfilePath: normalizeJenkinsfilePath(
                pipeline.multibranchConfig?.branchConfigs?.[b]?.jenkinsfilePath || jfPath
              ),
            }))
          : [{ branch: singleBranchName, jenkinsfilePath: jfPath }];
      const crossConflicts = findPipelineJenkinsfileConflicts(
        {
          excludePipelineId: pipeline.id,
          repoUrl,
          targets: candidateTargets,
        },
        state.pipelines
      );
      if (crossConflicts.length > 0) {
        const first = crossConflicts[0];
        const msg = `Jenkinsfile path conflict: pipeline "${first.conflictingPipelineName}" already manages "${first.jenkinsfilePath}" on branch "${first.branch}" for this repository. Choose a different Application Directory or Jenkinsfile Path.`;
        addToast({ type: 'error', title: 'Jenkinsfile Path Conflict', description: msg });
        throw new Error(msg);
      }

      // Validate Python runtime version & mandatory Poetry version before dispatching
      const stagesToValidate =
        isMb && pipeline.multibranchConfig
          ? (targetBranch
              ? [targetBranch]
              : pipeline.multibranchConfig.selectedBranches
            ).flatMap((b) => pipeline.multibranchConfig?.branchConfigs[b]?.stages || [])
          : pipeline.stages;
      for (const st of stagesToValidate) {
        for (const step of st.steps || []) {
          if (step.enabled === false) continue;
          if (step.type.startsWith('Python')) {
            const pyVer = String(step.config?.pythonVersion || '').trim();
            if (pyVer) {
              const m = pyVer.match(/^(\d+)\.(\d+)(?:\.(\d+))?$/);
              if (!m || Number(m[1]) < 3) {
                const msg = `Invalid Python runtime version "${pyVer}". Specify a valid 3.x version (e.g. 3.10, 3.10.5, 3.12, 3.13).`;
                addToast({ type: 'error', title: 'Invalid Python Version', description: msg });
                throw new Error(msg);
              }
            }
          }
          if (
            step.type === 'PythonDependencyInstall' &&
            (step.config?.dependencyManager || 'pip') === 'Poetry' &&
            !String(step.config?.poetryVersion || '').trim()
          ) {
            const msg =
              'Poetry Version is mandatory when Poetry is selected in Python Dependency Installation (e.g. 1.1.13, 1.8.5, or 2.1.0).';
            addToast({ type: 'error', title: 'Missing Poetry Version', description: msg });
            throw new Error(msg);
          }
          if (step.type === 'ExecuteCommand' || step.type === 'RunCommand') {
            const cMode = step.config?.containerMode || 'default';
            if (cMode === 'existing' && !String(step.config?.existingContainerName || '').trim()) {
              const msg = `Step "${step.name}" requires an Existing Agent Container name.`;
              addToast({ type: 'error', title: 'Missing Container Name', description: msg });
              throw new Error(msg);
            }
            if (cMode === 'custom') {
              const cc = step.config?.customContainer;
              if (!String(cc?.name || '').trim() || !String(cc?.image || '').trim()) {
                const msg = `Step "${step.name}" requires both Container Name and Container Image for Custom Container mode.`;
                addToast({ type: 'error', title: 'Invalid Custom Container', description: msg });
                throw new Error(msg);
              }
            }
          }
        }
      }

      const branchesToValidate =
        isMb && pipeline.multibranchConfig
          ? targetBranch
            ? [targetBranch]
            : pipeline.multibranchConfig.selectedBranches || ['main']
          : [singleBranchName];
      for (const bName of branchesToValidate) {
        const podSpec = resolveDynamicKubernetesPodSpec(pipeline, bName);
        if (podSpec.validationErrors.length > 0) {
          const msg = `${isMb ? `Branch "${bName}": ` : ''}${podSpec.validationErrors[0]}`;
          addToast({ type: 'error', title: 'Invalid Container Configuration', description: msg });
          throw new Error(msg);
        }
      }

      // Build generated Jenkinsfile preview locally for instant YAML / Jenkinsfile tab visibility
      const nextVersion = (pipeline.currentConfigVersion || 0) + 1;
      const generatedMap = { ...(pipeline.generatedJenkinsfiles || {}) };
      if (isMb && pipeline.multibranchConfig) {
        const branchesToGen = targetBranch
          ? [targetBranch]
          : pipeline.multibranchConfig.selectedBranches;
        for (const b of branchesToGen) {
          const bCfg = pipeline.multibranchConfig.branchConfigs[b];
          if (bCfg) {
            const content = generateExecutableJenkinsfile(pipeline, b);
            generatedMap[b] = {
              branch: b,
              jenkinsfilePath: bCfg.jenkinsfilePath || jfPath,
              content,
              contentHash: String(content.length),
              status: 'Generated',
            };
          }
        }
      } else {
        const content = generateExecutableJenkinsfile(pipeline, singleBranchName);
        generatedMap[singleBranchName] = {
          branch: singleBranchName,
          jenkinsfilePath: jfPath,
          content,
          contentHash: String(content.length),
          status: 'Generated',
        };
      }

      const requestBody = {
        pipeline_name: pipeline.name,
        identifier: pipeline.identifier,
        pipeline_type: isMb ? 'Multibranch' : 'SingleBranch',
        repository_url: repoUrl.trim(),
        github_connection_id: githubConnId,
        jenkinsfile_path: jfPath,
        branch_configuration: isMb
          ? {
              applicationDirectory: appDir,
              selectedBranches: pipeline.multibranchConfig?.selectedBranches || ['main'],
              discoveredBranches: pipeline.multibranchConfig?.discoveredBranches || [],
              includePattern: pipeline.multibranchConfig?.includePattern || '*',
              excludePattern: pipeline.multibranchConfig?.excludePattern || '',
              futureBranchDiscovery: pipeline.multibranchConfig?.futureBranchDiscovery ?? true,
              futureBranchPatterns: pipeline.multibranchConfig?.futureBranchPatterns || [],
              defaultTemplateIds: pipeline.multibranchConfig?.defaultTemplateIds || [],
              globalSecurity: pipeline.multibranchConfig?.globalSecurity,
              containerization: pipeline.multibranchConfig?.containerization,
              sharedStages: pipeline.multibranchConfig?.sharedStages || [],
              branchConfigs: pipeline.multibranchConfig?.branchConfigs || {},
            }
          : {
              applicationDirectory: appDir,
              branch: singleBranchName,
              detectedBuildFile: pipeline.singleBranchRepo?.detectedBuildFile,
              detectedLanguage: pipeline.singleBranchRepo?.detectedLanguage,
              detectedBuildTool: pipeline.singleBranchRepo?.detectedBuildTool,
              detectedRuntime: pipeline.singleBranchRepo?.detectedRuntime,
            },
        trigger_configuration: {
          futureBranchDiscovery: pipeline.multibranchConfig?.futureBranchDiscovery ?? true,
          futureBranchPatterns: pipeline.multibranchConfig?.futureBranchPatterns || [],
        },
        pipeline_configuration: {
          description: pipeline.description,
          projectId: pipeline.projectId,
          orgId: pipeline.orgId,
          applicationType: pipeline.applicationType,
          applicationDirectory: appDir,
          agentMode: pipeline.agentMode || pipeline.agentConfig?.mode,
          agentConfig: pipeline.agentConfig,
          infraProvider: pipeline.infraProvider,
          infraAwsDefaults: pipeline.infraAwsDefaults,
          singleBranch: singleBranchName,
          detectedBuildFile: pipeline.singleBranchRepo?.detectedBuildFile,
          detectedLanguage: pipeline.singleBranchRepo?.detectedLanguage,
          detectedBuildTool: pipeline.singleBranchRepo?.detectedBuildTool,
          detectedRuntime: pipeline.singleBranchRepo?.detectedRuntime,
          tags: pipeline.tags,
          stages: pipeline.stages,
          variables: pipeline.variables,
          settings: pipeline.settings,
          currentConfigVersion: nextVersion,
          generatedJenkinsfiles: generatedMap,
          createdBy: pipeline.createdBy || actorName,
        },
        confirmed_overwrite_branches: confirmedOverwriteBranches,
        use_pull_request_for_protected: true,
        target_branch: targetBranch || null,
      };

      const isAlreadyOnBackend = Boolean(pipeline.backendSynced);
      const endpoint = isAlreadyOnBackend ? `/api/pipelines/${pipeline.id}` : '/api/pipelines';
      const method = isAlreadyOnBackend ? 'PUT' : 'POST';

      const accepted = await apiRequest<{
        pipeline: BackendPipelineResponse;
        task: PipelineCreationTaskView;
      }>(endpoint, {
        method,
        body: JSON.stringify(requestBody),
      });

      const syncedPipeline = mapBackendPipelineToUi(
        accepted.pipeline,
        activeProject.orgId,
        activeProject.id,
        actorName
      );
      syncedPipeline.generatedJenkinsfiles = generatedMap;

      setState((prev) => {
        const existsOld = prev.pipelines.some((p) => p.id === pipeline.id || p.id === syncedPipeline.id);
        return {
          ...prev,
          pipelines: existsOld
            ? prev.pipelines.map((p) =>
                p.id === pipeline.id || p.id === syncedPipeline.id ? syncedPipeline : p
              )
            : [syncedPipeline, ...prev.pipelines],
        };
      });

      setActivePipelineTask(accepted.task);
      subscribeToPipelineTask(accepted.task.id);
      logActivity('saved & dispatched Jenkins provisioning for', syncedPipeline.name, 'Pipeline');

      return {
        updatedPipeline: syncedPipeline,
        updatedJob: {
          id: syncedPipeline.jenkinsJobId || syncedPipeline.identifier,
          pipelineId: syncedPipeline.id,
          jobKind: isMb ? 'Multibranch' : 'Pipeline',
          parentJobName: syncedPipeline.jenkinsJobId || syncedPipeline.identifier,
          repoUrl,
          provider: 'GitHub',
          credentialsRef: githubConnId,
          branch: singleBranchName,
          includePattern: pipeline.multibranchConfig?.includePattern || '*',
          excludePattern: pipeline.multibranchConfig?.excludePattern || '',
          futureBranchDiscovery: pipeline.multibranchConfig?.futureBranchDiscovery ?? true,
          futureBranchPatterns: pipeline.multibranchConfig?.futureBranchPatterns || [],
          defaultJenkinsfilePath: jfPath,
          lastIndexedAt: new Date().toISOString(),
          indexingStatus: 'Indexed',
          childJobs: [],
          committedHashes: {},
          indexingLog: ['Dispatched to backend Celery provisioning worker.'],
        },
        conflicts: [],
        committedCount: isMb ? pipeline.multibranchConfig?.selectedBranches.length || 1 : 1,
        skippedUnchangedCount: 0,
        versionCreated: nextVersion,
      };
    },
    [
      activeProject.id,
      activeProject.orgId,
      actorName,
      addToast,
      githubConnections,
      logActivity,
      state.pipelines,
      subscribeToPipelineTask,
    ]
  );

  // Backward-compatible wrapper while firing real async backend save
  const saveAndProvisionPipeline = useCallback(
    (
      pipeline: Pipeline,
      confirmedOverwriteBranches: string[] = [],
      targetBranch?: string
    ): ProvisioningPipelineResult => {
      saveAndProvisionPipelineAsync(pipeline, confirmedOverwriteBranches, targetBranch).catch(
        (err: any) => {
          addToast({
            type: 'error',
            title: 'Save Failed',
            description: err?.message || 'Unable to save pipeline to backend.',
          });
        }
      );

      return {
        updatedPipeline: { ...pipeline, updatedAt: new Date().toISOString() },
        updatedJob: {
          id: pipeline.identifier,
          pipelineId: pipeline.id,
          jobKind: pipeline.multibranchConfig ? 'Multibranch' : 'Pipeline',
          parentJobName: pipeline.identifier,
          repoUrl:
            pipeline.multibranchConfig?.repoUrl ||
            pipeline.singleBranchRepo?.repoUrl ||
            pipeline.gitSource?.repoUrl ||
            '',
          provider: 'GitHub',
          credentialsRef: '',
          includePattern: '*',
          excludePattern: '',
          futureBranchDiscovery: true,
          futureBranchPatterns: [],
          defaultJenkinsfilePath: 'Jenkinsfile',
          lastIndexedAt: new Date().toISOString(),
          indexingStatus: 'WaitingCommit',
          childJobs: [],
          committedHashes: {},
          indexingLog: [],
        },
        conflicts: [],
        committedCount: 0,
        skippedUnchangedCount: 0,
        versionCreated: (pipeline.currentConfigVersion || 0) + 1,
      };
    },
    [addToast, saveAndProvisionPipelineAsync]
  );

  const deletePipeline = useCallback(
    (pipelineId: string) => {
      const target = state.pipelines.find((p) => p.id === pipelineId);
      if (target?.backendSynced) {
        apiRequest(`/api/pipelines/${pipelineId}`, { method: 'DELETE' }).catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Delete Failed',
            description: err?.message || 'Unable to remove pipeline from backend.',
          });
        });
      }
      setState((prev) => ({
        ...prev,
        pipelines: prev.pipelines.filter((p) => p.id !== pipelineId),
      }));
      if (target) {
        logActivity('deleted pipeline', target.name, 'Pipeline');
        addToast({ type: 'info', title: 'Pipeline Deleted', description: target.name });
      }
    },
    [addToast, logActivity, state.pipelines]
  );

  const reindexMultibranchPipeline = useCallback(
    (pipelineId: string, simulatedNewBranch?: string) => {
      const target = state.pipelines.find((p) => p.id === pipelineId);
      if (!target || !target.multibranchConfig) return;
      const existingJob = (state.jenkinsJobs || []).find((j) => j.pipelineId === pipelineId);
      const { updatedPipeline, updatedJob } = triggerJenkinsReindex(
        target,
        existingJob,
        simulatedNewBranch,
        state.stageTemplates || []
      );
      saveAndProvisionPipelineAsync(updatedPipeline).catch(() => {});
      setState((prev) => ({
        ...prev,
        pipelines: prev.pipelines.map((p) => (p.id === pipelineId ? updatedPipeline : p)),
        jenkinsJobs: (prev.jenkinsJobs || []).some((j) => j.id === updatedJob.id)
          ? (prev.jenkinsJobs || []).map((j) => (j.id === updatedJob.id ? updatedJob : j))
          : [updatedJob, ...(prev.jenkinsJobs || [])],
      }));
    },
    [saveAndProvisionPipelineAsync, state.jenkinsJobs, state.pipelines, state.stageTemplates]
  );

  const clonePipeline = useCallback(
    (pipelineId: string): Pipeline | null => {
      const source = state.pipelines.find((p) => p.id === pipelineId);
      if (!source) return null;
      const clonedName = `${source.name}-copy`;
      const cloned: Pipeline = {
        ...JSON.parse(JSON.stringify(source)),
        id: createId('pipe'),
        backendSynced: false,
        name: clonedName,
        identifier: slugifyIdentifier(clonedName) + '_' + Math.random().toString(36).slice(2, 5),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastSavedAt: new Date().toISOString(),
      };
      setState((prev) => ({
        ...prev,
        pipelines: [cloned, ...prev.pipelines],
      }));
      addToast({ type: 'success', title: 'Pipeline Cloned', description: `Created draft ${cloned.name}` });
      return cloned;
    },
    [addToast, state.pipelines]
  );

  const savePipelineAsTemplate = useCallback(
    (pipeline: Pipeline, category: PipelineTemplate['category']) => {
      const template: PipelineTemplate = {
        id: createId('tpl'),
        name: `${pipeline.name} Template`,
        identifier: slugifyIdentifier(`${pipeline.name}_tpl`),
        category,
        description: pipeline.description || `Reusable template derived from ${pipeline.name}.`,
        version: '1.0.0',
        usageCount: 0,
        isBuiltIn: false,
        stages: JSON.parse(JSON.stringify(pipeline.stages)),
        variables: JSON.parse(JSON.stringify(pipeline.variables)),
      };
      setState((prev) => ({
        ...prev,
        templates: [template, ...prev.templates],
      }));
      addToast({
        type: 'success',
        title: 'Template Saved',
        description: `${template.name} is now available in Templates.`,
      });
    },
    [addToast]
  );

  const createStageTemplate = useCallback(
    (params: {
      name: string;
      description: string;
      applicationType?: ApplicationType;
      infraProvider?: InfraProvider;
    }): StageTemplate => {
      const created = createEmptyStageTemplate(params);
      setState((prev) => ({
        ...prev,
        stageTemplates: [created, ...(prev.stageTemplates || [])],
      }));
      apiRequest<StageTemplate>('/api/stage-templates', {
        method: 'POST',
        body: JSON.stringify({
          name: created.name,
          identifier: created.identifier,
          description: created.description,
          application_type: created.applicationType || 'WebApplication',
          infra_provider: created.infraProvider || null,
          stages: created.stages,
        }),
      })
        .then((saved) => {
          setState((prev) => ({
            ...prev,
            stageTemplates: (prev.stageTemplates || []).map((t) =>
              t.id === created.id ? saved : t
            ),
          }));
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Stage Template Sync Failed',
            description: err?.message || 'Unable to save template to PostgreSQL.',
          });
        });
      logActivity('created stage template', created.name, 'Template');
      addToast({
        type: 'success',
        title: 'Stage Template Created',
        description: `Folder "${created.name}" is ready for adding stages.`,
      });
      return created;
    },
    [addToast, logActivity]
  );

  const upsertStageTemplate = useCallback(
    (template: StageTemplate): StageTemplate => {
      const nowIso = new Date().toISOString();
      const existing = (state.stageTemplates || []).find((t) => t.id === template.id);
      const saved: StageTemplate = existing
        ? {
            ...JSON.parse(JSON.stringify(template)),
            identifier: slugifyIdentifier(template.name),
            updatedAt: nowIso,
          }
        : {
            ...JSON.parse(JSON.stringify(template)),
            identifier: slugifyIdentifier(template.name),
            createdAt: template.createdAt || nowIso,
            updatedAt: nowIso,
          };

      setState((prev) => {
        const list = prev.stageTemplates || [];
        const exists = list.some((t) => t.id === saved.id);
        return {
          ...prev,
          stageTemplates: exists
            ? list.map((t) => (t.id === saved.id ? saved : t))
            : [saved, ...list],
        };
      });

      const method = existing ? 'PUT' : 'POST';
      const url = existing ? `/api/stage-templates/${saved.id}` : '/api/stage-templates';
      apiRequest<StageTemplate>(url, {
        method,
        body: JSON.stringify({
          name: saved.name,
          identifier: saved.identifier,
          description: saved.description,
          application_type: saved.applicationType || 'WebApplication',
          infra_provider: saved.infraProvider || null,
          stages: saved.stages,
        }),
      }).catch((err: any) => {
        addToast({
          type: 'error',
          title: 'Stage Template Sync Failed',
          description: err?.message || 'Unable to persist template changes.',
        });
      });

      addToast({
        type: 'success',
        title: existing ? 'Stage Template Saved' : 'Stage Template Created',
        description: `${saved.name} (${saved.stages.length} stage${saved.stages.length === 1 ? '' : 's'}) saved.`,
      });
      return saved;
    },
    [addToast, state.stageTemplates]
  );

  const renameStageTemplate = useCallback(
    (templateId: string, name: string, description?: string): StageTemplate | null => {
      const existing = (state.stageTemplates || []).find((t) => t.id === templateId);
      if (!existing || !name.trim()) return null;
      const updated: StageTemplate = {
        ...existing,
        name: name.trim(),
        identifier: slugifyIdentifier(name.trim()),
        description: description !== undefined ? description.trim() : existing.description,
        updatedAt: new Date().toISOString(),
      };
      return upsertStageTemplate(updated);
    },
    [state.stageTemplates, upsertStageTemplate]
  );

  const duplicateStageTemplate = useCallback(
    (templateId: string): StageTemplate | null => {
      const source = (state.stageTemplates || []).find((t) => t.id === templateId);
      if (!source) return null;
      const copyName = `${source.name} (Copy)`;
      const copy: StageTemplate = {
        ...JSON.parse(JSON.stringify(source)),
        id: createId('stpl'),
        name: copyName,
        identifier: slugifyIdentifier(copyName),
        stages: cloneStagesForImport(source),
        isBuiltIn: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      return upsertStageTemplate(copy);
    },
    [state.stageTemplates, upsertStageTemplate]
  );

  const deleteStageTemplate = useCallback(
    (templateId: string) => {
      const target = (state.stageTemplates || []).find((t) => t.id === templateId);
      setState((prev) => ({
        ...prev,
        stageTemplates: (prev.stageTemplates || []).filter((t) => t.id !== templateId),
      }));
      apiRequest(`/api/stage-templates/${templateId}`, { method: 'DELETE' }).catch(() => {});
      if (target) {
        addToast({ type: 'info', title: 'Stage Template Deleted', description: target.name });
      }
    },
    [addToast, state.stageTemplates]
  );

  const startExecution = useCallback(
    async (
      pipeline: Pipeline,
      payload: RunPipelinePayload
    ): Promise<PipelineExecution | null> => {
      if (!pipeline.backendSynced) {
        addToast({
          type: 'warning',
          title: 'Save Pipeline Before Running',
          description: 'Save the pipeline first so Jenkins job & Jenkinsfile are provisioned.',
        });
        return null;
      }

      const paramObj: Record<string, string> = {};
      for (const kv of payload.runtimeVariables) {
        if (kv.key.trim()) paramObj[kv.key.trim()] = kv.value;
      }
      if (payload.environment) paramObj.ENVIRONMENT = payload.environment;
      if (payload.namespace) paramObj.NAMESPACE = payload.namespace;

      try {
        const res = await apiRequest<{
          execution_id: string;
          pipeline_id: string;
          branch: string;
          queue_id: string;
          status: string;
        }>(`/api/pipelines/${pipeline.id}/run`, {
          method: 'POST',
          body: JSON.stringify({
            branch: payload.branch,
            parameters: paramObj,
          }),
        });

        const newExec: PipelineExecution = {
          id: res.execution_id,
          executionNumber: state.executions.reduce((m, e) => Math.max(m, e.executionNumber), 0) + 1,
          pipelineId: pipeline.id,
          pipelineName: pipeline.name,
          projectId: pipeline.projectId,
          status: 'Running',
          triggerType: payload.triggerType || 'Manual',
          triggeredBy: actorName,
          branch: payload.branch,
          commitId: payload.commitId || 'HEAD',
          commitMessage: `Jenkins build queued (#${res.queue_id})`,
          environment: payload.environment,
          namespace: payload.namespace,
          dryRun: payload.dryRun,
          runtimeVariables: payload.runtimeVariables,
          startedAt: new Date().toISOString(),
          durationMs: 0,
          stages: [],
        };

        setState((prev) => ({
          ...prev,
          executions: [newExec, ...prev.executions],
        }));

        logActivity(`triggered Jenkins run on ${payload.branch} for`, pipeline.name, 'Execution');
        addToast({
          type: 'success',
          title: 'Jenkins Build Dispatched',
          description: `Queued ${pipeline.name} (${payload.branch}) on your dedicated Jenkins instance.`,
        });
        return newExec;
      } catch (err: any) {
        addToast({
          type: 'error',
          title: 'Failed to Trigger Jenkins Build',
          description: err?.message || 'Unable to trigger pipeline run.',
        });
        return null;
      }
    },
    [actorName, addToast, logActivity, state.executions]
  );

  const abortExecution = useCallback(
    async (executionId: string) => {
      const exec = state.executions.find((e) => e.id === executionId);
      if (!exec) return;
      try {
        await apiRequest(
          `/api/pipelines/${exec.pipelineId}/builds/${exec.executionNumber}/abort?branch=${encodeURIComponent(exec.branch)}`,
          { method: 'POST' }
        );
        setState((prev) => ({
          ...prev,
          executions: prev.executions.map((e) =>
            e.id === executionId
              ? { ...e, status: 'Aborted', endedAt: new Date().toISOString() }
              : e
          ),
        }));
        addToast({
          type: 'warning',
          title: 'Execution Aborted',
          description: 'Abort signal sent to Jenkins.',
        });
      } catch (err: any) {
        addToast({
          type: 'error',
          title: 'Abort Request Failed',
          description: err?.message || 'Unable to abort build on Jenkins.',
        });
      }
    },
    [addToast, state.executions]
  );

  const approveExecutionStep = useCallback(
    async (executionId: string, approved: boolean, comment?: string, stageName?: string) => {
      const exec = state.executions.find((e) => e.id === executionId);
      if (!exec) return;
      const action = approved ? 'approve' : 'reject';
      try {
        const res = await apiRequest<{ approval?: any }>(
          `/api/pipelines/${exec.pipelineId}/builds/${exec.executionNumber}/approvals/${action}?branch=${encodeURIComponent(exec.branch)}`,
          {
            method: 'POST',
            body: JSON.stringify({
              stage_name: stageName || null,
              comment: (comment || '').trim(),
            }),
          }
        );
        const approvalStatus = String(res?.approval?.status || '');
        if (approvalStatus === 'Approved' || approvalStatus === 'Rejected') {
          setState((prev) => ({
            ...prev,
            executions: prev.executions.map((e) =>
              e.id === executionId
                ? {
                    ...e,
                    status: approvalStatus === 'Rejected' ? 'Aborted' : 'Running',
                  }
                : e
            ),
          }));
        }
        addToast({
          type: approved ? 'success' : 'warning',
          title: approved
            ? approvalStatus === 'WaitingApproval'
              ? 'Approval Recorded (Awaiting Remaining Quorum)'
              : 'Build Approved & Resumed in Jenkins'
            : 'Build Approval Rejected',
          description:
            approvalStatus === 'WaitingApproval'
              ? `${res?.approval?.approved_count || 1} of ${res?.approval?.required_approvals || 1} approvals collected.`
              : `Decision submitted to Jenkins build #${exec.executionNumber}.`,
        });
      } catch (err: any) {
        addToast({
          type: 'error',
          title: 'Approval Action Failed',
          description: err?.detail || err?.message || 'Unable to submit approval decision.',
        });
        throw err;
      }
    },
    [addToast, state.executions]
  );

  const upsertConnector = useCallback(
    (connector: Connector) => {
      setState((prev) => {
        const exists = prev.connectors.some((c) => c.id === connector.id);
        const next = {
          ...prev,
          connectors: exists
            ? prev.connectors.map((c) => (c.id === connector.id ? connector : c))
            : [connector, ...prev.connectors],
        };
        persistWorkspacePatch(next);
        return next;
      });
      logActivity('configured connector', connector.name, 'Connector');
      addToast({ type: 'success', title: 'Connector Saved', description: `${connector.name} (${connector.type})` });
    },
    [addToast, logActivity, persistWorkspacePatch]
  );

  const deleteConnector = useCallback(
    (connectorId: string) => {
      const target = state.connectors.find((c) => c.id === connectorId);
      if (target && (target.type === 'EmailSMTP' || target.type === 'MicrosoftTeams')) {
        void apiRequest(`/api/connectors/notifications/${connectorId}`, { method: 'DELETE' })
          .then(() => {
            void refreshNotificationConnectors();
            addToast({ type: 'info', title: 'Notification Connector Removed' });
          })
          .catch((err: any) => {
            addToast({
              type: 'error',
              title: 'Delete Failed',
              description: err?.detail || err?.message || 'Unable to delete notification connector.',
            });
          });
        return;
      }
      setState((prev) => {
        const next = { ...prev, connectors: prev.connectors.filter((c) => c.id !== connectorId) };
        persistWorkspacePatch(next);
        return next;
      });
      addToast({ type: 'info', title: 'Connector Removed' });
    },
    [addToast, persistWorkspacePatch, refreshNotificationConnectors, state.connectors]
  );

  const upsertSecret = useCallback(
    (secret: SecretItem) => {
      setState((prev) => {
        const exists = prev.secrets.some((s) => s.id === secret.id);
        const next = {
          ...prev,
          secrets: exists
            ? prev.secrets.map((s) => (s.id === secret.id ? secret : s))
            : [secret, ...prev.secrets],
        };
        persistWorkspacePatch(next);
        return next;
      });
      logActivity('updated secret', secret.identifier, 'Secret');
      addToast({ type: 'success', title: 'Secret Saved', description: secret.name });
    },
    [addToast, logActivity, persistWorkspacePatch]
  );

  const deleteSecret = useCallback(
    (secretId: string) => {
      setState((prev) => {
        const next = { ...prev, secrets: prev.secrets.filter((s) => s.id !== secretId) };
        persistWorkspacePatch(next);
        return next;
      });
      addToast({ type: 'info', title: 'Secret Deleted' });
    },
    [addToast, persistWorkspacePatch]
  );

  const upsertTrigger = useCallback(
    (trigger: TriggerItem) => {
      setState((prev) => {
        const exists = prev.triggers.some((t) => t.id === trigger.id);
        const next = {
          ...prev,
          triggers: exists
            ? prev.triggers.map((t) => (t.id === trigger.id ? trigger : t))
            : [trigger, ...prev.triggers],
        };
        persistWorkspacePatch(next);
        return next;
      });
      logActivity('updated trigger', trigger.name, 'Trigger');
      addToast({ type: 'success', title: 'Trigger Saved', description: trigger.name });
    },
    [addToast, logActivity, persistWorkspacePatch]
  );

  const deleteTrigger = useCallback(
    (triggerId: string) => {
      setState((prev) => {
        const next = { ...prev, triggers: prev.triggers.filter((t) => t.id !== triggerId) };
        persistWorkspacePatch(next);
        return next;
      });
      addToast({ type: 'info', title: 'Trigger Deleted' });
    },
    [addToast, persistWorkspacePatch]
  );

  const upsertEnvironment = useCallback(
    (env: EnvironmentItem) => {
      setState((prev) => {
        const exists = prev.environments.some((e) => e.id === env.id);
        const next = {
          ...prev,
          environments: exists
            ? prev.environments.map((e) => (e.id === env.id ? env : e))
            : [...prev.environments, env],
        };
        persistWorkspacePatch(next);
        return next;
      });
      addToast({ type: 'success', title: 'Environment Saved', description: env.name });
    },
    [addToast, persistWorkspacePatch]
  );

  const upsertInfrastructure = useCallback(
    (infra: InfrastructureItem) => {
      setState((prev) => {
        const exists = prev.infrastructures.some((i) => i.id === infra.id);
        const next = {
          ...prev,
          infrastructures: exists
            ? prev.infrastructures.map((i) => (i.id === infra.id ? infra : i))
            : [infra, ...prev.infrastructures],
        };
        persistWorkspacePatch(next);
        return next;
      });
      logActivity('configured infrastructure', infra.name, 'Infrastructure');
      addToast({ type: 'success', title: 'Infrastructure Saved', description: infra.name });
    },
    [addToast, logActivity, persistWorkspacePatch]
  );

  const deleteInfrastructure = useCallback(
    (infraId: string) => {
      setState((prev) => {
        const next = {
          ...prev,
          infrastructures: prev.infrastructures.filter((i) => i.id !== infraId),
        };
        persistWorkspacePatch(next);
        return next;
      });
      addToast({ type: 'info', title: 'Infrastructure Deleted' });
    },
    [addToast, persistWorkspacePatch]
  );

  const addRepository = useCallback(
    (repo: RepositoryItem) => {
      setState((prev) => ({
        ...prev,
        repositories: [repo, ...prev.repositories],
      }));
      addToast({ type: 'success', title: 'Repository Added', description: repo.fullName });
    },
    [addToast]
  );

  const updateProjectSettings = useCallback(
    (projectId: string, patch: Partial<PlatformState['projects'][number]>) => {
      setState((prev) => {
        const next = {
          ...prev,
          projects: prev.projects.map((p) => (p.id === projectId ? { ...p, ...patch } : p)),
        };
        persistWorkspacePatch(next);
        return next;
      });
      addToast({ type: 'success', title: 'Project Settings Saved' });
    },
    [addToast, persistWorkspacePatch]
  );

  const resetAllData = useCallback(() => {
    refreshWorkspaceData();
  }, [refreshWorkspaceData]);

  return (
    <AppContext.Provider
      value={{
        state,
        activeProject,
        setActiveProjectId,
        toasts,
        addToast,
        dismissToast,
        githubConnections,
        refreshGithubConnections,
        notificationConnectors,
        refreshNotificationConnectors,
        syncNotificationConnectorToJenkins,
        createGithubConnection,
        testGithubConnection,
        deleteGithubConnection,
        activePipelineTask,
        retryActivePipelineTask,
        dismissPipelineTask,
        refreshWorkspaceData,
        isCreateWizardOpen,
        setCreateWizardOpen,
        runModalPipeline,
        runModalBranch,
        openRunModal: (p, branch) => {
          setRunModalPipeline(p);
          setRunModalBranch(branch || null);
        },
        closeRunModal: () => {
          setRunModalPipeline(null);
          setRunModalBranch(null);
        },
        createPipeline,
        updatePipeline,
        saveAndProvisionPipeline,
        saveAndProvisionPipelineAsync,
        deletePipeline,
        clonePipeline,
        savePipelineAsTemplate,
        createStageTemplate,
        upsertStageTemplate,
        renameStageTemplate,
        duplicateStageTemplate,
        deleteStageTemplate,
        reindexMultibranchPipeline,
        startExecution,
        abortExecution,
        approveExecutionStep,
        upsertConnector,
        deleteConnector,
        upsertSecret,
        deleteSecret,
        upsertTrigger,
        deleteTrigger,
        upsertEnvironment,
        upsertInfrastructure,
        deleteInfrastructure,
        addRepository,
        updateProjectSettings,
        resetAllData,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
