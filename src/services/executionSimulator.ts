import {
  ArtifactItem,
  BranchPublishedArtifact,
  ExecutionStageRun,
  ExecutionStepRun,
  JenkinsMultibranchJob,
  KeyValuePair,
  LogEntry,
  Pipeline,
  PipelineExecution,
  PipelineStep,
  SonarQubeBranchResult,
} from '../types/cicd';
import { generateStepCommandPreview } from '../utils/commandGenerator';
import { resolveNexusRepoUrl } from '../utils/nexusUrl';
import { createId } from '../utils/formatters';
import {
  buildExecutionConfigSnapshot,
  getEffectiveBranchStages,
} from './jenkinsMultibranchService';

function nowLogTime(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
}

export function generateStepLogs(
  step: PipelineStep,
  branch: string,
  _commitId: string,
  environment: string,
  namespace: string,
  dryRun: boolean,
  pipeline?: Pipeline
): LogEntry[] {
  const t = nowLogTime();
  const prefix = dryRun ? '[DRY-RUN] ' : '';
  const c = step.config;
  const preview = generateStepCommandPreview(step);
  const mb = pipeline?.multibranchConfig;
  const branchCfg = mb?.branchConfigs[branch];

  if (branchCfg && step.category && ['Java', 'Python', 'Node.js'].includes(step.category)) {
    return [
      {
        timestamp: t,
        level: 'INFO',
        message: `${prefix}Branch "${branch}" resolved: ${branchCfg.language} (${branchCfg.buildTool} ${branchCfg.runtimeVersion}) | dir=${branchCfg.workingDirectory || '.'}`,
      },
      {
        timestamp: t,
        level: 'CMD',
        message: `${prefix}${branchCfg.buildCommand}`,
      },
      {
        timestamp: t,
        level: 'CMD',
        message: `${prefix}${branchCfg.testCommand}`,
      },
      {
        timestamp: t,
        level: 'SUCCESS',
        message: `Branch build & test completed cleanly for "${branch}".`,
      },
    ];
  }

  if (step.type === 'TrivyFSScan' || step.type === 'TrivyImageScan') {
    const scanType = c.scanType || (step.type === 'TrivyImageScan' ? 'image' : 'fs');
    const reportName = c.reportName || `trivy-${scanType}-report.html`;
    return [
      { timestamp: t, level: 'CMD', message: `${prefix}${preview.command}` },
      { timestamp: t, level: 'INFO', message: `Generated Trivy table report: ${reportName}` },
      { timestamp: t, level: 'SUCCESS', message: `Trivy ${scanType} scan completed cleanly.` },
    ];
  }

  if (
    step.type === 'ManualApproval' ||
    step.type === 'EnvironmentApproval' ||
    step.type === 'DeploymentApproval'
  ) {
    return [
      {
        timestamp: t,
        level: 'INFO',
        message: `Approval "${c.approvalName || step.name}" requested from: ${(
          c.approvers || ['Platform SRE Lead']
        ).join(', ')}`,
      },
      {
        timestamp: t,
        level: 'INFO',
        message: `Message: ${c.approvalMessage || 'Confirm release readiness.'}`,
      },
    ];
  }

  const logs: LogEntry[] = [
    { timestamp: t, level: 'CMD', message: `${prefix}${preview.command}` },
  ];

  if (step.type === 'MavenBuild') {
    logs.push({
      timestamp: t,
      level: 'INFO',
      message: `Maven ${c.mavenVersion || '3.9.6'} | JDK ${c.jdkVersion || '21'} | dir=${
        c.workingDirectory || '.'
      }`,
    });
    logs.push({
      timestamp: t,
      level: 'SUCCESS',
      message: `[INFO] BUILD SUCCESS — Executed goals: ${(
        c.mavenGoals || ['clean', 'test', 'package']
      ).join(' ')}`,
    });
    return logs;
  }

  if (step.type === 'MavenDeployNexus' || step.type === 'GradlePublishNexus') {
    const pub = branchCfg?.artifactPublishing;
    logs.push({
      timestamp: t,
      level: 'INFO',
      message: `Nexus Connector=${pub?.connectorRef || c.connectorRef || 'nexus_releases'} | Repo=${
        pub?.repositoryName || c.nexusRepo || 'maven-releases'
      } | Credentials masked.`,
    });
    logs.push({
      timestamp: t,
      level: 'SUCCESS',
      message: `Artifact deployed to Nexus repository cleanly.`,
    });
    return logs;
  }

  if (step.type === 'SonarQubeScan' || step.type === 'QualityGate') {
    logs.push({
      timestamp: t,
      level: 'INFO',
      message: `Connector=${c.connectorRef || 'sonarqube_prod'} | projectKey=${
        c.projectKey || 'my-service-key'
      }`,
    });
    logs.push({
      timestamp: t,
      level: 'SUCCESS',
      message:
        step.type === 'QualityGate'
          ? `Quality Gate status: PASSED (Coverage: 89.2%).`
          : `SonarQube scan uploaded cleanly.`,
    });
    return logs;
  }

  if (step.type === 'DockerBuildAndTag' || step.type === 'DockerPush') {
    const tag = branchCfg?.dockerImageTag || c.imageTag || '1.0';
    logs.push({
      timestamp: t,
      level: 'INFO',
      message: `Image=${mb?.containerization.imageName || c.imageName || 'myapp'}:${tag}${
        step.type === 'DockerPush'
          ? ` | Registry=${mb?.containerization.registryUrl || c.registryUrl || 'registry.example.com'}`
          : ''
      }`,
    });
    logs.push({ timestamp: t, level: 'SUCCESS', message: `${step.name} completed cleanly.` });
    return logs;
  }

  if (
    step.type === 'KubernetesDeploy' ||
    step.type === 'HelmDeploy' ||
    step.type === 'ArgoCDSync' ||
    step.type === 'KubernetesApply'
  ) {
    logs.push({
      timestamp: t,
      level: 'INFO',
      message: `Environment=${environment} | Namespace=${
        namespace || c.namespace || 'default'
      } | Branch=${branch}`,
    });
    logs.push({ timestamp: t, level: 'SUCCESS', message: `Rollout / Sync converged cleanly.` });
    return logs;
  }

  if (preview.notes) {
    logs.push({ timestamp: t, level: 'INFO', message: preview.notes });
  }
  logs.push({ timestamp: t, level: 'SUCCESS', message: `Step "${step.name}" completed cleanly.` });
  return logs;
}

