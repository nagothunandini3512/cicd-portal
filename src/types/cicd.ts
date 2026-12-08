export type ExecutionStatus =
  | 'Success'
  | 'Failed'
  | 'Running'
  | 'Pending'
  | 'Aborted'
  | 'Skipped'
  | 'WaitingApproval';

export type ApplicationType =
  | 'WebApplication'
  | 'LLMApplication'
  | 'MLApplication'
  | 'Infrastructure';

export type InfraProvider = 'Terraform' | 'CloudFormation';

export interface TerraformRuntimeVar {
  key: string;
  value: string;
  isSecret?: boolean;
  credentialRef?: string;
}

export interface InfraAwsDefaults {
  awsAuthMode?: 'jenkins_aws_credentials' | 'iam_instance_role';
  awsConnectorRef?: string;
  awsCredentialsId?: string;
  awsSecretRef?: string;
  awsRegion?: string;
  workingDirectory?: string;
  varFileMode?: 'none' | 'always' | 'if-available';
  varFile?: string;
  autoLoadedVarFiles?: string[];
  selectedVarFiles?: string[];
  runtimeVars?: TerraformRuntimeVar[];
  planOutFile?: string;
}

export type PipelineStoreType = 'Inline' | 'Git';
export type PipelineType = 'CI' | 'CD' | 'CI_CD';
export type PipelineMode = 'SingleBranch' | 'Multibranch';

export type BranchLanguage = 'Java' | 'Python' | 'Node.js';
export type BranchBuildTool = 'Maven' | 'Gradle' | 'pip' | 'Poetry' | 'npm' | 'yarn';
export type JenkinsfileStrategyType = 'SameAcrossAllBranches' | 'SeparatePerBranch';
export type JenkinsfileOwnership = 'PlatformBootstrap' | 'CustomerManaged' | 'Missing';
export type ArtifactPublishMethod =
  | 'MavenDeployNexus'
  | 'GradlePublishNexus'
  | 'PythonPublishNexus'
  | 'NpmPublishNexus';

export interface DiscoveredBranch {
  name: string;
  lastCommit: string;
  lastAuthor: string;
  updatedAt: string;
  hasExistingJenkinsfile?: boolean;
  overwriteConfirmed?: boolean;
  jenkinsfilePath: string;
  detectedBuildFile?: string;
  detectedLanguage: BranchLanguage;
  detectedBuildTool: BranchBuildTool;
  detectedRuntime?: string;
  detectedInfraProvider?: InfraProvider;
  detectedIacFiles?: string;
  protected?: boolean;
}

export interface BranchSecurityOverride {
  enabled: boolean;
  sonarQubeScan: boolean;
  sonarQubeQualityGate: boolean;
  trivyFsScan: boolean;
  trivyFsTarget: string;
  trivyFsReportName: string;
  trivyImageScan: boolean;
  trivyImageTarget: string;
  trivyImageReportName: string;
}

export interface BranchArtifactPublishConfig {
  enabled: boolean;
  method: ArtifactPublishMethod;
  connectorRef: string;
  repositoryName: string;
  groupId?: string;
  artifactId: string;
  version: string;
  packaging: 'JAR' | 'WAR' | 'WHL' | 'TGZ' | 'ZIP';
  credentialsRef: string;
}

export type BranchPipelineNode =
  | {
      id: string;
      kind: 'local';
      stage: PipelineStage;
    }
  | {
      id: string;
      kind: 'sharedRef';
      sharedStageId: string;
      enabled: boolean;
      parallelGroupId?: string;
    };

export interface BranchBuildConfig {
  branch: string;
  detectedBuildFile?: string;
  language: BranchLanguage;
  buildTool: BranchBuildTool;
  runtimeVersion: string;
  poetryVersion?: string;
  buildCommand: string;
  testCommand: string;
  workingDirectory: string;
  deploymentEnvironment: string;
  envVariables: KeyValuePair[];
  jenkinsfilePath: string;
  overwriteConfirmed?: boolean;
  dockerImageTag: string;
  infraProvider?: InfraProvider;
  awsAuthMode?: 'jenkins_aws_credentials' | 'iam_instance_role';
  awsConnectorRef?: string;
  awsCredentialsId?: string;
  awsSecretRef?: string;
  awsRegion?: string;
  varFileMode?: 'none' | 'always' | 'if-available';
  varFile?: string;
  autoLoadedVarFiles?: string[];
  selectedVarFiles?: string[];
  runtimeVars?: TerraformRuntimeVar[];
  planOutFile?: string;
  securityOverride: BranchSecurityOverride;
  artifactPublishing: BranchArtifactPublishConfig;
  agentMode?: AgentProvisioningMode;
  agentConfig?: AgentConfiguration;
  stages: PipelineStage[];
  nodes?: BranchPipelineNode[];
}

