import {
  ActivityEvent,
  ArtifactItem,
  Connector,
  DelegateItem,
  EnvironmentItem,
  InfrastructureItem,
  Pipeline,
  PipelineExecution,
  PipelineSettings,
  PipelineTemplate,
  ProjectInfo,
  RepositoryItem,
  SecretItem,
  TriggerItem,
} from '../types/cicd';
import { createEmptyStage, createStepFromCatalog } from './stepCatalog';

const now = Date.now();
const minsAgo = (m: number) => new Date(now - m * 60_000).toISOString();
const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();
const daysAgo = (d: number) => new Date(now - d * 86_400_000).toISOString();

export const DEFAULT_PIPELINE_SETTINGS: PipelineSettings = {
  timeout: '1h',
  maxConcurrency: 3,
  queueOverflowStrategy: 'Queue',
  allowManualRun: true,
  notifications: {
    slackChannel: '#payments-releases',
    emailRecipients: 'sre-oncall@acme-cloud.io',
    onSuccess: true,
    onFailure: true,
    onApprovalRequired: true,
  },
  permissions: {
    allowedRoles: ['Project Admin', 'Pipeline Executor', 'Developer'],
    requireApprovalForProd: true,
  },
  defaultFailureStrategy: {
    onFailure: 'Abort',
    retryCount: 1,
    retryIntervalSeconds: 15,
  },
};

export const INITIAL_PROJECTS: ProjectInfo[] = [
  {
    id: 'core_payments',
    name: 'Core Payments API',
    identifier: 'core_payments',
    orgId: 'acme_cloud',
    orgName: 'Acme Cloud Platform',
    description: 'High-throughput payment settlement, ledger, and tokenization microservices.',
    defaultBranch: 'main',
    gitSyncEnabled: true,
    gitSyncRepo: 'https://github.com/acme-cloud/payment-platform-pipelines.git',
    members: [
      { name: 'Elena Rostova', email: 'elena.rostova@acme-cloud.io', role: 'Project Admin' },
      { name: 'Marcus Vance', email: 'marcus.vance@acme-cloud.io', role: 'Pipeline Executor' },
      { name: 'Priya Nair', email: 'priya.nair@acme-cloud.io', role: 'Developer' },
      { name: 'Devon Brooks', email: 'devon.brooks@acme-cloud.io', role: 'Viewer' },
    ],
  },
  {
    id: 'checkout_services',
    name: 'Checkout Microservices',
    identifier: 'checkout_services',
    orgId: 'acme_cloud',
    orgName: 'Acme Cloud Platform',
    description: 'Storefront checkout edge BFF, cart state service, and WebAssembly pricing engine.',
    defaultBranch: 'main',
    gitSyncEnabled: false,
    members: [
      { name: 'Elena Rostova', email: 'elena.rostova@acme-cloud.io', role: 'Project Admin' },
      { name: 'Priya Nair', email: 'priya.nair@acme-cloud.io', role: 'Developer' },
    ],
  },
  {
    id: 'ml_inference',
    name: 'ML Fraud Inference',
    identifier: 'ml_inference',
    orgId: 'acme_cloud',
    orgName: 'Acme Cloud Platform',
    description: 'Real-time transaction risk scoring models served via Triton & FastAPI.',
    defaultBranch: 'main',
    gitSyncEnabled: true,
    gitSyncRepo: 'https://github.com/acme-cloud/ml-inference-pipelines.git',
    members: [
      { name: 'Marcus Vance', email: 'marcus.vance@acme-cloud.io', role: 'Project Admin' },
      { name: 'Nandini Rao', email: 'nandini.rao@acme-cloud.io', role: 'Pipeline Executor' },
    ],
  },
];

