import {
  ApplicationType,
  InfraAwsDefaults,
  InfraProvider,
  PipelineStage,
  PipelineStep,
  StageType,
  StepCategory,
  StepConfig,
  StepType,
} from '../types/cicd';
import { createId, slugifyIdentifier } from '../utils/formatters';
import { DISALLOWED_TERRAFORM_STEP_TYPES } from '../utils/terraformVars';

export interface StepCatalogEntry {
  type: StepType;
  label: string;
  category: StepCategory;
  stageTypes: StageType[];
  description: string;
  defaultConfig: StepConfig;
}

export const APPLICATION_TYPE_METADATA: Record<
  ApplicationType,
  { label: string; shortLabel: string; description: string; studioTitle: string }
> = {
  WebApplication: {
    label: 'Web Application',
    shortLabel: 'Web App',
    description:
      'Build, test, security-scan, containerize, and deploy Java, Python, or Node.js services and web apps.',
    studioTitle: 'Web Application Pipeline Studio',
  },
  LLMApplication: {
    label: 'LLM Application',
    shortLabel: 'LLM App',
    description:
      'Download foundation models, package weights, run evaluation guardrails, and deploy vLLM / TGI serving endpoints.',
    studioTitle: 'LLM Application Pipeline Studio',
  },
  MLApplication: {
    label: 'ML Application',
    shortLabel: 'ML App',
    description:
      'Prepare training datasets, train and evaluate ML models, register artifacts, and deploy inference services.',
    studioTitle: 'ML Application Pipeline Studio',
  },
  Infrastructure: {
    label: 'Infrastructure',
    shortLabel: 'Infrastructure',
    description:
      'Provision cloud resources with Terraform or AWS CloudFormation, scan IaC security, and manage approval workflows.',
    studioTitle: 'Infrastructure Pipeline Studio',
  },
};

export const STAGE_METADATA: Record<
  StageType,
  { label: string; description: string; categories: StepCategory[] }
> = {
  // Web Application stages
  Build: {
    label: 'Build',
    description: 'Compile source code, install dependencies, and run tests for Java, Python, or Node.js.',
    categories: ['Java', 'Python', 'Node.js', 'Other Build Operations'],
  },
  Security: {
    label: 'Security',
    description: 'Execute SonarQube SAST & quality gates, Trivy filesystem/image scans, and secret detection.',
    categories: ['SAST / Code Quality', 'Vulnerability Scanning', 'Other Security'],
  },
  ArtifactManagement: {
    label: 'Artifact Management',
    description: 'Deploy Maven/Gradle packages to Nexus or upload/download generic release artifacts.',
    categories: ['Maven Deployment', 'Gradle Publishing', 'Generic Artifacts'],
  },
  Containerization: {
    label: 'Containerization',
    description: 'Build and tag Docker container images and push them to a container registry.',
    categories: ['Container Operations'],
  },
  Deployment: {
    label: 'Deployment',
    description: 'Deploy workloads via Kubernetes manifests, Helm charts, or Argo CD sync and verify health.',
    categories: ['Kubernetes & GitOps', 'Verification'],
  },
  Approval: {
    label: 'Approval',
    description: 'Add manual, environment, or deployment governance gates requiring authorized sign-off.',
    categories: ['Approval Gates'],
  },
  Custom: {
    label: 'Custom',
    description: 'Run custom shell scripts, HTTP requests, wait timers, or conditional logic.',
    categories: ['Automation & Control'],
  },

  // Infrastructure stages
  SourceControl: {
    label: 'Source Control',
    description: 'Checkout Terraform modules and CloudFormation templates from Git.',
    categories: ['Source Control'],
  },
  TerraformFormat: {
    label: 'Terraform Format',
    description: 'Check or enforce canonical HCL formatting with terraform fmt.',
    categories: ['Terraform'],
  },
  TerraformValidate: {
    label: 'Terraform Init & Validate',
    description: 'Initialize Terraform backend/providers and validate HCL syntax.',
    categories: ['Terraform', 'Infrastructure Security'],
  },
  TerraformPlan: {
    label: 'Terraform Plan',
    description: 'Generate and review the execution plan before provisioning infrastructure.',
    categories: ['Terraform'],
  },
  TerraformApply: {
    label: 'Terraform Apply',
    description: 'Apply planned Terraform changes to target cloud environments.',
    categories: ['Terraform'],
  },
  TerraformDestroy: {
    label: 'Terraform Destroy',
    description: 'Safely tear down Terraform-managed cloud infrastructure.',
    categories: ['Terraform'],
  },
  CloudFormationValidate: {
    label: 'CFN Validate & Lint',
    description: 'Validate CloudFormation template syntax with AWS CLI and cfn-lint.',
    categories: ['CloudFormation', 'Infrastructure Security'],
  },
  CloudFormationPackage: {
    label: 'CFN Package',
    description: 'Package local assets/lambdas and upload artifacts to S3.',
    categories: ['CloudFormation'],
  },
  CloudFormationChangeSet: {
    label: 'CFN Change Set',
    description: 'Create and preview an AWS CloudFormation change set before deploying.',
    categories: ['CloudFormation'],
  },
  CloudFormationDeploy: {
    label: 'CFN Deploy Stack',
    description: 'Deploy or update AWS CloudFormation stacks safely.',
    categories: ['CloudFormation'],
  },
  CloudFormationDelete: {
    label: 'CFN Delete Stack',
    description: 'Delete an AWS CloudFormation stack during teardown.',
    categories: ['CloudFormation'],
  },
  InfrastructureProvisioning: {
    label: 'Infrastructure Provisioning',
    description: 'Initialize, validate, plan, apply, or destroy cloud infrastructure with Terraform or CloudFormation.',
    categories: ['Terraform', 'CloudFormation'],
  },
  ConfigurationManagement: {
    label: 'Configuration Management',
    description: 'Configure servers, inventories, and OS baselines with Ansible playbooks.',
    categories: ['Ansible'],
  },
  InfrastructureSecurity: {
    label: 'Infrastructure Security',
    description: 'Scan Terraform, CloudFormation, Ansible, and Kubernetes manifests for security misconfigurations.',
    categories: ['Infrastructure Security'],
  },
  Validation: {
    label: 'Validation',
    description: 'Validate Terraform schemas, CloudFormation templates, Ansible playbooks, and cluster configuration syntax.',
    categories: ['Terraform', 'CloudFormation', 'Ansible', 'Infrastructure Security'],
  },
  InfrastructureDeployment: {
    label: 'Infrastructure Deployment',
    description: 'Provision Kubernetes clusters, manage namespaces, and apply cluster-level resources.',
    categories: ['Kubernetes Infrastructure'],
  },

  // LLM Application stages
  ModelAcquisition: {
    label: 'Model Acquisition',
    description: 'Download foundation model weights and verify checksums and licenses.',
    categories: ['LLM Lifecycle'],
  },
  ModelValidation: {
    label: 'Model Validation',
    description: 'Evaluate LLM accuracy, latency, and safety benchmarks before packaging.',
    categories: ['LLM Lifecycle', 'LLM Serving & Testing'],
  },
  ModelPackaging: {
    label: 'Model Packaging',
    description: 'Package quantized weights and build serving container images.',
    categories: ['LLM Lifecycle'],
  },
  ModelServing: {
    label: 'Model Serving',
    description: 'Deploy model serving endpoints (vLLM, TGI, Triton) and run inference verification.',
    categories: ['LLM Serving & Testing'],
  },

  // ML Application stages
  DataEngineering: {
    label: 'Dataset Preparation',
    description: 'Prepare, transform, and validate training and evaluation datasets.',
    categories: ['ML Data & Training'],
  },
  ModelTraining: {
    label: 'Model Training & Evaluation',
    description: 'Train machine learning models and evaluate metrics against promotion thresholds.',
    categories: ['ML Data & Training'],
  },
  ModelRegistry: {
    label: 'Model Packaging & Registry',
    description: 'Package trained models and publish versioned entries to the model registry.',
    categories: ['ML Packaging & Deployment'],
  },
  ModelDeployment: {
    label: 'Model Deployment',
    description: 'Deploy ML inference services to target serving clusters.',
    categories: ['ML Packaging & Deployment'],
  },
};