export interface GlobalSecurityConfig {
  sonarQubeScan: boolean;
  sonarQubeConnectorRef: string;
  sonarQubeProjectKeyPrefix: string;
  sonarQubeQualityGate: boolean;
  trivyFsScan: boolean;
  trivyFsTarget: string;
  trivyFsReportName: string;
  trivyImageScan: boolean;
  trivyImageReportName: string;
}

export interface GlobalContainerizationConfig {
  enableDockerBuildAndTag: boolean;
  enableDockerPush: boolean;
  dockerfilePath: string;
  imageName: string;
  tagStrategy: 'BranchAndBuild' | 'BranchLatest' | 'CommitShortSha';
  registryConnectorRef: string;
  registryUrl: string;
  repository: string;
  credentialsRef: string;
}

export interface MultibranchPipelineConfig {
  provider: 'GitHub' | 'GitLab' | 'Bitbucket';
  repoUrl: string;
  applicationDirectory?: string;
  connectorId: string;
  credentialsRef: string;
  defaultJenkinsfilePath: string;
  lastScannedAt?: string;
  discoveredBranches: DiscoveredBranch[];
  selectedBranches: string[];
  includePattern: string;
  excludePattern: string;
  futureBranchDiscovery: boolean;
  futureBranchPatterns: string[];
  defaultTemplateIds?: string[];
  globalSecurity: GlobalSecurityConfig;
  containerization: GlobalContainerizationConfig;
  sharedStages?: PipelineStage[];
  infraProvider?: InfraProvider;
  infraAwsDefaults?: InfraAwsDefaults;
  githubConnectionId?: string;
  branchConfigs: Record<string, BranchBuildConfig>;
}

export interface SingleBranchRepoConfig {
  provider: 'GitHub' | 'GitLab' | 'Bitbucket';
  repoUrl: string;
  applicationDirectory?: string;
  connectorId: string;
  githubConnectionId?: string;
  credentialsRef: string;
  branch: string;
  jenkinsfilePath: string;
  detectedBuildFile?: string;
  detectedLanguage?: BranchLanguage;
  detectedBuildTool?: BranchBuildTool;
  detectedRuntime?: string;
}

export interface GeneratedJenkinsfileRecord {
  branch: string;
  jenkinsfilePath: string;
  content: string;
  contentHash: string;
  commitSha?: string;
  committedAt?: string;
  status: 'Generated' | 'Committed' | 'ConflictDetected' | 'Skipped';
  conflictMessage?: string;
  overwriteConfirmed?: boolean;
}

export interface PipelineConfigVersion {
  version: number;
  savedAt: string;
  savedBy: string;
  contentHash: string;
  summary: string;
  stageCount: number;
  stepCount: number;
  generatedJenkinsfiles: Record<string, GeneratedJenkinsfileRecord>;
}

export interface JenkinsChildJob {
  branch: string;
  jobName: string;
  fullJobPath: string;
  jenkinsfilePath: string;
  lastCommitSha?: string;
  lastIndexedAt: string;
  status: 'Indexed' | 'PendingCommit' | 'ConflictPaused' | 'Disabled';
}

export interface JenkinsMultibranchJob {
  id: string;
  pipelineId: string;
  jobKind: 'Pipeline' | 'Multibranch';
  parentJobName: string;
  repoUrl: string;
  provider: 'GitHub' | 'GitLab' | 'Bitbucket';
  credentialsRef: string;
  branch?: string;
  includePattern: string;
  excludePattern: string;
  futureBranchDiscovery: boolean;
  futureBranchPatterns: string[];
  defaultJenkinsfilePath: string;
  lastIndexedAt: string;
  indexingStatus: 'Idle' | 'Indexed' | 'WaitingCommit';
  childJobs: JenkinsChildJob[];
  committedHashes: Record<string, string>;
  indexingLog: string[];
}