function buildPaymentGatewayPipeline(): Pipeline {
  const buildStage = createEmptyStage('Build', 'Build Application', 'build_application');
  buildStage.id = 'stage_build_payment';
  buildStage.steps = [
    { ...createStepFromCatalog('MavenBuild', 'Maven Build'), id: 'step_mvn_1' },
    { ...createStepFromCatalog('ShellScript', 'Run Integration Smoke'), id: 'step_smoke_1' },
  ];

  const securityStage = createEmptyStage('Security', 'Security Scanning', 'security_scanning');
  securityStage.id = 'stage_sec_payment';
  securityStage.steps = [
    { ...createStepFromCatalog('SonarQubeScan', 'SonarQube Scan'), id: 'step_sonar_1' },
    { ...createStepFromCatalog('QualityGate', 'SonarQube Quality Gate'), id: 'step_qgate_1' },
    { ...createStepFromCatalog('TrivyFSScan', 'Trivy Filesystem Scan'), id: 'step_trivy_1' },
  ];

  const artifactStage = createEmptyStage(
    'ArtifactManagement',
    'Artifact Publishing',
    'artifact_publishing'
  );
  artifactStage.id = 'stage_art_payment';
  artifactStage.steps = [
    { ...createStepFromCatalog('MavenDeployNexus', 'Maven Deploy to Nexus'), id: 'step_nexus_1' },
  ];

  const containerStage = createEmptyStage(
    'Containerization',
    'Docker Image Creation',
    'docker_creation'
  );
  containerStage.id = 'stage_docker_payment';
  containerStage.steps = [
    { ...createStepFromCatalog('DockerBuildAndTag', 'Docker Build & Tag'), id: 'step_docker_1' },
    { ...createStepFromCatalog('DockerPush', 'Docker Push'), id: 'step_docker_push_1' },
  ];

  const approvalStage = createEmptyStage('Approval', 'Production Change Gate', 'prod_change_gate');
  approvalStage.id = 'stage_approval_payment';
  approvalStage.steps = [
    { ...createStepFromCatalog('DeploymentApproval', 'Deployment Approval'), id: 'step_app_1' },
  ];

  const deployStage = createEmptyStage('Deployment', 'Kubernetes Deployment', 'k8s_deployment');
  deployStage.id = 'stage_deploy_payment';
  deployStage.steps = [
    { ...createStepFromCatalog('KubernetesDeploy', 'Kubernetes Deployment'), id: 'step_k8s_1' },
    { ...createStepFromCatalog('HealthCheck', 'Health Check'), id: 'step_health_1' },
  ];

  return {
    id: 'pipe_payment_gateway',
    name: 'payment-gateway-ci-cd',
    identifier: 'payment_gateway_ci_cd',
    description:
      'Modular Java 21 Maven build, SonarQube & Trivy gates, Nexus deploy, Docker & EKS rollout.',
    projectId: 'core_payments',
    orgId: 'acme_cloud',
    applicationType: 'WebApplication',
    store: 'Git',
    gitSource: {
      connectorId: 'conn_github_ent',
      repoUrl: 'https://github.com/acme-cloud/payment-gateway-api.git',
      branch: 'main',
      yamlPath: '.harness/payment-gateway-ci-cd.yaml',
    },
    pipelineType: 'CI_CD',
    tags: ['java21', 'tier-0', 'eks-prod'],
    stages: [buildStage, securityStage, artifactStage, containerStage, approvalStage, deployStage],
    variables: [
      { key: 'SERVICE_NAME', value: 'payment-gateway-api' },
      { key: 'JAVA_OPTS', value: '-XX:+UseZGC -Xmx1024m' },
      { key: 'SONAR_TOKEN', value: '<+secrets.getValue("sonarqube_api_token")>', isSecret: true },
    ],
    settings: DEFAULT_PIPELINE_SETTINGS,
    createdAt: daysAgo(45),
    updatedAt: hoursAgo(2),
    lastSavedAt: hoursAgo(2),
    createdBy: 'Elena Rostova',
  };
}

function buildPythonFraudPipeline(): Pipeline {
  const buildStage = createEmptyStage('Build', 'Python Poetry Build', 'python_poetry_build');
  buildStage.steps = [
    createStepFromCatalog('PythonDependencyInstall', 'Python Dependency Installation'),
    createStepFromCatalog('PythonUnitTests', 'Python Unit Tests'),
    createStepFromCatalog('PythonBuild', 'Python Build'),
  ];

  const secStage = createEmptyStage('Security', 'SAST & Container Security', 'sast_container_sec');
  secStage.steps = [
    createStepFromCatalog('SASTScan', 'Static Application Security Testing'),
    createStepFromCatalog('TrivyImageScan', 'Trivy Image Scan'),
  ];

  return {
    id: 'pipe_fraud_python',
    name: 'fraud-detector-python-ci',
    identifier: 'fraud_detector_python_ci',
    description: 'Python 3.12 Poetry test suite, Semgrep SAST, and Trivy image scan.',
    projectId: 'core_payments',
    orgId: 'acme_cloud',
    applicationType: 'WebApplication',
    store: 'Inline',
    pipelineType: 'CI',
    tags: ['python', 'security-scan'],
    stages: [buildStage, secStage],
    variables: [{ key: 'POETRY_VERSION', value: '1.8.2' }],
    settings: DEFAULT_PIPELINE_SETTINGS,
    createdAt: daysAgo(28),
    updatedAt: daysAgo(1),
    lastSavedAt: daysAgo(1),
    createdBy: 'Marcus Vance',
  };
}