export function getStageTypesForApplication(
  appType: ApplicationType,
  infraProvider?: InfraProvider
): StageType[] {
  switch (appType) {
    case 'Infrastructure':
      if (infraProvider === 'CloudFormation') {
        return [
          'SourceControl',
          'CloudFormationValidate',
          'CloudFormationPackage',
          'InfrastructureSecurity',
          'CloudFormationChangeSet',
          'Approval',
          'CloudFormationDeploy',
          'CloudFormationDelete',
          'Custom',
        ];
      }
      return [
        'SourceControl',
        'TerraformFormat',
        'TerraformValidate',
        'InfrastructureSecurity',
        'TerraformPlan',
        'Approval',
        'TerraformApply',
        'TerraformDestroy',
        'Custom',
      ];
    case 'LLMApplication':
      return [
        'ModelAcquisition',
        'ModelValidation',
        'ModelPackaging',
        'ModelServing',
        'Approval',
        'Custom',
      ];
    case 'MLApplication':
      return [
        'DataEngineering',
        'ModelTraining',
        'ModelRegistry',
        'ModelDeployment',
        'Approval',
        'Custom',
      ];
    case 'WebApplication':
    default:
      return [
        'Build',
        'Security',
        'ArtifactManagement',
        'Containerization',
        'Deployment',
        'Approval',
        'Custom',
      ];
  }
}

