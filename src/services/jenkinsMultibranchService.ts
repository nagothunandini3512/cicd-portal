import {
  ApplicationType,
  ArtifactPublishMethod,
  BranchArtifactPublishConfig,
  BranchBuildConfig,
  BranchBuildTool,
  BranchLanguage,
  DiscoveredBranch,
  ExecutionConfigSnapshot,
  GeneratedJenkinsfileRecord,
  GlobalContainerizationConfig,
  GlobalSecurityConfig,
  InfraAwsDefaults,
  InfraProvider,
  JenkinsChildJob,
  JenkinsMultibranchJob,
  Pipeline,
  PipelineConfigVersion,
  PipelineStage,
  PipelineStep,
  StageTemplate,
  StepConfig,
} from '../types/cicd';
import { createId, slugifyIdentifier } from '../utils/formatters';
import { generateStepCommandPreview, getInlineCommand } from '../utils/commandGenerator';
import { instantiateStagesFromTemplateFolder } from '../data/stageTemplates';
import { applyInfraDefaultsToStep } from '../data/stepCatalog';
import { buildTerraformPlanCommand } from '../utils/terraformVars';
import {
  collectCustomContainers,
  collectImagePullSecrets,
  renderCustomContainerYamlLines,
  renderDynamicKubernetesAgentLines,
  resolveAgentProvisioningMode,
  resolveDynamicKubernetesPodSpec,
  resolveExecutableStepContainerTarget,
  resolveStepContainerName,
} from '../utils/agentContainers';
import { AgentProvisioningMode } from '../types/cicd';
import {
  deriveDockerfilePath,
  deriveJenkinsfilePath,
  normalizeApplicationDirectory,
  normalizeJenkinsfilePath,
  toRepoRelativeDir,
} from '../utils/appDirectory';

const JENKINS_CREDENTIAL_ID_ALIASES: Record<string, string> = {
  nexus_publish_pwd: 'nexus-credentials',
  nexus_deploy_token: 'nexus-credentials',
  'nexus-credentials-id': 'nexus-credentials',
  nexus_creds: 'nexus-credentials',
  nexus_releases: 'nexus-credentials',
  sonarqube_api_token: 'sonarqube-token',
  sonarqube_token: 'sonarqube-token',
  'sonar-creds': 'sonarqube-token',
  sonarqube_prod: 'sonarqube-token',
  ghcr_push_token: 'harbor-credentials',
  docker_registry_password: 'harbor-credentials',
  harbor_robot_secret: 'harbor-credentials',
  'dockerhub-credentials': 'harbor-credentials',
  dockerhub_registry: 'harbor-credentials',
  docker_ghcr: 'harbor-credentials',
  github_enterprise_pat: 'github-credentials',
  github_pat_org: 'github-credentials',
  'github-creds': 'github-credentials',
};

export function normalizeJenkinsCredentialId(raw?: string, fallback = ''): string {
  const cleaned = (raw || '')
    .replace(/^<\+secrets\.getValue\("([^"]+)"\)>$/, '$1')
    .trim();
  if (!cleaned) return fallback;
  return JENKINS_CREDENTIAL_ID_ALIASES[cleaned] || cleaned;
}

export function getBuildFileForTool(
  language: BranchLanguage,
  buildTool: BranchBuildTool
): string {
  if (language === 'Java') {
    return buildTool === 'Gradle' ? 'build.gradle.kts' : 'pom.xml';
  }
  if (language === 'Python') {
    return buildTool === 'Poetry' ? 'pyproject.toml' : 'requirements.txt';
  }
  return 'package.json';
}

export function sanitizeBranchSlug(branch: string): string {
  return (
    branch
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'branch'
  );
}

export function computeContentHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function getBuildToolsForLanguage(language: BranchLanguage): BranchBuildTool[] {
  switch (language) {
    case 'Java':
      return ['Maven', 'Gradle'];
    case 'Python':
      return ['pip', 'Poetry'];
    case 'Node.js':
      return ['npm', 'yarn'];
  }
}

export function getRuntimeVersionsForLanguage(language: BranchLanguage): string[] {
  switch (language) {
    case 'Java':
      return ['21', '17', '11'];
    case 'Python':
      return ['3.13', '3.12', '3.11', '3.10'];
    case 'Node.js':
      return ['22', '20', '18'];
  }
}

export function getPythonAgentLabel(version?: string): string {
  const clean = (version || '3.12').trim() || '3.12';
  const slug = clean.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || '3-12';
  return `python-agent-${slug}`;
}

export function getPublishMethodForTool(
  language: BranchLanguage,
  buildTool: BranchBuildTool
): ArtifactPublishMethod {
  if (language === 'Java') {
    return buildTool === 'Gradle' ? 'GradlePublishNexus' : 'MavenDeployNexus';
  }
  if (language === 'Python') {
    return 'PythonPublishNexus';
  }
  return 'NpmPublishNexus';
}

export function getPublishMethodLabel(method: ArtifactPublishMethod): string {
  switch (method) {
    case 'MavenDeployNexus':
      return 'Maven Deploy to Nexus';
    case 'GradlePublishNexus':
      return 'Gradle Publish to Nexus';
    case 'PythonPublishNexus':
      return 'Publish Python package to Nexus (PyPI)';
    case 'NpmPublishNexus':
      return 'Publish npm package to Nexus';
  }
}

export function computeBranchDockerTag(
  branch: string,
  tagStrategy: GlobalContainerizationConfig['tagStrategy']
): string {
  const slug = sanitizeBranchSlug(branch);
  switch (tagStrategy) {
    case 'BranchAndBuild':
      return `${slug}-\${BUILD_NUMBER}`;
    case 'CommitShortSha':
      return `${slug}-\${GIT_COMMIT_SHORT}`;
    case 'BranchLatest':
    default:
      return `${slug}-latest`;
  }
}

export function getDefaultsForLanguageTool(
  language: BranchLanguage,
  buildTool: BranchBuildTool,
  branch: string,
  repoBaseName = 'service-app',
  tagStrategy: GlobalContainerizationConfig['tagStrategy'] = 'BranchAndBuild',
  applicationDirectory = './'
): Pick<
  BranchBuildConfig,
  | 'runtimeVersion'
  | 'buildCommand'
  | 'testCommand'
  | 'workingDirectory'
  | 'deploymentEnvironment'
  | 'dockerImageTag'
  | 'artifactPublishing'
> {
  const env =
    branch === 'main'
      ? 'Production US-East'
      : branch.startsWith('release/')
      ? 'Staging EU-West'
      : 'Dev Integration';

  const publishMethod = getPublishMethodForTool(language, buildTool);
  const slug = sanitizeBranchSlug(branch);
  const defaultWorkDir = toRepoRelativeDir(applicationDirectory);

  if (language === 'Java') {
    const isGradle = buildTool === 'Gradle';
    return {
      runtimeVersion: '21',
      buildCommand: isGradle ? './gradlew clean build -x test' : 'mvn -B clean package -DskipTests',
      testCommand: isGradle ? './gradlew test' : 'mvn -B test',
      workingDirectory: defaultWorkDir,
      deploymentEnvironment: env,
      dockerImageTag: computeBranchDockerTag(branch, tagStrategy),
      artifactPublishing: {
        enabled: branch === 'main' || branch === 'develop' || branch.startsWith('release/'),
        method: publishMethod,
        connectorRef: 'nexus_releases',
        repositoryName: branch === 'main' ? 'maven-releases' : 'maven-snapshots',
        groupId: 'com.acme.platform',
        artifactId: repoBaseName,
        version: branch === 'main' ? '1.0.0' : `1.0.0-${slug}-SNAPSHOT`,
        packaging: 'JAR',
        credentialsRef: '<+secrets.getValue("nexus-credentials")>',
      },
    };
  }

  if (language === 'Python') {
    const isPoetry = buildTool === 'Poetry';
    return {
      runtimeVersion: '3.12',
      buildCommand: isPoetry
        ? 'pip install poetry==$POETRY_VERSION\npoetry install --no-interaction --no-root'
        : 'pip install -r requirements.txt',
      testCommand: isPoetry ? 'poetry run pytest tests' : 'pytest tests',
      workingDirectory: defaultWorkDir,
      deploymentEnvironment: env,
      dockerImageTag: computeBranchDockerTag(branch, tagStrategy),
      artifactPublishing: {
        enabled: false,
        method: 'PythonPublishNexus',
        connectorRef: 'nexus_releases',
        repositoryName: 'pypi-internal',
        artifactId: repoBaseName.replace(/-/g, '_'),
        version: branch === 'main' ? '1.0.0' : '0.1.0.dev0',
        packaging: 'WHL',
        credentialsRef: '<+secrets.getValue("nexus-credentials")>',
      },
    };
  }

  const isYarn = buildTool === 'yarn';
  return {
    runtimeVersion: '20',
    buildCommand: isYarn ? 'yarn install --frozen-lockfile && yarn build' : 'npm ci && npm run build',
    testCommand: isYarn ? 'yarn test --watchAll=false' : 'npm test -- --watchAll=false',
    workingDirectory: defaultWorkDir,
    deploymentEnvironment: env,
    dockerImageTag: computeBranchDockerTag(branch, tagStrategy),
    artifactPublishing: {
      enabled: branch.startsWith('release/'),
      method: 'NpmPublishNexus',
      connectorRef: 'nexus_releases',
      repositoryName: 'npm-internal',
      artifactId: `@acme/${repoBaseName}`,
      version: branch === 'main' ? '1.0.0' : `1.0.0-${slug}.0`,
      packaging: 'TGZ',
      credentialsRef: '<+secrets.getValue("nexus-credentials")>',
    },
  };
}

export function createDefaultGlobalSecurity(projectPrefix: string): GlobalSecurityConfig {
  return {
    sonarQubeScan: true,
    sonarQubeConnectorRef: 'sonarqube_prod',
    sonarQubeProjectKeyPrefix: projectPrefix || 'acme-service',
    sonarQubeQualityGate: true,
    trivyFsScan: true,
    trivyFsTarget: '.',
    trivyFsReportName: 'trivy-fs-report.html',
    trivyImageScan: true,
    trivyImageReportName: 'trivy-image-report.html',
  };
}

export function createDefaultContainerization(imageName: string): GlobalContainerizationConfig {
  const safeName = slugifyIdentifier(imageName || 'app-service').replace(/_/g, '-');
  return {
    enableDockerBuildAndTag: true,
    enableDockerPush: true,
    dockerfilePath: 'Dockerfile',
    imageName: safeName,
    tagStrategy: 'BranchAndBuild',
    registryConnectorRef: 'dockerhub_registry',
    registryUrl: 'registry.acme-cloud.io',
    repository: `platform/${safeName}`,
    credentialsRef: '<+secrets.getValue("harbor-credentials")>',
  };
}

export function createBranchBuildConfigFromDiscovered(
  branch: DiscoveredBranch,
  defaultJenkinsfilePath: string,
  repoBaseName: string,
  globalSecurity: GlobalSecurityConfig,
  containerization: GlobalContainerizationConfig,
  infraContext?: {
    applicationType?: ApplicationType;
    infraProvider?: InfraProvider;
    awsDefaults?: InfraAwsDefaults;
    applicationDirectory?: string;
  }
): BranchBuildConfig {
  const appDir = normalizeApplicationDirectory(infraContext?.applicationDirectory);
  const appRel = toRepoRelativeDir(appDir);
  const resolvedDefaultJf = normalizeJenkinsfilePath(
    defaultJenkinsfilePath || deriveJenkinsfilePath(appDir)
  );
  const defaults = getDefaultsForLanguageTool(
    branch.detectedLanguage,
    branch.detectedBuildTool,
    branch.name,
    repoBaseName,
    containerization.tagStrategy,
    appDir
  );

  if (infraContext?.applicationType === 'Infrastructure') {
    const prov: InfraProvider =
      infraContext.infraProvider || branch.detectedInfraProvider || 'Terraform';
    const awsDefs = infraContext.awsDefaults;
    const isMain = branch.name === 'main' || branch.name === 'master';
    const isStaging = branch.name === 'staging' || branch.name.startsWith('release/');
    const defaultWorkDir =
      awsDefs?.workingDirectory?.trim() ||
      (appRel !== '.'
        ? appRel
        : prov === 'CloudFormation'
        ? isMain
          ? 'infra/prod'
          : isStaging
          ? 'infra/staging'
          : 'infra/dev'
        : isMain
        ? 'terraform/prod'
        : isStaging
        ? 'terraform/staging'
        : 'terraform/dev');
    const awsRegion = awsDefs?.awsRegion?.trim() || 'us-east-1';
    const varFile = awsDefs?.varFile !== undefined ? awsDefs.varFile : 'terraform.tfvars';
    const varFileMode = awsDefs?.varFileMode || 'if-available';
    const detectedFile =
      branch.detectedIacFiles ||
      branch.detectedBuildFile ||
      (prov === 'CloudFormation' ? `${defaultWorkDir}/template.yaml` : `${defaultWorkDir}/main.tf`);

    return {
      branch: branch.name,
      detectedBuildFile: detectedFile,
      language: branch.detectedLanguage,
      buildTool: branch.detectedBuildTool,
      runtimeVersion: prov === 'CloudFormation' ? 'CFN CLI' : 'Terraform 1.9',
      buildCommand:
        prov === 'CloudFormation'
          ? `aws cloudformation validate-template --template-body file://${detectedFile}`
          : `terraform -chdir=${defaultWorkDir} plan`,
      testCommand:
        prov === 'CloudFormation' ? 'cfn-lint template.yaml' : 'tfsec .',
      workingDirectory: defaultWorkDir,
      deploymentEnvironment: isMain ? 'Production' : isStaging ? 'Staging' : 'Dev Integration',
      envVariables: [
        { key: 'TF_ENV', value: isMain ? 'production' : isStaging ? 'staging' : 'dev' },
        { key: 'AWS_DEFAULT_REGION', value: awsRegion },
      ],
      jenkinsfilePath: normalizeJenkinsfilePath(branch.jenkinsfilePath || resolvedDefaultJf),
      overwriteConfirmed: branch.overwriteConfirmed || false,
      dockerImageTag: defaults.dockerImageTag,
      infraProvider: prov,
      awsAuthMode: awsDefs?.awsAuthMode || 'jenkins_aws_credentials',
      awsConnectorRef: awsDefs?.awsConnectorRef,
      awsCredentialsId: awsDefs?.awsCredentialsId,
      awsRegion,
      varFileMode,
      varFile,
      securityOverride: {
        enabled: false,
        sonarQubeScan: false,
        sonarQubeQualityGate: false,
        trivyFsScan: false,
        trivyFsTarget: '.',
        trivyFsReportName: 'trivy-fs-report.html',
        trivyImageScan: false,
        trivyImageTarget: '',
        trivyImageReportName: 'trivy-image-report.html',
      },
      artifactPublishing: {
        ...defaults.artifactPublishing,
        enabled: false,
      },
      stages: [],
      nodes: [],
    };
  }

  const rawBuildFile =
    branch.detectedBuildFile ||
    getBuildFileForTool(branch.detectedLanguage, branch.detectedBuildTool);
  const scopedBuildFile =
    appRel === '.' || rawBuildFile.includes('/') ? rawBuildFile : `${appRel}/${rawBuildFile}`;

  return {
    branch: branch.name,
    detectedBuildFile: scopedBuildFile,
    language: branch.detectedLanguage,
    buildTool: branch.detectedBuildTool,
    runtimeVersion: branch.detectedRuntime || defaults.runtimeVersion,
    buildCommand: defaults.buildCommand,
    testCommand: defaults.testCommand,
    workingDirectory: defaults.workingDirectory,
    deploymentEnvironment: defaults.deploymentEnvironment,
    envVariables: [
      { key: 'APP_ENV', value: branch.name === 'main' ? 'production' : 'non-prod' },
    ],
    jenkinsfilePath: normalizeJenkinsfilePath(branch.jenkinsfilePath || resolvedDefaultJf),
    overwriteConfirmed: branch.overwriteConfirmed || false,
    dockerImageTag: defaults.dockerImageTag,
    securityOverride: {
      enabled: false,
      sonarQubeScan: globalSecurity.sonarQubeScan,
      sonarQubeQualityGate: globalSecurity.sonarQubeQualityGate,
      trivyFsScan: globalSecurity.trivyFsScan,
      trivyFsTarget: globalSecurity.trivyFsTarget,
      trivyFsReportName: globalSecurity.trivyFsReportName,
      trivyImageScan: globalSecurity.trivyImageScan,
      trivyImageTarget: `${containerization.registryUrl}/${containerization.repository}:${defaults.dockerImageTag}`,
      trivyImageReportName: globalSecurity.trivyImageReportName,
    },
    artifactPublishing: defaults.artifactPublishing,
    stages: [],
    nodes: [],
  };
}