export interface ExecutionConfigSnapshot {
  snapshotId: string;
  version: number;
  configVersion?: number;
  capturedAt: string;
  pipelineMode: PipelineMode;
  branch: string;
  jenkinsJobPath?: string;
  jenkinsfilePath?: string;
  generatedJenkinsfileHash?: string;
  jenkinsfileCommitSha?: string;
  resolvedLanguage?: BranchLanguage;
  resolvedBuildTool?: BranchBuildTool;
  resolvedRuntime?: string;
  resolvedBuildCommand?: string;
  resolvedTestCommand?: string;
  resolvedWorkingDirectory?: string;
  resolvedDockerImage?: string;
  effectiveSecurity: {
    overrideApplied: boolean;
    sonarQubeScan: boolean;
    sonarQubeQualityGate: boolean;
    trivyFsScan: boolean;
    trivyFsTarget: string;
    trivyFsReportName: string;
    trivyImageScan: boolean;
    trivyImageTarget: string;
    trivyImageReportName: string;
  };
  artifactPublishing?: BranchArtifactPublishConfig;
}

export type StageType =
  // Web Application stages (CodeQuality removed as independent stage)
  | 'Build'
  | 'Security'
  | 'ArtifactManagement'
  | 'Containerization'
  | 'Deployment'
  | 'Approval'
  | 'Custom'
  // Infrastructure stages
  | 'SourceControl'
  | 'TerraformFormat'
  | 'TerraformValidate'
  | 'TerraformPlan'
  | 'TerraformApply'
  | 'TerraformDestroy'
  | 'CloudFormationValidate'
  | 'CloudFormationPackage'
  | 'CloudFormationChangeSet'
  | 'CloudFormationDeploy'
  | 'CloudFormationDelete'
  | 'InfrastructureProvisioning'
  | 'ConfigurationManagement'
  | 'InfrastructureSecurity'
  | 'Validation'
  | 'InfrastructureDeployment'
  // LLM Application stages
  | 'ModelAcquisition'
  | 'ModelValidation'
  | 'ModelPackaging'
  | 'ModelServing'
  // ML Application stages
  | 'DataEngineering'
  | 'ModelTraining'
  | 'ModelRegistry'
  | 'ModelDeployment';

export type StepCategory =
  // Build
  | 'Java'
  | 'Python'
  | 'Node.js'
  | 'Other Build Operations'
  // Security
  | 'SAST / Code Quality'
  | 'Vulnerability Scanning'
  | 'Other Security'
  // Artifact Management
  | 'Maven Deployment'
  | 'Gradle Publishing'
  | 'Generic Artifacts'
  // Containerization
  | 'Container Operations'
  // Deployment
  | 'Kubernetes & GitOps'
  | 'Verification'
  // Approval & Custom
  | 'Approval Gates'
  | 'Automation & Control'
  // Infrastructure
  | 'Source Control'
  | 'Terraform'
  | 'CloudFormation'
  | 'Ansible'
  | 'Kubernetes Infrastructure'
  | 'Infrastructure Security'
  // LLM
  | 'LLM Lifecycle'
  | 'LLM Serving & Testing'
  // ML
  | 'ML Data & Training'
  | 'ML Packaging & Deployment';

export type StepType =
  // Web App - Build: Java
  | 'MavenBuild'
  | 'GradleBuild'
  // Web App - Build: Python
  | 'PythonDependencyInstall'
  | 'PythonBuild'
  | 'PythonUnitTests'
  | 'PythonPackageCreation'
  | 'PythonPublish'
  // Web App - Build: Node.js
  | 'NpmInstall'
  | 'YarnInstall'
  | 'NodeBuild'
  | 'NodeUnitTests'
  | 'NodePackageCreation'
  | 'NodePublish'
  // Web App - Build: Other
  | 'ShellScript'
  | 'ExecuteCommand'
  | 'CustomBuildScript'
  // Web App - Security
  | 'SonarQubeScan'
  | 'QualityGate'
  | 'SASTScan'
  | 'TrivyFSScan'
  | 'TrivyImageScan'
  | 'SecretDetection'
  | 'CustomSecurityScript'
  // Web App - Artifact Management
  | 'MavenDeployNexus'
  | 'GradlePublishNexus'
  | 'UploadGenericArtifact'
  | 'DownloadGenericArtifact'
  // Web App - Containerization (Only two primary steps)
  | 'DockerBuildAndTag'
  | 'DockerPush'
  // Web App - Deployment
  | 'KubernetesDeploy'
  | 'HelmDeploy'
  | 'ArgoCDSync'
  | 'KubernetesApply'
  | 'KubernetesRollback'
  | 'DeploymentVerification'
  | 'HealthCheck'
  // Approval
  | 'ManualApproval'
  | 'EnvironmentApproval'
  | 'DeploymentApproval'
  // Custom
  | 'RunCommand'
  | 'HTTPRequest'
  | 'CustomScript'
  | 'Wait'
  | 'ConditionalExecutionStep'
  // Infrastructure
  | 'GitCheckout'
  | 'TerraformInit'
  | 'TerraformFormat'
  | 'TerraformValidate'
  | 'TerraformPlan'
  | 'TerraformApply'
  | 'TerraformDestroy'
  | 'CloudFormationValidate'
  | 'CloudFormationLint'
  | 'CloudFormationPackage'
  | 'CloudFormationChangeSet'
  | 'CloudFormationDeploy'
  | 'CloudFormationDelete'
  | 'AnsiblePlaybook'
  | 'AnsibleInventory'
  | 'AnsibleValidation'
  | 'ClusterConfiguration'
  | 'NamespaceManagement'
  | 'KubernetesResourceDeployment'
  | 'IaCSecurityScanning'
  | 'ConfigurationValidation'
  // LLM Application
  | 'ModelDownload'
  | 'ModelPackaging'
  | 'ModelValidation'
  | 'ContainerImageBuild'
  | 'ModelServingDeployment'
  | 'InferenceTesting'
  // ML Application
  | 'DatasetPreparation'
  | 'ModelTraining'
  | 'ModelEvaluation'
  | 'MLModelPackaging'
  | 'ModelRegistry'
  | 'ModelDeployment';