export const STEP_CATALOG: StepCatalogEntry[] = [
  // ========================
  // WEB APP — BUILD STAGE
  // ========================
  {
    type: 'MavenBuild',
    label: 'Maven Build',
    category: 'Java',
    stageTypes: ['Build'],
    description: 'Compile, test, and package Java projects with configurable Apache Maven lifecycle goals.',
    defaultConfig: {
      mavenVersion: '3.9.6',
      jdkVersion: '21',
      pomPath: 'pom.xml',
      workingDirectory: '.',
      mavenGoals: ['clean', 'test', 'package'],
      additionalArgs: '',
      mavenProfiles: '',
      skipTests: false,
      testFailureHandling: 'FailBuild',
      mavenSettingsXml: '',
      repoCredentialsRef: '',
      continueOnFailure: false,
      timeout: '15m',
    },
  },
  {
    type: 'GradleBuild',
    label: 'Gradle Build',
    category: 'Java',
    stageTypes: ['Build'],
    description: 'Execute selectable Gradle lifecycle tasks with wrapper or pinned Gradle version.',
    defaultConfig: {
      gradleVersion: '8.7',
      jdkVersion: '17',
      buildGradlePath: 'build.gradle',
      gradleTasksList: ['clean', 'build'],
      customGradleTasks: '',
      additionalArgs: '',
      gradleProperties: '',
      workingDirectory: '.',
      continueOnFailure: false,
      timeout: '15m',
    },
  },
  {
    type: 'PythonDependencyInstall',
    label: 'Python Dependency Installation',
    category: 'Python',
    stageTypes: ['Build'],
    description: 'Install Python project dependencies via pip or Poetry.',
    defaultConfig: {
      pythonVersion: '3.12',
      dependencyManager: 'pip',
      manifestFile: 'requirements.txt',
      workingDirectory: '.',
      buildCommand: '',
      timeout: '10m',
    },
  },
  {
    type: 'PythonBuild',
    label: 'Python Build',
    category: 'Python',
    stageTypes: ['Build'],
    description: 'Compile and build Python modules or Poetry projects.',
    defaultConfig: {
      pythonVersion: '3.12',
      dependencyManager: 'Poetry',
      manifestFile: 'pyproject.toml',
      workingDirectory: '.',
      buildCommand: 'poetry build',
      timeout: '10m',
    },
  },
  {
    type: 'PythonUnitTests',
    label: 'Python Unit Tests',
    category: 'Python',
    stageTypes: ['Build'],
    description: 'Execute pytest or unittest suites and collect test results.',
    defaultConfig: {
      pythonVersion: '3.12',
      manifestFile: 'requirements.txt',
      testDirectory: 'tests',
      enableCoverage: false,
      coverageSource: 'src',
      coverageReportPath: 'coverage.xml',
      workingDirectory: '.',
      testCommand: '',
      timeout: '10m',
    },
  },
  {
    type: 'PythonPackageCreation',
    label: 'Python Package Creation',
    category: 'Python',
    stageTypes: ['Build'],
    description: 'Build distributable wheel (.whl) and sdist archives.',
    defaultConfig: {
      pythonVersion: '3.12',
      dependencyManager: 'pip',
      manifestFile: 'pyproject.toml',
      workingDirectory: '.',
      buildCommand: 'python -m build --wheel --sdist',
      timeout: '10m',
    },
  },
  {
    type: 'PythonPublish',
    label: 'Python Publish',
    category: 'Python',
    stageTypes: ['Build'],
    description: 'Publish Python wheel/sdist packages to PyPI or Nexus PyPI repository.',
    defaultConfig: {
      pythonVersion: '3.12',
      dependencyManager: 'Poetry',
      manifestFile: 'pyproject.toml',
      workingDirectory: '.',
      publishRegistry: 'nexus-pypi',
      repoCredentialsRef: '<+secrets.getValue("nexus-credentials")>',
      buildCommand: 'poetry publish -r nexus-pypi',
      timeout: '10m',
    },
  },
  {
    type: 'NpmInstall',
    label: 'Install Dependencies using npm',
    category: 'Node.js',
    stageTypes: ['Build'],
    description: 'Install Node.js dependencies deterministically from package-lock.json.',
    defaultConfig: {
      nodeVersion: '20',
      packageManager: 'npm',
      packageJsonPath: 'package.json',
      buildCommand: 'npm ci',
      workingDirectory: '.',
      timeout: '10m',
    },
  },
  {
    type: 'YarnInstall',
    label: 'Install Dependencies using yarn',
    category: 'Node.js',
    stageTypes: ['Build'],
    description: 'Install Node.js workspace dependencies via Yarn frozen lockfile.',
    defaultConfig: {
      nodeVersion: '20',
      packageManager: 'yarn',
      packageJsonPath: 'package.json',
      buildCommand: 'yarn install --frozen-lockfile',
      workingDirectory: '.',
      timeout: '10m',
    },
  },
  {
    type: 'NodeBuild',
    label: 'Node.js Build',
    category: 'Node.js',
    stageTypes: ['Build'],
    description: 'Compile TypeScript, Vite, or Next.js production bundles.',
    defaultConfig: {
      nodeVersion: '20',
      packageManager: 'npm',
      packageJsonPath: 'package.json',
      buildCommand: 'npm run build',
      workingDirectory: '.',
      timeout: '10m',
    },
  },
  {
    type: 'NodeUnitTests',
    label: 'Node.js Unit Tests',
    category: 'Node.js',
    stageTypes: ['Build'],
    description: 'Run Jest, Vitest, or Mocha unit tests for Node.js applications.',
    defaultConfig: {
      nodeVersion: '20',
      packageManager: 'npm',
      packageJsonPath: 'package.json',
      testCommand: 'npm test',
      workingDirectory: '.',
      timeout: '10m',
    },
  },
  {
    type: 'NodePackageCreation',
    label: 'Node.js Package Creation',
    category: 'Node.js',
    stageTypes: ['Build'],
    description: 'Create versioned npm tarball (.tgz) package.',
    defaultConfig: {
      nodeVersion: '20',
      packageManager: 'npm',
      packageJsonPath: 'package.json',
      buildCommand: 'npm pack',
      workingDirectory: '.',
      timeout: '5m',
    },
  },
  {
    type: 'NodePublish',
    label: 'Node.js Publish',
    category: 'Node.js',
    stageTypes: ['Build'],
    description: 'Publish npm package tarball to npm or private Nexus registry.',
    defaultConfig: {
      nodeVersion: '20',
      packageManager: 'npm',
      packageJsonPath: 'package.json',
      publishRegistry: '',
      repoCredentialsRef: '<+secrets.getValue("nexus-credentials")>',
      buildCommand: 'npm publish',
      workingDirectory: '.',
      timeout: '8m',
    },
  },
  {
    type: 'ShellScript',
    label: 'Shell Script',
    category: 'Other Build Operations',
    stageTypes: ['Build', 'Custom'],
    description: 'Execute a multi-line Bash or POSIX shell script inside the stage.',
    defaultConfig: {
      shell: 'bash',
      image: 'ubuntu:24.04',
      workingDirectory: '.',
      script: '#!/bin/bash\nset -euo pipefail\necho "Running build operation..."',
      timeout: '10m',
    },
  },
  {
    type: 'ExecuteCommand',
    label: 'Execute Command',
    category: 'Other Build Operations',
    stageTypes: ['Build', 'Custom'],
    description: 'Run a single CLI command inside the default, existing, or a custom agent container.',
    defaultConfig: {
      shell: 'sh',
      image: 'alpine:3.19',
      workingDirectory: '.',
      command: 'make build',
      containerMode: 'default',
      timeout: '10m',
    },
  },
  {
    type: 'CustomBuildScript',
    label: 'Custom Build Script',
    category: 'Other Build Operations',
    stageTypes: ['Build'],
    description: 'Run bespoke compilation or codegen scripts with custom environment.',
    defaultConfig: {
      shell: 'bash',
      image: 'ubuntu:24.04',
      workingDirectory: '.',
      script: '#!/bin/bash\n./scripts/custom_build.sh',
      timeout: '15m',
    },
  },

  // ========================
  // WEB APP — SECURITY STAGE
  // ========================
  {
    type: 'SonarQubeScan',
    label: 'SonarQube Scan',
    category: 'SAST / Code Quality',
    stageTypes: ['Security'],
    description: 'Analyze source code for vulnerabilities, bugs, security hotspots, and code quality metrics.',
    defaultConfig: {
      connectorRef: 'sonarqube_prod',
      credentialsRef: '<+secrets.getValue("sonarqube-token")>',
      projectKey: 'my-service-key',
      projectName: 'My Service',
      sourceDirectory: 'src/',
      testDirectory: '',
      pythonVersion: '',
      coverageReportPath: '',
      exclusions: '',
      scannerConfig: 'sonar-scanner',
      additionalArgs: '',
      timeout: '10m',
    },
  },
  {
    type: 'QualityGate',
    label: 'SonarQube Quality Gate',
    category: 'SAST / Code Quality',
    stageTypes: ['Security'],
    description: 'Poll SonarQube Quality Gate status independently after scan completion.',
    defaultConfig: {
      connectorRef: 'sonarqube_prod',
      credentialsRef: '<+secrets.getValue("sonarqube-token")>',
      projectKey: 'my-service-key',
      qualityGateTimeout: '5m',
      failOnQualityGateError: true,
      timeout: '6m',
    },
  },
  {
    type: 'SASTScan',
    label: 'Static Application Security Testing',
    category: 'SAST / Code Quality',
    stageTypes: ['Security'],
    description: 'Run static security rulesets (Semgrep, Checkmarx, Snyk) against source code.',
    defaultConfig: {
      sastEngine: 'Semgrep',
      sourceDirectory: '.',
      rulesetPath: 'p/security-audit',
      additionalArgs: '',
      timeout: '10m',
    },
  },
  {
    type: 'TrivyFSScan',
    label: 'Trivy Filesystem Scan',
    category: 'Vulnerability Scanning',
    stageTypes: ['Security'],
    description: 'Run inline Trivy filesystem and dependency vulnerability scan.',
    defaultConfig: {
      scanType: 'fs',
      target: '.',
      reportName: 'trivy-fs-report.html',
      timeout: '8m',
    },
  },
  {
    type: 'TrivyImageScan',
    label: 'Trivy Image Scan',
    category: 'Vulnerability Scanning',
    stageTypes: ['Security'],
    description: 'Run inline Trivy container image vulnerability scan.',
    defaultConfig: {
      scanType: 'image',
      target: 'myapp:1.0',
      reportName: 'trivy-image-report.html',
      timeout: '8m',
    },
  },
  {
    type: 'SecretDetection',
    label: 'Secret Detection',
    category: 'Other Security',
    stageTypes: ['Security'],
    description: 'Scan repository history and files for exposed tokens, keys, and credentials.',
    defaultConfig: {
      sourceDirectory: '.',
      timeout: '5m',
    },
  },
  {
    type: 'CustomSecurityScript',
    label: 'Custom Security Script',
    category: 'Other Security',
    stageTypes: ['Security'],
    description: 'Execute custom compliance, SBOM, or security verification scripts.',
    defaultConfig: {
      shell: 'bash',
      image: 'ubuntu:24.04',
      workingDirectory: '.',
      script: '#!/bin/bash\nset -euo pipefail\necho "Running custom security verification..."',
      timeout: '8m',
    },
  },

  // ========================
  // WEB APP — ARTIFACT MANAGEMENT STAGE
  // ========================
  {
    type: 'MavenDeployNexus',
    label: 'Maven Deploy to Nexus',
    category: 'Maven Deployment',
    stageTypes: ['ArtifactManagement'],
    description: 'Deploy Maven artifacts to Sonatype Nexus using Maven deploy lifecycle goal and settings.xml.',
    defaultConfig: {
      mavenVersion: '3.9.6',
      jdkVersion: '21',
      pomPath: 'pom.xml',
      workingDirectory: '.',
      connectorRef: 'nexus_releases',
      nexusRepo: 'maven-releases',
      nexusRepoUrl: '',
      uploadCredentialsRef: '<+secrets.getValue("nexus-credentials")>',
      mavenGoals: ['clean', 'deploy'],
      mavenSettingsXml: '',
      mavenProfiles: '',
      versionOverride: '',
      additionalArgs: '',
      timeout: '10m',
    },
  },
  {
    type: 'GradlePublishNexus',
    label: 'Gradle Publish to Nexus',
    category: 'Gradle Publishing',
    stageTypes: ['ArtifactManagement'],
    description: 'Publish Gradle artifacts to Nexus via Gradle maven-publish tasks.',
    defaultConfig: {
      connectorRef: 'nexus_releases',
      nexusRepo: 'maven-releases',
      nexusRepoUrl: '',
      uploadCredentialsRef: '<+secrets.getValue("nexus-credentials")>',
      buildGradlePath: 'build.gradle',
      publishTask: 'publish',
      version: '1.0.0',
      additionalArgs: '',
      timeout: '10m',
    },
  },
  {
    type: 'UploadGenericArtifact',
    label: 'Generic Artifact Upload',
    category: 'Generic Artifacts',
    stageTypes: ['ArtifactManagement'],
    description: 'Upload non-Maven/non-Gradle binary archives (ZIP, TAR, BIN) to Nexus raw repository.',
    defaultConfig: {
      connectorRef: 'nexus_releases',
      nexusRepo: 'raw-releases',
      nexusRepoUrl: '',
      filePath: 'dist/bundle.zip',
      artifactName: 'service-bundle',
      version: '1.0.0',
      packaging: 'ZIP',
      uploadCredentialsRef: '<+secrets.getValue("nexus-credentials")>',
      timeout: '10m',
    },
  },
  {
    type: 'DownloadGenericArtifact',
    label: 'Download Generic Artifact',
    category: 'Generic Artifacts',
    stageTypes: ['ArtifactManagement'],
    description: 'Download a raw artifact bundle from Nexus repository into workspace.',
    defaultConfig: {
      connectorRef: 'nexus_releases',
      nexusRepo: 'raw-releases',
      nexusRepoUrl: '',
      artifactName: 'service-bundle',
      version: '1.0.0',
      packaging: 'ZIP',
      downloadDestination: './artifacts/',
      timeout: '8m',
    },
  },

  // ========================
  // WEB APP — CONTAINERIZATION STAGE (ONLY TWO PRIMARY STEPS)
  // ========================
  {
    type: 'DockerBuildAndTag',
    label: 'Docker Build & Tag',
    category: 'Container Operations',
    stageTypes: ['Containerization'],
    description: 'Build and tag a Docker container image from Dockerfile.',
    defaultConfig: {
      dockerfilePath: 'Dockerfile',
      buildContext: '.',
      imageName: 'myapp',
      imageTag: '1.0',
      buildArgs: '',
      targetStage: '',
      buildCache: 'enabled',
      cacheRepo: '',
      dockerEngineConfig: 'BuildKit',
      timeout: '15m',
    },
  },
  {
    type: 'DockerPush',
    label: 'Docker Push',
    category: 'Container Operations',
    stageTypes: ['Containerization'],
    description: 'Push a tagged Docker image to a remote container registry.',
    defaultConfig: {
      registryConnector: 'docker_ghcr',
      registryUrl: 'registry.example.com',
      imageName: 'myapp',
      imageTag: '1.0',
      repository: 'myapp',
      buildCache: 'enabled',
      insecureRegistry: false,
      credentialsRef: '<+secrets.getValue("harbor-credentials")>',
      timeout: '10m',
    },
  },

  // ========================
  // WEB APP — DEPLOYMENT STAGE
  // ========================
  {
    type: 'KubernetesDeploy',
    label: 'Kubernetes Deployment',
    category: 'Kubernetes & GitOps',
    stageTypes: ['Deployment'],
    description: 'Deploy workloads to Kubernetes and wait for replica rollout convergence.',
    defaultConfig: {
      connectorRef: 'k8s_prod_eks',
      cluster: 'eks-us-east-prod-01',
      namespace: 'payments-prod',
      manifestPath: 'k8s/deployment.yaml',
      deploymentName: 'service-api',
      replicas: 3,
      containerImage: 'registry.example.com/myapp:1.0',
      deploymentTimeout: '10m',
    },
  },
  {
    type: 'HelmDeploy',
    label: 'Helm Deployment',
    category: 'Kubernetes & GitOps',
    stageTypes: ['Deployment'],
    description: 'Run helm upgrade --install with atomic rollback support.',
    defaultConfig: {
      connectorRef: 'k8s_prod_eks',
      cluster: 'eks-us-east-prod-01',
      namespace: 'payments-prod',
      helmChart: 'oci://ghcr.io/acme-cloud/charts/service-api',
      helmRelease: 'service-api',
      helmValuesFile: 'helm/values-prod.yaml',
      deploymentTimeout: '10m',
    },
  },
  {
    type: 'ArgoCDSync',
    label: 'Argo CD Sync',
    category: 'Kubernetes & GitOps',
    stageTypes: ['Deployment'],
    description: 'Synchronize an Argo CD GitOps application to target cluster state.',
    defaultConfig: {
      connectorRef: 'argocd_prod',
      argoAppName: 'service-api-prod',
      repoUrl: 'https://github.com/acme-cloud/gitops-manifests.git',
      targetRevision: 'main',
      manifestPath: 'apps/service-api/prod',
      destinationCluster: 'eks-us-east-prod-01',
      destinationNamespace: 'payments-prod',
      syncStrategy: 'AutomatedWithPrune',
      deploymentTimeout: '8m',
    },
  },
  {
    type: 'KubernetesApply',
    label: 'Kubernetes Apply',
    category: 'Kubernetes & GitOps',
    stageTypes: ['Deployment'],
    description: 'Apply raw ConfigMaps, Secrets, Ingress, or CRD manifests via kubectl.',
    defaultConfig: {
      connectorRef: 'k8s_prod_eks',
      cluster: 'eks-us-east-prod-01',
      namespace: 'payments-prod',
      manifestPath: 'k8s/manifests/',
      deploymentTimeout: '5m',
    },
  },
  {
    type: 'KubernetesRollback',
    label: 'Kubernetes Rollback',
    category: 'Kubernetes & GitOps',
    stageTypes: ['Deployment'],
    description: 'Roll back Kubernetes deployment to previous healthy revision.',
    defaultConfig: {
      connectorRef: 'k8s_prod_eks',
      cluster: 'eks-us-east-prod-01',
      namespace: 'payments-prod',
      deploymentName: 'service-api',
      rollbackRevision: '0',
      deploymentTimeout: '5m',
    },
  },
  {
    type: 'DeploymentVerification',
    label: 'Deployment Verification',
    category: 'Verification',
    stageTypes: ['Deployment'],
    description: 'Validate Prometheus/SLO error rate and latency after deployment.',
    defaultConfig: {
      httpMethod: 'GET',
      httpUrl: 'https://prometheus.acme-internal.io/api/v1/query',
      verificationDuration: '5m',
      expectedStatus: 200,
      timeout: '8m',
    },
  },
  {
    type: 'HealthCheck',
    label: 'Health Check',
    category: 'Verification',
    stageTypes: ['Deployment'],
    description: 'Probe HTTP readiness/liveness endpoints to confirm service availability.',
    defaultConfig: {
      httpMethod: 'GET',
      httpUrl: 'https://api.acme-internal.io/health',
      headers: '{"Accept": "application/json"}',
      expectedStatus: 200,
      timeout: '3m',
    },
  },

  // ========================
  // SHARED — APPROVAL & CUSTOM
  // ========================
  {
    type: 'ManualApproval',
    label: 'Manual Approval',
    category: 'Approval Gates',
    stageTypes: ['Approval'],
    description: 'Pause execution until designated reviewers approve or reject.',
    defaultConfig: {
      approvalName: 'Manual Release Sign-off',
      approvalChannel: 'email',
      emailTo: 'devops-approvers@example.com',
      emailSubject: 'Approval Required - Manual Release Sign-off',
      accessMode: 'native_jenkins',
      approvalPolicy: 'Any',
      approvers: ['sre-lead'],
      minApprovals: 1,
      timeoutValue: 24,
      timeoutUnit: 'HOURS',
      timeout: '24h',
      timeoutBehavior: 'Abort',
      approvalMessage: 'Please review upstream build & security results before proceeding.',
      rejectionStrategy: 'Abort',
    },
  },
  {
    type: 'EnvironmentApproval',
    label: 'Environment Approval',
    category: 'Approval Gates',
    stageTypes: ['Approval'],
    description: 'Require environment owner approval before promoting changes.',
    defaultConfig: {
      approvalName: 'Environment Promotion Approval',
      approvalChannel: 'email',
      emailTo: 'environment-owners@example.com',
      emailSubject: 'Approval Required - Environment Promotion',
      accessMode: 'native_jenkins',
      approvalPolicy: 'Any',
      approvers: ['env-owner'],
      minApprovals: 1,
      timeoutValue: 12,
      timeoutUnit: 'HOURS',
      timeout: '12h',
      timeoutBehavior: 'Abort',
      approvalMessage: 'Approve promotion to target environment.',
      rejectionStrategy: 'Abort',
    },
  },
  {
    type: 'DeploymentApproval',
    label: 'Deployment Approval',
    category: 'Approval Gates',
    stageTypes: ['Approval'],
    description: 'Production change advisory board (CAB) approval checkpoint.',
    defaultConfig: {
      approvalName: 'Production Deployment Approval',
      approvalChannel: 'both',
      emailTo: 'release-cab@example.com',
      emailSubject: 'Approval Required - Production Deployment',
      teamsCredentialId: 'teams-webhook-url',
      accessMode: 'native_jenkins',
      approvalPolicy: 'MinimumN',
      approvers: ['vp-eng', 'sre-oncall'],
      minApprovals: 2,
      timeoutValue: 24,
      timeoutUnit: 'HOURS',
      timeout: '24h',
      timeoutBehavior: 'Abort',
      approvalMessage: 'Confirm change ticket and rollback readiness for production rollout.',
      rejectionStrategy: 'Abort',
    },
  },
  {
    type: 'RunCommand',
    label: 'Run Command',
    category: 'Automation & Control',
    stageTypes: ['Custom'],
    description: 'Execute a single containerized command.',
    defaultConfig: {
      shell: 'bash',
      image: 'ubuntu:24.04',
      workingDirectory: '.',
      command: 'echo "Running custom stage command"',
      timeout: '5m',
    },
  },
  {
    type: 'HTTPRequest',
    label: 'HTTP Request',
    category: 'Automation & Control',
    stageTypes: ['Custom'],
    description: 'Send REST HTTP requests to external webhooks or internal services.',
    defaultConfig: {
      httpMethod: 'POST',
      httpUrl: 'https://hooks.acme-internal.io/notify',
      headers: '{"Content-Type": "application/json"}',
      requestBody: '{"status": "triggered"}',
      expectedStatus: 200,
      timeout: '2m',
    },
  },
  {
    type: 'CustomScript',
    label: 'Custom Script',
    category: 'Automation & Control',
    stageTypes: ['Custom'],
    description: 'Write and execute multi-line Bash or Python automation.',
    defaultConfig: {
      shell: 'bash',
      image: 'python:3.12-slim',
      workingDirectory: '.',
      script: '#!/bin/bash\nset -euo pipefail\necho "Custom automation running..."',
      timeout: '10m',
    },
  },
  {
    type: 'Wait',
    label: 'Wait',
    category: 'Automation & Control',
    stageTypes: ['Custom'],
    description: 'Pause pipeline progression for a fixed soak duration.',
    defaultConfig: {
      waitDuration: '30s',
      timeout: '10m',
    },
  },
  {
    type: 'ConditionalExecutionStep',
    label: 'Conditional Execution',
    category: 'Automation & Control',
    stageTypes: ['Custom'],
    description: 'Evaluate a runtime JEXL expression gate before continuing.',
    defaultConfig: {
      conditionExpression: '<+pipeline.branch> == "main"',
      failIfConditionFalse: false,
      timeout: '1m',
    },
  },

  // ========================
  // INFRASTRUCTURE WORKFLOW STEPS
  // ========================
  {
    type: 'GitCheckout',
    label: 'Git Repository Checkout',
    category: 'Source Control',
    stageTypes: ['SourceControl'],
    description: 'Clone Terraform modules, Ansible playbooks, or cluster manifests from Git.',
    defaultConfig: {
      connectorRef: 'github_enterprise_conn',
      repoUrl: 'https://github.com/acme-cloud/cloud-infra.git',
      branch: 'main',
      workingDirectory: '.',
      timeout: '5m',
    },
  },
  {
    type: 'TerraformFormat',
    label: 'Terraform Format',
    category: 'Terraform',
    stageTypes: ['TerraformFormat', 'Validation', 'InfrastructureProvisioning'],
    description: 'Check or format Terraform HCL configuration files using terraform fmt.',
    defaultConfig: {
      terraformVersion: '1.9.5',
      workingDirectory: 'terraform/prod',
      fmtCheckOnly: true,
      fmtRecursive: true,
      timeout: '3m',
    },
  },
  {
    type: 'TerraformInit',
    label: 'Terraform Init',
    category: 'Terraform',
    stageTypes: ['TerraformValidate', 'InfrastructureProvisioning', 'Validation'],
    description: 'Initialize Terraform working directory, providers, and remote state backend.',
    defaultConfig: {
      terraformVersion: '1.9.5',
      workingDirectory: 'terraform/prod',
      backendConfig: 'backend-prod.hcl',
      awsAuthMode: 'jenkins_aws_credentials',
      awsConnectorRef: 'aws_prod_iam',
      awsCredentialsId: 'aws-prod-credentials',
      awsRegion: 'us-east-1',
      timeout: '5m',
    },
  },
  {
    type: 'TerraformValidate',
    label: 'Terraform Validate',
    category: 'Terraform',
    stageTypes: ['TerraformValidate', 'InfrastructureProvisioning', 'Validation'],
    description: 'Validate Terraform HCL syntax and module configuration consistency.',
    defaultConfig: {
      terraformVersion: '1.9.5',
      workingDirectory: 'terraform/prod',
      timeout: '3m',
    },
  },
  {
    type: 'TerraformPlan',
    label: 'Terraform Plan',
    category: 'Terraform',
    stageTypes: ['TerraformPlan', 'InfrastructureProvisioning', 'Validation'],
    description: 'Generate an execution plan previewing infrastructure changes before apply.',
    defaultConfig: {
      terraformVersion: '1.9.5',
      workingDirectory: 'terraform/prod',
      varFileMode: 'if-available',
      varFile: '',
      autoLoadedVarFiles: [],
      selectedVarFiles: [],
      runtimeVars: [],
      planOutFile: 'tfplan',
      awsAuthMode: 'jenkins_aws_credentials',
      awsConnectorRef: 'aws_prod_iam',
      awsCredentialsId: 'aws-prod-credentials',
      awsRegion: 'us-east-1',
      timeout: '10m',
    },
  },
  {
    type: 'TerraformApply',
    label: 'Terraform Apply',
    category: 'Terraform',
    stageTypes: ['TerraformApply', 'InfrastructureProvisioning'],
    description: 'Apply the saved Terraform execution plan (tfplan) to target cloud accounts.',
    defaultConfig: {
      terraformVersion: '1.9.5',
      workingDirectory: 'terraform/prod',
      usePlanFile: true,
      planOutFile: 'tfplan',
      autoApprove: true,
      awsAuthMode: 'jenkins_aws_credentials',
      awsConnectorRef: 'aws_prod_iam',
      awsCredentialsId: 'aws-prod-credentials',
      awsRegion: 'us-east-1',
      timeout: '30m',
    },
  },
  {
    type: 'TerraformDestroy',
    label: 'Terraform Destroy',
    category: 'Terraform',
    stageTypes: ['TerraformDestroy', 'InfrastructureProvisioning'],
    description: 'Destroy Terraform-managed cloud infrastructure resources.',
    defaultConfig: {
      terraformVersion: '1.9.5',
      workingDirectory: 'terraform/prod',
      varFileMode: 'if-available',
      varFile: 'terraform.tfvars',
      autoApprove: false,
      awsAuthMode: 'jenkins_aws_credentials',
      awsConnectorRef: 'aws_prod_iam',
      awsCredentialsId: 'aws-prod-credentials',
      awsRegion: 'us-east-1',
      timeout: '25m',
    },
  },
  {
    type: 'CloudFormationValidate',
    label: 'CloudFormation Validate Template',
    category: 'CloudFormation',
    stageTypes: ['CloudFormationValidate', 'Validation', 'InfrastructureProvisioning'],
    description: 'Validate AWS CloudFormation YAML/JSON template syntax via AWS CLI.',
    defaultConfig: {
      cfnTemplateFile: 'infra/template.yaml',
      cfnRegion: 'us-east-1',
      awsAuthMode: 'jenkins_aws_credentials',
      awsConnectorRef: 'aws_prod_iam',
      awsCredentialsId: 'aws-prod-credentials',
      timeout: '5m',
    },
  },
  {
    type: 'CloudFormationLint',
    label: 'CloudFormation Lint (cfn-lint)',
    category: 'CloudFormation',
    stageTypes: ['CloudFormationValidate', 'Validation', 'InfrastructureSecurity'],
    description: 'Run cfn-lint static rules and resource property checks against CloudFormation templates.',
    defaultConfig: {
      cfnTemplateFile: 'infra/template.yaml',
      timeout: '5m',
    },
  },
  {
    type: 'CloudFormationPackage',
    label: 'CloudFormation Package',
    category: 'CloudFormation',
    stageTypes: ['CloudFormationPackage', 'InfrastructureProvisioning'],
    description: 'Package local CloudFormation nested templates/artifacts and upload to S3.',
    defaultConfig: {
      cfnTemplateFile: 'infra/template.yaml',
      cfnS3Bucket: 'acme-cfn-artifacts',
      cfnOutputTemplateFile: 'packaged-template.yaml',
      cfnRegion: 'us-east-1',
      awsAuthMode: 'jenkins_aws_credentials',
      awsConnectorRef: 'aws_prod_iam',
      awsCredentialsId: 'aws-prod-credentials',
      timeout: '10m',
    },
  },
  {
    type: 'CloudFormationChangeSet',
    label: 'CloudFormation Create Change Set',
    category: 'CloudFormation',
    stageTypes: ['CloudFormationChangeSet', 'InfrastructureProvisioning', 'Validation'],
    description: 'Generate an AWS CloudFormation change set (--no-execute-changeset) to preview stack diffs.',
    defaultConfig: {
      cfnTemplateFile: 'packaged-template.yaml',
      cfnStackName: 'acme-infra-prod',
      cfnRegion: 'us-east-1',
      cfnCapabilities: 'CAPABILITY_IAM CAPABILITY_NAMED_IAM',
      cfnParameterOverrides: 'Environment=prod',
      awsAuthMode: 'jenkins_aws_credentials',
      awsConnectorRef: 'aws_prod_iam',
      awsCredentialsId: 'aws-prod-credentials',
      timeout: '10m',
    },
  },
  {
    type: 'CloudFormationDeploy',
    label: 'CloudFormation Deploy Stack',
    category: 'CloudFormation',
    stageTypes: ['CloudFormationDeploy', 'InfrastructureProvisioning'],
    description: 'Create or update the target AWS CloudFormation stack.',
    defaultConfig: {
      cfnTemplateFile: 'packaged-template.yaml',
      cfnStackName: 'acme-infra-prod',
      cfnRegion: 'us-east-1',
      cfnCapabilities: 'CAPABILITY_IAM CAPABILITY_NAMED_IAM',
      cfnParameterOverrides: 'Environment=prod',
      awsAuthMode: 'jenkins_aws_credentials',
      awsConnectorRef: 'aws_prod_iam',
      awsCredentialsId: 'aws-prod-credentials',
      timeout: '30m',
    },
  },
  {
    type: 'CloudFormationDelete',
    label: 'CloudFormation Delete Stack',
    category: 'CloudFormation',
    stageTypes: ['CloudFormationDelete', 'InfrastructureProvisioning'],
    description: 'Delete an AWS CloudFormation stack and clean up provisioned resources.',
    defaultConfig: {
      cfnStackName: 'acme-infra-prod',
      cfnRegion: 'us-east-1',
      awsAuthMode: 'jenkins_aws_credentials',
      awsConnectorRef: 'aws_prod_iam',
      awsCredentialsId: 'aws-prod-credentials',
      timeout: '25m',
    },
  },
  {
    type: 'AnsiblePlaybook',
    label: 'Ansible Playbook',
    category: 'Ansible',
    stageTypes: ['ConfigurationManagement'],
    description: 'Run an Ansible playbook against target host inventory.',
    defaultConfig: {
      ansiblePlaybookPath: 'playbooks/site.yml',
      ansibleInventoryPath: 'inventory/prod.ini',
      ansibleLimit: '',
      ansibleCheckMode: false,
      timeout: '20m',
    },
  },
  {
    type: 'AnsibleInventory',
    label: 'Ansible Inventory',
    category: 'Ansible',
    stageTypes: ['ConfigurationManagement'],
    description: 'Inspect and verify dynamic or static Ansible host inventory graph.',
    defaultConfig: {
      ansibleInventoryPath: 'inventory/prod.ini',
      timeout: '5m',
    },
  },
  {
    type: 'AnsibleValidation',
    label: 'Ansible Validation',
    category: 'Ansible',
    stageTypes: ['ConfigurationManagement', 'Validation'],
    description: 'Run ansible-playbook --syntax-check and ansible-lint before execution.',
    defaultConfig: {
      ansiblePlaybookPath: 'playbooks/site.yml',
      ansibleInventoryPath: 'inventory/prod.ini',
      timeout: '5m',
    },
  },
  {
    type: 'ClusterConfiguration',
    label: 'Cluster Configuration',
    category: 'Kubernetes Infrastructure',
    stageTypes: ['InfrastructureDeployment'],
    description: 'Configure Kubernetes cluster context, node pools, and add-ons.',
    defaultConfig: {
      connectorRef: 'k8s_prod_eks',
      cluster: 'eks-us-east-prod-01',
      timeout: '10m',
    },
  },
  {
    type: 'NamespaceManagement',
    label: 'Namespace Management',
    category: 'Kubernetes Infrastructure',
    stageTypes: ['InfrastructureDeployment'],
    description: 'Create or reconcile Kubernetes namespaces, quotas, and network policies.',
    defaultConfig: {
      connectorRef: 'k8s_prod_eks',
      cluster: 'eks-us-east-prod-01',
      namespace: 'platform-core',
      timeout: '5m',
    },
  },
  {
    type: 'KubernetesResourceDeployment',
    label: 'Kubernetes Resource Deployment',
    category: 'Kubernetes Infrastructure',
    stageTypes: ['InfrastructureDeployment'],
    description: 'Apply infrastructure CRDs, Ingress Controllers, and RBAC manifests.',
    defaultConfig: {
      connectorRef: 'k8s_prod_eks',
      cluster: 'eks-us-east-prod-01',
      namespace: 'kube-system',
      manifestPath: 'infra/k8s/',
      k8sResourceKind: 'ClusterRole / IngressController',
      timeout: '10m',
    },
  },
  {
    type: 'IaCSecurityScanning',
    label: 'IaC Security Scanning',
    category: 'Infrastructure Security',
    stageTypes: ['InfrastructureSecurity', 'TerraformValidate', 'CloudFormationValidate'],
    description: 'Audit Terraform, CloudFormation, Ansible, and Kubernetes templates with tfsec, Checkov, cfn_nag, or Trivy Config.',
    defaultConfig: {
      iacScanner: 'tfsec',
      sourceDirectory: 'terraform/',
      timeout: '8m',
    },
  },
  {
    type: 'ConfigurationValidation',
    label: 'Configuration Validation',
    category: 'Infrastructure Security',
    stageTypes: ['InfrastructureSecurity', 'Validation'],
    description: 'Validate infrastructure policies and Kubernetes schemas with kubeconform / OPA.',
    defaultConfig: {
      sourceDirectory: 'infra/',
      command: 'kubeconform -strict infra/',
      timeout: '5m',
    },
  },

  // ========================
  // LLM APPLICATION STEPS
  // ========================
  {
    type: 'ModelDownload',
    label: 'Model Download',
    category: 'LLM Lifecycle',
    stageTypes: ['ModelAcquisition'],
    description: 'Download LLM weights and tokenizer artifacts from Hugging Face or model hub.',
    defaultConfig: {
      modelName: 'meta-llama/Llama-3.1-8B-Instruct',
      modelSource: 'Hugging Face Hub',
      modelFormat: 'SafeTensors',
      command: 'huggingface-cli download meta-llama/Llama-3.1-8B-Instruct --local-dir ./models',
      timeout: '30m',
    },
  },
  {
    type: 'ModelPackaging',
    label: 'Model Packaging',
    category: 'LLM Lifecycle',
    stageTypes: ['ModelPackaging'],
    description: 'Quantize and package LLM weights into an immutable serving bundle.',
    defaultConfig: {
      modelName: 'llama-3.1-8b-instruct',
      modelFormat: 'SafeTensors',
      quantization: 'FP16',
      buildCommand: 'bentoml build -f bentofile.yaml',
      timeout: '20m',
    },
  },
  {
    type: 'ModelValidation',
    label: 'Model Validation',
    category: 'LLM Lifecycle',
    stageTypes: ['ModelValidation'],
    description: 'Run benchmark evaluation, prompt safety checks, and latency verification.',
    defaultConfig: {
      evalBenchmark: 'mmlu,hellaswag',
      evalThreshold: 'accuracy >= 0.72',
      command: 'lm_eval --model vllm --tasks mmlu',
      timeout: '25m',
    },
  },
  {
    type: 'ContainerImageBuild',
    label: 'Container Image Build',
    category: 'LLM Lifecycle',
    stageTypes: ['ModelPackaging'],
    description: 'Build a GPU-enabled serving container image bundling runtime and model config.',
    defaultConfig: {
      dockerfilePath: 'Dockerfile.vllm',
      buildContext: '.',
      imageName: 'llm-serving-api',
      imageTag: '1.0.0',
      timeout: '20m',
    },
  },
  {
    type: 'ModelServingDeployment',
    label: 'Model Serving Deployment',
    category: 'LLM Serving & Testing',
    stageTypes: ['ModelServing'],
    description: 'Deploy vLLM, TGI, or Triton GPU serving workloads to Kubernetes.',
    defaultConfig: {
      servingRuntime: 'vLLM',
      connectorRef: 'k8s_prod_eks',
      namespace: 'llm-prod',
      helmRelease: 'llama-3-8b-serve',
      gpuType: 'NVIDIA-A100-80GB',
      gpuCount: 1,
      timeout: '15m',
    },
  },
  {
    type: 'InferenceTesting',
    label: 'Inference Testing',
    category: 'LLM Serving & Testing',
    stageTypes: ['ModelValidation', 'ModelServing'],
    description: 'Send live inference test prompts and verify tokens/sec and schema output.',
    defaultConfig: {
      inferenceEndpoint: 'https://llm.acme-internal.io/v1/completions',
      expectedStatus: 200,
      timeout: '5m',
    },
  },

  // ========================
  // ML APPLICATION STEPS
  // ========================
  {
    type: 'DatasetPreparation',
    label: 'Dataset Preparation',
    category: 'ML Data & Training',
    stageTypes: ['DataEngineering'],
    description: 'Ingest, clean, split, and version training and validation datasets.',
    defaultConfig: {
      datasetUri: 's3://acme-ml-datasets/fraud/v2',
      command: 'python scripts/prepare_dataset.py --uri s3://acme-ml-datasets/fraud/v2',
      timeout: '20m',
    },
  },
  {
    type: 'ModelTraining',
    label: 'Model Training',
    category: 'ML Data & Training',
    stageTypes: ['ModelTraining'],
    description: 'Execute distributed or single-node ML training jobs with tracked hyperparameters.',
    defaultConfig: {
      trainingScript: 'python train.py --epochs 20 --lr 0.001',
      hyperparameters: 'epochs=20,lr=0.001,batch_size=128',
      gpuType: 'NVIDIA-T4',
      gpuCount: 1,
      timeout: '45m',
    },
  },
  {
    type: 'ModelEvaluation',
    label: 'Model Evaluation',
    category: 'ML Data & Training',
    stageTypes: ['ModelTraining'],
    description: 'Evaluate trained model accuracy, precision/recall, or RMSE against promotion gates.',
    defaultConfig: {
      evalThreshold: 'f1 >= 0.90',
      command: 'python evaluate.py --metric "f1>=0.90"',
      timeout: '10m',
    },
  },
  {
    type: 'MLModelPackaging',
    label: 'Model Packaging',
    category: 'ML Packaging & Deployment',
    stageTypes: ['ModelRegistry'],
    description: 'Export trained model to ONNX, TorchScript, or MLflow packaging format.',
    defaultConfig: {
      modelFormat: 'ONNX',
      buildCommand: 'python export_model.py --format onnx',
      timeout: '10m',
    },
  },
  {
    type: 'ModelRegistry',
    label: 'Model Registry',
    category: 'ML Packaging & Deployment',
    stageTypes: ['ModelRegistry'],
    description: 'Register versioned model artifacts and lineage metadata in MLflow / Model Registry.',
    defaultConfig: {
      modelName: 'fraud-risk-xgboost',
      registryUri: 'https://mlflow.acme-internal.io',
      command: 'mlflow models register -m runs:/latest/model -n fraud-risk-xgboost',
      timeout: '5m',
    },
  },
  {
    type: 'ModelDeployment',
    label: 'Model Deployment',
    category: 'ML Packaging & Deployment',
    stageTypes: ['ModelDeployment'],
    description: 'Deploy packaged ML model to KServe, Triton, or BentoML serving endpoint.',
    defaultConfig: {
      servingRuntime: 'KServe',
      connectorRef: 'k8s_prod_eks',
      namespace: 'ml-serving',
      manifestPath: 'kserve/inferenceservice.yaml',
      timeout: '10m',
    },
  },
];