export function scanRepositoryBranches(
  provider: 'GitHub' | 'GitLab' | 'Bitbucket',
  repoUrl: string,
  defaultJenkinsfilePath = 'Jenkinsfile',
  options?: {
    applicationType?: ApplicationType;
    infraProvider?: InfraProvider;
    workingDirectory?: string;
    applicationDirectory?: string;
    varFile?: string;
  }
): DiscoveredBranch[] {
  const cleanUrl = repoUrl.trim().toLowerCase();
  const now = Date.now();
  const ago = (mins: number) => new Date(now - mins * 60_000).toISOString();

  const authorPool =
    provider === 'GitLab'
      ? ['Marcus Vance', 'Priya Nair', 'Elena Rostova']
      : ['Elena Rostova', 'Devon Brooks', 'Nandini Rao'];

  if (options?.applicationType === 'Infrastructure') {
    const prov: InfraProvider = options.infraProvider || 'Terraform';
    const isCfn = prov === 'CloudFormation';
    const baseDir = (options.workingDirectory?.trim() || (isCfn ? 'infra' : 'terraform/prod')).replace(/\/+$/, '');
    const tfVarsLabel = options.varFile?.trim() || 'terraform.tfvars';

    const iacMain = isCfn ? `${baseDir}/template.yaml` : `${baseDir}/main.tf`;
    const iacStaging = isCfn ? 'infra/staging/template.yaml' : 'terraform/staging/main.tf';
    const iacDev = isCfn ? 'infra/dev/template.yaml' : 'terraform/dev/main.tf';
    const iacMod = isCfn ? 'infra/modules/vpc.yaml' : 'modules/vpc/main.tf';
    const iacEks = isCfn ? 'infra/eks/cluster.yaml' : 'terraform/eks/main.tf';
    const iacIam = isCfn ? 'infra/iam/policies.yaml' : 'terraform/iam/main.tf';
    const runtimeLabel = isCfn ? 'CFN' : tfVarsLabel ? `HCL · ${tfVarsLabel}` : 'HCL';

    return [
      {
        name: 'main',
        lastCommit: '9a4f12c8d30e',
        lastAuthor: authorPool[0],
        updatedAt: ago(18),
        hasExistingJenkinsfile: false,
        jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: iacMain,
        detectedLanguage: 'Java',
        detectedBuildTool: 'Maven',
        detectedRuntime: runtimeLabel,
        detectedInfraProvider: prov,
        detectedIacFiles: iacMain,
      },
      {
        name: 'staging',
        lastCommit: '4e18b7a2c901',
        lastAuthor: authorPool[1],
        updatedAt: ago(75),
        hasExistingJenkinsfile: true,
        overwriteConfirmed: false,
        jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: iacStaging,
        detectedLanguage: 'Java',
        detectedBuildTool: 'Maven',
        detectedRuntime: runtimeLabel,
        detectedInfraProvider: prov,
        detectedIacFiles: iacStaging,
      },
      {
        name: 'develop',
        lastCommit: '7c220fa918bb',
        lastAuthor: authorPool[2],
        updatedAt: ago(190),
        hasExistingJenkinsfile: false,
        jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: iacDev,
        detectedLanguage: 'Java',
        detectedBuildTool: 'Maven',
        detectedRuntime: runtimeLabel,
        detectedInfraProvider: prov,
        detectedIacFiles: iacDev,
      },
      {
        name: 'feature/vpc-module',
        lastCommit: 'b3910e447d10',
        lastAuthor: authorPool[0],
        updatedAt: ago(320),
        hasExistingJenkinsfile: false,
        jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: iacMod,
        detectedLanguage: 'Java',
        detectedBuildTool: 'Maven',
        detectedRuntime: runtimeLabel,
        detectedInfraProvider: prov,
        detectedIacFiles: iacMod,
      },
      {
        name: 'feature/eks-cluster',
        lastCommit: 'd021ff781a44',
        lastAuthor: authorPool[1],
        updatedAt: ago(680),
        hasExistingJenkinsfile: false,
        jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: iacEks,
        detectedLanguage: 'Java',
        detectedBuildTool: 'Maven',
        detectedRuntime: runtimeLabel,
        detectedInfraProvider: prov,
        detectedIacFiles: iacEks,
      },
      {
        name: 'hotfix/iam-policy',
        lastCommit: '1f88a90c3e71',
        lastAuthor: authorPool[2],
        updatedAt: ago(1420),
        hasExistingJenkinsfile: false,
        jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: iacIam,
        detectedLanguage: 'Java',
        detectedBuildTool: 'Maven',
        detectedRuntime: runtimeLabel,
        detectedInfraProvider: prov,
        detectedIacFiles: iacIam,
      },
    ];
  }

  const appDir = normalizeApplicationDirectory(options?.applicationDirectory);
  const appRel = toRepoRelativeDir(appDir);
  const resolvedDefaultJf = normalizeJenkinsfilePath(
    defaultJenkinsfilePath || deriveJenkinsfilePath(appDir)
  );
  const scopeBuildFile = (file: string) =>
    appRel === '.' || file.includes('/') ? file : `${appRel}/${file}`;

  const isPythonHeavy = cleanUrl.includes('ml') || cleanUrl.includes('fraud') || cleanUrl.includes('python');
  const isNodeHeavy = cleanUrl.includes('web') || cleanUrl.includes('frontend') || cleanUrl.includes('ui');

  const primaryLang: BranchLanguage = isPythonHeavy ? 'Python' : isNodeHeavy ? 'Node.js' : 'Java';
  const primaryTool: BranchBuildTool = isPythonHeavy
    ? 'Poetry'
    : isNodeHeavy
    ? 'npm'
    : 'Maven';
  const primaryRuntime = isPythonHeavy ? '3.12' : isNodeHeavy ? '20' : '21';
  const primaryFile = getBuildFileForTool(primaryLang, primaryTool);

  return [
    {
      name: 'main',
      lastCommit: '9a4f12c8d30e',
      lastAuthor: authorPool[0],
      updatedAt: ago(18),
      hasExistingJenkinsfile: false,
      jenkinsfilePath: resolvedDefaultJf,
      detectedBuildFile: scopeBuildFile(primaryFile),
      detectedLanguage: primaryLang,
      detectedBuildTool: primaryTool,
      detectedRuntime: primaryRuntime,
    },
    {
      name: 'develop',
      lastCommit: '4e18b7a2c901',
      lastAuthor: authorPool[1],
      updatedAt: ago(75),
      hasExistingJenkinsfile: true, // Demonstrates safe conflict-handling prompt on pre-existing Jenkinsfile
      overwriteConfirmed: false,
      jenkinsfilePath: resolvedDefaultJf,
      detectedBuildFile: scopeBuildFile('build.gradle.kts'),
      detectedLanguage: 'Java',
      detectedBuildTool: 'Gradle',
      detectedRuntime: '21',
    },
    {
      name: 'feature/login',
      lastCommit: '7c220fa918bb',
      lastAuthor: authorPool[2],
      updatedAt: ago(190),
      hasExistingJenkinsfile: false,
      jenkinsfilePath: resolvedDefaultJf,
      detectedBuildFile: scopeBuildFile('requirements.txt'),
      detectedLanguage: 'Python',
      detectedBuildTool: 'pip',
      detectedRuntime: '3.11',
    },
    {
      name: 'feature/payment',
      lastCommit: 'b3910e447d10',
      lastAuthor: authorPool[0],
      updatedAt: ago(320),
      hasExistingJenkinsfile: false,
      jenkinsfilePath: resolvedDefaultJf,
      detectedBuildFile: scopeBuildFile('pom.xml'),
      detectedLanguage: 'Java',
      detectedBuildTool: 'Maven',
      detectedRuntime: '21',
    },
    {
      name: 'release/1.0',
      lastCommit: 'd021ff781a44',
      lastAuthor: authorPool[1],
      updatedAt: ago(680),
      hasExistingJenkinsfile: false,
      jenkinsfilePath: resolvedDefaultJf,
      detectedBuildFile: scopeBuildFile('package.json'),
      detectedLanguage: 'Node.js',
      detectedBuildTool: 'npm',
      detectedRuntime: '20',
    },
    {
      name: 'hotfix/auth-patch',
      lastCommit: '1f88a90c3e71',
      lastAuthor: authorPool[2],
      updatedAt: ago(1420),
      hasExistingJenkinsfile: false,
      jenkinsfilePath: resolvedDefaultJf,
      detectedBuildFile: scopeBuildFile(primaryFile),
      detectedLanguage: primaryLang,
      detectedBuildTool: primaryTool,
      detectedRuntime: primaryRuntime,
    },
  ];
}