export interface KeyValuePair {
  key: string;
  value: string;
  isSecret?: boolean;
}

export interface FailureStrategy {
  onFailure: 'Abort' | 'Ignore' | 'Retry' | 'RollbackStage' | 'RollbackPipeline' | 'ManualIntervention';
  retryCount: number;
  retryIntervalSeconds: number;
}

export interface ConditionalExecution {
  conditionType: 'Always' | 'OnSuccess' | 'OnFailure' | 'Expression';
  jexlExpression?: string;
}

export type AgentProvisioningMode = 'dynamic' | 'predefined';

export interface AgentConfiguration {
  mode: AgentProvisioningMode;
  predefinedLabel?: string;
}

export type ContainerExecutionMode = 'default' | 'existing' | 'custom';

export type ImagePullPolicy = '' | 'IfNotPresent' | 'Always' | 'Never';

export interface CustomContainerConfig {
  name: string;
  image: string;
  registryCredentials?: string;
  imagePullPolicy?: ImagePullPolicy;
  cpuLimit?: string;
  memoryLimit?: string;
}

export interface StepConfig {
  // Common / Advanced
  timeout?: string;
  continueOnFailure?: boolean;
  image?: string;
  shell?: 'bash' | 'sh' | 'pwsh';
  workingDirectory?: string;
  containerMode?: ContainerExecutionMode;
  existingContainerName?: string;
  customContainer?: CustomContainerConfig;

  // Java Build & Maven Deploy
  mavenVersion?: string;
  jdkVersion?: '11' | '17' | '21';
  pomPath?: string;
  mavenGoals?: string[];
  mavenProfiles?: string;
  skipTests?: boolean;
  testFailureHandling?: 'FailBuild' | 'IgnoreFailures';
  mavenSettingsXml?: string;
  repoCredentialsRef?: string;
  additionalArgs?: string;

  // Gradle Build & Publish
  gradleVersion?: string;
  buildGradlePath?: string;
  gradleTasksList?: string[];
  customGradleTasks?: string;
  gradleProperties?: string;
  publishTask?: string;

  // Python / Node Build
  pythonVersion?: string;
  dependencyManager?: 'pip' | 'Poetry';
  poetryVersion?: string;
  manifestFile?: string;
  testDirectory?: string;
  enableCoverage?: boolean;
  coverageSource?: string;
  coverageReportPath?: string;
  nodeVersion?: '18' | '20' | '22';
  packageManager?: 'npm' | 'yarn';
  packageJsonPath?: string;
  buildCommand?: string;
  testCommand?: string;
  publishRegistry?: string;

  // SonarQube / Quality Gate / SAST
  connectorRef?: string;
  projectKey?: string;
  projectName?: string;
  sourceDirectory?: string;
  exclusions?: string;
  scannerConfig?: 'sonar-scanner' | 'maven' | 'gradle';
  qualityGateTimeout?: string;
  failOnQualityGateError?: boolean;
  sastEngine?: 'Semgrep' | 'Checkmarx' | 'Snyk' | 'Gitleaks';
  rulesetPath?: string;