export function getStepsForStageType(
  stageType: StageType,
  appType?: ApplicationType,
  infraProvider?: InfraProvider
): StepCatalogEntry[] {
  const isTerraform = appType === 'Infrastructure' && infraProvider !== 'CloudFormation';
  return STEP_CATALOG.filter((entry) => {
    if (!entry.stageTypes.includes(stageType)) return false;
    if (isTerraform && DISALLOWED_TERRAFORM_STEP_TYPES.has(entry.type)) return false;
    return true;
  });
}

export function createStepFromCatalog(type: StepType, customName?: string): PipelineStep {
  const entry = STEP_CATALOG.find((e) => e.type === type) || STEP_CATALOG[0];
  const name = customName || entry.label;
  return {
    id: createId('step'),
    name,
    identifier: slugifyIdentifier(name) + '_' + Math.random().toString(36).slice(2, 5),
    type: entry.type,
    category: entry.category,
    description: entry.description,
    enabled: true,
    config: JSON.parse(JSON.stringify(entry.defaultConfig)),
    envVariables: [],
    conditionalExecution: { conditionType: 'OnSuccess' },
    failureStrategy: { onFailure: 'Abort', retryCount: 1, retryIntervalSeconds: 10 },
  };
}

/**
 * Always creates an EMPTY stage with zero pre-populated steps.
 */
