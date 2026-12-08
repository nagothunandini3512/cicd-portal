import {
  ActivityEvent,
  ArtifactItem,
  Connector,
  DelegateItem,
  EnvironmentItem,
  InfrastructureItem,
  JenkinsMultibranchJob,
  Pipeline,
  PipelineExecution,
  PipelineTemplate,
  ProjectInfo,
  RepositoryItem,
  SecretItem,
  StageTemplate,
  TriggerItem,
} from '../types/cicd';

export interface PlatformState {
  projects: ProjectInfo[];
  activeProjectId: string;
  pipelines: Pipeline[];
  executions: PipelineExecution[];
  connectors: Connector[];
  secrets: SecretItem[];
  triggers: TriggerItem[];
  environments: EnvironmentItem[];
  infrastructures: InfrastructureItem[];
  repositories: RepositoryItem[];
  artifacts: ArtifactItem[];
  templates: PipelineTemplate[];
  stageTemplates: StageTemplate[];
  delegates: DelegateItem[];
  activities: ActivityEvent[];
  jenkinsJobs: JenkinsMultibranchJob[];
}

export function createEmptyProject(params?: {
  orgName?: string;
  ownerName?: string;
  ownerEmail?: string;
}): ProjectInfo {
  const orgName = params?.orgName?.trim() || 'Default Organization';
  const orgId = orgName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'default_org';
  const ownerName = params?.ownerName?.trim() || 'Tenant Admin';
  const ownerEmail = params?.ownerEmail?.trim() || '';

  return {
    id: 'default_project',
    name: 'Default Project',
    identifier: 'default_project',
    orgId,
    orgName,
    description: 'Primary tenant CI/CD & GitOps workspace.',
    defaultBranch: 'main',
    gitSyncEnabled: false,
    members: ownerEmail
      ? [{ name: ownerName, email: ownerEmail, role: 'Project Admin' }]
      : [],
  };
}

export function getInitialState(params?: {
  orgName?: string;
  ownerName?: string;
  ownerEmail?: string;
}): PlatformState {
  const defaultProject = createEmptyProject(params);
  return {
    projects: [defaultProject],
    activeProjectId: defaultProject.id,
    pipelines: [],
    executions: [],
    connectors: [],
    secrets: [],
    triggers: [],
    environments: [],
    infrastructures: [],
    repositories: [],
    artifacts: [],
    templates: [],
    stageTemplates: [],
    delegates: [],
    activities: [],
    jenkinsJobs: [],
  };
}