function buildLedgerGradlePipeline(): Pipeline {
  const buildStage = createEmptyStage('Build', 'Gradle Build', 'gradle_build');
  buildStage.steps = [createStepFromCatalog('GradleBuild', 'Gradle Build')];

  const secStage = createEmptyStage('Security', 'SAST & Quality Gate', 'sast_quality_gate');
  secStage.steps = [
    createStepFromCatalog('SonarQubeScan', 'SonarQube Scan'),
    createStepFromCatalog('QualityGate', 'SonarQube Quality Gate'),
  ];

  const artStage = createEmptyStage('ArtifactManagement', 'Nexus Release', 'nexus_release');
  artStage.steps = [createStepFromCatalog('GradlePublishNexus', 'Gradle Publish to Nexus')];

  const deployStage = createEmptyStage('Deployment', 'Helm Staging Rollout', 'helm_staging');
  deployStage.steps = [createStepFromCatalog('HelmDeploy', 'Helm Deployment')];

  return {
    id: 'pipe_ledger_gradle',
    name: 'ledger-core-gradle-release',
    identifier: 'ledger_core_gradle_release',
    description: 'Double-entry ledger service build with Gradle 8.7 and Helm canary rollout.',
    projectId: 'core_payments',
    orgId: 'acme_cloud',
    applicationType: 'WebApplication',
    store: 'Git',
    gitSource: {
      connectorId: 'conn_gitlab_corp',
      repoUrl: 'https://gitlab.acme-internal.io/payments/ledger-core.git',
      branch: 'main',
      yamlPath: '.harness/ledger-release.yaml',
    },
    pipelineType: 'CI_CD',
    tags: ['gradle', 'helm', 'ledger'],
    stages: [buildStage, secStage, artStage, deployStage],
    variables: [{ key: 'GRADLE_OPTS', value: '-Dorg.gradle.daemon=false' }],
    settings: DEFAULT_PIPELINE_SETTINGS,
    createdAt: daysAgo(60),
    updatedAt: hoursAgo(9),
    lastSavedAt: hoursAgo(9),
    createdBy: 'Priya Nair',
  };
}

export const INITIAL_PIPELINES: Pipeline[] = [
  buildPaymentGatewayPipeline(),
  buildPythonFraudPipeline(),
  buildLedgerGradlePipeline(),
];

