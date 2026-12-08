import { ApplicationType, InfraProvider, PipelineStage, PipelineStep, StageTemplate } from '../types/cicd';
import {
  createDefaultInfrastructureStages,
  createEmptyStage,
  createStepFromCatalog,
} from './stepCatalog';
import { createId, slugifyIdentifier } from '../utils/formatters';

export interface TemplateResolutionContext {
  appName: string;
  branchName: string;
  buildNumber?: string | number;
  environment?: string;
}

function buildConfiguredStep(
  stepType: Parameters<typeof createStepFromCatalog>[0],
  customName: string,
  configPatch: Record<string, unknown> = {},
  envVariables: Array<{ key: string; value: string; isSecret?: boolean }> = []
): PipelineStep {
  const base = createStepFromCatalog(stepType, customName);
  return {
    ...base,
    config: {
      ...base.config,
      ...configPatch,
    },
    envVariables: envVariables.map((v) => ({ ...v })),
  };
}

/**
 * Deep-clones all stages and steps inside a StageTemplate folder with fresh IDs
 * so importing into a branch produces a completely independent editable copy.
 */
export function cloneStagesForImport(template: StageTemplate): PipelineStage[] {
  const stageGroupMap = new Map<string, string>();

  return (template.stages || []).map((origStage) => {
    const stageCopy: PipelineStage = JSON.parse(JSON.stringify(origStage));
    const stepGroupMap = new Map<string, string>();

    let nextParallelGroupId: string | undefined;
    if (stageCopy.parallelGroupId) {
      const existing = stageGroupMap.get(stageCopy.parallelGroupId);
      if (existing) {
        nextParallelGroupId = existing;
      } else {
        nextParallelGroupId = createId('pstage');
        stageGroupMap.set(stageCopy.parallelGroupId, nextParallelGroupId);
      }
    }

    const clonedSteps: PipelineStep[] = (stageCopy.steps || []).map((origStep) => {
      const stepCopy: PipelineStep = JSON.parse(JSON.stringify(origStep));
      let nextStepGroupId: string | undefined;
      if (stepCopy.parallelGroupId) {
        const existing = stepGroupMap.get(stepCopy.parallelGroupId);
        if (existing) {
          nextStepGroupId = existing;
        } else {
          nextStepGroupId = createId('pstep');
          stepGroupMap.set(stepCopy.parallelGroupId, nextStepGroupId);
        }
      }
      return {
        ...stepCopy,
        id: createId('step'),
        parallelGroupId: nextStepGroupId,
      };
    });

    const { templateRef: _unusedRef, ...restStage } = stageCopy;

    return {
      ...restStage,
      id: createId('stage'),
      parallelGroupId: nextParallelGroupId,
      steps: clonedSteps,
    };
  });
}

/**
 * Used when auto-onboarding new branches via Multibranch default templates.
 */
export function instantiateStagesFromTemplateFolder(
  template: StageTemplate,
  _ctx?: TemplateResolutionContext
): PipelineStage[] {
  return cloneStagesForImport(template);
}