  // Trivy (Strict mapping to vars/trivyScan.groovy)
  scanType?: 'fs' | 'image';
  target?: string;
  reportName?: string;
  severityThreshold?: string;
  failOnCritical?: boolean;

  // Nexus / Generic Artifacts
  nexusRepo?: string;
  nexusRepoUrl?: string;
  versionOverride?: string;
  filePath?: string;
  artifactName?: string;
  version?: string;
  packaging?: 'ZIP' | 'TAR' | 'TGZ' | 'BIN' | 'JAR' | 'WAR';
  uploadCredentialsRef?: string;
  downloadDestination?: string;

  // Docker (Build & Tag, Push)
  dockerfilePath?: string;
  buildContext?: string;
  imageName?: string;
  imageTag?: string;
  buildArgs?: string;
  targetStage?: string;
  buildCache?: 'enabled' | 'no-cache' | 'cache-from';
  cacheRepo?: string;
  dockerEngineConfig?: 'DockerSocket' | 'BuildKit' | 'DockerBuildx';
  registryConnector?: string;
  registryUrl?: string;
  repository?: string;
  credentialsRef?: string;
  insecureRegistry?: boolean;
  useTls?: boolean;

  // Deployment (K8s / Helm / ArgoCD)
  cluster?: string;
  namespace?: string;
  manifestPath?: string;
  deploymentName?: string;
  replicas?: number;
  containerImage?: string;
  deploymentTimeout?: string;
  helmChart?: string;
  helmRelease?: string;
  helmValuesFile?: string;
  rollbackRevision?: string;

  // Argo CD
  argoAppName?: string;
  repoUrl?: string;
  targetRevision?: string;
  destinationCluster?: string;
  destinationNamespace?: string;
  syncStrategy?: 'Automated' | 'Manual' | 'AutomatedWithPrune';

  // Verification / HTTP
  httpUrl?: string;
  httpMethod?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: string;
  requestBody?: string;
  expectedStatus?: number;
  verificationDuration?: string;

  // Approval
  approvalName?: string;
  approvalChannel?: 'email' | 'teams' | 'both';
  emailConnectorId?: string;
  emailTo?: string;
  emailCc?: string;
  emailSubject?: string;
  emailMessage?: string;
  teamsConnectorId?: string;
  teamsCredentialId?: string;
  teamsConnectorIdentifier?: string;
  teamsMessage?: string;
  accessMode?: 'native_jenkins' | 'platform';
  approvalPolicy?: 'Any' | 'All' | 'MinimumN';
  approvers?: string[];
  approverDetails?: Array<{
    userId?: string;
    username: string;
    fullName?: string;
    email?: string;
    jenkinsUsername: string;
  }>;
  minApprovals?: number;
  timeoutValue?: number;
  timeoutUnit?: 'MINUTES' | 'HOURS' | 'DAYS';
  timeoutBehavior?: 'Abort' | 'Fail';
  approvalMessage?: string;
  rejectionStrategy?: 'Abort' | 'Fail' | 'Rollback' | 'Ignore';

  // Utility / Custom
  script?: string;
  command?: string;
  waitDuration?: string;
  conditionExpression?: string;
  failIfConditionFalse?: boolean;

  // Infrastructure (Terraform / CloudFormation / Ansible / K8s Infra / IaC Security)
  branch?: string;
  terraformVersion?: string;
  awsAuthMode?: 'jenkins_aws_credentials' | 'iam_instance_role';
  awsConnectorRef?: string;
  awsCredentialsId?: string;
  awsRegion?: string;
  fmtCheckOnly?: boolean;
  fmtRecursive?: boolean;
  backendConfig?: string;
  varFileMode?: 'none' | 'always' | 'if-available';
  varFile?: string;
  autoLoadedVarFiles?: string[];
  selectedVarFiles?: string[];
  runtimeVars?: TerraformRuntimeVar[];
  usePlanFile?: boolean;
  planOutFile?: string;
  autoApprove?: boolean;
  cfnTemplateFile?: string;
  cfnStackName?: string;
  cfnRegion?: string;
  cfnS3Bucket?: string;
  cfnOutputTemplateFile?: string;
  cfnCapabilities?: string;
  cfnParameterOverrides?: string;
  cfnChangeSetName?: string;
  ansiblePlaybookPath?: string;
  ansibleInventoryPath?: string;
  ansibleExtraVars?: string;
  ansibleLimit?: string;
  ansibleCheckMode?: boolean;
  iacScanner?: 'tfsec' | 'checkov' | 'trivy-config' | 'cfn_nag';
  k8sResourceKind?: string;