export const INITIAL_CONNECTORS: Connector[] = [
  {
    id: 'conn_github_ent',
    name: 'GitHub Enterprise Cloud',
    identifier: 'github_enterprise_conn',
    type: 'GitHub',
    description: 'Primary organization GitHub Enterprise connector for acme-cloud repositories.',
    status: 'Connected',
    lastTestedAt: minsAgo(18),
    config: {
      url: 'https://github.com/acme-cloud',
      authType: 'PersonalAccessToken',
      username: 'acme-cicd-bot',
      tokenRef: '<+secrets.getValue("github_pat_org")>',
      repoAccess: 'All Repositories',
    },
    createdAt: daysAgo(90),
  },
  {
    id: 'conn_gitlab_corp',
    name: 'GitLab Self-Managed',
    identifier: 'gitlab_corp',
    type: 'GitLab',
    description: 'Internal GitLab instance hosting core ledger and compliance repositories.',
    status: 'Connected',
    lastTestedAt: hoursAgo(4),
    config: {
      url: 'https://gitlab.acme-internal.io',
      authType: 'AccessToken',
      username: 'gitlab-ci-svc',
      tokenRef: '<+secrets.getValue("gitlab_svc_token")>',
    },
    createdAt: daysAgo(75),
  },
  {
    id: 'conn_k8s_prod',
    name: 'EKS US-East Production',
    identifier: 'k8s_prod_eks',
    type: 'Kubernetes',
    description: 'Production AWS EKS cluster in us-east-1 managed via OIDC IRSA delegate.',
    status: 'Connected',
    lastTestedAt: minsAgo(6),
    config: {
      authMethod: 'ServiceAccountDelegate',
      clusterEndpoint: 'https://7F9E21A.gr7.us-east-1.eks.amazonaws.com',
      namespace: 'payments-prod',
      delegateSelector: 'k8s-prod-delegate',
    },
    createdAt: daysAgo(120),
  },
  {
    id: 'conn_aws_prod',
    name: 'AWS Production Account',
    identifier: 'aws_prod_iam',
    type: 'AWS',
    description: 'IAM Role connector for ECR, EKS, and S3 artifact replication.',
    status: 'Connected',
    lastTestedAt: hoursAgo(2),
    config: {
      authMethod: 'IAMRoleARN',
      iamRoleArn: 'arn:aws:iam::482910384712:role/HarnessCICDDeployer',
      region: 'us-east-1',
    },
    createdAt: daysAgo(110),
  },
  {
    id: 'conn_docker_ghcr',
    name: 'GHCR Container Registry',
    identifier: 'docker_ghcr',
    type: 'DockerRegistry',
    description: 'GitHub Container Registry for signed multi-arch microservice images.',
    status: 'Connected',
    lastTestedAt: hoursAgo(1),
    config: {
      registryUrl: 'https://ghcr.io',
      username: 'acme-cicd-bot',
      passwordRef: '<+secrets.getValue("ghcr_push_token")>',
    },
    createdAt: daysAgo(80),
  },
  {
    id: 'conn_nexus_prod',
    name: 'Sonatype Nexus Releases',
    identifier: 'nexus_releases',
    type: 'Nexus',
    description: 'Enterprise Nexus 3 repository for Maven JARs, NPM tarballs, and Python wheels.',
    status: 'Connected',
    lastTestedAt: hoursAgo(5),
    config: {
      nexusUrl: 'http://nexus.nexus.svc:8081',
      version: '3.x',
      username: 'jenkins-publisher',
      passwordRef: '<+secrets.getValue("nexus-credentials")>',
    },
    createdAt: daysAgo(95),
  },
  {
    id: 'conn_sonarqube',
    name: 'SonarQube Enterprise',
    identifier: 'sonarqube_prod',
    type: 'SonarQube',
    description: 'Static analysis & quality gate server enforcing 85% coverage minimum.',
    status: 'Connected',
    lastTestedAt: minsAgo(42),
    config: {
      serverUrl: 'https://sonarqube.acme-internal.io',
      tokenRef: '<+secrets.getValue("sonarqube_api_token")>',
    },
    createdAt: daysAgo(88),
  },
  {
    id: 'conn_argocd',
    name: 'Argo CD GitOps Control Plane',
    identifier: 'argocd_prod',
    type: 'ArgoCD',
    description: 'Declarative GitOps sync engine for Kubernetes production workloads.',
    status: 'Connected',
    lastTestedAt: hoursAgo(3),
    config: {
      serverUrl: 'https://argocd.acme-internal.io',
      tokenRef: '<+secrets.getValue("argocd_auth_token")>',
    },
    createdAt: daysAgo(62),
  },
];

export const INITIAL_SECRETS: SecretItem[] = [
  {
    id: 'sec_1',
    name: 'GitHub Org PAT',
    identifier: 'github_pat_org',
    type: 'Text',
    description: 'Fine-grained PAT with repo, packages:write, and admin:repo_hook scopes.',
    scope: 'Organization',
    maskedPreview: 'ghp_••••••••••••••••••••••••••89fA',
    referencedByCount: 8,
    allowedPipelines: ['All Pipelines'],
    createdAt: daysAgo(90),
    updatedAt: daysAgo(14),
    createdBy: 'Elena Rostova',
  },
  {
    id: 'sec_2',
    name: 'SonarQube API Token',
    identifier: 'sonarqube_api_token',
    type: 'Text',
    description: 'Global analysis token for SonarQube Enterprise quality gate checks.',
    scope: 'Project',
    maskedPreview: 'squ_••••••••••••••••••••3c1D',
    referencedByCount: 5,
    allowedPipelines: ['payment-gateway-ci-cd', 'ledger-core-gradle-release'],
    createdAt: daysAgo(88),
    updatedAt: daysAgo(20),
    createdBy: 'Marcus Vance',
  },
  {
    id: 'sec_3',
    name: 'Nexus Publish Password',
    identifier: 'nexus_publish_pwd',
    type: 'Text',
    description: 'Service account credential for uploading Maven/NPM release artifacts.',
    scope: 'Project',
    maskedPreview: '••••••••••••••••',
    referencedByCount: 4,
    allowedPipelines: ['payment-gateway-ci-cd', 'ledger-core-gradle-release'],
    createdAt: daysAgo(95),
    updatedAt: daysAgo(30),
    createdBy: 'Elena Rostova',
  },
  {
    id: 'sec_4',
    name: 'Prod Kubeconfig Certificate',
    identifier: 'eks_prod_kubeconfig',
    type: 'File',
    description: 'Encrypted client certificate bundle for disaster recovery cluster access.',
    scope: 'Project',
    maskedPreview: 'kubeconfig-prod.enc (4.2 KB)',
    referencedByCount: 2,
    allowedPipelines: ['payment-gateway-ci-cd'],
    createdAt: daysAgo(70),
    updatedAt: daysAgo(10),
    createdBy: 'Elena Rostova',
  },
];