export function buildInitialExecution(
  pipeline: Pipeline,
  executionNumber: number,
  params: {
    branch: string;
    commitId: string;
    environment: string;
    namespace: string;
    dryRun: boolean;
    runtimeVariables: KeyValuePair[];
    triggerType: PipelineExecution['triggerType'];
    triggeredBy: string;
    jenkinsJob?: JenkinsMultibranchJob;
  }
): PipelineExecution {
  const configSnapshot = buildExecutionConfigSnapshot(
    pipeline,
    params.branch,
    executionNumber,
    params.jenkinsJob
  );

  const effectiveStages = getEffectiveBranchStages(pipeline, params.branch);

  const stages: ExecutionStageRun[] = effectiveStages.map((stage) => ({
    stageId: stage.id,
    stageName: stage.name,
    stageType: stage.type,
    status: 'Pending',
    steps: stage.steps.map((step): ExecutionStepRun => ({
      stepId: step.id,
      stepName: step.name,
      stepType: step.type,
      category: step.category,
      status: 'Pending',
      inputs: {
        branch: params.branch,
        environment: params.environment,
        namespace: params.namespace,
        ...(configSnapshot.resolvedLanguage ? { language: configSnapshot.resolvedLanguage } : {}),
        ...(configSnapshot.resolvedBuildTool ? { buildTool: configSnapshot.resolvedBuildTool } : {}),
        ...Object.fromEntries(
          Object.entries(step.config)
            .filter(([, v]) => v !== undefined && v !== '' && typeof v !== 'object')
            .slice(0, 4)
            .map(([k, v]) => [k, String(v)])
        ),
      },
      outputs: {},
      logs: [],
    })),
  }));

  return {
    id: createId('exec'),
    executionNumber,
    pipelineId: pipeline.id,
    pipelineName: pipeline.name,
    projectId: pipeline.projectId,
    status: 'Running',
    triggerType: params.triggerType,
    triggeredBy: params.triggeredBy,
    branch: params.branch,
    commitId: params.commitId,
    commitMessage: `Triggered ${params.triggerType.toLowerCase()} run on ${params.branch}`,
    environment: params.environment,
    namespace: params.namespace,
    dryRun: params.dryRun,
    runtimeVariables: params.runtimeVariables,
    startedAt: new Date().toISOString(),
    durationMs: 0,
    stages,
    configSnapshot,
  };
}