export function createEmptyStageTemplate(params: {
  name: string;
  description?: string;
  applicationType?: ApplicationType;
  infraProvider?: InfraProvider;
  stages?: PipelineStage[];
}): StageTemplate {
  const nowIso = new Date().toISOString();
  const cleanName = params.name.trim() || 'Untitled Stage Template';
  return {
    id: createId('stpl'),
    name: cleanName,
    identifier: slugifyIdentifier(cleanName),
    description: params.description?.trim() || '',
    ...(params.applicationType ? { applicationType: params.applicationType } : {}),
    ...(params.applicationType === 'Infrastructure' && params.infraProvider
      ? { infraProvider: params.infraProvider }
      : {}),
    stages: params.stages ? JSON.parse(JSON.stringify(params.stages)) : [],
    isBuiltIn: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function createStageTemplateFromStage(
  stage: PipelineStage,
  meta: {
    name: string;
    description: string;
    applicationType?: ApplicationType;
    infraProvider?: InfraProvider;
  }
): StageTemplate {
  const clonedStage: PipelineStage = {
    ...JSON.parse(JSON.stringify(stage)),
    id: createId('stage'),
    parallelGroupId: undefined,
    steps: (stage.steps || []).map((s) => ({
      ...JSON.parse(JSON.stringify(s)),
      id: createId('step'),
    })),
  };
  delete clonedStage.templateRef;

  return createEmptyStageTemplate({
    name: meta.name,
    description: meta.description || stage.description || `Stage template created from ${stage.name}.`,
    applicationType: meta.applicationType,
    infraProvider: meta.infraProvider,
    stages: [clonedStage],
  });
}

export function getTemplateTotalSteps(template: StageTemplate): number {
  return (template.stages || []).reduce((acc, s) => acc + (s.steps?.length || 0), 0);
}

const seedJavaBuildStage: PipelineStage = {
  ...createEmptyStage('Build', 'Build', 'build', 'Compile Java source code and run unit tests with Maven.'),
  id: 'stpl_java_stage_build',
  steps: [
    {
      ...buildConfiguredStep(
        'MavenBuild',
        'Maven Build',
        {
          mavenGoals: ['clean', 'package'],
          skipTests: true,
          pomPath: 'pom.xml',
          jdkVersion: '21',
        },
        [{ key: 'MAVEN_OPTS', value: '-Xmx1024m' }]
      ),
      id: 'stpl_java_step_mvn_build',
    },
    {
      ...buildConfiguredStep('MavenBuild', 'Maven Test', {
        mavenGoals: ['test'],
        skipTests: false,
        pomPath: 'pom.xml',
        jdkVersion: '21',
      }),
      id: 'stpl_java_step_mvn_test',
    },
  ],
};

const seedJavaSecurityStage: PipelineStage = {
  ...createEmptyStage('Security', 'Security', 'security', 'Run SonarQube analysis and Trivy filesystem vulnerability scan.'),
  id: 'stpl_java_stage_security',
  steps: [
    {
      ...buildConfiguredStep('SonarQubeScan', 'SonarQube Scan', {
        connectorRef: 'sonarqube_prod',
        projectKey: 'java-microservice',
        projectName: 'Java Microservice',
        scannerConfig: 'maven',
        sourceDirectory: 'src',
      }),
      id: 'stpl_java_step_sonar',
    },
    {
      ...buildConfiguredStep('TrivyFSScan', 'Trivy Filesystem Scan', {
        scanType: 'fs',
        target: '.',
        reportName: 'trivy-fs-report.html',
      }),
      id: 'stpl_java_step_trivy_fs',
    },
  ],
};

const seedJavaArtifactStage: PipelineStage = {
  ...createEmptyStage(
    'ArtifactManagement',
    'Artifact Management',
    'artifact_management',
    'Publish Maven JAR/WAR artifacts to Sonatype Nexus.'
  ),
  id: 'stpl_java_stage_artifact',
  steps: [
    {
      ...buildConfiguredStep('MavenDeployNexus', 'Nexus Maven Publish', {
        connectorRef: 'nexus_releases',
        nexusRepo: 'maven-releases',
        nexusRepoUrl: '',
        mavenGoals: ['clean', 'deploy'],
      }),
      id: 'stpl_java_step_nexus',
    },
  ],
};

const seedJavaContainerStage: PipelineStage = {
  ...createEmptyStage(
    'Containerization',
    'Containerization',
    'containerization',
    'Build, tag, and push the microservice Docker container image.'
  ),
  id: 'stpl_java_stage_container',
  steps: [
    {
      ...buildConfiguredStep('DockerBuildAndTag', 'Docker Build & Tag', {
        dockerfilePath: 'Dockerfile',
        buildContext: '.',
        imageName: 'java-microservice',
        imageTag: '1.0.0',
      }),
      id: 'stpl_java_step_docker_build',
    },
    {
      ...buildConfiguredStep('DockerPush', 'Docker Push', {
        registryConnector: 'docker_ghcr',
        registryUrl: 'harbor.company.com',
        imageName: 'java-microservice',
        imageTag: '1.0.0',
        repository: 'platform/java-microservice',
      }),
      id: 'stpl_java_step_docker_push',
    },
  ],
};

const seedJavaDeployStage: PipelineStage = {
  ...createEmptyStage(
    'Deployment',
    'Deployment',
    'deployment',
    'Deploy microservice manifests to Kubernetes cluster.'
  ),
  id: 'stpl_java_stage_deploy',
  steps: [
    {
      ...buildConfiguredStep('KubernetesDeploy', 'Kubernetes Deployment', {
        cluster: 'eks-prod-01',
        namespace: 'microservices',
        manifestPath: 'k8s/deployment.yaml',
        deploymentName: 'java-microservice',
        replicas: 3,
      }),
      id: 'stpl_java_step_k8s',
    },
  ],
};

const seedPythonBuildStage: PipelineStage = {
  ...createEmptyStage('Build', 'Build', 'build', 'Install Python dependencies and execute pytest suite.'),
  id: 'stpl_py_stage_build',
  steps: [
    {
      ...buildConfiguredStep('PythonDependencyInstall', 'Install Python Dependencies', {
        dependencyManager: 'pip',
        manifestFile: 'requirements.txt',
        buildCommand: '',
      }),
      id: 'stpl_py_step_deps',
    },
    {
      ...buildConfiguredStep('PythonUnitTests', 'Python Unit Tests', {
        testDirectory: 'tests',
        testCommand: '',
      }),
      id: 'stpl_py_step_test',
    },
  ],
};

const seedPythonSecurityStage: PipelineStage = {
  ...createEmptyStage('Security', 'Security', 'security', 'Static analysis and dependency vulnerability scan.'),
  id: 'stpl_py_stage_security',
  steps: [
    {
      ...buildConfiguredStep('SonarQubeScan', 'SonarQube Scan', {
        connectorRef: 'sonarqube_prod',
        projectKey: 'python-application',
        projectName: 'Python Application',
        scannerConfig: 'sonar-scanner',
        sourceDirectory: '.',
      }),
      id: 'stpl_py_step_sonar',
    },
    {
      ...buildConfiguredStep('TrivyFSScan', 'Trivy Filesystem Scan', {
        scanType: 'fs',
        target: '.',
        reportName: 'trivy-fs-python.html',
      }),
      id: 'stpl_py_step_trivy',
    },
  ],
};

const seedPythonDeployStage: PipelineStage = {
  ...createEmptyStage('Deployment', 'Deployment', 'deployment', 'Deploy Python service workload to Kubernetes.'),
  id: 'stpl_py_stage_deploy',
  steps: [
    {
      ...buildConfiguredStep('KubernetesDeploy', 'Kubernetes Deployment', {
        cluster: 'eks-staging-01',
        namespace: 'python-apps',
        manifestPath: 'k8s/deployment.yaml',
        deploymentName: 'python-app',
        replicas: 2,
      }),
      id: 'stpl_py_step_k8s',
    },
  ],
};

const seedDockerContainerStage: PipelineStage = {
  ...createEmptyStage(
    'Containerization',
    'Containerization',
    'containerization',
    'Build and push hardened Docker container image.'
  ),
  id: 'stpl_docker_stage_container',
  steps: [
    {
      ...buildConfiguredStep('DockerBuildAndTag', 'Docker Build & Tag', {
        dockerfilePath: 'Dockerfile',
        buildContext: '.',
        imageName: 'service-container',
        imageTag: 'latest',
      }),
      id: 'stpl_docker_step_build',
    },
    {
      ...buildConfiguredStep('DockerPush', 'Docker Push', {
        registryConnector: 'docker_ghcr',
        registryUrl: 'harbor.company.com',
        imageName: 'service-container',
        imageTag: 'latest',
        repository: 'platform/service-container',
      }),
      id: 'stpl_docker_step_push',
    },
  ],
};

const seedDockerSecurityStage: PipelineStage = {
  ...createEmptyStage('Security', 'Security', 'security', 'Scan container image layers for CVEs with Trivy.'),
  id: 'stpl_docker_stage_security',
  steps: [
    {
      ...buildConfiguredStep('TrivyImageScan', 'Trivy Image Scan', {
        scanType: 'image',
        target: 'harbor.company.com/platform/service-container:latest',
        reportName: 'trivy-image-report.html',
      }),
      id: 'stpl_docker_step_trivy',
    },
  ],
};

const seedNow = new Date(Date.now() - 86_400_000 * 2).toISOString();

export const INITIAL_STAGE_TEMPLATES: StageTemplate[] = [
  {
    id: 'stpl_java_microservice',
    name: 'Java Microservice',
    identifier: 'java_microservice',
    description:
      'Standard multi-stage template folder for Java Maven microservices covering build, security scans, Nexus publishing, Docker containerization, and Kubernetes deployment.',
    applicationType: 'WebApplication',
    stages: [
      seedJavaBuildStage,
      seedJavaSecurityStage,
      seedJavaArtifactStage,
      seedJavaContainerStage,
      seedJavaDeployStage,
    ],
    isBuiltIn: true,
    createdAt: seedNow,
    updatedAt: seedNow,
  },
  {
    id: 'stpl_python_application',
    name: 'Python Application',
    identifier: 'python_application',
    description:
      'Reusable template folder for Python services with dependency installation, pytest unit tests, SonarQube & Trivy checks, and Kubernetes rollout.',
    applicationType: 'WebApplication',
    stages: [seedPythonBuildStage, seedPythonSecurityStage, seedPythonDeployStage],
    isBuiltIn: true,
    createdAt: seedNow,
    updatedAt: seedNow,
  },
  {
    id: 'stpl_docker_pipeline',
    name: 'Docker Pipeline',
    identifier: 'docker_pipeline',
    description:
      'Lightweight container build, registry push, and Trivy image vulnerability scanning stages.',
    applicationType: 'WebApplication',
    stages: [seedDockerContainerStage, seedDockerSecurityStage],
    isBuiltIn: true,
    createdAt: seedNow,
    updatedAt: seedNow,
  },
  {
    id: 'stpl_terraform_aws_infra',
    name: 'Terraform AWS Infra',
    identifier: 'terraform_aws_infra',
    description:
      'End-to-end Terraform IaC pipeline folder covering Git checkout, terraform fmt, init & validate, IaC security scan, plan, manual approval, and apply.',
    applicationType: 'Infrastructure',
    infraProvider: 'Terraform',
    stages: createDefaultInfrastructureStages('Terraform'),
    isBuiltIn: true,
    createdAt: seedNow,
    updatedAt: seedNow,
  },
  {
    id: 'stpl_terraform_pr_plan',
    name: 'Terraform PR Validation & Plan',
    identifier: 'terraform_pr_validation_plan',
    description:
      'Non-destructive Terraform template folder for feature & PR branches: Git checkout, format check, init & validate, IaC security scan, and execution plan.',
    applicationType: 'Infrastructure',
    infraProvider: 'Terraform',
    stages: createDefaultInfrastructureStages('Terraform').slice(0, 5),
    isBuiltIn: true,
    createdAt: seedNow,
    updatedAt: seedNow,
  },
  {
    id: 'stpl_cloudformation_stack',
    name: 'AWS CloudFormation Stack',
    identifier: 'aws_cloudformation_stack',
    description:
      'Complete AWS CloudFormation IaC template folder covering Git checkout, template validation & cfn-lint, S3 packaging, security audit, change set preview, approval, and stack deploy.',
    applicationType: 'Infrastructure',
    infraProvider: 'CloudFormation',
    stages: createDefaultInfrastructureStages('CloudFormation'),
    isBuiltIn: true,
    createdAt: seedNow,
    updatedAt: seedNow,
  },
];