export const INITIAL_TRIGGERS: TriggerItem[] = [
  {
    id: 'trig_1',
    name: 'Main Branch Push & Release PRs',
    identifier: 'main_push_pr_trigger',
    type: 'GitHubWebhook',
    pipelineId: 'pipe_payment_gateway',
    pipelineName: 'payment-gateway-ci-cd',
    enabled: true,
    repository: 'acme-cloud/payment-gateway-api',
    branchPattern: 'main, release/*',
    events: ['Push', 'Pull Request Merged'],
    webhookUrl: 'https://hooks.harness-paas.io/v1/webhooks/github/trig_1_99a4f',
    lastTriggeredAt: minsAgo(28),
    totalExecutions: 142,
    lastPayload: '{\n  "ref": "refs/heads/main",\n  "after": "8f3c91a4e2d0b7c1",\n  "sender": { "login": "priya-nair" }\n}',
  },
  {
    id: 'trig_2',
    name: 'Nightly Security & Regression Scan',
    identifier: 'nightly_fraud_scan',
    type: 'Scheduled',
    pipelineId: 'pipe_fraud_python',
    pipelineName: 'fraud-detector-python-ci',
    enabled: true,
    cronExpression: '0 2 * * *',
    events: ['Cron Schedule (02:00 UTC)'],
    lastTriggeredAt: hoursAgo(8),
    totalExecutions: 64,
  },
  {
    id: 'trig_3',
    name: 'GitLab Ledger Merge Webhook',
    identifier: 'gitlab_ledger_merge',
    type: 'GitLabWebhook',
    pipelineId: 'pipe_ledger_gradle',
    pipelineName: 'ledger-core-gradle-release',
    enabled: true,
    repository: 'payments/ledger-core',
    branchPattern: 'main',
    events: ['Push', 'New Branch'],
    webhookUrl: 'https://hooks.harness-paas.io/v1/webhooks/gitlab/trig_3_22c1b',
    lastTriggeredAt: hoursAgo(9),
    totalExecutions: 51,
  },
];

export const INITIAL_ENVIRONMENTS: EnvironmentItem[] = [
  {
    id: 'env_dev',
    name: 'Development',
    identifier: 'dev',
    type: 'Non-Production',
    description: 'Ephemeral feature & integration testing namespace.',
    variables: [
      { key: 'LOG_LEVEL', value: 'DEBUG' },
      { key: 'FEATURE_FLAGS_STRICT', value: 'false' },
    ],
    infrastructureIds: ['infra_docker_runner'],
    activeDeployments: 6,
    updatedAt: daysAgo(5),
  },
  {
    id: 'env_qa',
    name: 'QA Automation',
    identifier: 'qa',
    type: 'Non-Production',
    description: 'Automated contract, load, and chaos test environment.',
    variables: [{ key: 'LOG_LEVEL', value: 'INFO' }],
    infrastructureIds: ['infra_k8s_ci'],
    activeDeployments: 4,
    updatedAt: daysAgo(7),
  },
  {
    id: 'env_staging',
    name: 'Staging Pre-Prod',
    identifier: 'staging',
    type: 'Non-Production',
    description: 'Production-mirrored canary verification cluster.',
    variables: [{ key: 'CANARY_WEIGHT', value: '25' }],
    infrastructureIds: ['infra_k8s_staging'],
    activeDeployments: 5,
    updatedAt: hoursAgo(12),
  },
  {
    id: 'env_prod_us',
    name: 'Production US-East',
    identifier: 'production_us_east',
    type: 'Production',
    description: 'Primary PCI-DSS Tier-0 production Kubernetes cluster.',
    variables: [{ key: 'REPLICAS_MIN', value: '4' }],
    infrastructureIds: ['infra_k8s_prod', 'infra_vm_legacy'],
    activeDeployments: 9,
    updatedAt: hoursAgo(2),
  },
];