function hashSeed(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) >>> 0;
  }
  return h;
}

export function generateBranchSonarResult(
  step: PipelineStep,
  pipeline: Pipeline,
  branch: string,
  executionId: string,
  executionNumber: number
): SonarQubeBranchResult | null {
  if (step.type !== 'SonarQubeScan' && step.type !== 'QualityGate') {
    return null;
  }
  const seed = hashSeed(`${pipeline.id}:${branch}:${executionNumber}`);
  const safeSlug = branch.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase();
  const projectKey =
    step.config.projectKey ||
    pipeline.multibranchConfig?.globalSecurity.sonarQubeProjectKeyPrefix
      ? `${pipeline.multibranchConfig?.globalSecurity.sonarQubeProjectKeyPrefix || pipeline.identifier}-${safeSlug}`
      : `${pipeline.identifier}-${safeSlug}`;

  const bugs = seed % 3; // 0..2
  const vulnerabilities = seed % 5 === 0 ? 1 : 0;
  const codeSmells = 2 + (seed % 11);
  const coverage = Number((82.5 + ((seed % 140) / 10)).toFixed(1)); // 82.5..96.4
  const duplications = Number((0.4 + ((seed % 28) / 10)).toFixed(1));
  const linesOfCode = 3200 + (seed % 9400);
  const qualityGate: 'PASSED' | 'FAILED' =
    vulnerabilities > 0 && step.config.failOnQualityGateError !== false ? 'FAILED' : 'PASSED';

  return {
    projectKey,
    projectName: step.config.projectName || `${pipeline.name} (${branch})`,
    branch,
    qualityGate,
    bugs,
    vulnerabilities,
    codeSmells,
    coverage,
    duplications,
    linesOfCode,
    reliabilityRating: bugs === 0 ? 'A' : 'B',
    securityRating: vulnerabilities === 0 ? 'A' : 'B',
    maintainabilityRating: codeSmells <= 6 ? 'A' : 'B',
    analyzedAt: new Date().toISOString(),
    executionId,
    executionNumber,
  };
}