  // LLM & ML
  modelName?: string;
  modelSource?: string;
  modelFormat?: 'SafeTensors' | 'GGUF' | 'ONNX' | 'PyTorch' | 'MLflow';
  quantization?: 'None' | 'FP16' | 'INT8' | 'AWQ' | 'GPTQ';
  evalBenchmark?: string;
  evalThreshold?: string;
  servingRuntime?: 'vLLM' | 'TGI' | 'Triton' | 'KServe' | 'BentoML';
  gpuType?: string;
  gpuCount?: number;
  inferenceEndpoint?: string;
  datasetUri?: string;
  trainingScript?: string;
  hyperparameters?: string;
  registryUri?: string;
}

export interface PipelineStep {
  id: string;
  name: string;
  identifier: string;
  type: StepType;
  category: StepCategory;
  description?: string;
  parallelGroupId?: string;
  enabled: boolean;
  config: StepConfig;
  envVariables: KeyValuePair[];
  conditionalExecution: ConditionalExecution;
  failureStrategy: FailureStrategy;
}

export interface StageConfig {
  repoConnector?: string;
  repoUrl?: string;
  branch?: string;
  infrastructureId?: string;
  environmentId?: string;
  deploymentStrategy?: 'Rolling' | 'Canary' | 'BlueGreen';
  namespace?: string;
}

export interface StageTemplateRef {
  templateId: string;
  templateName: string;
  templateVersion: number;
  resolvedBranchParams: Record<string, string>;
  inheritedCommonSummary: string[];
}