export const INITIAL_INFRASTRUCTURES: InfrastructureItem[] = [
  {
    id: 'infra_k8s_prod',
    name: 'EKS Payments Prod Cluster',
    identifier: 'eks_payments_prod',
    type: 'Kubernetes',
    environmentId: 'env_prod_us',
    connectorId: 'conn_k8s_prod',
    config: {
      clusterName: 'eks-us-east-prod-01',
      namespace: 'payments-prod',
      serviceAccount: 'payments-deployer-sa',
      executionEnvironment: 'Kubernetes Pod (Managed)',
      cpuRequest: '500m',
      cpuLimit: '2000m',
      memoryRequest: '1024Mi',
      memoryLimit: '4096Mi',
    },
    status: 'Healthy',
    updatedAt: hoursAgo(2),
  },
  {
    id: 'infra_k8s_ci',
    name: 'K8s CI Build Farm',
    identifier: 'k8s_ci_build_farm',
    type: 'Kubernetes',
    environmentId: 'env_qa',
    connectorId: 'conn_k8s_prod',
    config: {
      clusterName: 'eks-us-east-build-02',
      namespace: 'harness-ci-runners',
      serviceAccount: 'ci-runner-sa',
      executionEnvironment: 'Kubernetes Build Pod (DinD)',
      cpuRequest: '1000m',
      cpuLimit: '4000m',
      memoryRequest: '2048Mi',
      memoryLimit: '8192Mi',
    },
    status: 'Healthy',
    updatedAt: daysAgo(1),
  },
  {
    id: 'infra_docker_runner',
    name: 'Docker BuildKit Pool',
    identifier: 'docker_buildkit_pool',
    type: 'Docker',
    environmentId: 'env_dev',
    connectorId: 'conn_docker_ghcr',
    config: {
      dockerHost: 'tcp://buildkit-01.acme-internal.io:2376',
      dockerTlsVerify: true,
      executionEnvironment: 'Docker Engine 26.1',
    },
    status: 'Healthy',
    updatedAt: daysAgo(4),
  },
];

export const INITIAL_REPOSITORIES: RepositoryItem[] = [
  {
    id: 'repo_1',
    name: 'payment-gateway-api',
    fullName: 'acme-cloud/payment-gateway-api',
    provider: 'GitHub',
    connectorId: 'conn_github_ent',
    url: 'https://github.com/acme-cloud/payment-gateway-api.git',
    defaultBranch: 'main',
    branches: ['main', 'release/1.14', 'feat/iso20022-settlement'],
    lastCommitId: '8f3c91a4e2d0b7c1',
    lastCommitMessage: 'feat(settlement): enforce idempotency key TTL check on retry',
    lastCommitAuthor: 'Priya Nair',
    lastUpdatedAt: minsAgo(28),
    webhookActive: true,
  },
  {
    id: 'repo_2',
    name: 'fraud-scoring-service',
    fullName: 'acme-cloud/fraud-scoring-service',
    provider: 'GitHub',
    connectorId: 'conn_github_ent',
    url: 'https://github.com/acme-cloud/fraud-scoring-service.git',
    defaultBranch: 'main',
    branches: ['main', 'develop'],
    lastCommitId: '4a12de88f9b03122',
    lastCommitMessage: 'perf(inference): batch feature vector lookups via Redis pipeline',
    lastCommitAuthor: 'Marcus Vance',
    lastUpdatedAt: hoursAgo(6),
    webhookActive: true,
  },
  {
    id: 'repo_3',
    name: 'ledger-core',
    fullName: 'payments/ledger-core',
    provider: 'GitLab',
    connectorId: 'conn_gitlab_corp',
    url: 'https://gitlab.acme-internal.io/payments/ledger-core.git',
    defaultBranch: 'main',
    branches: ['main', 'release/3.8'],
    lastCommitId: 'c91b74d0032fa811',
    lastCommitMessage: 'fix(journal): enforce BigDecimal HALF_EVEN rounding scale',
    lastCommitAuthor: 'Elena Rostova',
    lastUpdatedAt: hoursAgo(9),
    webhookActive: true,
  },
];

