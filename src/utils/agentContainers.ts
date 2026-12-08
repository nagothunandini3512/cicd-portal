import {
  AgentProvisioningMode,
  BranchBuildConfig,
  CustomContainerConfig,
  ImagePullPolicy,
  Pipeline,
  PipelineStage,
  PipelineStep,
} from '../types/cicd';

export const SHARED_WORKSPACE_WORKING_DIR = '/home/jenkins/agent';
export const DEFAULT_JNLP_IMAGE = 'jenkins/inbound-agent:latest';

export interface AgentContainerEntry {
  name: string;
  image: string;
  source: 'agent' | 'custom' | 'dynamic';
}

export interface SelectedAgentContext {
  mode: AgentProvisioningMode;
  agentType: 'dynamic-pod' | 'terraform-pod' | 'python' | 'nodejs' | 'java' | 'any';
  agentLabel: string | null;
  displayName: string;
  defaultContainer: string;
  existingContainers: AgentContainerEntry[];
}

export interface DynamicContainerSpec {
  name: string;
  image: string;
  source: 'jnlp' | 'step' | 'custom';
  workingDir: string;
  command?: string[];
  tty?: boolean;
  imagePullPolicy?: ImagePullPolicy;
  registryCredentials?: string;
  cpuLimit?: string;
  memoryLimit?: string;
  explicitImage?: boolean;
  requiredBySteps: string[];
}

export interface DynamicPodSpecResult {
  mode: AgentProvisioningMode;
  defaultContainer: 'jnlp';
  predefinedLabel: string | null;
  hasTerraformStep: boolean;
  usesPythonRuntime: boolean;
  resolvedPythonVersion: string;
  containers: DynamicContainerSpec[];
  imagePullSecrets: string[];
  validationErrors: string[];
  validationWarnings: string[];
}

export function isCommandContainerConfigurable(
  step: Pick<PipelineStep, 'type'>,
  stageType?: PipelineStage['type']
): boolean {
  return step.type === 'ExecuteCommand' || (stageType === 'Custom' && step.type === 'RunCommand');
}

export function normalizePullSecretName(raw?: string): string {
  const cleaned = (raw || '')
    .replace(/^<\+secrets\.getValue\("([^"]+)"\)>$/, '$1')
    .trim();
  if (!cleaned) return '';
  const aliases: Record<string, string> = {
    ghcr_push_token: 'harbor-credentials',
    docker_registry_password: 'harbor-credentials',
    harbor_robot_secret: 'harbor-credentials',
    'dockerhub-credentials': 'harbor-credentials',
    dockerhub_registry: 'harbor-credentials',
    docker_ghcr: 'harbor-credentials',
  };
  return aliases[cleaned] || cleaned;
}

export function validateK8sContainerName(name: string): string | null {
  const clean = name.trim();
  if (!clean) return 'Container Name is required.';
  if (clean === 'jnlp') return 'Container Name "jnlp" is reserved for Jenkins agent remoting.';
  if (clean.length > 63) return 'Container Name must be 63 characters or fewer.';
  if (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(clean)) {
    return 'Container Name must be lowercase alphanumeric or hyphens (e.g., my-tool).';
  }
  return null;
}