export interface StageTemplate {
  id: string;
  name: string;
  identifier: string;
  description: string;
  applicationType?: ApplicationType;
  infraProvider?: InfraProvider;
  stages: PipelineStage[];
  isBuiltIn?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PipelineStage {
  id: string;
  name: string;
  identifier: string;
  description: string;
  tags?: string[];
  type: StageType;
  executionStrategy: 'Sequential' | 'Parallel';
  parallelGroupId?: string;
  stageConfig?: StageConfig;
  templateRef?: StageTemplateRef;
  envVariables: KeyValuePair[];
  conditionalExecution: ConditionalExecution;
  failureStrategy: FailureStrategy;
  steps: PipelineStep[];
}

export interface PipelineSettings {
  timeout: string;
  maxConcurrency: number;
  queueOverflowStrategy: 'Queue' | 'AbortOldest' | 'RejectNew';
  allowManualRun: boolean;
  notifications: {
    slackChannel: string;
    emailRecipients: string;
    onSuccess: boolean;
    onFailure: boolean;
    onApprovalRequired: boolean;
  };
  permissions: {
    allowedRoles: string[];
    requireApprovalForProd: boolean;
  };
  defaultFailureStrategy: FailureStrategy;
}

export interface Pipeline {
  id: string;
  name: string;
  identifier: string;
  description: string;
  projectId: string;
  orgId: string;
  applicationType: ApplicationType;
  infraProvider?: InfraProvider;
  infraAwsDefaults?: InfraAwsDefaults;
  pipelineMode?: PipelineMode;
  agentMode?: AgentProvisioningMode;
  agentConfig?: AgentConfiguration;
  applicationDirectory?: string;
  singleBranch?: string;
  singleBranchRepo?: SingleBranchRepoConfig;
  multibranchConfig?: MultibranchPipelineConfig;
  jenkinsJobId?: string;
  githubConnectionId?: string;
  pullRequestUrl?: string;
  backendSynced?: boolean;
  currentConfigVersion?: number;
  configVersions?: PipelineConfigVersion[];
  generatedJenkinsfiles?: Record<string, GeneratedJenkinsfileRecord>;
  store: PipelineStoreType;
  gitSource?: {
    connectorId: string;
    repoUrl: string;
    branch: string;
    yamlPath: string;
  };
  pipelineType?: PipelineType;
  tags: string[];
  stages: PipelineStage[];
  variables: KeyValuePair[];
  settings: PipelineSettings;
  createdAt: string;
  updatedAt: string;
  lastSavedAt: string;
  createdBy: string;
}

export interface LogEntry {
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR' | 'CMD' | 'SUCCESS';
  message: string;
}

export interface ExecutionStepRun {
  stepId: string;
  stepName: string;
  stepType: StepType;
  category: StepCategory;
  status: ExecutionStatus;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  inputs: Record<string, string>;
  outputs: Record<string, string>;
  errorMessage?: string;
  logs: LogEntry[];
}

export interface ExecutionStageRun {
  stageId: string;
  stageName: string;
  stageType: StageType;
  status: ExecutionStatus;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  steps: ExecutionStepRun[];
}

export interface SonarQubeBranchResult {
  projectKey: string;
  projectName?: string;
  branch: string;
  qualityGate: 'PASSED' | 'FAILED';
  bugs: number;
  vulnerabilities: number;
  codeSmells: number;
  coverage: number;
  duplications?: number;
  linesOfCode?: number;
  reliabilityRating?: 'A' | 'B' | 'C' | 'D';
  securityRating?: 'A' | 'B' | 'C' | 'D';
  maintainabilityRating?: 'A' | 'B' | 'C' | 'D';
  analyzedAt: string;
  executionId: string;
  executionNumber: number;
}

export interface BranchPublishedArtifact {
  id: string;
  name: string;
  version: string;
  type: string;
  repository: string;
  buildNumber: number;
  executionId: string;
  branch: string;
  size?: string;
  digest?: string;
  pullCommand?: string;
  createdAt: string;
}

export interface PipelineExecution {
  id: string;
  executionNumber: number;
  pipelineId: string;
  pipelineName: string;
  projectId: string;
  status: ExecutionStatus;
  triggerType: 'Manual' | 'GitHub Webhook' | 'GitLab Webhook' | 'Scheduled' | 'API';
  triggeredBy: string;
  branch: string;
  commitId: string;
  commitMessage: string;
  environment: string;
  namespace: string;
  dryRun: boolean;
  runtimeVariables: KeyValuePair[];
  startedAt: string;
  endedAt?: string;
  durationMs: number;
  stages: ExecutionStageRun[];
  configSnapshot?: ExecutionConfigSnapshot;
  sonarResult?: SonarQubeBranchResult;
  publishedArtifacts?: BranchPublishedArtifact[];
}

export type ConnectorType =
  | 'GitHub'
  | 'GitLab'
  | 'Bitbucket'
  | 'AWS'
  | 'Kubernetes'
  | 'DockerRegistry'
  | 'Nexus'
  | 'SonarQube'
  | 'Jenkins'
  | 'ArgoCD'
  | 'EmailSMTP'
  | 'MicrosoftTeams';

export interface NotificationConnectorRecord {
  id: string;
  subscription_id: string;
  jenkins_instance_id?: string | null;
  name: string;
  identifier: string;
  connector_type: 'email_smtp' | 'microsoft_teams';
  ui_type: 'EmailSMTP' | 'MicrosoftTeams';
  description: string;
  smtp_host?: string | null;
  smtp_port?: number | null;
  auth_type?: 'None' | 'UsernamePassword' | 'AppPassword' | null;
  smtp_username?: string | null;
  from_email?: string | null;
  from_name?: string | null;
  security_mode?: 'None' | 'STARTTLS' | 'SSL' | null;
  test_recipient?: string | null;
  is_active_smtp: boolean;
  team_name?: string | null;
  channel_name?: string | null;
  webhook_host_hint?: string | null;
  custom_header_name?: string | null;
  has_secret: boolean;
  masked_secret: string;
  jenkins_credential_id?: string | null;
  status: 'Connected' | 'Failed' | 'Unverified';
  jenkins_sync_status?: string | null;
  jenkins_sync_error?: string | null;
  last_tested_at?: string | null;
  last_synced_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface BuildApprovalGate {
  id: string;
  subscription_id: string;
  pipeline_id: string;
  branch: string;
  build_number: number;
  stage_name: string;
  approval_name: string;
  jenkins_input_id?: string | null;
  access_mode: 'native_jenkins' | 'platform';
  approval_channel: 'email' | 'teams' | 'both';
  approval_policy: 'Any' | 'All' | 'MinimumN';
  min_approvals: number;
  required_approvals: number;
  approved_count: number;
  authorized_approvers: Array<{
    user_id?: string;
    username: string;
    full_name?: string;
    email?: string;
    jenkins_username: string;
  }>;
  approvals: Array<{
    user_id?: string;
    username: string;
    full_name?: string;
    decision: 'approved' | 'rejected';
    comment?: string;
    decided_at: string;
  }>;
  notification_status: {
    email?: string;
    teams?: string;
    [key: string]: any;
  };
  rejection_strategy: string;
  timeout_behavior: string;
  timeout_minutes: number;
  status: 'WaitingApproval' | 'Approved' | 'Rejected' | 'TimedOut' | 'Aborted' | string;
  jenkins_proceed_url?: string | null;
  jenkins_abort_url?: string | null;
  decided_by?: string | null;
  decided_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Connector {
  id: string;
  name: string;
  identifier: string;
  type: ConnectorType;
  description: string;
  status: 'Connected' | 'Failed' | 'Unverified';
  lastTestedAt: string;
  config: Record<string, string>;
  createdAt: string;
}

export interface SecretItem {
  id: string;
  name: string;
  identifier: string;
  type: 'Text' | 'File' | 'Reference';
  description: string;
  scope: 'Project' | 'Organization' | 'Account';
  maskedPreview: string;
  referencedByCount: number;
  allowedPipelines: string[];
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export type TriggerType =
  | 'GitHubWebhook'
  | 'GitLabWebhook'
  | 'BitbucketWebhook'
  | 'Scheduled'
  | 'Manual';

export interface TriggerItem {
  id: string;
  name: string;
  identifier: string;
  type: TriggerType;
  pipelineId: string;
  pipelineName: string;
  enabled: boolean;
  repository?: string;
  branchPattern?: string;
  events: string[];
  cronExpression?: string;
  webhookUrl?: string;
  lastTriggeredAt?: string;
  totalExecutions: number;
  lastPayload?: string;
}

export interface EnvironmentItem {
  id: string;
  name: string;
  identifier: string;
  type: 'Production' | 'Non-Production';
  description: string;
  variables: KeyValuePair[];
  infrastructureIds: string[];
  activeDeployments: number;
  updatedAt: string;
}

export interface InfrastructureItem {
  id: string;
  name: string;
  identifier: string;
  type: 'Kubernetes' | 'Docker' | 'VM';
  environmentId: string;
  connectorId: string;
  config: {
    clusterName?: string;
    namespace?: string;
    serviceAccount?: string;
    executionEnvironment?: string;
    cpuRequest?: string;
    cpuLimit?: string;
    memoryRequest?: string;
    memoryLimit?: string;
    dockerHost?: string;
    dockerTlsVerify?: boolean;
    vmHostPool?: string;
    sshPort?: string;
    sshUser?: string;
  };
  status: 'Healthy' | 'Degraded';
  updatedAt: string;
}

export interface RepositoryItem {
  id: string;
  name: string;
  fullName: string;
  provider: 'GitHub' | 'GitLab' | 'Bitbucket';
  connectorId: string;
  url: string;
  defaultBranch: string;
  branches: string[];
  lastCommitId: string;
  lastCommitMessage: string;
  lastCommitAuthor: string;
  lastUpdatedAt: string;
  webhookActive: boolean;
}

export interface ArtifactItem {
  id: string;
  name: string;
  registryType: 'Docker Registry' | 'Nexus Maven' | 'Nexus NPM' | 'PyPI';
  artifactType?: string;
  repository?: string;
  version: string;
  digest: string;
  size: string;
  pipelineId?: string;
  pipelineName: string;
  branch?: string;
  buildNumber?: number;
  executionId: string;
  vulnerabilities: {
    critical: number;
    high: number;
    medium: number;
  };
  pullCommand: string;
  createdAt: string;
}

export interface PipelineTemplate {
  id: string;
  name: string;
  identifier: string;
  category: 'CI' | 'CD' | 'CI/CD' | 'Container' | 'Custom';
  description: string;
  version: string;
  usageCount: number;
  isBuiltIn: boolean;
  stages: PipelineStage[];
  variables: KeyValuePair[];
}

export interface DelegateItem {
  id: string;
  name: string;
  hostname: string;
  type: 'Kubernetes' | 'Docker' | 'Shell';
  version: string;
  status: 'Connected' | 'Disconnected';
  tags: string[];
  cpuUsage: number;
  memoryUsage: number;
  runningTasks: number;
  lastHeartbeat: string;
  ipAddress: string;
}

export interface ActivityEvent {
  id: string;
  actor: string;
  action: string;
  target: string;
  targetType:
    | 'Pipeline'
    | 'Execution'
    | 'Connector'
    | 'Secret'
    | 'Trigger'
    | 'Infrastructure'
    | 'Template';
  timestamp: string;
}

export interface ProjectInfo {
  id: string;
  name: string;
  identifier: string;
  orgId: string;
  orgName: string;
  description: string;
  defaultBranch: string;
  gitSyncEnabled: boolean;
  gitSyncRepo?: string;
  members: {
    name: string;
    email: string;
    role: 'Project Admin' | 'Pipeline Executor' | 'Developer' | 'Viewer';
  }[];
}