export const INITIAL_ARTIFACTS: ArtifactItem[] = [
  {
    id: 'art_1',
    name: 'ghcr.io/acme-cloud/payment-gateway',
    registryType: 'Docker Registry',
    version: '1.14.0-build.248',
    digest: 'sha256:94b8e72d8c112a984e7741a2b1f40f92c8a2c31',
    size: '184.6 MB',
    pipelineName: 'payment-gateway-ci-cd',
    executionId: 'exec_248',
    vulnerabilities: { critical: 0, high: 0, medium: 2 },
    pullCommand: 'docker pull ghcr.io/acme-cloud/payment-gateway:1.14.0-build.248',
    createdAt: minsAgo(24),
  },
  {
    id: 'art_2',
    name: 'com.acme.payments:payment-gateway-api',
    registryType: 'Nexus Maven',
    version: '1.14.0',
    digest: 'sha256:31d0a98e12b8c300f1847762a3c9e01b42a9d11',
    size: '42.8 MB',
    pipelineName: 'payment-gateway-ci-cd',
    executionId: 'exec_248',
    vulnerabilities: { critical: 0, high: 0, medium: 0 },
    pullCommand: 'mvn dependency:get -Dartifact=com.acme.payments:payment-gateway-api:1.14.0',
    createdAt: minsAgo(25),
  },
];

export const INITIAL_DELEGATES: DelegateItem[] = [
  {
    id: 'del_1',
    name: 'k8s-prod-delegate-us-east',
    hostname: 'harness-delegate-6f8b9c7d4-xk29m',
    type: 'Kubernetes',
    version: '24.11.84201',
    status: 'Connected',
    tags: ['eks-prod', 'us-east-1', 'k8s-prod-delegate'],
    cpuUsage: 28,
    memoryUsage: 46,
    runningTasks: 2,
    lastHeartbeat: '4s ago',
    ipAddress: '10.42.108.19',
  },
  {
    id: 'del_2',
    name: 'k8s-ci-runner-pool-01',
    hostname: 'ci-delegate-pool-77c9a21-pq81z',
    type: 'Kubernetes',
    version: '24.11.84201',
    status: 'Connected',
    tags: ['ci-build', 'dind', 'linux-amd64'],
    cpuUsage: 64,
    memoryUsage: 71,
    runningTasks: 5,
    lastHeartbeat: '2s ago',
    ipAddress: '10.42.114.84',
  },
];

export const INITIAL_TEMPLATES: PipelineTemplate[] = [];