export function validateContainerImage(image: string): string | null {
  const clean = image.trim();
  if (!clean) return 'Container Image is required.';
  if (/\s/.test(clean)) return 'Container Image cannot contain whitespace.';
  if (/['"`$;|&<>\\]/.test(clean)) {
    return 'Container Image contains invalid characters.';
  }
  const ociPattern =
    /^(?:[a-zA-Z0-9._-]+(?::\d+)?\/)?[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*(?::[\w][\w.-]{0,127})?(?:@sha256:[a-fA-F0-9]{64})?$/;
  if (!ociPattern.test(clean)) {
    return `Container Image "${clean}" must be a valid OCI image reference (e.g., golang:1.22-alpine or registry.example.com/org/app:1.0).`;
  }
  return null;
}

export function validateK8sCpuQuantity(val: string): string | null {
  const clean = val.trim();
  if (!clean) return null;
  if (!/^\d+(?:\.\d+)?m?$/.test(clean)) {
    return 'CPU Limit must be a valid Kubernetes quantity (e.g., 500m, 1, 2).';
  }
  return null;
}

export function validateK8sMemoryQuantity(val: string): string | null {
  const clean = val.trim();
  if (!clean) return null;
  if (!/^\d+(?:\.\d+)?(?:Ki|Mi|Gi|Ti|Pi|Ei|K|M|G|T|P|E|k|m|g|t|p|e)?$/.test(clean)) {
    return 'Memory Limit must be a valid Kubernetes quantity (e.g., 512Mi, 1Gi, 2G).';
  }
  return null;
}

export function getPythonAgentLabelLocal(version?: string): string {
  const clean = (version || '3.12').trim() || '3.12';
  const slug = clean.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || '3-12';
  return `python-agent-${slug}`;
}

export function resolveAgentProvisioningMode(
  pipeline?: Pipeline | null,
  branchCfg?: BranchBuildConfig
): AgentProvisioningMode {
  const raw =
    branchCfg?.agentConfig?.mode ||
    branchCfg?.agentMode ||
    pipeline?.agentConfig?.mode ||
    pipeline?.agentMode ||
    'dynamic';
  return raw === 'predefined' ? 'predefined' : 'dynamic';
}

interface ToolContainerTemplate {
  name: string;
  image: string;
  command: string[];
  tty: boolean;
}

const SLEEP_POSIX_CMD = ['/bin/sh', '-c', 'sleep 8640000'];
const KANIKO_CMD = [
  '/busybox/sh',
  '-c',
  'mkdir -p /bin && ln -sf /busybox/* /bin/ && while true; do /busybox/sleep 3600; done',
];

function buildKnownToolContainer(
  name: string,
  runtimeHints?: {
    jdkVersion?: string;
    pythonVersion?: string;
    nodeVersion?: string;
    terraformVersion?: string;
  }
): ToolContainerTemplate | null {
  const jdk = (runtimeHints?.jdkVersion || '21').replace(/[^0-9]/g, '') || '21';
  const py = (runtimeHints?.pythonVersion || '3.12').trim() || '3.12';
  const node = (runtimeHints?.nodeVersion || '22').replace(/[^0-9.]/g, '') || '22';
  const tf = (runtimeHints?.terraformVersion || '1.9').trim() || '1.9';

  switch (name) {
    case 'jnlp':
      return { name: 'jnlp', image: DEFAULT_JNLP_IMAGE, command: [], tty: false };
    case 'maven':
      return {
        name: 'maven',
        image: `maven:3.9-eclipse-temurin-${jdk}`,
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'gradle':
      return {
        name: 'gradle',
        image: `gradle:8.10-jdk${jdk}`,
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'python':
      return {
        name: 'python',
        image: `python:${py}-slim`,
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'node':
      return {
        name: 'node',
        image: `node:${node}-bookworm-slim`,
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'kaniko':
      return {
        name: 'kaniko',
        image: 'gcr.io/kaniko-project/executor:debug',
        command: KANIKO_CMD,
        tty: true,
      };
    case 'trivy':
      return {
        name: 'trivy',
        image: 'aquasec/trivy:latest',
        command: ['sleep', '8640000'],
        tty: true,
      };
    case 'checkov':
      return {
        name: 'checkov',
        image: 'bridgecrew/checkov:latest',
        command: ['sleep', '8640000'],
        tty: true,
      };
    case 'sonar-scanner':
      return {
        name: 'sonar-scanner',
        image: 'sonarsource/sonar-scanner-cli:latest',
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'gitleaks':
      return {
        name: 'gitleaks',
        image: 'zricethezav/gitleaks:latest',
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'semgrep':
      return {
        name: 'semgrep',
        image: 'semgrep/semgrep:latest',
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'snyk':
      return {
        name: 'snyk',
        image: 'snyk/snyk:node',
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'terraform':
      return {
        name: 'terraform',
        image: `hashicorp/terraform:${tf}`,
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'aws-cli':
      return {
        name: 'aws-cli',
        image: 'amazon/aws-cli:latest',
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'cfn-lint':
      return {
        name: 'cfn-lint',
        image: 'cytopia/cfn-lint:latest',
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'ansible':
      return {
        name: 'ansible',
        image: 'cytopia/ansible:latest',
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'kubeconform':
      return {
        name: 'kubeconform',
        image: 'ghcr.io/yannh/kubeconform:latest',
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'kubectl':
      return {
        name: 'kubectl',
        image: 'alpine/kubectl:1.31.2',
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'helm':
      return {
        name: 'helm',
        image: 'alpine/helm:3.16.2',
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    case 'argocd':
      return {
        name: 'argocd',
        image: 'quay.io/argoproj/argocd:v2.12.3',
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    default:
      return null;
  }
}

export function isStepSkippedByBranchPolicy(
  step: PipelineStep,
  branchCfg?: BranchBuildConfig,
  pipeline?: Pipeline | null
): boolean {
  if (step.enabled === false) return true;
  const c = step.config || {};
  const mb = pipeline?.multibranchConfig;
  const secOverride = branchCfg?.securityOverride?.enabled ? branchCfg.securityOverride : null;
  const globalSec = mb?.globalSecurity;

  if (step.type === 'TrivyFSScan' || step.type === 'TrivyImageScan') {
    const scanType = c.scanType || (step.type === 'TrivyImageScan' ? 'image' : 'fs');
    if (scanType === 'fs') {
      const enabled = secOverride ? secOverride.trivyFsScan : globalSec?.trivyFsScan ?? true;
      return !enabled;
    }
    const enabled = secOverride ? secOverride.trivyImageScan : globalSec?.trivyImageScan ?? true;
    return !enabled;
  }
  if (step.type === 'SonarQubeScan') {
    if (secOverride && !secOverride.sonarQubeScan) return true;
  }
  if (step.type === 'QualityGate') {
    if (secOverride && !secOverride.sonarQubeQualityGate) return true;
  }
  if (step.type === 'DockerBuildAndTag' || step.type === 'ContainerImageBuild') {
    const cont = mb?.containerization;
    if (cont && !cont.enableDockerBuildAndTag && !c.imageName) return true;
  }
  if (step.type === 'DockerPush') {
    const cont = mb?.containerization;
    if (cont && !cont.enableDockerPush && !c.registryUrl && !c.imageName) return true;
  }
  if (
    step.type === 'MavenDeployNexus' ||
    step.type === 'NodePublish' ||
    step.type === 'GradlePublishNexus' ||
    step.type === 'PythonPublish'
  ) {
    const pub = branchCfg?.artifactPublishing;
    if (branchCfg && pub && !pub.enabled && !c.nexusRepo) return true;
  }
  return false;
}

export function resolveExecutableStepContainerTarget(
  step: PipelineStep,
  branchCfg?: BranchBuildConfig,
  pipeline?: Pipeline | null,
  allActiveSteps: PipelineStep[] = []
): string | null {
  if (isStepSkippedByBranchPolicy(step, branchCfg, pipeline)) {
    return null;
  }

  const stype = step.type;
  const c = step.config || {};

  // Non-container pipeline control & approval gates
  if (
    stype === 'ManualApproval' ||
    stype === 'EnvironmentApproval' ||
    stype === 'DeploymentApproval' ||
    stype === 'QualityGate' ||
    stype === 'Wait' ||
    stype === 'ConditionalExecutionStep'
  ) {
    return null;
  }

  if (stype === 'ExecuteCommand' || stype === 'RunCommand') {
    const mode = c.containerMode || 'default';
    if (mode === 'existing') {
      return c.existingContainerName?.trim() || null;
    }
    if (mode === 'custom') {
      return c.customContainer?.name?.trim() || null;
    }
    // Default agent container ('jnlp'): ExecuteCommand/RunCommand executes directly without an explicit wrapper
    return null;
  }

  if (stype === 'DockerBuildAndTag') {
    const hasPush = allActiveSteps.some(
      (s) => s.enabled !== false && s.type === 'DockerPush' && !isStepSkippedByBranchPolicy(s, branchCfg, pipeline)
    );
    if (hasPush) {
      // Emits informational echo only; Kaniko executes in DockerPush step
      return null;
    }
    return 'kaniko';
  }
  if (stype === 'ContainerImageBuild' || stype === 'DockerPush') {
    return 'kaniko';
  }

  if (stype === 'TrivyFSScan' || stype === 'TrivyImageScan') {
    return 'trivy';
  }

  if (stype === 'IaCSecurityScanning') {
    const scanner = (c.iacScanner || 'tfsec').toLowerCase();
    if (scanner === 'checkov') return 'checkov';
    if (scanner === 'cfn_nag') return 'cfn-lint';
    return 'trivy';
  }

  if (stype === 'SonarQubeScan') {
    const runner = c.scannerConfig || 'sonar-scanner';
    if (runner === 'maven') return 'maven';
    if (runner === 'gradle') return 'gradle';
    return 'sonar-scanner';
  }

  if (stype === 'MavenBuild' || stype === 'MavenDeployNexus') return 'maven';
  if (stype === 'GradleBuild' || stype === 'GradlePublishNexus') return 'gradle';

  if (
    stype.startsWith('Python') ||
    stype === 'ModelDownload' ||
    stype === 'ModelPackaging' ||
    stype === 'MLModelPackaging' ||
    stype === 'ModelValidation' ||
    stype === 'DatasetPreparation' ||
    stype === 'ModelTraining' ||
    stype === 'ModelEvaluation' ||
    stype === 'ModelRegistry'
  ) {
    return 'python';
  }

  if (stype.startsWith('Npm') || stype.startsWith('Node') || stype === 'YarnInstall') {
    return 'node';
  }

  if (stype === 'SecretDetection') return 'gitleaks';
  if (stype === 'SASTScan') {
    const engine = (c.sastEngine || 'Semgrep').toLowerCase();
    if (engine === 'gitleaks') return 'gitleaks';
    if (engine === 'snyk') return 'snyk';
    return 'semgrep';
  }

  if (
    stype === 'TerraformInit' ||
    stype === 'TerraformFormat' ||
    stype === 'TerraformValidate' ||
    stype === 'TerraformPlan' ||
    stype === 'TerraformApply' ||
    stype === 'TerraformDestroy'
  ) {
    return 'terraform';
  }

  if (stype === 'CloudFormationLint') return 'cfn-lint';
  if (
    stype === 'CloudFormationValidate' ||
    stype === 'CloudFormationPackage' ||
    stype === 'CloudFormationChangeSet' ||
    stype === 'CloudFormationDeploy' ||
    stype === 'CloudFormationDelete'
  ) {
    return 'aws-cli';
  }

  if (
    stype === 'AnsiblePlaybook' ||
    stype === 'AnsibleInventory' ||
    stype === 'AnsibleValidation'
  ) {
    return 'ansible';
  }

  if (stype === 'ConfigurationValidation') return 'kubeconform';

  if (
    stype === 'KubernetesDeploy' ||
    stype === 'KubernetesApply' ||
    stype === 'KubernetesRollback' ||
    stype === 'ClusterConfiguration' ||
    stype === 'NamespaceManagement' ||
    stype === 'KubernetesResourceDeployment' ||
    stype === 'ModelDeployment'
  ) {
    return 'kubectl';
  }

  if (stype === 'HelmDeploy' || stype === 'ModelServingDeployment') return 'helm';
  if (stype === 'ArgoCDSync') return 'argocd';

  if (stype === 'ShellScript' && c.image?.trim()) {
    const sanitized = c.image
      .trim()
      .split(/[/:@]/)[0]
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return sanitized && sanitized !== 'jnlp' ? `shell-${sanitized}`.slice(0, 48) : 'shell-custom';
  }

  // Default shell/HTTP/artifact steps run cleanly in retained jnlp container
  return 'jnlp';
}

export function resolveDynamicKubernetesPodSpec(
  pipeline?: Pipeline | null,
  branchName?: string,
  stagesOverride?: PipelineStage[]
): DynamicPodSpecResult {
  const mb = pipeline?.multibranchConfig;
  const branch =
    branchName ||
    pipeline?.singleBranch ||
    pipeline?.singleBranchRepo?.branch ||
    mb?.selectedBranches?.[0] ||
    'main';
  const branchCfg: BranchBuildConfig | undefined = mb?.branchConfigs?.[branch];
  const stages = stagesOverride || branchCfg?.stages || pipeline?.stages || [];
  const allActiveSteps = stages
    .flatMap((st) => st.steps || [])
    .filter((s) => s.enabled !== false);

  const mode = resolveAgentProvisioningMode(pipeline, branchCfg);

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
    (pipeline?.applicationType === 'Infrastructure' &&
      (branchCfg?.infraProvider ||
        pipeline?.infraProvider ||
        mb?.infraProvider ||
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

  const langLower = (branchCfg?.language || '').toLowerCase();
  const toolLower = (branchCfg?.buildTool || '').toLowerCase();
  const usesPythonRuntime =
    !hasTerraformStep &&
    (hasPythonStep ||
      (!hasJavaStep &&
        !hasNodeStep &&
        (langLower === 'python' || toolLower === 'pip' || toolLower === 'poetry')));

  const depPythonStep = allActiveSteps.find((s) => s.type === 'PythonDependencyInstall');
  const explicitPythonStep = allActiveSteps.find(
    (s) => s.type.startsWith('Python') && Boolean(s.config?.pythonVersion?.trim())
  );
  const resolvedPythonVersion =
    depPythonStep?.config?.pythonVersion?.trim() ||
    explicitPythonStep?.config?.pythonVersion?.trim() ||
    (langLower === 'python' ? branchCfg?.runtimeVersion?.trim() : '') ||
    '3.12';

  const explicitJavaStep = allActiveSteps.find(
    (s) =>
      (s.type === 'MavenBuild' || s.type === 'MavenDeployNexus' || s.type === 'GradleBuild' || s.type === 'GradlePublishNexus') &&
      Boolean(s.config?.jdkVersion?.trim())
  );
  const resolvedJdkVersion =
    explicitJavaStep?.config?.jdkVersion?.trim() ||
    (langLower === 'java' ? branchCfg?.runtimeVersion?.trim() : '') ||
    '21';

  const explicitNodeStep = allActiveSteps.find(
    (s) =>
      (s.type.startsWith('Npm') || s.type.startsWith('Node') || s.type === 'YarnInstall') &&
      Boolean(s.config?.nodeVersion?.trim())
  );
  const resolvedNodeVersion =
    explicitNodeStep?.config?.nodeVersion?.trim() ||
    (langLower.includes('node') ? branchCfg?.runtimeVersion?.trim() : '') ||
    '22';

  const explicitTfStep = allActiveSteps.find(
    (s) => s.type.startsWith('Terraform') && Boolean(s.config?.terraformVersion?.trim())
  );
  const resolvedTfVersion = explicitTfStep?.config?.terraformVersion?.trim() || '1.9';

  const customPredefinedLabel =
    branchCfg?.agentConfig?.predefinedLabel?.trim() ||
    pipeline?.agentConfig?.predefinedLabel?.trim() ||
    '';

  const predefinedLabel = hasTerraformStep
    ? null
    : customPredefinedLabel ||
      (usesPythonRuntime
        ? getPythonAgentLabelLocal(resolvedPythonVersion)
        : hasNodeStep ||
          (!hasJavaStep &&
            (langLower.includes('node') ||
              langLower === 'javascript' ||
              langLower === 'typescript' ||
              toolLower === 'npm' ||
              toolLower === 'yarn'))
        ? 'nodejs-agent'
        : hasJavaStep ||
          langLower === 'java' ||
          toolLower === 'maven' ||
          toolLower === 'gradle' ||
          allActiveSteps.some(
            (s) =>
              s.type === 'DockerBuildAndTag' ||
              s.type === 'ContainerImageBuild' ||
              s.type === 'DockerPush'
          )
        ? 'java-agent'
        : null);

  const validationErrors: string[] = [];
  const validationWarnings: string[] = [];

  // Always retain 'jnlp' as the default Jenkins agent container with shared workspace workingDir
  const containerMap = new Map<string, DynamicContainerSpec>();
  containerMap.set('jnlp', {
    name: 'jnlp',
    image: DEFAULT_JNLP_IMAGE,
    source: 'jnlp',
    workingDir: SHARED_WORKSPACE_WORKING_DIR,
    tty: false,
    requiredBySteps: [],
  });

  const existingRefs: Array<{ stepName: string; containerName: string }> = [];

  for (const step of allActiveSteps) {
    if (step.type === 'ExecuteCommand' || step.type === 'RunCommand') {
      const cMode = step.config?.containerMode || 'default';
      if (cMode === 'default') {
        containerMap.get('jnlp')!.requiredBySteps.push(step.name || step.id);
        continue;
      }
      if (cMode === 'existing') {
        const target = (step.config?.existingContainerName || '').trim();
        if (!target) {
          validationErrors.push(
            `Step "${step.name}" uses "Existing Agent Container" mode but no container name was specified.`
          );
        } else {
          existingRefs.push({ stepName: step.name || step.id, containerName: target });
        }
        continue;
      }
      if (cMode === 'custom') {
        const cc = step.config?.customContainer;
        const name = (cc?.name || '').trim();
        const image = (cc?.image || '').trim();
        const nameErr = validateK8sContainerName(name);
        if (nameErr) validationErrors.push(`Step "${step.name}": ${nameErr}`);
        const imgErr = validateContainerImage(image);
        if (imgErr) validationErrors.push(`Step "${step.name}": ${imgErr}`);
        const cpuErr = validateK8sCpuQuantity(cc?.cpuLimit || '');
        if (cpuErr) validationErrors.push(`Step "${step.name}": ${cpuErr}`);
        const memErr = validateK8sMemoryQuantity(cc?.memoryLimit || '');
        if (memErr) validationErrors.push(`Step "${step.name}": ${memErr}`);

        if (!name || !image) continue;

        const existing = containerMap.get(name);
        if (!existing) {
          containerMap.set(name, {
            name,
            image,
            source: 'custom',
            workingDir: SHARED_WORKSPACE_WORKING_DIR,
            command: SLEEP_POSIX_CMD,
            tty: true,
            imagePullPolicy: cc?.imagePullPolicy || '',
            registryCredentials: cc?.registryCredentials?.trim() || '',
            cpuLimit: cc?.cpuLimit?.trim() || '',
            memoryLimit: cc?.memoryLimit?.trim() || '',
            explicitImage: true,
            requiredBySteps: [step.name || step.id],
          });
        } else if (existing.image !== image) {
          validationErrors.push(
            `Conflicting images for container "${name}": "${existing.image}" vs "${image}" (step "${step.name}"). Use distinct container names or matching images.`
          );
        } else {
          existing.requiredBySteps.push(step.name || step.id);
          if (!existing.registryCredentials && cc?.registryCredentials?.trim()) {
            existing.registryCredentials = cc.registryCredentials.trim();
          }
          if (!existing.imagePullPolicy && cc?.imagePullPolicy) {
            existing.imagePullPolicy = cc.imagePullPolicy;
          }
          if (!existing.cpuLimit && cc?.cpuLimit?.trim()) {
            existing.cpuLimit = cc.cpuLimit.trim();
          }
          if (!existing.memoryLimit && cc?.memoryLimit?.trim()) {
            existing.memoryLimit = cc.memoryLimit.trim();
          }
        }
        continue;
      }
    }

    const target = resolveExecutableStepContainerTarget(step, branchCfg, pipeline, allActiveSteps);
    if (!target) continue;

    if (target === 'jnlp') {
      containerMap.get('jnlp')!.requiredBySteps.push(step.name || step.id);
      continue;
    }

    // Resolve image for step-derived container (honoring step-level version overrides if present)
    let derivedTemplate: ToolContainerTemplate | null = null;
    if (step.type === 'ShellScript' && step.config?.image?.trim()) {
      const customShellImg = step.config.image.trim();
      const imgErr = validateContainerImage(customShellImg);
      if (imgErr) validationErrors.push(`Step "${step.name}": ${imgErr}`);
      derivedTemplate = {
        name: target,
        image: customShellImg,
        command: SLEEP_POSIX_CMD,
        tty: true,
      };
    } else {
      const stepJdk = step.config?.jdkVersion?.trim() || resolvedJdkVersion;
      const stepPy = step.config?.pythonVersion?.trim() || resolvedPythonVersion;
      const stepNode = step.config?.nodeVersion?.trim() || resolvedNodeVersion;
      const stepTf = step.config?.terraformVersion?.trim() || resolvedTfVersion;
      derivedTemplate = buildKnownToolContainer(target, {
        jdkVersion: stepJdk,
        pythonVersion: stepPy,
        nodeVersion: stepNode,
        terraformVersion: stepTf,
      });
    }

    if (!derivedTemplate) continue;

    const existing = containerMap.get(target);
    if (!existing) {
      containerMap.set(target, {
        name: derivedTemplate.name,
        image: derivedTemplate.image,
        source: 'step',
        workingDir: SHARED_WORKSPACE_WORKING_DIR,
        command: derivedTemplate.command,
        tty: derivedTemplate.tty,
        explicitImage: Boolean(
          step.config?.jdkVersion?.trim() ||
            step.config?.pythonVersion?.trim() ||
            step.config?.nodeVersion?.trim() ||
            step.config?.terraformVersion?.trim() ||
            step.config?.image?.trim()
        ),
        requiredBySteps: [step.name || step.id],
      });
    } else {
      existing.requiredBySteps.push(step.name || step.id);
      const stepExplicit = Boolean(
        step.config?.jdkVersion?.trim() ||
          step.config?.pythonVersion?.trim() ||
          step.config?.nodeVersion?.trim() ||
          step.config?.terraformVersion?.trim() ||
          step.config?.image?.trim()
      );
      if (existing.image !== derivedTemplate.image && existing.source !== 'custom') {
        if (!existing.explicitImage && stepExplicit) {
          existing.image = derivedTemplate.image;
          existing.explicitImage = true;
        } else if (existing.explicitImage && stepExplicit) {
          validationWarnings.push(
            `Multiple versions requested for container "${target}" (${existing.image} vs ${derivedTemplate.image}); retaining "${existing.image}".`
          );
        }
      }
    }
  }

  // Ensure containers referenced by 'existing' ExecuteCommand steps are retained if known, or flagged if undefined
  for (const ref of existingRefs) {
    const existing = containerMap.get(ref.containerName);
    if (existing) {
      existing.requiredBySteps.push(ref.stepName);
      continue;
    }

    const knownFallback = buildKnownToolContainer(ref.containerName, {
      jdkVersion: resolvedJdkVersion,
      pythonVersion: resolvedPythonVersion,
      nodeVersion: resolvedNodeVersion,
      terraformVersion: resolvedTfVersion,
    });
    if (knownFallback) {
      containerMap.set(knownFallback.name, {
        name: knownFallback.name,
        image: knownFallback.image,
        source: 'step',
        workingDir: SHARED_WORKSPACE_WORKING_DIR,
        command: knownFallback.command,
        tty: knownFallback.tty,
        requiredBySteps: [ref.stepName],
      });
    } else if (mode === 'dynamic') {
      validationErrors.push(
        `Step "${ref.stepName}" references container "${ref.containerName}", which is no longer provided by any step or custom container in this pipeline.`
      );
    }
  }

  // Validate Infrastructure provider default terraform container even before user adds steps if needed
  if (
    hasTerraformStep &&
    !containerMap.has('terraform') &&
    allActiveSteps.some((s) => s.type.startsWith('Terraform'))
  ) {
    const tfTpl = buildKnownToolContainer('terraform', { terraformVersion: resolvedTfVersion })!;
    containerMap.set('terraform', {
      name: tfTpl.name,
      image: tfTpl.image,
      source: 'step',
      workingDir: SHARED_WORKSPACE_WORKING_DIR,
      command: tfTpl.command,
      tty: tfTpl.tty,
      requiredBySteps: ['Terraform'],
    });
  }

  const containers = Array.from(containerMap.values());
  const imagePullSecrets = Array.from(
    new Set(
      containers
        .map((c) => normalizePullSecretName(c.registryCredentials))
        .filter(Boolean)
    )
  );

  return {
    mode,
    defaultContainer: 'jnlp',
    predefinedLabel,
    hasTerraformStep,
    usesPythonRuntime,
    resolvedPythonVersion: usesPythonRuntime ? resolvedPythonVersion : '',
    containers,
    imagePullSecrets,
    validationErrors,
    validationWarnings,
  };
}

export function renderDynamicKubernetesAgentLines(spec: DynamicPodSpecResult): string[] {
  const containerYamlLines: string[] = [];
  for (const c of spec.containers) {
    containerYamlLines.push(`    - name: ${c.name}`, `      image: ${c.image}`);
    if (c.imagePullPolicy) {
      containerYamlLines.push(`      imagePullPolicy: ${c.imagePullPolicy}`);
    }
    containerYamlLines.push(`      workingDir: ${c.workingDir || SHARED_WORKSPACE_WORKING_DIR}`);
    if (c.command && c.command.length > 0) {
      containerYamlLines.push(`      command:`);
      c.command.forEach((arg, idx) => {
        const needsQuotes =
          idx === c.command!.length - 1 || /[\s"'$&|;*]/.test(arg) || /^\d+$/.test(arg);
        if (needsQuotes) {
          const escaped = arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          containerYamlLines.push(`        - "${escaped}"`);
        } else {
          containerYamlLines.push(`        - ${arg}`);
        }
      });
    }
    if (c.tty) {
      containerYamlLines.push(`      tty: true`);
    }
    const hasCpu = Boolean(c.cpuLimit?.trim());
    const hasMem = Boolean(c.memoryLimit?.trim());
    if (hasCpu || hasMem) {
      containerYamlLines.push(`      resources:`, `        limits:`);
      if (hasCpu) containerYamlLines.push(`          cpu: "${c.cpuLimit!.trim()}"`);
      if (hasMem) containerYamlLines.push(`          memory: "${c.memoryLimit!.trim()}"`);
    }
  }

  return [
    `  agent {`,
    `    kubernetes {`,
    `      defaultContainer '${spec.defaultContainer}'`,
    `      yaml '''`,
    `apiVersion: v1`,
    `kind: Pod`,
    `spec:`,
    ...(spec.imagePullSecrets.length > 0
      ? [`  imagePullSecrets:`, ...spec.imagePullSecrets.map((sec) => `    - name: ${sec}`)]
      : []),
    `  containers:`,
    ...containerYamlLines,
    `'''`,
    `    }`,
    `  }`,
  ];
}

export function resolveSelectedAgentContext(
  pipeline?: Pipeline | null,
  branchName?: string,
  stagesOverride?: PipelineStage[]
): SelectedAgentContext {
  const spec = resolveDynamicKubernetesPodSpec(pipeline, branchName, stagesOverride);

  if (spec.mode === 'dynamic') {
    return {
      mode: 'dynamic',
      agentType: 'dynamic-pod',
      agentLabel: null,
      displayName: 'Dynamic Kubernetes Pod (jnlp)',
      defaultContainer: 'jnlp',
      existingContainers: spec.containers.map((c) => ({
        name: c.name,
        image: c.image,
        source: c.source === 'custom' ? 'custom' : c.source === 'jnlp' ? 'agent' : 'dynamic',
      })),
    };
  }

  const mb = pipeline?.multibranchConfig;
  const branch =
    branchName ||
    pipeline?.singleBranch ||
    pipeline?.singleBranchRepo?.branch ||
    mb?.selectedBranches?.[0] ||
    'main';
  const branchCfg: BranchBuildConfig | undefined = mb?.branchConfigs?.[branch];
  const stages = stagesOverride || branchCfg?.stages || pipeline?.stages || [];
  const allActiveSteps = stages
    .flatMap((st) => st.steps || [])
    .filter((s) => s.enabled !== false);

  const usesTrivyInTf = allActiveSteps.some(
    (s) =>
      s.type === 'TrivyFSScan' ||
      s.type === 'TrivyImageScan' ||
      (s.type === 'IaCSecurityScanning' &&
        (s.config?.iacScanner === 'tfsec' ||
          s.config?.iacScanner === 'trivy-config' ||
          !s.config?.iacScanner))
  );
  const usesCheckovInTf = allActiveSteps.some(
    (s) => s.type === 'IaCSecurityScanning' && s.config?.iacScanner === 'checkov'
  );

  const peerCustomContainers = collectCustomContainers(stages).map((cc) => ({
    name: cc.name,
    image: cc.image,
    source: 'custom' as const,
  }));

  const mergeContainers = (base: AgentContainerEntry[]): AgentContainerEntry[] => {
    const map = new Map<string, AgentContainerEntry>();
    for (const c of base) map.set(c.name, c);
    for (const c of peerCustomContainers) {
      if (!map.has(c.name)) map.set(c.name, c);
    }
    return Array.from(map.values());
  };

  if (spec.hasTerraformStep) {
    const tfContainers: AgentContainerEntry[] = [
      { name: 'terraform', image: 'hashicorp/terraform:1.9', source: 'agent' },
      ...(usesTrivyInTf
        ? [{ name: 'trivy', image: 'aquasec/trivy:latest', source: 'agent' as const }]
        : []),
      ...(usesCheckovInTf
        ? [{ name: 'checkov', image: 'bridgecrew/checkov:latest', source: 'agent' as const }]
        : []),
      { name: 'jnlp', image: DEFAULT_JNLP_IMAGE, source: 'agent' },
    ];
    return {
      mode: 'predefined',
      agentType: 'terraform-pod',
      agentLabel: null,
      displayName: 'Kubernetes Pod (terraform)',
      defaultContainer: 'jnlp',
      existingContainers: mergeContainers(tfContainers),
    };
  }

  if (spec.predefinedLabel?.startsWith('python-agent')) {
    return {
      mode: 'predefined',
      agentType: 'python',
      agentLabel: spec.predefinedLabel,
      displayName: spec.predefinedLabel,
      defaultContainer: 'jnlp',
      existingContainers: mergeContainers([
        { name: 'python', image: `python:${spec.resolvedPythonVersion}-slim`, source: 'agent' },
        { name: 'kaniko', image: 'gcr.io/kaniko-project/executor:debug', source: 'agent' },
        { name: 'trivy', image: 'aquasec/trivy:latest', source: 'agent' },
        { name: 'jnlp', image: DEFAULT_JNLP_IMAGE, source: 'agent' },
      ]),
    };
  }

  if (spec.predefinedLabel === 'nodejs-agent') {
    return {
      mode: 'predefined',
      agentType: 'nodejs',
      agentLabel: 'nodejs-agent',
      displayName: 'nodejs-agent',
      defaultContainer: 'jnlp',
      existingContainers: mergeContainers([
        { name: 'node', image: 'node:22-bookworm-slim', source: 'agent' },
        { name: 'kaniko', image: 'gcr.io/kaniko-project/executor:debug', source: 'agent' },
        { name: 'trivy', image: 'aquasec/trivy:latest', source: 'agent' },
        { name: 'jnlp', image: DEFAULT_JNLP_IMAGE, source: 'agent' },
      ]),
    };
  }

  if (spec.predefinedLabel) {
    return {
      mode: 'predefined',
      agentType: 'java',
      agentLabel: spec.predefinedLabel,
      displayName: spec.predefinedLabel,
      defaultContainer: 'jnlp',
      existingContainers: mergeContainers([
        { name: 'kaniko', image: 'gcr.io/kaniko-project/executor:debug', source: 'agent' },
        { name: 'trivy', image: 'aquasec/trivy:latest', source: 'agent' },
        { name: 'jnlp', image: DEFAULT_JNLP_IMAGE, source: 'agent' },
      ]),
    };
  }

  return {
    mode: 'predefined',
    agentType: 'any',
    agentLabel: null,
    displayName: 'Default Agent (any)',
    defaultContainer: 'jnlp',
    existingContainers: mergeContainers([
      { name: 'jnlp', image: DEFAULT_JNLP_IMAGE, source: 'agent' },
    ]),
  };
}

export function collectCustomContainers(stages: PipelineStage[]): CustomContainerConfig[] {
  const byName = new Map<string, CustomContainerConfig>();
  for (const stage of stages || []) {
    for (const step of stage.steps || []) {
      if (step.enabled === false) continue;
      if (step.type !== 'ExecuteCommand' && step.type !== 'RunCommand') continue;
      if (step.config?.containerMode !== 'custom') continue;
      const cc = step.config.customContainer;
      const name = (cc?.name || '').trim();
      const image = (cc?.image || '').trim();
      if (!name || !image) continue;
      const existing = byName.get(name);
      if (!existing) {
        byName.set(name, {
          name,
          image,
          registryCredentials: cc?.registryCredentials?.trim() || '',
          imagePullPolicy: cc?.imagePullPolicy || '',
          cpuLimit: cc?.cpuLimit?.trim() || '',
          memoryLimit: cc?.memoryLimit?.trim() || '',
        });
      } else {
        byName.set(name, {
          name,
          image: existing.image || image,
          registryCredentials:
            existing.registryCredentials || cc?.registryCredentials?.trim() || '',
          imagePullPolicy: existing.imagePullPolicy || cc?.imagePullPolicy || '',
          cpuLimit: existing.cpuLimit || cc?.cpuLimit?.trim() || '',
          memoryLimit: existing.memoryLimit || cc?.memoryLimit?.trim() || '',
        });
      }
    }
  }
  return Array.from(byName.values());
}

export function collectImagePullSecrets(customContainers: CustomContainerConfig[]): string[] {
  const secrets = new Set<string>();
  for (const cc of customContainers) {
    const normalized = normalizePullSecretName(cc.registryCredentials);
    if (normalized) secrets.add(normalized);
  }
  return Array.from(secrets);
}

export function renderCustomContainerYamlLines(cc: CustomContainerConfig): string[] {
  const lines: string[] = [
    `    - name: ${cc.name}`,
    `      image: ${cc.image}`,
  ];
  if (cc.imagePullPolicy) {
    lines.push(`      imagePullPolicy: ${cc.imagePullPolicy}`);
  }
  lines.push(
    `      workingDir: ${SHARED_WORKSPACE_WORKING_DIR}`,
    `      command:`,
    `        - /bin/sh`,
    `        - -c`,
    `        - "sleep 8640000"`,
    `      tty: true`
  );
  const hasCpu = Boolean(cc.cpuLimit?.trim());
  const hasMem = Boolean(cc.memoryLimit?.trim());
  if (hasCpu || hasMem) {
    lines.push(`      resources:`, `        limits:`);
    if (hasCpu) lines.push(`          cpu: "${cc.cpuLimit!.trim()}"`);
    if (hasMem) lines.push(`          memory: "${cc.memoryLimit!.trim()}"`);
  }
  return lines;
}

export function resolveStepContainerName(step: PipelineStep): string | null {
  if (step.type !== 'ExecuteCommand' && step.type !== 'RunCommand') return null;
  const mode = step.config?.containerMode || 'default';
  if (mode === 'existing') {
    return step.config?.existingContainerName?.trim() || null;
  }
  if (mode === 'custom') {
    return step.config?.customContainer?.name?.trim() || null;
  }
  return null;
}