export function createEmptyStage(
  type: StageType,
  name: string,
  identifier?: string,
  description?: string,
  parallelGroupId?: string,
  tags?: string[]
): PipelineStage {
  return {
    id: createId('stage'),
    name: name.trim() || `${STAGE_METADATA[type].label} Stage`,
    identifier:
      identifier?.trim() ||
      slugifyIdentifier(name) + '_' + Math.random().toString(36).slice(2, 5),
    description: description?.trim() || STAGE_METADATA[type].description,
    ...(tags && tags.length > 0 ? { tags } : {}),
    type,
    executionStrategy: parallelGroupId ? 'Parallel' : 'Sequential',
    parallelGroupId,
    stageConfig: {},
    envVariables: [],
    conditionalExecution: { conditionType: 'OnSuccess' },
    failureStrategy: {
      onFailure:
        type === 'Deployment' ||
        type === 'InfrastructureDeployment' ||
        type === 'TerraformApply' ||
        type === 'CloudFormationDeploy'
          ? 'RollbackStage'
          : 'Abort',
      retryCount: 1,
      retryIntervalSeconds: 15,
    },
    steps: [],
  };
}

/**
 * Generates the standard ordered stage flow for Terraform or AWS CloudFormation Infrastructure pipelines.
 */
export function createDefaultInfrastructureStages(
  provider: InfraProvider = 'Terraform',
  repoUrl = 'https://github.com/acme-cloud/cloud-infra.git',
  branch = 'main',
  awsDefaults?: InfraAwsDefaults
): PipelineStage[] {
  const awsAuthMode = awsDefaults?.awsAuthMode || 'jenkins_aws_credentials';
  const awsConnectorRef = awsDefaults?.awsConnectorRef ?? 'aws_prod_iam';
  const awsCredentialsId = awsDefaults?.awsCredentialsId ?? 'aws-prod-credentials';
  const awsRegion = awsDefaults?.awsRegion?.trim() || 'us-east-1';
  const tfWorkDir = awsDefaults?.workingDirectory?.trim() || 'terraform/prod';
  const tfVarFileMode = awsDefaults?.varFileMode || 'if-available';
  const tfVarFile = awsDefaults?.varFile !== undefined ? awsDefaults.varFile : '';
  const tfAutoLoadedVarFiles = Array.isArray(awsDefaults?.autoLoadedVarFiles)
    ? [...awsDefaults.autoLoadedVarFiles]
    : [];
  const tfSelectedVarFiles = Array.isArray(awsDefaults?.selectedVarFiles)
    ? [...awsDefaults.selectedVarFiles]
    : [];
  const tfRuntimeVars = Array.isArray(awsDefaults?.runtimeVars)
    ? awsDefaults.runtimeVars.map((v) => ({ ...v }))
    : [];
  const tfPlanOutFile = awsDefaults?.planOutFile?.trim() || 'tfplan';

  const checkoutStage = createEmptyStage(
    'SourceControl',
    'Source Control',
    'source_control',
    'Checkout infrastructure code from Git repository.'
  );
  const checkoutStep = createStepFromCatalog('GitCheckout', 'Git Checkout');
  checkoutStep.config = { ...checkoutStep.config, repoUrl, branch };
  checkoutStage.steps = [checkoutStep];

  if (provider === 'CloudFormation') {
    const cfnAwsPatch: Partial<StepConfig> = {
      cfnRegion: awsRegion,
      awsAuthMode,
      awsConnectorRef,
      awsCredentialsId,
    };

    const validateStage = createEmptyStage(
      'CloudFormationValidate',
      'Validate',
      'cfn_validate',
      'Validate CloudFormation templates with AWS CLI and cfn-lint.'
    );
    const cfnValStep = createStepFromCatalog('CloudFormationValidate', 'Validate Template');
    cfnValStep.config = { ...cfnValStep.config, ...cfnAwsPatch };
    validateStage.steps = [
      cfnValStep,
      createStepFromCatalog('CloudFormationLint', 'CFN Lint'),
    ];

    const pkgStage = createEmptyStage(
      'CloudFormationPackage',
      'Package',
      'cfn_package',
      'Package CloudFormation template and upload assets to S3.'
    );
    const cfnPkgStep = createStepFromCatalog('CloudFormationPackage', 'Package Template');
    cfnPkgStep.config = { ...cfnPkgStep.config, ...cfnAwsPatch };
    pkgStage.steps = [cfnPkgStep];

    const securityStage = createEmptyStage(
      'InfrastructureSecurity',
      'IaC Security',
      'iac_security',
      'Scan CloudFormation templates for IAM and security misconfigurations.'
    );
    const secStep = createStepFromCatalog('IaCSecurityScanning', 'CFN Security Scan');
    secStep.config = { ...secStep.config, iacScanner: 'cfn_nag', sourceDirectory: 'infra/' };
    securityStage.steps = [secStep];

    const changeSetStage = createEmptyStage(
      'CloudFormationChangeSet',
      'Change Set',
      'cfn_change_set',
      'Create a non-executing CloudFormation change set to preview stack changes.'
    );
    const cfnCsStep = createStepFromCatalog('CloudFormationChangeSet', 'Create Change Set');
    cfnCsStep.config = { ...cfnCsStep.config, ...cfnAwsPatch };
    changeSetStage.steps = [cfnCsStep];

    const approvalStage = createEmptyStage(
      'Approval',
      'Approval',
      'cfn_approval',
      'Require manual sign-off after reviewing the CloudFormation change set.'
    );
    const approvalStep = createStepFromCatalog('ManualApproval', 'Approve Stack Deploy');
    approvalStep.config = {
      ...approvalStep.config,
      approvalMessage: 'Review CloudFormation Change Set and approve stack deployment?',
    };
    approvalStage.steps = [approvalStep];

    const deployStage = createEmptyStage(
      'CloudFormationDeploy',
      'Deploy Stack',
      'cfn_deploy',
      'Execute CloudFormation deploy to provision or update AWS stack.'
    );
    const cfnDepStep = createStepFromCatalog('CloudFormationDeploy', 'Deploy Stack');
    cfnDepStep.config = { ...cfnDepStep.config, ...cfnAwsPatch };
    deployStage.steps = [cfnDepStep];

    return [
      checkoutStage,
      validateStage,
      pkgStage,
      securityStage,
      changeSetStage,
      approvalStage,
      deployStage,
    ];
  }

  // Terraform standard pipeline flow: Source Control -> Format -> Validate -> IaC Security -> Plan -> Approval -> Apply
  const tfAwsPatch: Partial<StepConfig> = {
    workingDirectory: tfWorkDir,
    awsAuthMode,
    awsConnectorRef,
    awsCredentialsId,
    awsRegion,
  };

  const fmtStage = createEmptyStage(
    'TerraformFormat',
    'Format',
    'terraform_format',
    'Verify Terraform HCL formatting with terraform fmt.'
  );
  const fmtStep = createStepFromCatalog('TerraformFormat', 'Terraform Format');
  fmtStep.config = { ...fmtStep.config, workingDirectory: tfWorkDir };
  fmtStage.steps = [fmtStep];

  const validateStage = createEmptyStage(
    'TerraformValidate',
    'Validate',
    'terraform_validate',
    'Initialize providers/backend and validate Terraform configuration.'
  );
  const initStep = createStepFromCatalog('TerraformInit', 'Terraform Init');
  initStep.config = { ...initStep.config, ...tfAwsPatch };
  const valStep = createStepFromCatalog('TerraformValidate', 'Terraform Validate');
  valStep.config = { ...valStep.config, workingDirectory: tfWorkDir };
  validateStage.steps = [initStep, valStep];

  const securityStage = createEmptyStage(
    'InfrastructureSecurity',
    'IaC Security',
    'iac_security',
    'Scan Terraform modules for policy and security issues.'
  );
  const iacSecStep = createStepFromCatalog('IaCSecurityScanning', 'IaC Security Scan');
  iacSecStep.config = { ...iacSecStep.config, sourceDirectory: tfWorkDir };
  securityStage.steps = [iacSecStep];

  const planStage = createEmptyStage(
    'TerraformPlan',
    'Plan',
    'terraform_plan',
    'Generate Terraform execution plan and save tfplan artifact.'
  );
  const planStep = createStepFromCatalog('TerraformPlan', 'Terraform Plan');
  planStep.config = {
    ...planStep.config,
    ...tfAwsPatch,
    varFileMode: tfVarFileMode,
    varFile: tfVarFile,
    autoLoadedVarFiles: tfAutoLoadedVarFiles,
    selectedVarFiles: tfSelectedVarFiles,
    runtimeVars: tfRuntimeVars,
    planOutFile: tfPlanOutFile,
  };
  planStage.steps = [planStep];

  const approvalStage = createEmptyStage(
    'Approval',
    'Approval',
    'terraform_approval',
    'Manual approval gate after reviewing Terraform Plan output.'
  );
  const approvalStep = createStepFromCatalog('ManualApproval', 'Approve Terraform Apply');
  approvalStep.config = {
    ...approvalStep.config,
    approvalMessage: 'Review Terraform Plan and approve infrastructure changes?',
  };
  approvalStage.steps = [approvalStep];

  const applyStage = createEmptyStage(
    'TerraformApply',
    'Apply',
    'terraform_apply',
    'Apply the approved Terraform saved plan (tfplan).'
  );
  const applyStep = createStepFromCatalog('TerraformApply', 'Terraform Apply');
  applyStep.config = {
    ...applyStep.config,
    ...tfAwsPatch,
    usePlanFile: true,
    planOutFile: tfPlanOutFile,
  };
  applyStage.steps = [applyStep];

  return [
    checkoutStage,
    fmtStage,
    validateStage,
    securityStage,
    planStage,
    approvalStage,
    applyStage,
  ];
}

