import {
  BranchBuildConfig,
  CustomContainerConfig,
  Pipeline,
  PipelineStage,
  PipelineStep,
} from '../types/cicd';

export interface AgentContainerEntry {
  name: string;
  image: string;
  source: 'agent' | 'custom';
}

export interface SelectedAgentContext {
  agentType: 'terraform-pod' | 'python' | 'nodejs' | 'java' | 'any';
  agentLabel: string | null;
  displayName: string;
  defaultContainer: string;
  existingContainers: AgentContainerEntry[];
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

function getPythonAgentLabelLocal(version?: string): string {
  const clean = (version || '3.12').trim() || '3.12';
  const slug = clean.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || '3-12';
  return `python-agent-${slug}`;
}

export function resolveSelectedAgentContext(
  pipeline?: Pipeline | null,
  branchName?: string,
  stagesOverride?: PipelineStage[]
): SelectedAgentContext {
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
  const resolvedPythonVersion = usesPythonRuntime
    ? depPythonStep?.config?.pythonVersion?.trim() ||
      explicitPythonStep?.config?.pythonVersion?.trim() ||
      branchCfg?.runtimeVersion?.trim() ||
      '3.12'
    : '';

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

  if (hasTerraformStep) {
    const tfContainers: AgentContainerEntry[] = [
      { name: 'terraform', image: 'hashicorp/terraform:1.9', source: 'agent' },
      ...(usesTrivyInTf
        ? [{ name: 'trivy', image: 'aquasec/trivy:latest', source: 'agent' as const }]
        : []),
      ...(usesCheckovInTf
        ? [{ name: 'checkov', image: 'bridgecrew/checkov:latest', source: 'agent' as const }]
        : []),
      { name: 'jnlp', image: 'jenkins/inbound-agent', source: 'agent' },
    ];
    return {
      agentType: 'terraform-pod',
      agentLabel: null,
      displayName: 'Kubernetes Pod (terraform)',
      defaultContainer: 'jnlp',
      existingContainers: mergeContainers(tfContainers),
    };
  }

  if (usesPythonRuntime) {
    const label = getPythonAgentLabelLocal(resolvedPythonVersion);
    return {
      agentType: 'python',
      agentLabel: label,
      displayName: label,
      defaultContainer: 'jnlp',
      existingContainers: mergeContainers([
        { name: 'python', image: `python:${resolvedPythonVersion}-slim`, source: 'agent' },
        { name: 'kaniko', image: 'gcr.io/kaniko-project/executor:debug', source: 'agent' },
        { name: 'trivy', image: 'aquasec/trivy:latest', source: 'agent' },
        { name: 'jnlp', image: 'jenkins/inbound-agent', source: 'agent' },
      ]),
    };
  }

  if (
    hasNodeStep ||
    (!hasJavaStep &&
      (langLower.includes('node') ||
        langLower === 'javascript' ||
        langLower === 'typescript' ||
        toolLower === 'npm' ||
        toolLower === 'yarn'))
  ) {
    return {
      agentType: 'nodejs',
      agentLabel: 'nodejs-agent',
      displayName: 'nodejs-agent',
      defaultContainer: 'jnlp',
      existingContainers: mergeContainers([
        { name: 'node', image: 'node:22-bookworm-slim', source: 'agent' },
        { name: 'kaniko', image: 'gcr.io/kaniko-project/executor:debug', source: 'agent' },
        { name: 'trivy', image: 'aquasec/trivy:latest', source: 'agent' },
        { name: 'jnlp', image: 'jenkins/inbound-agent', source: 'agent' },
      ]),
    };
  }

  if (
    hasJavaStep ||
    langLower === 'java' ||
    toolLower === 'maven' ||
    toolLower === 'gradle' ||
    allActiveSteps.some(
      (s) =>
        s.type === 'DockerBuildAndTag' ||
        s.type === 'ContainerImageBuild' ||
        s.type === 'DockerPush'
    )
  ) {
    return {
      agentType: 'java',
      agentLabel: 'java-agent',
      displayName: 'java-agent',
      defaultContainer: 'jnlp',
      existingContainers: mergeContainers([
        { name: 'kaniko', image: 'gcr.io/kaniko-project/executor:debug', source: 'agent' },
        { name: 'trivy', image: 'aquasec/trivy:latest', source: 'agent' },
        { name: 'jnlp', image: 'jenkins/inbound-agent', source: 'agent' },
      ]),
    };
  }

  return {
    agentType: 'any',
    agentLabel: null,
    displayName: 'Default Agent (any)',
    defaultContainer: 'jnlp',
    existingContainers: mergeContainers([
      { name: 'jnlp', image: 'jenkins/inbound-agent', source: 'agent' },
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