export const INITIAL_EXECUTIONS: PipelineExecution[] = [
  {
    id: 'exec_248',
    executionNumber: 248,
    pipelineId: 'pipe_payment_gateway',
    pipelineName: 'payment-gateway-ci-cd',
    projectId: 'core_payments',
    status: 'Success',
    triggerType: 'GitHub Webhook',
    triggeredBy: 'Priya Nair',
    branch: 'main',
    commitId: '8f3c91a4e2d0b7c1',
    commitMessage: 'feat(settlement): enforce idempotency key TTL check on retry',
    environment: 'Production US-East',
    namespace: 'payments-prod',
    dryRun: false,
    runtimeVariables: [{ key: 'DEPLOY_REPLICAS', value: '4' }],
    startedAt: minsAgo(28),
    endedAt: minsAgo(23),
    durationMs: 284000,
    stages: [
      {
        stageId: 'stage_build_payment',
        stageName: 'Build Application',
        stageType: 'Build',
        status: 'Success',
        durationMs: 72000,
        steps: [
          {
            stepId: 'step_mvn_1',
            stepName: 'Maven Build',
            stepType: 'MavenBuild',
            category: 'Java',
            status: 'Success',
            durationMs: 64000,
            inputs: { jdk: '21', goals: 'clean package verify' },
            outputs: { artifact: 'target/payment-gateway-api-1.14.0.jar', testsPassed: '214/214' },
            logs: [
              { timestamp: '10:01:14.200', level: 'CMD', message: 'mvn clean package verify' },
              { timestamp: '10:02:09.104', level: 'INFO', message: '[INFO] Tests run: 214, Failures: 0, Errors: 0' },
              { timestamp: '10:02:18.012', level: 'SUCCESS', message: '[INFO] BUILD SUCCESS — Total time: 01:03 min' },
            ],
          },
          {
            stepId: 'step_smoke_1',
            stepName: 'Run Integration Smoke',
            stepType: 'ShellScript',
            category: 'Other Build Operations',
            status: 'Success',
            durationMs: 8000,
            inputs: { shell: 'bash' },
            outputs: { exitCode: '0' },
            logs: [{ timestamp: '10:02:26.004', level: 'SUCCESS', message: 'Smoke check completed cleanly.' }],
          },
        ],
      },
      {
        stageId: 'stage_sec_payment',
        stageName: 'Security Scanning',
        stageType: 'Security',
        status: 'Success',
        durationMs: 49000,
        steps: [
          {
            stepId: 'step_trivy_1',
            stepName: 'Trivy Filesystem Scan',
            stepType: 'TrivyFSScan',
            category: 'Vulnerability Scanning',
            status: 'Success',
            durationMs: 18000,
            inputs: { scanType: 'fs', target: '.', reportName: 'trivy-fs-report.html' },
            outputs: { reportName: 'trivy-fs-report.html' },
            logs: [
              { timestamp: '10:02:30.120', level: 'CMD', message: 'trivy fs --format table -o trivy-fs-report.html .' },
              { timestamp: '10:02:48.105', level: 'SUCCESS', message: 'Generated Trivy table report: trivy-fs-report.html' },
            ],
          },
          {
            stepId: 'step_sonar_1',
            stepName: 'SonarQube Scan',
            stepType: 'SonarQubeScan',
            category: 'SAST / Code Quality',
            status: 'Success',
            durationMs: 31000,
            inputs: { projectKey: 'acme-payment-gateway' },
            outputs: { qualityGate: 'PASSED', coverage: '89.4%' },
            logs: [
              { timestamp: '10:02:50.010', level: 'INFO', message: 'Analysis report uploaded. Coverage: 89.4%' },
              { timestamp: '10:03:21.008', level: 'SUCCESS', message: 'Quality Gate status: PASSED' },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'exec_247',
    executionNumber: 247,
    pipelineId: 'pipe_payment_gateway',
    pipelineName: 'payment-gateway-ci-cd',
    projectId: 'core_payments',
    status: 'Failed',
    triggerType: 'GitHub Webhook',
    triggeredBy: 'Marcus Vance',
    branch: 'feat/iso20022-settlement',
    commitId: '31d994c7a0b211e4',
    commitMessage: 'wip(iso20022): add XML schema parser dependency',
    environment: 'Staging Pre-Prod',
    namespace: 'payments-staging',
    dryRun: false,
    runtimeVariables: [],
    startedAt: hoursAgo(3),
    endedAt: hoursAgo(3),
    durationMs: 146000,
    stages: [
      {
        stageId: 'stage_sec_payment',
        stageName: 'Security Scanning',
        stageType: 'Security',
        status: 'Failed',
        durationMs: 19000,
        steps: [
          {
            stepId: 'step_trivy_1',
            stepName: 'Trivy Filesystem Scan',
            stepType: 'TrivyFSScan',
            category: 'Vulnerability Scanning',
            status: 'Failed',
            durationMs: 19000,
            inputs: { scanType: 'fs', target: '.', reportName: 'trivy-fs-report.html' },
            outputs: { reportName: 'trivy-fs-report.html' },
            errorMessage: 'Trivy filesystem scan failed during stage execution.',
            logs: [
              { timestamp: '07:11:05.002', level: 'CMD', message: 'trivy fs --format table -o trivy-fs-report.html .' },
              { timestamp: '07:11:20.418', level: 'ERROR', message: 'Scan reported actionable issues in trivy-fs-report.html' },
            ],
          },
        ],
      },
    ],
  },
];

export const INITIAL_ACTIVITIES: ActivityEvent[] = [
  {
    id: 'act_1',
    actor: 'Priya Nair',
    action: 'triggered execution #248 of',
    target: 'payment-gateway-ci-cd',
    targetType: 'Execution',
    timestamp: minsAgo(28),
  },
  {
    id: 'act_2',
    actor: 'Elena Rostova',
    action: 'updated step configuration on',
    target: 'payment-gateway-ci-cd',
    targetType: 'Pipeline',
    timestamp: hoursAgo(2),
  },
];