export function generateBranchArtifactFromStep(
  step: PipelineStep,
  pipeline: Pipeline,
  branch: string,
  executionId: string,
  executionNumber: number
): { branchArtifact: BranchPublishedArtifact; catalogArtifact: ArtifactItem } | null {
  const c = step.config;
  const mb = pipeline.multibranchConfig;
  const branchCfg = mb?.branchConfigs[branch];
  const branchSlug = branch.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase();
  const nowIso = new Date().toISOString();
  const digest = `sha256:${hashSeed(`${pipeline.id}:${branch}:${step.id}:${executionNumber}`).toString(16).padStart(12, 'a')}f91c82b0`;

  let name = '';
  let version = '';
  let artifactType = '';
  let repository = '';
  let registryType: ArtifactItem['registryType'] = 'Nexus Maven';
  let pullCommand = '';
  let size = '28.4 MB';

  switch (step.type) {
    case 'DockerBuildAndTag':
    case 'DockerPush': {
      const registryUrl = c.registryUrl || mb?.containerization.registryUrl || 'ghcr.io';
      const repoPath = c.repository || mb?.containerization.repository || `acme-cloud/${pipeline.identifier}`;
      const imageName = c.imageName || mb?.containerization.imageName || pipeline.identifier;
      const tag = c.imageTag || branchCfg?.dockerImageTag || `${branchSlug}-${executionNumber}`;
      name = `${registryUrl}/${repoPath}`;
      if (!repoPath.includes(imageName)) {
        name = `${registryUrl}/${repoPath}/${imageName}`;
      }
      version = tag;
      artifactType = 'Docker Image';
      repository = registryUrl;
      registryType = 'Docker Registry';
      pullCommand = `docker pull ${name}:${version}`;
      size = '168.2 MB';
      break;
    }
    case 'MavenDeployNexus': {
      const repo = c.nexusRepo || branchCfg?.artifactPublishing.repositoryName || 'maven-releases';
      name = `com.acme:${pipeline.identifier}`;
      version = c.versionOverride || `1.0.${executionNumber}-${branchSlug}`;
      artifactType = 'Maven JAR';
      repository = repo;
      registryType = 'Nexus Maven';
      pullCommand = `mvn dependency:get -Dartifact=${name}:${version}`;
      size = '41.6 MB';
      break;
    }
    case 'GradlePublishNexus': {
      const repo = c.nexusRepo || branchCfg?.artifactPublishing.repositoryName || 'gradle-releases';
      name = `com.acme:${pipeline.identifier}`;
      version = c.version || `1.0.${executionNumber}-${branchSlug}`;
      artifactType = 'Gradle JAR';
      repository = repo;
      registryType = 'Nexus Maven';
      pullCommand = `gradle dependencies --refresh-dependencies # ${name}:${version}`;
      size = '38.2 MB';
      break;
    }
    case 'UploadGenericArtifact': {
      const repo = c.nexusRepo || 'raw-releases';
      name = c.artifactName || `${pipeline.identifier}-${branchSlug}`;
      version = c.version || `1.0.${executionNumber}`;
      artifactType = `Generic ${c.packaging || 'ZIP'}`;
      repository = repo;
      registryType = 'Nexus Maven';
      const baseRepoUrl = resolveNexusRepoUrl(c.nexusRepoUrl, repo, undefined, false).replace(/\/+$/, '');
      pullCommand = `curl -LO ${baseRepoUrl}/${repo}/${name}-${version}.${(c.packaging || 'zip').toLowerCase()}`;
      size = '19.8 MB';
      break;
    }
    case 'PythonPackageCreation':
    case 'PythonPublish': {
      name = pipeline.identifier.replace(/_/g, '-');
      version = `0.1.${executionNumber}`;
      artifactType = 'Python Wheel (.whl)';
      repository = c.publishRegistry || branchCfg?.artifactPublishing.repositoryName || 'nexus-pypi';
      registryType = 'PyPI';
      pullCommand = `pip install ${name}==${version}`;
      size = '6.4 MB';
      break;
    }
    case 'NodePackageCreation':
    case 'NodePublish': {
      name = `@acme/${pipeline.identifier.replace(/_/g, '-')}`;
      version = `1.0.${executionNumber}-${branchSlug}`;
      artifactType = 'NPM Package (.tgz)';
      repository = c.publishRegistry || branchCfg?.artifactPublishing.repositoryName || 'npm-releases';
      registryType = 'Nexus NPM';
      pullCommand = `npm install ${name}@${version}`;
      size = '12.1 MB';
      break;
    }
    case 'ModelPackaging':
    case 'MLModelPackaging':
    case 'ModelRegistry': {
      name = c.modelName || `${pipeline.identifier}-model`;
      version = `v${executionNumber}-${branchSlug}`;
      artifactType = `Model (${c.modelFormat || 'ONNX'})`;
      repository = c.registryUri || 'mlflow-model-registry';
      registryType = 'PyPI';
      pullCommand = `mlflow models download -m models:/${name}/${version}`;
      size = '412.0 MB';
      break;
    }
    default:
      return null;
  }

  const artId = createId('art');
  return {
    branchArtifact: {
      id: artId,
      name,
      version,
      type: artifactType,
      repository,
      buildNumber: executionNumber,
      executionId,
      branch,
      size,
      digest,
      pullCommand,
      createdAt: nowIso,
    },
    catalogArtifact: {
      id: artId,
      name,
      registryType,
      artifactType,
      repository,
      version,
      digest,
      size,
      pipelineId: pipeline.id,
      pipelineName: pipeline.name,
      branch,
      buildNumber: executionNumber,
      executionId,
      vulnerabilities: { critical: 0, high: 0, medium: 1 },
      pullCommand,
      createdAt: nowIso,
    },
  };
}