export function applyInfraDefaultsToStep(
  step: PipelineStep,
  awsDefaults?: InfraAwsDefaults,
  repoContext?: { repoUrl?: string; branch?: string }
): PipelineStep {
  const nextConfig: StepConfig = { ...step.config };

  if (step.type === 'GitCheckout' && repoContext) {
    if (repoContext.repoUrl) nextConfig.repoUrl = repoContext.repoUrl;
    if (repoContext.branch) nextConfig.branch = repoContext.branch;
  }

  if (!awsDefaults) {
    return { ...step, config: nextConfig };
  }

  const awsAuthMode = awsDefaults.awsAuthMode || 'jenkins_aws_credentials';
  const awsConnectorRef = awsDefaults.awsConnectorRef ?? 'aws_prod_iam';
  const awsCredentialsId = awsDefaults.awsCredentialsId ?? 'aws-prod-credentials';
  const awsRegion = awsDefaults.awsRegion?.trim() || 'us-east-1';
  const tfWorkDir = awsDefaults.workingDirectory?.trim() || 'terraform/prod';
  const tfVarFileMode = awsDefaults.varFileMode || 'if-available';
  const tfVarFile = awsDefaults.varFile !== undefined ? awsDefaults.varFile : '';
  const tfPlanOutFile = awsDefaults.planOutFile?.trim() || 'tfplan';

  if (step.type === 'TerraformFormat') {
    nextConfig.workingDirectory = tfWorkDir;
  } else if (step.type === 'TerraformValidate') {
    nextConfig.workingDirectory = tfWorkDir;
  } else if (step.type === 'TerraformInit') {
    nextConfig.workingDirectory = tfWorkDir;
    nextConfig.awsAuthMode = awsAuthMode;
    nextConfig.awsConnectorRef = awsConnectorRef;
    nextConfig.awsCredentialsId = awsCredentialsId;
    nextConfig.awsRegion = awsRegion;
  } else if (step.type === 'TerraformPlan') {
    nextConfig.workingDirectory = tfWorkDir;
    nextConfig.awsAuthMode = awsAuthMode;
    nextConfig.awsConnectorRef = awsConnectorRef;
    nextConfig.awsCredentialsId = awsCredentialsId;
    nextConfig.awsRegion = awsRegion;
    nextConfig.varFileMode = tfVarFileMode;
    nextConfig.varFile = tfVarFile;
    nextConfig.planOutFile = tfPlanOutFile;
    if (Array.isArray(awsDefaults.autoLoadedVarFiles)) {
      nextConfig.autoLoadedVarFiles = [...awsDefaults.autoLoadedVarFiles];
    }
    if (Array.isArray(awsDefaults.selectedVarFiles)) {
      nextConfig.selectedVarFiles = [...awsDefaults.selectedVarFiles];
    }
    if (Array.isArray(awsDefaults.runtimeVars)) {
      nextConfig.runtimeVars = awsDefaults.runtimeVars.map((v) => ({ ...v }));
    }
  } else if (step.type === 'TerraformApply') {
    nextConfig.workingDirectory = tfWorkDir;
    nextConfig.awsAuthMode = awsAuthMode;
    nextConfig.awsConnectorRef = awsConnectorRef;
    nextConfig.awsCredentialsId = awsCredentialsId;
    nextConfig.awsRegion = awsRegion;
    nextConfig.usePlanFile = true;
    nextConfig.planOutFile = tfPlanOutFile;
  } else if (step.type === 'TerraformDestroy') {
    nextConfig.workingDirectory = tfWorkDir;
    nextConfig.awsAuthMode = awsAuthMode;
    nextConfig.awsConnectorRef = awsConnectorRef;
    nextConfig.awsCredentialsId = awsCredentialsId;
    nextConfig.awsRegion = awsRegion;
    nextConfig.varFileMode = tfVarFileMode;
    nextConfig.varFile = tfVarFile;
    if (Array.isArray(awsDefaults.selectedVarFiles)) {
      nextConfig.selectedVarFiles = [...awsDefaults.selectedVarFiles];
    }
  } else if (
    step.type === 'CloudFormationValidate' ||
    step.type === 'CloudFormationPackage' ||
    step.type === 'CloudFormationChangeSet' ||
    step.type === 'CloudFormationDeploy' ||
    step.type === 'CloudFormationDelete'
  ) {
    nextConfig.cfnRegion = awsRegion;
    nextConfig.awsAuthMode = awsAuthMode;
    nextConfig.awsConnectorRef = awsConnectorRef;
    nextConfig.awsCredentialsId = awsCredentialsId;
  } else if (step.type === 'IaCSecurityScanning') {
    nextConfig.sourceDirectory = tfWorkDir;
  }

  return { ...step, config: nextConfig };
}