export function matchesGlobPattern(branchName: string, patternExpr: string): boolean {
  const trimmed = patternExpr.trim();
  if (!trimmed) return false;
  const tokens = trimmed
    .split(/[,\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  return tokens.some((token) => {
    const escaped = token
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');
    const regex = new RegExp(`^${escaped}$`, 'i');
    return regex.test(branchName);
  });
}

export function filterBranchesByPatterns(
  branches: DiscoveredBranch[],
  includePattern: string,
  excludePattern: string
): DiscoveredBranch[] {
  return branches.filter((b) => {
    const included = includePattern.trim()
      ? matchesGlobPattern(b.name, includePattern)
      : true;
    const excluded = excludePattern.trim()
      ? matchesGlobPattern(b.name, excludePattern)
      : false;
    return included && !excluded;
  });
}

function escapeGroovySingle(val: string): string {
  return String(val ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function escapeGroovyDouble(val: string): string {
  return String(val ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function formatGroovyString(val: string): string {
  return val.includes('${') ? `"${escapeGroovyDouble(val)}"` : `'${escapeGroovySingle(val)}'`;
}

function formatGroovyEnvValue(val: string): string {
  const isMultiline = val.includes('\n');
  const hasJenkinsInterpolation = /\$\{[A-Za-z0-9_.]+\}/.test(val);
  if (isMultiline) {
    if (hasJenkinsInterpolation) {
      const escaped = val
        .replace(/\\/g, '\\\\')
        .replace(/"""/g, '\\"\\"\\"')
        .replace(/\$(?!\{[A-Za-z0-9_.]+\})/g, '\\$');
      return `"""${escaped}"""`;
    }
    const escaped = val.replace(/\\/g, '\\\\').replace(/'''/g, "\\'\\'\\'");
    return `'''${escaped}'''`;
  }
  if (hasJenkinsInterpolation) {
    const escaped = val
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\$(?!\{[A-Za-z0-9_.]+\})/g, '\\$');
    return `"${escaped}"`;
  }
  return `'${escapeGroovySingle(val)}'`;
}

function parseApprovalTimeout(cfg: StepConfig): { time: number; unit: 'MINUTES' | 'HOURS' | 'DAYS'; minutes: number } {
  let rawVal = cfg.timeoutValue;
  let rawUnit = String(cfg.timeoutUnit || '').trim().toUpperCase();
  if ((rawVal === undefined || rawVal === null) && cfg.timeout) {
    const m = String(cfg.timeout).match(/^\s*(\d+)\s*([mhdMHD])?/);
    if (m) {
      rawVal = Number(m[1]);
      const u = (m[2] || 'h').toLowerCase();
      rawUnit = u === 'd' ? 'DAYS' : u === 'm' ? 'MINUTES' : 'HOURS';
    }
  }
  const timeVal = Math.max(1, Number.isFinite(Number(rawVal)) && Number(rawVal) > 0 ? Math.floor(Number(rawVal)) : 24);
  if (rawUnit.startsWith('DAY')) {
    return { time: timeVal, unit: 'DAYS', minutes: timeVal * 1440 };
  }
  if (rawUnit.startsWith('MIN')) {
    return { time: timeVal, unit: 'MINUTES', minutes: timeVal };
  }
  return { time: timeVal, unit: 'HOURS', minutes: timeVal * 60 };
}

function resolveSubmitterList(cfg: StepConfig): string {
  const details = cfg.approverDetails || [];
  const detailMap = new Map<string, string>();
  details.forEach((item) => {
    const jUser = String(item?.jenkinsUsername || '').trim();
    if (!jUser) return;
    [item.userId, item.username, item.fullName, item.email, jUser].forEach((key) => {
      if (key) detailMap.set(String(key).trim(), jUser);
    });
  });

  const out: string[] = [];
  (cfg.approvers || []).forEach((raw: string) => {
    const token = String(raw || '').trim();
    if (!token) return;
    let mapped = detailMap.get(token);
    if (!mapped) {
      if (token.startsWith('usr_')) return;
      mapped = token.toLowerCase().replace(/[^a-z0-9._-]/g, '.').replace(/^\.+|\.+$/g, '');
    }
    if (mapped && !out.includes(mapped)) {
      out.push(mapped);
    }
  });
  return out.join(',');
}

function escapeHtmlText(val: string): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeHeredocJsonText(val: string): string {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/'/g, "\\'")
    .replace(/[\r\n]+/g, ' ')
    .replace(/\$/g, '\\$')
    .replace(/`/g, '\\`');
}

function escapeTripleDouble(val: string): string {
  return String(val || '').replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"');
}

function resolveApprovalReviewUrl(
  accessMode: string,
  pipelineId: string,
  gateSlug: string,
  forShell: boolean
): string {
  if (accessMode === 'platform' && typeof window !== 'undefined') {
    const host = (window.location.hostname || '').toLowerCase();
    const origin = (window.location.origin || '').replace(/\/+$/, '');
    if (origin && host !== 'localhost' && host !== '127.0.0.1' && !host.includes('host.docker.internal')) {
      const safeGate = (gateSlug || 'approval').replace(/[^a-zA-Z0-9_-]/g, '-');
      if (forShell) {
        return `${origin}/executions?pipeline=${pipelineId}&branch=\${BRANCH_NAME:-$TARGET_BRANCH}&build=$BUILD_NUMBER&gate=${safeGate}`;
      }
      return `${origin}/executions?pipeline=${pipelineId}&branch=\${env.BRANCH_NAME ?: env.TARGET_BRANCH}&build=\${env.BUILD_NUMBER}&gate=${safeGate}`;
    }
  }
  return forShell ? '${BUILD_URL}input/' : '${env.BUILD_URL}input/';
}

function renderApprovalGroovyLines(step: PipelineStep, pipeline?: Pipeline): string[] {
  const c = step.config || {};
  const rawChannel = String(c.approvalChannel || 'email').trim().toLowerCase();
  const channel: 'email' | 'teams' | 'both' =
    rawChannel === 'teams' || rawChannel === 'both' ? rawChannel : 'email';

  const approvalName = String(c.approvalName || step.name || 'Manual Approval').trim();
  const approvalMsg = String(c.approvalMessage || `Approve ${approvalName}?`).trim();
  const accessMode = String(c.accessMode || 'native_jenkins').trim().toLowerCase();
  const { time: timeVal, unit: timeUnit } = parseApprovalTimeout(c);
  const submitter = resolveSubmitterList(c);
  const pipelineId = String(pipeline?.id || '');
  const gateSlug = approvalName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'approval';
  const rejectionStrategy = String(c.rejectionStrategy || 'Abort').trim();
  const timeoutBehavior = String(c.timeoutBehavior || 'Abort').trim();

  const lines: string[] = [];

  if (channel === 'email' || channel === 'both') {
    const emailTo = String(c.emailTo || 'devops-approvers@example.com').trim();
    const emailCc = String(c.emailCc || '').trim();
    const rawSubject = String(c.emailSubject || `Approval Required - ${approvalName}`).trim();
    const subjectExpr =
      rawSubject.includes('${env.BUILD_NUMBER}') || rawSubject.includes('${BUILD_NUMBER}')
        ? escapeGroovyDouble(rawSubject)
        : `${escapeGroovyDouble(rawSubject)} - \${env.JOB_NAME} #\${env.BUILD_NUMBER}`;
    const emailMsgHtml = escapeHtmlText(String(c.emailMessage || approvalMsg)).replace(/\n/g, '<br/>');
    const emailReviewUrl = resolveApprovalReviewUrl(accessMode, pipelineId, gateSlug, false);
    const emailArgs: string[] = [`to: '${escapeGroovySingle(emailTo)}'`];
    if (emailCc) {
      emailArgs.push(`cc: '${escapeGroovySingle(emailCc)}'`);
    }
    emailArgs.push(
      `subject: "${subjectExpr}"`,
      `mimeType: 'text/html'`,
      `body: """\n        <p>Pipeline <b>\${env.JOB_NAME}</b> build <b>#\${env.BUILD_NUMBER}</b> on branch <b>\${env.BRANCH_NAME ?: env.TARGET_BRANCH}</b> requires approval.</p>\n        <p>${escapeTripleDouble(emailMsgHtml)}</p>\n        <p><a href="${emailReviewUrl}">Review and Approve / Reject</a></p>\n      """`
    );
    lines.push(
      `catchError(buildResult: null, stageResult: 'UNSTABLE') {`,
      `  emailext(`,
      ...emailArgs.map((arg, idx) => `    ${arg}${idx < emailArgs.length - 1 ? ',' : ''}`),
      `  )`,
      `}`
    );
  }

  if (channel === 'teams' || channel === 'both') {
    const teamsCredId = normalizeJenkinsCredentialId(
      c.teamsCredentialId || c.teamsConnectorIdentifier || 'teams-webhook-url',
      'teams-webhook-url'
    );
    const teamsMsg = String(c.teamsMessage || approvalMsg).trim();
    const teamsReviewUrl = resolveApprovalReviewUrl(accessMode, pipelineId, gateSlug, true);
    const cardJson = [
      `      {`,
      `        "type": "message",`,
      `        "attachments": [`,
      `          {`,
      `            "contentType": "application/vnd.microsoft.card.adaptive",`,
      `            "contentUrl": null,`,
      `            "content": {`,
      `              "\\$schema": "http://adaptivecards.io/schemas/adaptive-card.json",`,
      `              "type": "AdaptiveCard",`,
      `              "version": "1.4",`,
      `              "body": [`,
      `                {"type": "TextBlock", "text": "Approval Required: ${escapeHeredocJsonText(approvalName)}", "weight": "Bolder", "size": "Medium"},`,
      `                {"type": "TextBlock", "text": "Pipeline: $JOB_NAME | Build #$BUILD_NUMBER | Branch: \${BRANCH_NAME:-$TARGET_BRANCH}", "wrap": true},`,
      `                {"type": "TextBlock", "text": "${escapeHeredocJsonText(teamsMsg)}", "wrap": true}`,
      `              ],`,
      `              "actions": [`,
      `                {"type": "Action.OpenUrl", "title": "Review and Approve", "url": "${teamsReviewUrl}"}`,
      `              ]`,
      `            }`,
      `          }`,
      `        ]`,
      `      }`,
    ].join('\n');

    lines.push(
      `catchError(buildResult: null, stageResult: 'UNSTABLE') {`,
      `  withCredentials([string(credentialsId: '${escapeGroovySingle(teamsCredId)}', variable: 'TEAMS_WEBHOOK_URL')]) {`,
      `    sh '''`,
      `      set +x`,
      `      PAYLOAD_FILE=$(mktemp)`,
      `      trap 'rm -f "$PAYLOAD_FILE"' EXIT`,
      `      cat <<EOF > "$PAYLOAD_FILE"`,
      cardJson,
      `EOF`,
      `      curl -fsS -H "Content-Type: application/json" -d @"$PAYLOAD_FILE" "$TEAMS_WEBHOOK_URL"`,
      `    '''`,
      `  }`,
      `}`
    );
  }

  const inputArgs: string[] = [
    `message: '${escapeGroovySingle(approvalMsg)}'`,
    `ok: 'Approve'`,
  ];
  if (submitter) {
    inputArgs.push(`submitter: '${escapeGroovySingle(submitter)}'`);
  }

  const gateBlock = [
    `timeout(time: ${timeVal}, unit: '${timeUnit}') {`,
    `  input(`,
    ...inputArgs.map((arg, idx) => `    ${arg}${idx < inputArgs.length - 1 ? ',' : ''}`),
    `  )`,
    `}`,
  ];

  if (rejectionStrategy === 'Fail' || timeoutBehavior === 'Fail') {
    lines.push(
      `script {`,
      `  try {`,
      ...gateBlock.map((gl) => `    ${gl}`),
      `  } catch (err) {`,
      `    currentBuild.result = 'FAILURE'`,
      `    throw err`,
      `  }`,
      `}`
    );
  } else {
    lines.push(...gateBlock);
  }

  return lines;
}

function toStepCommandEnvName(stepType: string, usedNames: Set<string>): string {
  const base = stepType
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toUpperCase();
  const primary = `${base}_CMD`;
  if (!usedNames.has(primary)) {
    usedNames.add(primary);
    return primary;
  }
  let idx = 2;
  while (usedNames.has(`${base}_${idx}_CMD`)) {
    idx += 1;
  }
  const unique = `${base}_${idx}_CMD`;
  usedNames.add(unique);
  return unique;
}

interface DockerEnvDefaults {
  imageName: string;
  imageTag: string;
  harborUrl: string;
  harborCredentials: string;
}

function renderStepGroovyLines(
  step: PipelineStep,
  branchCfg?: BranchBuildConfig,
  pipeline?: Pipeline,
  setupToolsInStage?: Set<string>,
  dockerDefaults?: DockerEnvDefaults | null,
  registerCommandEnv?: (stepType: string, commandValue: string) => string,
  registerStageEnv?: (key: string, value: string) => void,
  sonarStepIndex: number = 0,
  agentMode: AgentProvisioningMode = 'dynamic'
): string[] {
  if (!step.enabled) {
    return [`// Step "${step.name}" is disabled`];
  }

  const c = step.config;
  const mb = pipeline?.multibranchConfig;
  const preview = generateStepCommandPreview(step);

  const rawBranchWorkDir = branchCfg?.workingDirectory ? toRepoRelativeDir(branchCfg.workingDirectory) : '.';
  const appWorkingDir = toRepoRelativeDir(
    (rawBranchWorkDir && rawBranchWorkDir !== '.' ? rawBranchWorkDir : '') ||
      pipeline?.applicationDirectory ||
      pipeline?.multibranchConfig?.applicationDirectory ||
      pipeline?.singleBranchRepo?.applicationDirectory ||
      './'
  );
  const resolveStepWorkDir = (explicitDir?: string): string => {
    const clean = explicitDir ? toRepoRelativeDir(explicitDir) : '.';
    if (clean && clean !== '.') return clean;
    return appWorkingDir || '.';
  };

  const formatInlineSh = (cmd: string): string => {
    const trimmed = cmd.trim();
    if (trimmed.includes('\n')) {
      return `sh '''\n${trimmed}\n'''`;
    }
    if (/\$\{[A-Za-z0-9_.]+\}/.test(trimmed)) {
      const escaped = trimmed
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\$(?!\{[A-Za-z0-9_.]+\})/g, '\\$');
      return `sh "${escaped}"`;
    }
    return `sh '${escapeGroovySingle(trimmed)}'`;
  };

  if (step.type === 'GradleBuild' || step.type === 'YarnInstall') {
    const dir = resolveStepWorkDir(c.workingDirectory);
    const resolvedCommand =
      getInlineCommand(step).trim() || branchCfg?.buildCommand || preview.command;
    const execLine = formatInlineSh(resolvedCommand);
    if (dir !== '.') {
      return [`dir('${escapeGroovySingle(dir)}') {`, `  ${execLine}`, '}'];
    }
    return [execLine];
  }

  if (step.type === 'TrivyFSScan' || step.type === 'TrivyImageScan') {
    const scanType = c.scanType || (step.type === 'TrivyImageScan' ? 'image' : 'fs');
    const secOverride = branchCfg?.securityOverride.enabled ? branchCfg.securityOverride : null;
    const globalSec = mb?.globalSecurity;
    if (scanType === 'fs') {
      const enabled = secOverride ? secOverride.trivyFsScan : globalSec?.trivyFsScan ?? true;
      if (!enabled) return [`// Trivy FS Scan skipped for branch ${branchCfg?.branch || ''}`];
    } else {
      const enabled = secOverride ? secOverride.trivyImageScan : globalSec?.trivyImageScan ?? true;
      if (!enabled) return [`// Trivy Image Scan skipped for branch ${branchCfg?.branch || ''}`];
    }
    const target = c.target || '.';
    const report = c.reportName || `trivy-${scanType}-report.html`;
    const jsonReport = `trivy-${scanType}-report.json`;
    const sevFlag = c.severityThreshold ? `--severity ${c.severityThreshold}` : '';
    const exitFlag = c.failOnCritical ? '--exit-code 1' : '';
    const primaryCmd = getInlineCommand(step).trim() || `trivy ${scanType} --format table -o ${report} ${target}`;
    const jsonCmd = `trivy ${scanType} --format json --output ${jsonReport} ${sevFlag} ${exitFlag} ${target}`.replace(/\s{2,}/g, ' ').trim();
    return [
      "container('trivy') {",
      `  ${formatInlineSh(primaryCmd)}`,
      `  ${formatInlineSh(jsonCmd)}`,
      '}',
      `archiveArtifacts artifacts: '${escapeGroovySingle(jsonReport)},${escapeGroovySingle(report)}', allowEmptyArchive: true`,
    ];
  }

  if (step.type === 'SonarQubeScan') {
    const secOverride = branchCfg?.securityOverride.enabled ? branchCfg.securityOverride : null;
    if (secOverride && !secOverride.sonarQubeScan) {
      return [`// SonarQube Scan skipped by branch override`];
    }
    const projectKey =
      c.projectKey ||
      (mb
        ? `${mb.globalSecurity.sonarQubeProjectKeyPrefix}-${sanitizeBranchSlug(branchCfg?.branch || 'main')}`
        : pipeline?.identifier || 'service-key');
    const projectName = c.projectName || pipeline?.name || projectKey;
    const inlineCmd = getInlineCommand({
      ...step,
      config: {
        ...c,
        projectKey,
        projectName,
        sourceDirectory: c.sourceDirectory || 'src/',
      },
    }).trim();
    const runner = c.scannerConfig || 'sonar-scanner';
    const execLine = formatInlineSh(inlineCmd);
    const innerLines =
      runner === 'sonar-scanner' && agentMode === 'predefined'
        ? [
            `withSonarQubeEnv('sonar-server') {`,
            `  withEnv(["PATH+SONAR=\${tool 'SonarScanner'}/bin"]) {`,
            `    ${execLine}`,
            `  }`,
            `}`,
          ]
        : [
            `withSonarQubeEnv('sonar-server') {`,
            `  ${execLine}`,
            `}`,
          ];
    const dir = resolveStepWorkDir(c.workingDirectory);
    if (dir !== '.') {
      return [`dir('${escapeGroovySingle(dir)}') {`, ...innerLines.map((l) => `  ${l}`), '}'];
    }
    return innerLines;
  }

  if (step.type === 'QualityGate') {
    const secOverride = branchCfg?.securityOverride.enabled ? branchCfg.securityOverride : null;
    if (secOverride && !secOverride.sonarQubeQualityGate) {
      return [`// SonarQube Quality Gate skipped by branch override`];
    }
    const rawTimeout = String(c.qualityGateTimeout || '5m').trim();
    const timeoutMins = parseInt(rawTimeout, 10) || 5;
    const inlineCmd = getInlineCommand(step).trim() || `waitForQualityGate abortPipeline: ${c.failOnQualityGateError !== false}`;
    return [
      `timeout(time: ${timeoutMins}, unit: 'MINUTES') {`,
      `  ${inlineCmd}`,
      `}`,
    ];
  }

  if (
    step.type === 'MavenDeployNexus' ||
    step.type === 'NodePublish' ||
    step.type === 'GradlePublishNexus' ||
    step.type === 'PythonPublish' ||
    step.type === 'UploadGenericArtifact' ||
    step.type === 'DownloadGenericArtifact'
  ) {
    const pub = branchCfg?.artifactPublishing;
    if (
      branchCfg &&
      pub &&
      !pub.enabled &&
      !c.nexusRepo &&
      step.type !== 'UploadGenericArtifact' &&
      step.type !== 'DownloadGenericArtifact'
    ) {
      return [`echo 'Artifact publishing disabled for branch ${escapeGroovySingle(branchCfg.branch)}'`];
    }
    const publishCmd = getInlineCommand(step, [], pub);
    const credId = normalizeJenkinsCredentialId(
      c.uploadCredentialsRef || c.repoCredentialsRef || pub?.credentialsRef,
      'nexus-credentials'
    );

    let finalCmd = publishCmd;
    if (step.type === 'MavenDeployNexus') {
      const rawSettings = (c.mavenSettingsXml || '').trim();
      const usesGeneratedSettings =
        !rawSettings || rawSettings === 'settings.xml' || rawSettings === 'nexus-config';
      if (usesGeneratedSettings) {
        const repoId = (c.nexusRepo?.trim() || 'maven-releases').replace(/[^A-Za-z0-9_.-]/g, '');
        const serverIds = Array.from(new Set(['maven-releases', 'maven-snapshots', repoId].filter(Boolean)));
        const serversXml = serverIds
          .map(
            (id) =>
              `<server><id>${id}</id><username>\${env.NEXUS_USER}</username><password>\${env.NEXUS_PASS}</password></server>`
          )
          .join('');
        const settingsXmlPayload = `<settings><servers>${serversXml}</servers></settings>`;
        const mvnCmdWithSettings = publishCmd.replace(/^mvn\b/, 'mvn -s "$MAVEN_SETTINGS"');
        const createTemp = `MAVEN_SETTINGS=$(mktemp); trap 'rm -f "$MAVEN_SETTINGS"' EXIT; printf '%s\\n' '${settingsXmlPayload}' > "$MAVEN_SETTINGS"`;
        finalCmd =
          rawSettings === 'settings.xml'
            ? `if [ -f "settings.xml" ]; then MAVEN_SETTINGS="settings.xml"; else ${createTemp}; fi; ${mvnCmdWithSettings}`
            : `${createTemp}; ${mvnCmdWithSettings}`;
      }
    } else if (publishCmd.includes('NEXUS_NETRC')) {
      finalCmd = `NEXUS_NETRC=$(mktemp); trap 'rm -f "$NEXUS_NETRC"' EXIT; printf 'default login %s password %s\\n' "$NEXUS_USER" "$NEXUS_PASS" > "$NEXUS_NETRC"; ${publishCmd}`;
    }

    const formatNexusSh = (cmd: string): string => {
      const trimmed = cmd.trim();
      const withoutEnvTokens = trimmed.replace(/\$\{env\.(?:NEXUS_USER|NEXUS_PASS)\}/g, '');
      if (/\$\{[A-Za-z0-9_.]+\}/.test(withoutEnvTokens)) {
        const escaped = trimmed
          .replace(/\\/g, '\\\\')
          .replace(/"/g, '\\"')
          .replace(/\$\{env\.(NEXUS_USER|NEXUS_PASS)\}/g, '\\${env.$1}')
          .replace(/\$(?!\\?\{[A-Za-z0-9_.]+\})/g, '\\$');
        return `sh "${escaped}"`;
      }
      return `sh '${escapeGroovySingle(trimmed)}'`;
    };

    const execLine = formatNexusSh(finalCmd);
    const publishDir =
      step.type === 'UploadGenericArtifact' || step.type === 'DownloadGenericArtifact'
        ? c.workingDirectory
          ? toRepoRelativeDir(c.workingDirectory)
          : '.'
        : resolveStepWorkDir(c.workingDirectory);
    const innerExecLines =
      publishDir !== '.'
        ? [`dir('${escapeGroovySingle(publishDir)}') {`, `  ${execLine}`, `}`]
        : [execLine];
    if (credId) {
      return [
        `withCredentials([usernamePassword(credentialsId: '${escapeGroovySingle(credId)}', usernameVariable: 'NEXUS_USER', passwordVariable: 'NEXUS_PASS')]) {`,
        ...innerExecLines.map((l) => `  ${l}`),
        '}',
      ];
    }
    return innerExecLines;
  }

  if (step.type === 'DockerBuildAndTag' || step.type === 'ContainerImageBuild') {
    const cont = mb?.containerization;
    if (cont && !cont.enableDockerBuildAndTag && !c.imageName) {
      return [`echo 'Docker Build & Tag skipped by pipeline configuration'`];
    }
    const imgName = c.imageName || cont?.imageName || pipeline?.identifier || 'app-image';
    const imgTag = c.imageTag || branchCfg?.dockerImageTag || '${BUILD_NUMBER}';
    const rawCtx = c.buildContext?.trim() ? toRepoRelativeDir(c.buildContext) : '.';
    const hasCustomDockerfile = Boolean(
      c.dockerfilePath?.trim() &&
        c.dockerfilePath.trim() !== 'Dockerfile' &&
        c.dockerfilePath.trim() !== './Dockerfile'
    );
    const context = rawCtx !== '.' ? rawCtx : hasCustomDockerfile ? '.' : appWorkingDir;
    const dockerfile = deriveDockerfilePath(
      context !== '.' ? context : appWorkingDir,
      c.dockerfilePath
    );
    const hasPushStep = (pipeline?.stages || []).some((st) =>
      (st.steps || []).some((s) => s.enabled !== false && s.type === 'DockerPush')
    ) || (branchCfg?.stages || []).some((st) =>
      (st.steps || []).some((s) => s.enabled !== false && s.type === 'DockerPush')
    );
    if (hasPushStep) {
      return [
        `echo 'Kaniko build configured: ${escapeGroovySingle(imgName)}:${escapeGroovySingle(imgTag)} (dockerfile=${escapeGroovySingle(dockerfile)}, context=${escapeGroovySingle(context)}) — executed in Docker Push step'`,
      ];
    }
    const buildCmd = `/kaniko/executor --dockerfile=${dockerfile} --context=${context} --destination=${imgName}:${imgTag} --no-push`;
    return [
      `container('kaniko') {`,
      `  sh '${escapeGroovySingle(buildCmd)}'`,
      `}`,
    ];
  }

  if (step.type === 'DockerPush') {
    const cont = mb?.containerization;
    if (cont && !cont.enableDockerPush && !c.registryUrl && !c.imageName) {
      return [`echo 'Docker Push skipped by pipeline configuration'`];
    }
    const rawRegistryUrl = (c.registryUrl || cont?.registryUrl || 'docker.io').trim();
    const regUrl = rawRegistryUrl
      .replace(/^https?:\/\//, '')
      .replace(/\/+$/, '');
    const customRepo = c.repository && c.repository !== 'myapp' ? c.repository : '';
    const repo = customRepo || c.imageName || cont?.repository || pipeline?.identifier || 'platform/app';
    const imgTag = c.imageTag || branchCfg?.dockerImageTag || '${BUILD_NUMBER}';
    const credId = (c.credentialsRef || cont?.credentialsRef || 'harbor-credentials')
      .replace(/^<\+secrets\.getValue\("([^"]+)"\)>$/, '$1');
    const allBranchSteps = [
      ...(pipeline?.stages || []).flatMap((st) => st.steps || []),
      ...(branchCfg?.stages || []).flatMap((st) => st.steps || []),
    ];
    const buildStepCfg = allBranchSteps.find(
      (s) => s.enabled !== false && (s.type === 'DockerBuildAndTag' || s.type === 'ContainerImageBuild')
    )?.config;
    const rawExplicitCtx = c.buildContext?.trim() || buildStepCfg?.buildContext?.trim() || '.';
    const rawExplicitDf = c.dockerfilePath?.trim() || buildStepCfg?.dockerfilePath?.trim() || '';
    const hasCustomDockerfile = Boolean(
      rawExplicitDf && rawExplicitDf !== 'Dockerfile' && rawExplicitDf !== './Dockerfile'
    );
    const normCtx = rawExplicitCtx ? toRepoRelativeDir(rawExplicitCtx) : '.';
    const resolvedContext = normCtx !== '.' ? normCtx : hasCustomDockerfile ? '.' : appWorkingDir;
    const resolvedDockerfile = deriveDockerfilePath(
      resolvedContext !== '.' ? resolvedContext : appWorkingDir,
      rawExplicitDf || cont?.dockerfilePath
    );
    const mergedCfg = {
      ...buildStepCfg,
      ...c,
      buildContext: resolvedContext,
      dockerfilePath: resolvedDockerfile,
      registryUrl: rawRegistryUrl || regUrl,
      repository: repo,
      imageName: repo,
      imageTag: imgTag,
    };
    const kanikoCmd = getInlineCommand({ ...step, config: mergedCfg }).trim();
    return [
      `container('kaniko') {`,
      `  withCredentials([usernamePassword(credentialsId: '${escapeGroovySingle(credId)}', usernameVariable: 'DOCKER_USER', passwordVariable: 'DOCKER_PASS')]) {`,
      `    sh '''`,
      `      mkdir -p /kaniko/.docker`,
      `      trap 'rm -f /kaniko/.docker/config.json' EXIT`,
      `      AUTH=$(printf '%s:%s' "$DOCKER_USER" "$DOCKER_PASS" | base64 | tr -d '\\n')`,
      `      printf '{"auths":{"%s":{"auth":"%s"}}}\\n' "${escapeGroovySingle(regUrl)}" "$AUTH" > /kaniko/.docker/config.json`,
      `      ${escapeGroovySingle(kanikoCmd)}`,
      `    '''`,
      `  }`,
      `}`,
    ];
  }

  // Approvals (Clean Declarative Email / Microsoft Teams / Both + Native Input Gate)
  if (
    step.type === 'ManualApproval' ||
    step.type === 'EnvironmentApproval' ||
    step.type === 'DeploymentApproval'
  ) {
    return renderApprovalGroovyLines(step, pipeline);
  }

  // Generic / Deployment / Terraform / CloudFormation / Ansible / Custom (sourced from /inline-commands.json & placed in env variables)
  const usesChdirFlag =
    step.type === 'TerraformInit' ||
    step.type === 'TerraformFormat' ||
    step.type === 'TerraformValidate' ||
    step.type === 'TerraformPlan' ||
    step.type === 'TerraformApply' ||
    step.type === 'TerraformDestroy';

  const isInfraPipeline = pipeline?.applicationType === 'Infrastructure';
  const infraDefaults = pipeline?.infraAwsDefaults || mb?.infraAwsDefaults;
  const effectivePlanOutFile =
    c.planOutFile || branchCfg?.planOutFile || infraDefaults?.planOutFile || 'tfplan';
  const effectiveStep: PipelineStep = isInfraPipeline
    ? {
        ...step,
        config: {
          ...c,
          ...(usesChdirFlag && !c.workingDirectory && (branchCfg?.workingDirectory || infraDefaults?.workingDirectory)
            ? { workingDirectory: branchCfg?.workingDirectory || infraDefaults?.workingDirectory }
            : {}),
          ...(step.type === 'IaCSecurityScanning' && !c.sourceDirectory && (branchCfg?.workingDirectory || infraDefaults?.workingDirectory)
            ? { sourceDirectory: branchCfg?.workingDirectory || infraDefaults?.workingDirectory }
            : {}),
          ...(step.type === 'TerraformPlan'
            ? {
                varFileMode: c.varFileMode || branchCfg?.varFileMode || infraDefaults?.varFileMode,
                varFile: c.varFile !== undefined ? c.varFile : (branchCfg?.varFile ?? infraDefaults?.varFile),
                autoLoadedVarFiles:
                  c.autoLoadedVarFiles !== undefined
                    ? c.autoLoadedVarFiles
                    : (branchCfg?.autoLoadedVarFiles ?? infraDefaults?.autoLoadedVarFiles),
                selectedVarFiles:
                  c.selectedVarFiles !== undefined
                    ? c.selectedVarFiles
                    : (branchCfg?.selectedVarFiles ?? infraDefaults?.selectedVarFiles),
                runtimeVars:
                  c.runtimeVars !== undefined
                    ? c.runtimeVars
                    : (branchCfg?.runtimeVars ?? infraDefaults?.runtimeVars),
                planOutFile: effectivePlanOutFile,
              }
            : step.type === 'TerraformApply'
            ? {
                usePlanFile: true,
                planOutFile: effectivePlanOutFile,
              }
            : {
                ...(!c.varFileMode && (branchCfg?.varFileMode || infraDefaults?.varFileMode)
                  ? { varFileMode: branchCfg?.varFileMode || infraDefaults?.varFileMode }
                  : {}),
                ...(c.varFile === undefined && (branchCfg?.varFile !== undefined || infraDefaults?.varFile !== undefined)
                  ? { varFile: branchCfg?.varFile ?? infraDefaults?.varFile }
                  : {}),
                ...(c.selectedVarFiles === undefined && (branchCfg?.selectedVarFiles || infraDefaults?.selectedVarFiles)
                  ? { selectedVarFiles: branchCfg?.selectedVarFiles ?? infraDefaults?.selectedVarFiles }
                  : {}),
              }),
          ...(!c.awsRegion && (branchCfg?.awsRegion || infraDefaults?.awsRegion)
            ? { awsRegion: branchCfg?.awsRegion || infraDefaults?.awsRegion }
            : {}),
          ...(!c.cfnRegion && (branchCfg?.awsRegion || infraDefaults?.awsRegion)
            ? { cfnRegion: branchCfg?.awsRegion || infraDefaults?.awsRegion }
            : {}),
        },
      }
    : step;
  const effectivePreview = effectiveStep === step ? preview : generateStepCommandPreview(effectiveStep);

  const planSecretBindings =
    effectiveStep.type === 'TerraformPlan'
      ? buildTerraformPlanCommand({
          workingDirectory: effectiveStep.config.workingDirectory,
          selectedVarFiles: effectiveStep.config.selectedVarFiles,
          varFileMode: effectiveStep.config.varFileMode,
          varFile: effectiveStep.config.varFile,
          runtimeVars: effectiveStep.config.runtimeVars,
          planOutFile: effectiveStep.config.planOutFile,
        }).secretBindings
      : [];

  const inheritsAppDir =
    !isInfraPipeline &&
    (step.type === 'MavenBuild' ||
      step.type === 'NpmInstall' ||
      step.type === 'NodeBuild' ||
      step.type === 'NodeUnitTests' ||
      step.type === 'NodePackageCreation' ||
      step.type === 'PythonDependencyInstall' ||
      step.type === 'PythonBuild' ||
      step.type === 'PythonUnitTests' ||
      step.type === 'PythonPackageCreation' ||
      step.type === 'ExecuteCommand' ||
      step.type === 'RunCommand' ||
      step.type === 'ShellScript' ||
      step.type === 'CustomBuildScript' ||
      step.type === 'CustomSecurityScript' ||
      step.type === 'CustomScript');
  const dir = usesChdirFlag
    ? undefined
    : inheritsAppDir
    ? resolveStepWorkDir(c.workingDirectory)
    : c.workingDirectory;
  const fullScriptOrCmd =
    (step.type === 'ShellScript' ||
      step.type === 'CustomBuildScript' ||
      step.type === 'CustomSecurityScript' ||
      step.type === 'CustomScript') &&
    c.script?.trim()
      ? c.script.trim()
      : effectivePreview.command;
  const cmdLine =
    planSecretBindings.length > 0
      ? `sh '''\n  set +x\n  ${escapeGroovySingle(fullScriptOrCmd)}\n'''`
      : fullScriptOrCmd.includes('\n')
      ? `sh '''\n${fullScriptOrCmd}\n'''`
      : /\$\{[A-Za-z0-9_.]+\}/.test(fullScriptOrCmd)
      ? `sh "${fullScriptOrCmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$(?!\{[A-Za-z0-9_.]+\})/g, '\\$')}"`
      : `sh '${escapeGroovySingle(fullScriptOrCmd)}'`;

  const requiresAwsCreds =
    step.type === 'TerraformInit' ||
    step.type === 'TerraformPlan' ||
    step.type === 'TerraformApply' ||
    step.type === 'TerraformDestroy' ||
    step.type === 'CloudFormationValidate' ||
    step.type === 'CloudFormationPackage' ||
    step.type === 'CloudFormationChangeSet' ||
    step.type === 'CloudFormationDeploy' ||
    step.type === 'CloudFormationDelete';

  let wrappedLines: string[] =
    dir && dir !== '.'
      ? [`dir('${escapeGroovySingle(dir)}') {`, `  ${cmdLine}`, '}']
      : [cmdLine];

  const credentialBindings: string[] = [];

  if (requiresAwsCreds) {
    const awsAuthMode =
      c.awsAuthMode || branchCfg?.awsAuthMode || infraDefaults?.awsAuthMode || 'jenkins_aws_credentials';
    const rawCred =
      c.awsCredentialsId?.trim() ||
      branchCfg?.awsCredentialsId?.trim() ||
      infraDefaults?.awsCredentialsId?.trim() ||
      c.awsConnectorRef?.trim() ||
      branchCfg?.awsConnectorRef?.trim() ||
      infraDefaults?.awsConnectorRef?.trim() ||
      '';
    const awsCredId = rawCred.replace(/^<\+secrets\.getValue\("([^"]+)"\)>$/, '$1');
    const pipelineCredId = (
      branchCfg?.awsCredentialsId?.trim() ||
      infraDefaults?.awsCredentialsId?.trim() ||
      branchCfg?.awsConnectorRef?.trim() ||
      infraDefaults?.awsConnectorRef?.trim() ||
      ''
    ).replace(/^<\+secrets\.getValue\("([^"]+)"\)>$/, '$1');
    const awsRegion = (
      c.awsRegion ||
      c.cfnRegion ||
      branchCfg?.awsRegion ||
      infraDefaults?.awsRegion ||
      ''
    ).trim();

    if (awsRegion && registerStageEnv) {
      registerStageEnv('AWS_DEFAULT_REGION', awsRegion);
      registerStageEnv('AWS_REGION', awsRegion);
    }

    if (awsAuthMode !== 'iam_instance_role' && awsCredId) {
      const credExpr =
        pipelineCredId && awsCredId === pipelineCredId
          ? `"${'${AWS_CREDENTIALS_ID}'}"`
          : `'${escapeGroovySingle(awsCredId)}'`;
      credentialBindings.push(
        `[$class: 'AmazonWebServicesCredentialsBinding', credentialsId: ${credExpr}, accessKeyVariable: 'AWS_ACCESS_KEY_ID', secretKeyVariable: 'AWS_SECRET_ACCESS_KEY']`
      );
    }
  }

  for (const sb of planSecretBindings) {
    const normCredId = normalizeJenkinsCredentialId(sb.credentialId);
    if (!normCredId) continue;
    credentialBindings.push(
      `string(credentialsId: '${escapeGroovySingle(normCredId)}', variable: 'TF_VAR_${escapeGroovySingle(sb.key)}')`
    );
  }

  if (credentialBindings.length > 0) {
    wrappedLines = [
      `withCredentials([${credentialBindings.join(', ')}]) {`,
      ...wrappedLines.map((l) => `  ${l}`),
      '}',
    ];
  }

  return wrappedLines;
}

export interface ResolvedBranchStageEntry {
  nodeId: string;
  source: 'local' | 'shared';
  sharedStageId?: string;
  enabled: boolean;
  stage: PipelineStage;
}

export function resolveBranchStageSequence(
  pipeline: Pipeline,
  branchName: string
): ResolvedBranchStageEntry[] {
  const mb = pipeline.multibranchConfig;
  if (!mb) {
    return pipeline.stages.map((stage) => ({
      nodeId: stage.id,
      source: 'local',
      enabled: true,
      stage,
    }));
  }

  const branchCfg = mb.branchConfigs[branchName];
  if (!branchCfg) {
    return [];
  }

  // Independent per-branch stage list (new Jenkins Multibranch branch workspace model)
  if (Array.isArray(branchCfg.stages)) {
    return branchCfg.stages.map((stage) => ({
      nodeId: stage.id,
      source: 'local',
      enabled: true,
      stage,
    }));
  }

  // Legacy fallback only if older persisted data had nodes[]
  if (Array.isArray(branchCfg.nodes)) {
    const resolved: ResolvedBranchStageEntry[] = [];
    for (const node of branchCfg.nodes) {
      if (node.kind === 'local') {
        resolved.push({
          nodeId: node.id,
          source: 'local',
          enabled: true,
          stage: node.stage,
        });
      } else {
        const shared = (mb.sharedStages || []).find((s) => s.id === node.sharedStageId);
        if (!shared) continue;
        resolved.push({
          nodeId: node.id,
          source: 'shared',
          sharedStageId: shared.id,
          enabled: node.enabled !== false,
          stage: node.parallelGroupId
            ? { ...shared, parallelGroupId: node.parallelGroupId }
            : shared,
        });
      }
    }
    return resolved;
  }

  return [];
}

export function getEffectiveBranchStages(
  pipeline: Pipeline,
  branchName: string
): PipelineStage[] {
  return resolveBranchStageSequence(pipeline, branchName)
    .filter((entry) => entry.enabled)
    .map((entry) => entry.stage);
}

function renderStageGroovy(
  stage: PipelineStage,
  branchCfg: BranchBuildConfig | undefined,
  pipeline: Pipeline,
  sourceNote?: string,
  dockerDefaults?: DockerEnvDefaults | null,
  sonarCounter?: { index: number },
  pipelineUsesAgentNone?: boolean,
  allActiveSteps: PipelineStep[] = [],
  agentMode: AgentProvisioningMode = 'dynamic'
): string {
  const lines: string[] = [];
  if (sourceNote) {
    lines.push(`    // ${sourceNote}`);
  }
  lines.push(`    stage('${escapeGroovySingle(stage.name)}') {`);
  const needsStageAgent =
    Boolean(pipelineUsesAgentNone) &&
    (stage.steps || []).some(
      (s) =>
        s.enabled !== false &&
        (s.type === 'ManualApproval' ||
          s.type === 'EnvironmentApproval' ||
          s.type === 'DeploymentApproval') &&
        ['teams', 'both'].includes(String(s.config?.approvalChannel || 'email').trim().toLowerCase())
    );
  if (needsStageAgent) {
    lines.push(`      agent any`);
  }

  const setupToolsInStage = new Set<string>();
  const usedEnvNames = new Set<string>(
    stage.envVariables.map((v) => v.key.trim()).filter(Boolean)
  );
  const stageCommandEnvs: Array<{ key: string; value: string }> = [];
  const registerCommandEnv = (stepType: string, commandValue: string): string => {
    const envKey = toStepCommandEnvName(stepType, usedEnvNames);
    stageCommandEnvs.push({ key: envKey, value: commandValue });
    return envKey;
  };
  const registerStageEnv = (key: string, value: string): void => {
    const cleanKey = key.trim();
    if (!cleanKey || usedEnvNames.has(cleanKey)) return;
    usedEnvNames.add(cleanKey);
    stageCommandEnvs.push({ key: cleanKey, value });
  };

  const renderedStepsLines: string[] = [];
  if (stage.steps.length === 0) {
    renderedStepsLines.push(
      `        echo 'Stage "${escapeGroovySingle(stage.name)}" configured with no steps yet'`
    );
  } else {
    stage.steps.forEach((step) => {
      renderedStepsLines.push(`        // Step: ${step.name} (${step.type})`);
      let currentSonarIdx = 0;
      if (step.type === 'SonarQubeScan' && step.enabled !== false && sonarCounter) {
        currentSonarIdx = sonarCounter.index;
        sonarCounter.index += 1;
      }
      let stepLines = renderStepGroovyLines(
        step,
        branchCfg,
        pipeline,
        setupToolsInStage,
        dockerDefaults,
        registerCommandEnv,
        registerStageEnv,
        currentSonarIdx,
        agentMode
      );
      if (step.type === 'IaCSecurityScanning' && !stepLines.every((l) => l.trim().startsWith('//'))) {
        const scanner = (step.config?.iacScanner || 'tfsec').toLowerCase();
        if (scanner === 'trivy-config' || scanner === 'tfsec') {
          stepLines = stepLines.map((l) => {
            if (scanner === 'trivy-config') {
              return l.replace(/\btrivy-config\b/g, 'trivy config');
            }
            return l.replace(
              /tfsec ([^\s'"]+)/g,
              'if command -v tfsec >/dev/null 2>&1; then tfsec $1; else trivy config $1; fi'
            );
          });
        }
      }

      const isCommentOnly = stepLines.every((l) => l.trim().startsWith('//'));
      if (agentMode === 'dynamic' && !isCommentOnly) {
        const dynamicContainer = resolveExecutableStepContainerTarget(
          step,
          branchCfg,
          pipeline,
          allActiveSteps
        );
        if (
          dynamicContainer &&
          !stepLines.some((l) => l.includes(`container('${dynamicContainer}')`))
        ) {
          stepLines = [
            `container('${escapeGroovySingle(dynamicContainer)}') {`,
            ...stepLines.map((sl) => `  ${sl}`),
            `}`,
          ];
        }
      } else if (!isCommentOnly) {
        if ((step.type === 'TrivyFSScan' || step.type === 'TrivyImageScan') && !stepLines.some((l) => l.includes("container('trivy')"))) {
          stepLines = ["container('trivy') {", ...stepLines.map((l) => `  ${l}`), "}"];
        }
        if (
          (step.type === 'TerraformInit' ||
            step.type === 'TerraformFormat' ||
            step.type === 'TerraformValidate' ||
            step.type === 'TerraformPlan' ||
            step.type === 'TerraformApply' ||
            step.type === 'TerraformDestroy') &&
          !stepLines.some((l) => l.includes("container('terraform')"))
        ) {
          stepLines = ["container('terraform') {", ...stepLines.map((l) => `  ${l}`), "}"];
        }
        if (step.type === 'IaCSecurityScanning') {
          const scanner = (step.config?.iacScanner || 'tfsec').toLowerCase();
          if (scanner === 'checkov') {
            if (!stepLines.some((l) => l.includes("container('checkov')"))) {
              stepLines = ["container('checkov') {", ...stepLines.map((l) => `  ${l}`), "}"];
            }
          } else if (scanner === 'trivy-config' || scanner === 'tfsec') {
            if (!stepLines.some((l) => l.includes("container('trivy')"))) {
              stepLines = ["container('trivy') {", ...stepLines.map((l) => `  ${l}`), "}"];
            }
          }
        }
        if (step.type.startsWith('Python') && !stepLines.some((l) => l.includes("container('python')"))) {
          stepLines = [`container('python') {`, ...stepLines.map((sl) => `  ${sl}`), `}`];
        } else if (
          (step.type.startsWith('Npm') || step.type.startsWith('Node') || step.type === 'YarnInstall') &&
          !stepLines.some((l) => l.includes("container('node')"))
        ) {
          stepLines = [`container('node') {`, ...stepLines.map((sl) => `  ${sl}`), `}`];
        }
        if (
          (step.type === 'ExecuteCommand' || step.type === 'RunCommand') &&
          step.enabled !== false
        ) {
          const targetContainer = resolveStepContainerName(step);
          if (
            targetContainer &&
            !stepLines.some((l) => l.includes(`container('${targetContainer}')`))
          ) {
            stepLines = [
              `container('${escapeGroovySingle(targetContainer)}') {`,
              ...stepLines.map((sl) => `  ${sl}`),
              `}`,
            ];
          }
        }
      }
      const validVars = (step.envVariables || []).filter((v) => v.key.trim());
      if (validVars.length > 0) {
        const plainVars = validVars.filter((v) => !v.isSecret);
        const secretVars = validVars.filter((v) => v.isSecret);
        if (plainVars.length > 0) {
          const envPairs = plainVars
            .map((v) => `'${escapeGroovySingle(v.key.trim())}=${escapeGroovySingle(v.value)}'`)
            .join(', ');
          stepLines = [
            `withEnv([${envPairs}]) {`,
            ...stepLines.map((sl) => `  ${sl}`),
            `}`,
          ];
        }
        if (secretVars.length > 0) {
          const bindings = secretVars
            .map((v) => {
              const secretId = normalizeJenkinsCredentialId(v.value);
              return `string(credentialsId: '${escapeGroovySingle(secretId)}', variable: '${escapeGroovySingle(v.key.trim())}')`;
            })
            .join(', ');
          stepLines = [
            `withCredentials([${bindings}]) {`,
            ...stepLines.map((sl) => `  ${sl}`),
            `}`,
          ];
        }
      }
      stepLines.forEach((sl) => renderedStepsLines.push(`        ${sl}`));
    });
  }

  if (stage.envVariables.length > 0 || stageCommandEnvs.length > 0) {
    lines.push('      environment {');
    stage.envVariables.forEach((v) => {
      if (v.isSecret) {
        const secretId = normalizeJenkinsCredentialId(v.value);
        lines.push(`        ${v.key} = credentials('${escapeGroovySingle(secretId)}')`);
      } else {
        lines.push(`        ${v.key} = '${escapeGroovySingle(v.value)}'`);
      }
    });
    stageCommandEnvs.forEach((cmdEnv) => {
      lines.push(`        ${cmdEnv.key} = ${formatGroovyEnvValue(cmdEnv.value)}`);
    });
    lines.push('      }');
  }

  lines.push('      steps {');
  lines.push(...renderedStepsLines);
  lines.push('      }');
  lines.push('    }');
  return lines.join('\n');
}

function resolveDockerEnvDefaults(
  resolvedSequence: ResolvedBranchStageEntry[],
  branchCfg: BranchBuildConfig | undefined,
  pipeline: Pipeline
): DockerEnvDefaults | null {
  const allSteps = resolvedSequence.flatMap((entry) => entry.stage.steps || []);
  const buildStep = allSteps.find(
    (s) => s.type === 'DockerBuildAndTag' || s.type === 'ContainerImageBuild'
  );
  const pushStep = allSteps.find((s) => s.type === 'DockerPush');
  if (!buildStep && !pushStep) return null;

  const cont = pipeline.multibranchConfig?.containerization;
  const pushCfg = pushStep?.config || {};
  const buildCfg = buildStep?.config || {};

  const customRepo =
    pushCfg.repository && pushCfg.repository !== 'myapp' ? pushCfg.repository : '';
  const imageName =
    customRepo ||
    pushCfg.imageName ||
    buildCfg.imageName ||
    cont?.repository ||
    cont?.imageName ||
    pipeline.identifier ||
    'myapp';
  const imageTag =
    buildCfg.imageTag ||
    pushCfg.imageTag ||
    branchCfg?.dockerImageTag ||
    '${BUILD_NUMBER}';
  const harborUrl = (pushCfg.registryUrl || cont?.registryUrl || 'docker.io')
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  const harborCredentials = normalizeJenkinsCredentialId(
    pushCfg.credentialsRef || cont?.credentialsRef,
    'harbor-credentials'
  );

  return {
    imageName,
    imageTag,
    harborUrl,
    harborCredentials,
  };
}

export function generateExecutableJenkinsfile(
  pipeline: Pipeline,
  branchName?: string
): string {
  const mode = pipeline.pipelineMode || (pipeline.multibranchConfig ? 'Multibranch' : 'SingleBranch');
  const branch =
    branchName ||
    pipeline.singleBranch ||
    pipeline.singleBranchRepo?.branch ||
    pipeline.multibranchConfig?.selectedBranches[0] ||
    'main';
  const branchCfg = pipeline.multibranchConfig?.branchConfigs[branch];
  const version = (pipeline.currentConfigVersion || 0) + 1;
  const resolvedSequence = resolveBranchStageSequence(pipeline, branch);
  const dockerDefaults = resolveDockerEnvDefaults(resolvedSequence, branchCfg, pipeline);
  const allActiveSteps = resolvedSequence
    .filter((e) => e.enabled)
    .flatMap((e) => e.stage.steps || [])
    .filter((s) => s.enabled !== false);
  const hasPythonStep = allActiveSteps.some((s) => s.type.startsWith('Python'));
  const hasNodeStep = allActiveSteps.some(
    (s) => s.type.startsWith('Npm') || s.type.startsWith('Node') || s.type === 'YarnInstall'
  );
  const hasJavaStep = allActiveSteps.some(
    (s) =>
      s.type === 'MavenBuild' ||
      s.type === 'GradleBuild' ||
      s.type === 'MavenDeployNexus' ||
      s.type === 'GradlePublishNexus'
  );
  const hasTerraformStep =
    (pipeline.applicationType === 'Infrastructure' &&
      (branchCfg?.infraProvider ||
        pipeline.infraProvider ||
        pipeline.multibranchConfig?.infraProvider ||
        'Terraform') === 'Terraform') ||
    allActiveSteps.some(
      (s) =>
        s.type === 'TerraformInit' ||
        s.type === 'TerraformFormat' ||
        s.type === 'TerraformValidate' ||
        s.type === 'TerraformPlan' ||
        s.type === 'TerraformApply' ||
        s.type === 'TerraformDestroy'
    );
  const usesTrivyInTf = allActiveSteps.some(
    (s) =>
      s.type === 'TrivyFSScan' ||
      s.type === 'TrivyImageScan' ||
      (s.type === 'IaCSecurityScanning' &&
        (s.config?.iacScanner === 'tfsec' || s.config?.iacScanner === 'trivy-config' || !s.config?.iacScanner))
  );
  const usesCheckovInTf = allActiveSteps.some(
    (s) => s.type === 'IaCSecurityScanning' && s.config?.iacScanner === 'checkov'
  );
  const langLower = (branchCfg?.language || '').toLowerCase();
  const toolLower = (branchCfg?.buildTool || '').toLowerCase();
  const usesPythonRuntime =
    !hasTerraformStep &&
    (hasPythonStep ||
      (!hasJavaStep && !hasNodeStep && (langLower === 'python' || toolLower === 'pip' || toolLower === 'poetry')));
  const depPythonStep = allActiveSteps.find((s) => s.type === 'PythonDependencyInstall');
  const explicitPythonStep = allActiveSteps.find(
    (s) => s.type.startsWith('Python') && Boolean(s.config?.pythonVersion?.trim())
  );
  const resolvedPythonVersion = usesPythonRuntime
    ? (
        depPythonStep?.config?.pythonVersion?.trim() ||
        explicitPythonStep?.config?.pythonVersion?.trim() ||
        branchCfg?.runtimeVersion?.trim() ||
        '3.12'
      )
    : '';
  const agentLabel = hasTerraformStep
    ? null
    : usesPythonRuntime
    ? getPythonAgentLabel(resolvedPythonVersion)
    : hasNodeStep || (!hasJavaStep && (langLower.includes('node') || langLower === 'javascript' || langLower === 'typescript' || toolLower === 'npm' || toolLower === 'yarn'))
    ? 'nodejs-agent'
    : hasJavaStep || langLower === 'java' || toolLower === 'maven' || toolLower === 'gradle' || allActiveSteps.some((s) => s.type === 'DockerBuildAndTag' || s.type === 'ContainerImageBuild' || s.type === 'DockerPush')
    ? 'java-agent'
    : null;
  const activeStagesList = resolvedSequence.filter((e) => e.enabled).map((e) => e.stage);
  const customContainers = collectCustomContainers(activeStagesList);
  const customImagePullSecrets = collectImagePullSecrets(customContainers);
  const customContainerNames = new Set(customContainers.map((cc) => cc.name));

  const terraformPodLines: string[] = hasTerraformStep
    ? [
        `  agent {`,
        `    kubernetes {`,
        `      yaml '''`,
        `apiVersion: v1`,
        `kind: Pod`,
        `spec:`,
        ...(customImagePullSecrets.length > 0
          ? [
              `  imagePullSecrets:`,
              ...customImagePullSecrets.map((sec) => `    - name: ${sec}`),
            ]
          : []),
        `  containers:`,
        ...(!customContainerNames.has('terraform')
          ? [
              `    - name: terraform`,
              `      image: hashicorp/terraform:1.9`,
              `      command:`,
              `        - /bin/sh`,
              `        - -c`,
              `        - "sleep 8640000"`,
              `      tty: true`,
            ]
          : []),
        ...(usesTrivyInTf && !customContainerNames.has('trivy')
          ? [
              `    - name: trivy`,
              `      image: aquasec/trivy:latest`,
              `      command:`,
              `        - sleep`,
              `        - "8640000"`,
              `      tty: true`,
            ]
          : []),
        ...(usesCheckovInTf && !customContainerNames.has('checkov')
          ? [
              `    - name: checkov`,
              `      image: bridgecrew/checkov:latest`,
              `      command:`,
              `        - sleep`,
              `        - "8640000"`,
              `      tty: true`,
            ]
          : []),
        ...customContainers.flatMap((cc) => renderCustomContainerYamlLines(cc)),
        `'''`,
        `    }`,
        `  }`,
      ]
    : [];
  const activeEntries = resolvedSequence.filter((entry) => entry.enabled);
  const activeSteps = activeEntries.flatMap((entry) =>
    (entry.stage.steps || []).filter((s) => s.enabled !== false)
  );
  const usesMaven = activeSteps.some(
    (s) =>
      s.type === 'MavenBuild' ||
      s.type === 'MavenDeployNexus' ||
      (s.type === 'SonarQubeScan' && s.config?.scannerConfig === 'maven')
  );
  const sonarStep = activeSteps.find(
    (s) => s.type === 'SonarQubeScan' || s.type === 'QualityGate'
  );
  const usesSonar = Boolean(sonarStep);
  const approvalSteps = activeSteps.filter(
    (s) =>
      s.type === 'ManualApproval' ||
      s.type === 'EnvironmentApproval' ||
      s.type === 'DeploymentApproval'
  );
  const hasNonApprovalSteps = activeSteps.some(
    (s) =>
      s.type !== 'ManualApproval' &&
      s.type !== 'EnvironmentApproval' &&
      s.type !== 'DeploymentApproval'
  );
  const approvalTotalMinutes = approvalSteps.reduce(
    (sum, s) => sum + parseApprovalTimeout(s.config || {}).minutes,
    0
  );
  const globalTimeoutMinutes =
    approvalTotalMinutes > 0 ? Math.max(60, approvalTotalMinutes + 60) : 60;

  const envMap = new Map<string, { value: string; isSecret?: boolean }>();
  pipeline.variables.forEach((v) => {
    if (v.key.trim()) envMap.set(v.key.trim(), { value: v.value, isSecret: v.isSecret });
  });
  branchCfg?.envVariables.forEach((v) => {
    if (v.key.trim()) envMap.set(v.key.trim(), { value: v.value, isSecret: v.isSecret });
  });
  if (dockerDefaults) {
    if (!envMap.has('IMAGE_NAME')) envMap.set('IMAGE_NAME', { value: dockerDefaults.imageName });
    if (!envMap.has('IMAGE_TAG')) envMap.set('IMAGE_TAG', { value: dockerDefaults.imageTag });
    if (!envMap.has('HARBOR_URL')) envMap.set('HARBOR_URL', { value: dockerDefaults.harborUrl });
    if (!envMap.has('HARBOR_CREDENTIALS')) {
      envMap.set('HARBOR_CREDENTIALS', { value: dockerDefaults.harborCredentials });
    }
  }
  envMap.set('PIPELINE_NAME', { value: pipeline.name });
  envMap.set('PIPELINE_MODE', { value: mode });
  envMap.set('TARGET_BRANCH', { value: branch });
  if (usesSonar) {
    const sonarCredId = normalizeJenkinsCredentialId(
      sonarStep?.config?.credentialsRef,
      'sonarqube-token'
    );
    if (!envMap.has('SONARQUBE_SERVER')) {
      envMap.set('SONARQUBE_SERVER', { value: 'sonar-server' });
    }
    if (!envMap.has('SONAR_TOKEN')) {
      envMap.set('SONAR_TOKEN', { value: sonarCredId, isSecret: true });
    }
  }
  if (pipeline.applicationType === 'Infrastructure') {
    const awsDefs = pipeline.infraAwsDefaults || pipeline.multibranchConfig?.infraAwsDefaults;
    const effectiveProvider =
      branchCfg?.infraProvider ||
      pipeline.infraProvider ||
      pipeline.multibranchConfig?.infraProvider ||
      'Terraform';
    envMap.set('INFRA_PROVIDER', { value: effectiveProvider });
    const effectiveAuthMode = branchCfg?.awsAuthMode || awsDefs?.awsAuthMode;
    const defaultCredId = (
      branchCfg?.awsCredentialsId?.trim() ||
      awsDefs?.awsCredentialsId?.trim() ||
      branchCfg?.awsConnectorRef?.trim() ||
      awsDefs?.awsConnectorRef?.trim() ||
      ''
    ).replace(/^<\+secrets\.getValue\("([^"]+)"\)>$/, '$1');
    if (
      effectiveAuthMode !== 'iam_instance_role' &&
      defaultCredId &&
      !envMap.has('AWS_CREDENTIALS_ID')
    ) {
      envMap.set('AWS_CREDENTIALS_ID', { value: defaultCredId });
    }
    const defaultRegion = (branchCfg?.awsRegion || awsDefs?.awsRegion || '').trim();
    if (defaultRegion && !envMap.has('AWS_DEFAULT_REGION')) {
      envMap.set('AWS_DEFAULT_REGION', { value: defaultRegion });
    }
    if (defaultRegion && !envMap.has('AWS_REGION')) {
      envMap.set('AWS_REGION', { value: defaultRegion });
    }
    if (branchCfg?.deploymentEnvironment && !envMap.has('DEPLOY_ENV')) {
      envMap.set('DEPLOY_ENV', { value: branchCfg.deploymentEnvironment });
    }
  }
  if (branchCfg && pipeline.applicationType !== 'Infrastructure') {
    envMap.set('APP_LANGUAGE', { value: branchCfg.language || '' });
    envMap.set('BUILD_TOOL', { value: branchCfg.buildTool || '' });
    envMap.set('RUNTIME_VERSION', { value: branchCfg.runtimeVersion || '' });
    envMap.set('DEPLOY_ENV', { value: branchCfg.deploymentEnvironment || '' });
    envMap.set('DOCKER_IMAGE_TAG', { value: branchCfg.dockerImageTag || '${BUILD_NUMBER}' });
  }

  const poetryStep = activeSteps.find(
    (s) =>
      (s.type === 'PythonDependencyInstall' ||
        s.type === 'PythonUnitTests' ||
        s.type === 'PythonBuild' ||
        s.type === 'PythonPublish') &&
      s.config?.dependencyManager === 'Poetry'
  );
  const poetryVersion = (
    depPythonStep?.config?.poetryVersion ||
    poetryStep?.config?.poetryVersion ||
    branchCfg?.poetryVersion ||
    ''
  ).trim();
  const usesPoetryEnv =
    (depPythonStep?.config?.dependencyManager === 'Poetry' || Boolean(poetryStep)) &&
    Boolean(poetryVersion);

  const agentProvisioningMode = resolveAgentProvisioningMode(pipeline, branchCfg);
  const dynamicPodSpec = resolveDynamicKubernetesPodSpec(pipeline, branch, activeStagesList);
  const effectiveAgentLabel = dynamicPodSpec.predefinedLabel || agentLabel;
  const pipelineUsesAgentNone =
    (agentProvisioningMode === 'dynamic' || !hasTerraformStep) &&
    approvalSteps.length > 0 &&
    !hasNonApprovalSteps;

  const customPodAgentLines: string[] =
    customContainers.length > 0 && !hasTerraformStep && !pipelineUsesAgentNone
      ? [
          `  agent {`,
          `    kubernetes {`,
          ...(effectiveAgentLabel
            ? [
                `      inheritFrom '${effectiveAgentLabel}'`,
                `      yamlMergeStrategy merge()`,
              ]
            : []),
          `      yaml '''`,
          `apiVersion: v1`,
          `kind: Pod`,
          `spec:`,
          ...(customImagePullSecrets.length > 0
            ? [
                `  imagePullSecrets:`,
                ...customImagePullSecrets.map((sec) => `    - name: ${sec}`),
              ]
            : []),
          `  containers:`,
          ...customContainers.flatMap((cc) => renderCustomContainerYamlLines(cc)),
          `'''`,
          `    }`,
          `  }`,
        ]
      : [];

  const resolvedAgentBlockLines: string[] = pipelineUsesAgentNone
    ? [`  agent none`]
    : agentProvisioningMode === 'dynamic'
    ? renderDynamicKubernetesAgentLines(dynamicPodSpec)
    : hasTerraformStep
    ? terraformPodLines
    : customContainers.length > 0
    ? customPodAgentLines
    : effectiveAgentLabel
    ? [`  agent {`, `    label '${effectiveAgentLabel}'`, `  }`]
    : [`  agent any`];

  const includeHostMavenTool = agentProvisioningMode === 'predefined' && usesMaven;

  const header = [
    `// ============================================================================`,
    `// Auto-Generated Jenkinsfile by Self-Service CI/CD PaaS (Config v${version})`,
    `// Command Templates: inline-commands.json (Direct Inline CLI Execution)`,
    `// Pipeline: ${pipeline.name} (${pipeline.identifier}) | Mode: ${mode} | Branch: ${branch}`,
    `// ============================================================================`,
    ``,
    `pipeline {`,
    ...resolvedAgentBlockLines,
    ...(includeHostMavenTool ? [``, `  tools {`, `    maven 'maven3'`, `  }`] : []),
    ``,
    `  options {`,
    `    timestamps()`,
    `    disableConcurrentBuilds()`,
    `    timeout(time: ${globalTimeoutMinutes}, unit: 'MINUTES')`,
    `  }`,
    ``,
    `  environment {`,
    ...Array.from(envMap.entries()).map(([k, info]) => {
      if (info.isSecret) {
        const secretId = normalizeJenkinsCredentialId(info.value);
        return `    ${k} = credentials('${escapeGroovySingle(secretId)}')`;
      }
      return `    ${k} = "${escapeGroovyDouble(info.value)}"`;
    }),
    ...(usesPoetryEnv
      ? [
          ...(!envMap.has('POETRY_VERSION')
            ? [`    POETRY_VERSION = '${escapeGroovySingle(poetryVersion)}'`]
            : []),
          ...(!envMap.has('POETRY_VIRTUALENVS_IN_PROJECT')
            ? [`    POETRY_VIRTUALENVS_IN_PROJECT = 'true'`]
            : []),
          ...(!envMap.has('POETRY_NO_INTERACTION')
            ? [`    POETRY_NO_INTERACTION = '1'`]
            : []),
        ]
      : []),
    `  }`,
    ``,
    `  stages {`,
  ];

  const sonarCounter = { index: 0 };
  const stageSnippets = resolvedSequence.map((entry) => {
    const note = entry.stage.templateRef
      ? `Instantiated from Stage Template "${entry.stage.templateRef.templateName}" for branch "${branch}"`
      : `Branch Stage for "${branch}"`;
    return renderStageGroovy(
      entry.stage,
      branchCfg,
      pipeline,
      note,
      dockerDefaults,
      sonarCounter,
      pipelineUsesAgentNone,
      activeSteps,
      agentProvisioningMode
    );
  });

  const stagesBlock =
    activeEntries.length > 0
      ? stageSnippets.join('\n\n')
      : [
          `    stage('Configure Stages for ${escapeGroovySingle(branch)}') {`,
          `      steps {`,
          `        echo 'Add stages or apply a Stage Template for "${escapeGroovySingle(branch)}" in Pipeline Studio and save.'`,
          `      }`,
          `    }`,
        ].join('\n');

  const footer = [
    `  }`,
    ``,
    `  post {`,
    `    always {`,
    `      echo "Completed ${escapeGroovyDouble(pipeline.name)} on branch ${escapeGroovyDouble(branch)} (Config v${version})"`,
    `    }`,
    `  }`,
    `}`,
  ];

  return [...header, stagesBlock, ...footer]
    .join('\n')
    .replace(/^[ \t]+EOF$/gm, 'EOF');
}

export interface ProvisioningPipelineResult {
  updatedPipeline: Pipeline;
  updatedJob: JenkinsMultibranchJob;
  conflicts: GeneratedJenkinsfileRecord[];
  committedCount: number;
  skippedUnchangedCount: number;
  versionCreated: number;
}

export function generateCommitAndProvisionJenkins(
  pipeline: Pipeline,
  existingJob?: JenkinsMultibranchJob,
  confirmedOverwriteBranches: string[] = [],
  targetBranch?: string
): ProvisioningPipelineResult {
  const nowIso = new Date().toISOString();
  const mode = pipeline.pipelineMode || (pipeline.multibranchConfig ? 'Multibranch' : 'SingleBranch');
  const prevCommittedHashes = existingJob?.committedHashes || {};
  const prevGenerated = pipeline.generatedJenkinsfiles || {};
  const nextVersion = (pipeline.currentConfigVersion || 0) + 1;

  const allBranches: string[] =
    mode === 'Multibranch' && pipeline.multibranchConfig
      ? pipeline.multibranchConfig.selectedBranches
      : [
          pipeline.singleBranch ||
            pipeline.singleBranchRepo?.branch ||
            pipeline.gitSource?.branch ||
            'main',
        ];

  // When saving inside a specific branch workspace, only regenerate & commit that branch's Jenkinsfile!
  const targetBranches: string[] =
    mode === 'Multibranch' && targetBranch && allBranches.includes(targetBranch)
      ? [targetBranch]
      : allBranches;

  const generatedMap: Record<string, GeneratedJenkinsfileRecord> = { ...prevGenerated };
  const conflicts: GeneratedJenkinsfileRecord[] = [];
  const nextCommittedHashes: Record<string, string> = { ...prevCommittedHashes };
  const logs: string[] = [];
  let committedCount = 0;
  let skippedUnchangedCount = 0;

  for (const branch of targetBranches) {
    const branchCfg = pipeline.multibranchConfig?.branchConfigs[branch];
    const discovered = pipeline.multibranchConfig?.discoveredBranches.find(
      (d) => d.name === branch
    );
    const fallbackAppDir = normalizeApplicationDirectory(
      pipeline.applicationDirectory ||
        pipeline.multibranchConfig?.applicationDirectory ||
        pipeline.singleBranchRepo?.applicationDirectory ||
        './'
    );
    const jfPath = normalizeJenkinsfilePath(
      branchCfg?.jenkinsfilePath ||
        pipeline.multibranchConfig?.defaultJenkinsfilePath ||
        pipeline.singleBranchRepo?.jenkinsfilePath ||
        deriveJenkinsfilePath(fallbackAppDir)
    );

    const content = generateExecutableJenkinsfile(
      { ...pipeline, currentConfigVersion: nextVersion - 1 },
      branch
    );
    const contentHash = computeContentHash(content);

    const hadPreExisting = Boolean(discovered?.hasExistingJenkinsfile);
    const alreadyConfirmed =
      confirmedOverwriteBranches.includes(branch) ||
      Boolean(branchCfg?.overwriteConfirmed) ||
      Boolean(discovered?.overwriteConfirmed) ||
      Boolean(prevGenerated[branch]?.overwriteConfirmed) ||
      Boolean(prevCommittedHashes[branch]);

    if (hadPreExisting && !alreadyConfirmed) {
      const conflictRec: GeneratedJenkinsfileRecord = {
        branch,
        jenkinsfilePath: jfPath,
        content,
        contentHash,
        status: 'ConflictDetected',
        conflictMessage: `Pre-existing Jenkinsfile found at "${jfPath}" on branch "${branch}". Explicit confirmation is required before overwriting.`,
        overwriteConfirmed: false,
      };
      generatedMap[branch] = conflictRec;
      conflicts.push(conflictRec);
      logs.push(
        `[${nowIso}] Conflict paused on "${branch}" (${jfPath}) — awaiting user overwrite confirmation.`
      );
      continue;
    }

    if (prevCommittedHashes[branch] === contentHash && prevGenerated[branch]?.commitSha) {
      generatedMap[branch] = {
        ...prevGenerated[branch],
        status: 'Committed',
        overwriteConfirmed: alreadyConfirmed,
      };
      skippedUnchangedCount++;
      logs.push(
        `[${nowIso}] Branch "${branch}" Jenkinsfile hash (${contentHash}) unchanged — skipped duplicate commit.`
      );
      continue;
    }

    const commitSha = computeContentHash(`${branch}:${contentHash}:${nowIso}`) + 'a4c9';
    generatedMap[branch] = {
      branch,
      jenkinsfilePath: jfPath,
      content,
      contentHash,
      commitSha,
      committedAt: nowIso,
      status: 'Committed',
      overwriteConfirmed: alreadyConfirmed,
    };
    nextCommittedHashes[branch] = contentHash;
    committedCount++;
    logs.push(
      `[${nowIso}] Generated & pushed ${jfPath} to "${branch}" (commit ${commitSha.slice(0, 8)}, hash ${contentHash}).`
    );
  }

  const combinedHash = computeContentHash(
    allBranches.map((b) => `${b}:${generatedMap[b]?.contentHash || ''}`).join('|')
  );

  const mb = pipeline.multibranchConfig;
  const stageCount = mb
    ? targetBranches.reduce((acc, b) => acc + getEffectiveBranchStages(pipeline, b).length, 0)
    : pipeline.stages.length;
  const stepCount = mb
    ? targetBranches.reduce(
        (acc, b) =>
          acc +
          getEffectiveBranchStages(pipeline, b).reduce((sAcc, st) => sAcc + st.steps.length, 0),
        0
      )
    : pipeline.stages.reduce((acc, s) => acc + s.steps.length, 0);

  const scopeLabel = targetBranch ? `branch "${targetBranch}": ` : '';
  const newVersionRecord: PipelineConfigVersion = {
    version: nextVersion,
    savedAt: nowIso,
    savedBy: 'Elena Rostova',
    contentHash: combinedHash,
    summary: `${scopeLabel}${stageCount} stage(s), ${stepCount} step(s) · ${committedCount} committed, ${conflicts.length} conflict(s)`,
    stageCount,
    stepCount,
    generatedJenkinsfiles: generatedMap,
  };

  // Update branch configs overwriteConfirmed flags if confirmed
  let nextMultibranch = pipeline.multibranchConfig;
  if (nextMultibranch && confirmedOverwriteBranches.length > 0) {
    const updatedBranchConfigs = { ...nextMultibranch.branchConfigs };
    const updatedDiscovered = nextMultibranch.discoveredBranches.map((d) =>
      confirmedOverwriteBranches.includes(d.name) ? { ...d, overwriteConfirmed: true } : d
    );
    confirmedOverwriteBranches.forEach((b) => {
      if (updatedBranchConfigs[b]) {
        updatedBranchConfigs[b] = { ...updatedBranchConfigs[b], overwriteConfirmed: true };
      }
    });
    nextMultibranch = {
      ...nextMultibranch,
      discoveredBranches: updatedDiscovered,
      branchConfigs: updatedBranchConfigs,
    };
  }

  // Create/Update Jenkins Job AFTER commits
  const isMultibranch = mode === 'Multibranch' && Boolean(nextMultibranch);
  const parentJobName = isMultibranch ? `mb-${pipeline.identifier}` : pipeline.identifier;
  const repoUrl =
    nextMultibranch?.repoUrl ||
    pipeline.singleBranchRepo?.repoUrl ||
    pipeline.gitSource?.repoUrl ||
    'https://github.com/acme-cloud/service.git';
  const provider =
    nextMultibranch?.provider || pipeline.singleBranchRepo?.provider || 'GitHub';
  const credentialsRef =
    nextMultibranch?.credentialsRef ||
    pipeline.singleBranchRepo?.credentialsRef ||
    '<+secrets.getValue("github_enterprise_pat")>';

  const childJobs: JenkinsChildJob[] = allBranches.map((branchName) => {
    const existingChild = existingJob?.childJobs.find((c) => c.branch === branchName);
    const rec = generatedMap[branchName];
    const encoded = encodeURIComponent(branchName);
    const fullJobPath = isMultibranch
      ? `jenkins/job/${parentJobName}/job/${encoded}`
      : `jenkins/job/${parentJobName}`;

    if (targetBranch && branchName !== targetBranch && existingChild) {
      return existingChild;
    }

    return {
      branch: branchName,
      jobName: isMultibranch ? encoded : parentJobName,
      fullJobPath,
      jenkinsfilePath: rec?.jenkinsfilePath || existingChild?.jenkinsfilePath || 'Jenkinsfile',
      lastCommitSha: rec?.commitSha || existingChild?.lastCommitSha,
      lastIndexedAt: nowIso,
      status:
        rec?.status === 'ConflictDetected'
          ? 'ConflictPaused'
          : rec?.status === 'Committed'
          ? 'Indexed'
          : existingChild?.status || 'PendingCommit',
    };
  });

  if (isMultibranch) {
    if (targetBranch) {
      logs.push(
        `[${nowIso}] Triggered Jenkins Multibranch indexing for branch job "${targetBranch}" under parent "${parentJobName}".`
      );
    } else {
      logs.push(
        `[${nowIso}] Configured Jenkins Multibranch parent job "${parentJobName}" & triggered branch indexing (${childJobs.filter((c) => c.status === 'Indexed').length}/${childJobs.length} branch jobs indexed).`
      );
    }
  } else {
    logs.push(
      `[${nowIso}] Configured Jenkins Pipeline job "${parentJobName}" tracking branch "${targetBranches[0]}" (${childJobs[0]?.jenkinsfilePath}).`
    );
  }

  const updatedJob: JenkinsMultibranchJob = {
    id: existingJob?.id || pipeline.jenkinsJobId || createId('jmb'),
    pipelineId: pipeline.id,
    jobKind: isMultibranch ? 'Multibranch' : 'Pipeline',
    parentJobName,
    repoUrl,
    provider,
    credentialsRef,
    branch: isMultibranch ? undefined : targetBranches[0],
    includePattern: nextMultibranch?.includePattern || '*',
    excludePattern: nextMultibranch?.excludePattern || '',
    futureBranchDiscovery: nextMultibranch?.futureBranchDiscovery ?? false,
    futureBranchPatterns: nextMultibranch?.futureBranchPatterns || [],
    defaultJenkinsfilePath:
      nextMultibranch?.defaultJenkinsfilePath ||
      pipeline.singleBranchRepo?.jenkinsfilePath ||
      'Jenkinsfile',
    lastIndexedAt: nowIso,
    indexingStatus: conflicts.length > 0 && committedCount === 0 ? 'WaitingCommit' : 'Indexed',
    childJobs,
    committedHashes: nextCommittedHashes,
    indexingLog: existingJob ? [...logs, ...existingJob.indexingLog].slice(0, 30) : logs,
  };

  const prevVersions = pipeline.configVersions || [];
  const updatedPipeline: Pipeline = {
    ...pipeline,
    multibranchConfig: nextMultibranch,
    jenkinsJobId: updatedJob.id,
    currentConfigVersion: nextVersion,
    configVersions: [newVersionRecord, ...prevVersions].slice(0, 20),
    generatedJenkinsfiles: generatedMap,
    updatedAt: nowIso,
    lastSavedAt: nowIso,
  };

  return {
    updatedPipeline,
    updatedJob,
    conflicts,
    committedCount,
    skippedUnchangedCount,
    versionCreated: nextVersion,
  };
}

export function triggerJenkinsReindex(
  pipeline: Pipeline,
  existingJob: JenkinsMultibranchJob | undefined,
  simulatedNewBranch?: string,
  stageTemplates: StageTemplate[] = []
): { updatedPipeline: Pipeline; updatedJob: JenkinsMultibranchJob; autoOnboardedBranch?: string } {
  if (!pipeline.multibranchConfig) {
    throw new Error('Pipeline does not have multibranch configuration.');
  }
  const mb = JSON.parse(JSON.stringify(pipeline.multibranchConfig)) as NonNullable<
    Pipeline['multibranchConfig']
  >;
  const nowIso = new Date().toISOString();
  let autoOnboardedBranch: string | undefined;

  if (simulatedNewBranch && simulatedNewBranch.trim()) {
    const cleanBranch = simulatedNewBranch.trim();
    const matchesFuture =
      mb.futureBranchDiscovery &&
      mb.futureBranchPatterns.some((pat) => matchesGlobPattern(cleanBranch, pat));

    const alreadyExists = mb.discoveredBranches.some((b) => b.name === cleanBranch);
    if (!alreadyExists) {
      const isInfra = pipeline.applicationType === 'Infrastructure';
      const infraProv: InfraProvider =
        mb.infraProvider || pipeline.infraProvider || 'Terraform';
      const lower = cleanBranch.toLowerCase();
      const detectedLang: BranchLanguage = lower.includes('py') || lower.includes('ml')
        ? 'Python'
        : lower.startsWith('release/') || lower.includes('ui') || lower.includes('web')
        ? 'Node.js'
        : 'Java';
      const detectedTool: BranchBuildTool =
        detectedLang === 'Python'
          ? 'pip'
          : detectedLang === 'Node.js'
          ? 'npm'
          : lower.includes('gradle')
          ? 'Gradle'
          : 'Maven';
      const detectedRuntime = isInfra
        ? infraProv === 'CloudFormation'
          ? 'CFN'
          : `HCL · ${mb.infraAwsDefaults?.varFile || 'terraform.tfvars'}`
        : detectedLang === 'Python'
        ? '3.11'
        : detectedLang === 'Node.js'
        ? '20'
        : '21';
      const infraFile =
        infraProv === 'CloudFormation'
          ? 'infra/template.yaml'
          : `${mb.infraAwsDefaults?.workingDirectory?.trim() || 'terraform/dev'}/main.tf`;

      const mbAppDir = normalizeApplicationDirectory(mb.applicationDirectory || pipeline.applicationDirectory);
      const mbAppRel = toRepoRelativeDir(mbAppDir);
      const rawDetectedFile = isInfra ? infraFile : getBuildFileForTool(detectedLang, detectedTool);
      const scopedDetectedFile =
        isInfra || mbAppRel === '.' || rawDetectedFile.includes('/')
          ? rawDetectedFile
          : `${mbAppRel}/${rawDetectedFile}`;
      const mbDefaultJf = normalizeJenkinsfilePath(
        mb.defaultJenkinsfilePath || deriveJenkinsfilePath(mbAppDir)
      );

      const discovered: DiscoveredBranch = {
        name: cleanBranch,
        lastCommit: Math.random().toString(16).slice(2, 14),
        lastAuthor: 'Elena Rostova',
        updatedAt: nowIso,
        hasExistingJenkinsfile: false,
        jenkinsfilePath: mbDefaultJf,
        detectedBuildFile: scopedDetectedFile,
        detectedLanguage: detectedLang,
        detectedBuildTool: detectedTool,
        detectedRuntime,
        ...(isInfra ? { detectedInfraProvider: infraProv, detectedIacFiles: infraFile } : {}),
      };
      mb.discoveredBranches.unshift(discovered);

      if (matchesFuture) {
        if (!mb.selectedBranches.includes(cleanBranch)) {
          mb.selectedBranches.push(cleanBranch);
        }
        const newCfg = createBranchBuildConfigFromDiscovered(
          discovered,
          mbDefaultJf,
          pipeline.name,
          mb.globalSecurity,
          mb.containerization,
          {
            applicationType: pipeline.applicationType,
            infraProvider: infraProv,
            awsDefaults: mb.infraAwsDefaults,
            applicationDirectory: mbAppDir,
          }
        );
        // Apply any configured default Stage Templates as independent branch copies
        if (mb.defaultTemplateIds && mb.defaultTemplateIds.length > 0 && stageTemplates.length > 0) {
          newCfg.stages = mb.defaultTemplateIds
            .map((tplId) => stageTemplates.find((t) => t.id === tplId))
            .filter((t): t is StageTemplate => Boolean(t))
            .flatMap((tpl) => {
              const instantiated = instantiateStagesFromTemplateFolder(tpl, {
                appName: pipeline.name,
                branchName: cleanBranch,
                buildNumber: '1',
                environment: newCfg.deploymentEnvironment,
              });
              if (!isInfra) return instantiated;
              return instantiated.map((st) => ({
                ...st,
                steps: st.steps.map((step) =>
                  applyInfraDefaultsToStep(step, mb.infraAwsDefaults, {
                    repoUrl: mb.repoUrl,
                    branch: cleanBranch,
                  })
                ),
              }));
            });
        }
        mb.branchConfigs[cleanBranch] = newCfg;
        autoOnboardedBranch = cleanBranch;
      }
    }
  }

  mb.lastScannedAt = nowIso;
  const preparedPipeline: Pipeline = {
    ...pipeline,
    multibranchConfig: mb,
    updatedAt: nowIso,
  };

  // Strictly: Generate Jenkinsfile -> Commit & Push -> Trigger Jenkins Branch Indexing
  const provisioned = generateCommitAndProvisionJenkins(
    preparedPipeline,
    existingJob,
    [],
    autoOnboardedBranch
  );
  if (autoOnboardedBranch) {
    const detectedLabel =
      mb.branchConfigs[autoOnboardedBranch]?.detectedBuildFile ||
      (pipeline.applicationType === 'Infrastructure' ? 'main.tf' : 'pom.xml');
    provisioned.updatedJob.indexingLog.unshift(
      `[${nowIso}] Future Branch Onboarding: detected "${autoOnboardedBranch}" (${detectedLabel}) -> generated Jenkinsfile -> committed & pushed -> triggered Jenkins branch indexing.`
    );
  }

  return {
    updatedPipeline: provisioned.updatedPipeline,
    updatedJob: provisioned.updatedJob,
    autoOnboardedBranch,
  };
}

export function buildExecutionConfigSnapshot(
  pipeline: Pipeline,
  branch: string,
  executionNumber: number,
  jenkinsJob?: JenkinsMultibranchJob
): ExecutionConfigSnapshot {
  const nowIso = new Date().toISOString();
  const mode = pipeline.pipelineMode || (pipeline.multibranchConfig ? 'Multibranch' : 'SingleBranch');
  const genRecord = pipeline.generatedJenkinsfiles?.[branch];

  if (!pipeline.multibranchConfig) {
    return {
      snapshotId: createId('snap'),
      version: executionNumber,
      configVersion: pipeline.currentConfigVersion || 1,
      capturedAt: nowIso,
      pipelineMode: mode,
      branch,
      jenkinsJobPath: jenkinsJob ? `jenkins/job/${jenkinsJob.parentJobName}` : undefined,
      jenkinsfilePath:
        genRecord?.jenkinsfilePath || pipeline.singleBranchRepo?.jenkinsfilePath || 'Jenkinsfile',
      generatedJenkinsfileHash: genRecord?.contentHash,
      jenkinsfileCommitSha: genRecord?.commitSha,
      effectiveSecurity: {
        overrideApplied: false,
        sonarQubeScan: pipeline.stages.some((s) =>
          s.steps.some((st) => st.type === 'SonarQubeScan')
        ),
        sonarQubeQualityGate: pipeline.stages.some((s) =>
          s.steps.some((st) => st.type === 'QualityGate')
        ),
        trivyFsScan: pipeline.stages.some((s) => s.steps.some((st) => st.type === 'TrivyFSScan')),
        trivyFsTarget: '.',
        trivyFsReportName: 'trivy-fs-report.html',
        trivyImageScan: pipeline.stages.some((s) =>
          s.steps.some((st) => st.type === 'TrivyImageScan')
        ),
        trivyImageTarget: '',
        trivyImageReportName: 'trivy-image-report.html',
      },
    };
  }

  const mb = pipeline.multibranchConfig;
  const branchCfg = mb.branchConfigs[branch];
  const childJob = jenkinsJob?.childJobs.find((c) => c.branch === branch);
  const sec = mb.globalSecurity;
  const ov = branchCfg?.securityOverride;
  const overrideApplied = Boolean(ov?.enabled);

  const imageTag =
    branchCfg?.dockerImageTag || computeBranchDockerTag(branch, mb.containerization.tagStrategy);
  const resolvedDockerImage = mb.containerization.enableDockerBuildAndTag
    ? `${mb.containerization.registryUrl}/${mb.containerization.repository}:${imageTag}`
    : undefined;

  const effectiveStages = getEffectiveBranchStages(pipeline, branch);
  const hasSonar = effectiveStages.some((s) => s.steps.some((st) => st.type === 'SonarQubeScan'));
  const hasQGate = effectiveStages.some((s) => s.steps.some((st) => st.type === 'QualityGate'));
  const hasTrivyFs = effectiveStages.some((s) => s.steps.some((st) => st.type === 'TrivyFSScan'));
  const hasTrivyImg = effectiveStages.some((s) =>
    s.steps.some((st) => st.type === 'TrivyImageScan')
  );

  return {
    snapshotId: createId('snap'),
    version: executionNumber,
    configVersion: pipeline.currentConfigVersion || 1,
    capturedAt: nowIso,
    pipelineMode: 'Multibranch',
    branch,
    jenkinsJobPath:
      childJob?.fullJobPath || `jenkins/job/mb-${pipeline.identifier}/job/${encodeURIComponent(branch)}`,
    jenkinsfilePath: branchCfg?.jenkinsfilePath || mb.defaultJenkinsfilePath,
    generatedJenkinsfileHash: genRecord?.contentHash,
    jenkinsfileCommitSha: genRecord?.commitSha || childJob?.lastCommitSha,
    resolvedLanguage: branchCfg?.language,
    resolvedBuildTool: branchCfg?.buildTool,
    resolvedRuntime: branchCfg?.runtimeVersion,
    resolvedBuildCommand: branchCfg?.buildCommand,
    resolvedTestCommand: branchCfg?.testCommand,
    resolvedWorkingDirectory: branchCfg?.workingDirectory,
    resolvedDockerImage,
    effectiveSecurity: {
      overrideApplied,
      sonarQubeScan: overrideApplied ? ov!.sonarQubeScan : hasSonar || sec.sonarQubeScan,
      sonarQubeQualityGate: overrideApplied
        ? ov!.sonarQubeQualityGate
        : hasQGate || sec.sonarQubeQualityGate,
      trivyFsScan: overrideApplied ? ov!.trivyFsScan : hasTrivyFs || sec.trivyFsScan,
      trivyFsTarget: overrideApplied ? ov!.trivyFsTarget : sec.trivyFsTarget,
      trivyFsReportName: overrideApplied ? ov!.trivyFsReportName : sec.trivyFsReportName,
      trivyImageScan: overrideApplied ? ov!.trivyImageScan : hasTrivyImg || sec.trivyImageScan,
      trivyImageTarget: overrideApplied
        ? ov!.trivyImageTarget
        : resolvedDockerImage || `${mb.containerization.imageName}:${imageTag}`,
      trivyImageReportName: overrideApplied ? ov!.trivyImageReportName : sec.trivyImageReportName,
    },
    artifactPublishing: branchCfg?.artifactPublishing,
  };
}

