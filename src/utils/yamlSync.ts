import * as yaml from 'js-yaml';
import {
  ApplicationType,
  Pipeline,
  PipelineStage,
  PipelineStep,
  StageType,
  StepCategory,
  StepType,
} from '../types/cicd';
import { STEP_CATALOG } from '../data/stepCatalog';
import { createId, slugifyIdentifier } from './formatters';
import { ALLOWED_TERRAFORM_STAGE_TYPES, DISALLOWED_TERRAFORM_STEP_TYPES } from './terraformVars';

interface YamlPipelineDoc {
  pipeline: {
    name: string;
    identifier: string;
    projectIdentifier: string;
    orgIdentifier: string;
    applicationType?: ApplicationType;
    description?: string;
    tags?: string[];
    variables?: Array<{ name: string; type: string; value: string }>;
    stages: Array<{
      stage?: any;
      parallel?: Array<{ stage: any }>;
    }>;
  };
}

const VALID_APP_TYPES: ApplicationType[] = [
  'WebApplication',
  'LLMApplication',
  'MLApplication',
  'Infrastructure',
];

const VALID_STAGE_TYPES: StageType[] = [
  'Build',
  'Security',
  'ArtifactManagement',
  'Containerization',
  'Deployment',
  'Approval',
  'Custom',
  'SourceControl',
  'TerraformFormat',
  'TerraformValidate',
  'TerraformPlan',
  'TerraformApply',
  'TerraformDestroy',
  'CloudFormationValidate',
  'CloudFormationPackage',
  'CloudFormationChangeSet',
  'CloudFormationDeploy',
  'CloudFormationDelete',
  'InfrastructureProvisioning',
  'ConfigurationManagement',
  'InfrastructureSecurity',
  'Validation',
  'InfrastructureDeployment',
  'ModelAcquisition',
  'ModelValidation',
  'ModelPackaging',
  'ModelServing',
  'DataEngineering',
  'ModelTraining',
  'ModelRegistry',
  'ModelDeployment',
];

function getStepCategory(stepType: StepType): StepCategory {
  const found = STEP_CATALOG.find((s) => s.type === stepType);
  return found ? found.category : 'Automation & Control';
}

function serializeStage(stage: PipelineStage) {
  const stepEntries: any[] = [];
  const seenParallelGroups = new Set<string>();

  stage.steps.forEach((step) => {
    const buildStepPayload = (s: PipelineStep) => ({
      step: {
        type: s.type,
        name: s.name,
        identifier: s.identifier,
        ...(s.description ? { description: s.description } : {}),
        enabled: s.enabled,
        spec: {
          ...s.config,
          ...(s.envVariables.length > 0
            ? {
                envVariables: Object.fromEntries(s.envVariables.map((v) => [v.key, v.value])),
              }
            : {}),
        },
        when: s.conditionalExecution,
        failureStrategies: [
          {
            onFailure: {
              action: s.failureStrategy.onFailure,
              retryCount: s.failureStrategy.retryCount,
              retryIntervalSeconds: s.failureStrategy.retryIntervalSeconds,
            },
          },
        ],
      },
    });

    if (step.parallelGroupId) {
      if (seenParallelGroups.has(step.parallelGroupId)) return;
      seenParallelGroups.add(step.parallelGroupId);
      const groupSteps = stage.steps.filter((s) => s.parallelGroupId === step.parallelGroupId);
      stepEntries.push({
        parallel: groupSteps.map(buildStepPayload),
      });
    } else {
      stepEntries.push(buildStepPayload(step));
    }
  });

  return {
    stage: {
      name: stage.name,
      identifier: stage.identifier,
      description: stage.description,
      ...(stage.tags && stage.tags.length > 0 ? { tags: stage.tags } : {}),
      type: stage.type,
      spec: {
        ...(stage.stageConfig && Object.keys(stage.stageConfig).length > 0
          ? { config: stage.stageConfig }
          : {}),
        execution: {
          steps: stepEntries,
        },
      },
      ...(stage.envVariables.length > 0
        ? {
            variables: stage.envVariables.map((v) => ({
              name: v.key,
              type: v.isSecret ? 'Secret' : 'String',
              value: v.value,
            })),
          }
        : {}),
      when: stage.conditionalExecution,
      failureStrategies: [
        {
          onFailure: {
            action: stage.failureStrategy.onFailure,
            retryCount: stage.failureStrategy.retryCount,
          },
        },
      ],
    },
  };
}

export function pipelineToYaml(pipeline: Pipeline, branchName?: string): string {
  const mb = pipeline.multibranchConfig;

  const serializeStagesList = (stages: PipelineStage[]) => {
    const entries: any[] = [];
    const seen = new Set<string>();
    stages.forEach((stage) => {
      if (stage.parallelGroupId) {
        if (seen.has(stage.parallelGroupId)) return;
        seen.add(stage.parallelGroupId);
        const groupStages = stages.filter((s) => s.parallelGroupId === stage.parallelGroupId);
        entries.push({
          parallel: groupStages.map((s) => serializeStage(s)),
        });
      } else {
        entries.push(serializeStage(stage));
      }
    });
    return entries;
  };

  if (mb && branchName) {
    const bCfg = mb.branchConfigs[branchName];
    const branchStages: PipelineStage[] = bCfg?.stages || [];
    const doc: any = {
      pipeline: {
        name: pipeline.name,
        identifier: pipeline.identifier,
        projectIdentifier: pipeline.projectId,
        orgIdentifier: pipeline.orgId,
        applicationType: pipeline.applicationType || 'WebApplication',
        mode: 'Multibranch',
        branch: branchName,
        ...(bCfg
          ? {
              detectedBuildFile: bCfg.detectedBuildFile,
              language: bCfg.language,
              buildTool: bCfg.buildTool,
              runtimeVersion: bCfg.runtimeVersion,
              ...(bCfg.poetryVersion ? { poetryVersion: bCfg.poetryVersion } : {}),
              buildCommand: bCfg.buildCommand,
              testCommand: bCfg.testCommand,
              deploymentEnvironment: bCfg.deploymentEnvironment,
              artifactPublishing: bCfg.artifactPublishing.enabled
                ? {
                    enabled: true,
                    method: bCfg.artifactPublishing.method,
                    repository: bCfg.artifactPublishing.repositoryName,
                  }
                : { enabled: false },
            }
          : {}),
        ...(pipeline.variables.length > 0
          ? {
              variables: pipeline.variables.map((v) => ({
                name: v.key,
                type: v.isSecret ? 'Secret' : 'String',
                value: v.value,
              })),
            }
          : {}),
        stages: serializeStagesList(branchStages),
      },
    };
    return yaml.dump(doc as YamlPipelineDoc, {
      indent: 2,
      lineWidth: 120,
      noRefs: true,
      sortKeys: false,
    });
  }

  const stageEntries = serializeStagesList(pipeline.stages);
  const doc: any = {
    pipeline: {
      name: pipeline.name,
      identifier: pipeline.identifier,
      projectIdentifier: pipeline.projectId,
      orgIdentifier: pipeline.orgId,
      applicationType: pipeline.applicationType || 'WebApplication',
      ...(pipeline.pipelineMode ? { mode: pipeline.pipelineMode } : {}),
      ...(pipeline.description ? { description: pipeline.description } : {}),
      ...(pipeline.tags.length > 0 ? { tags: pipeline.tags } : {}),
      ...(pipeline.variables.length > 0
        ? {
            variables: pipeline.variables.map((v) => ({
              name: v.key,
              type: v.isSecret ? 'Secret' : 'String',
              value: v.value,
            })),
          }
        : {}),
      ...(mb
        ? {
            branchPipelines: mb.selectedBranches.map((bName) => {
              const bCfg = mb.branchConfigs[bName];
              return {
                branch: bName,
                ...(bCfg
                  ? {
                      detectedBuildFile: bCfg.detectedBuildFile,
                      language: bCfg.language,
                      buildTool: bCfg.buildTool,
                      runtimeVersion: bCfg.runtimeVersion,
                      ...(bCfg.poetryVersion ? { poetryVersion: bCfg.poetryVersion } : {}),
                      deploymentEnvironment: bCfg.deploymentEnvironment,
                      artifactPublishing: bCfg.artifactPublishing.enabled
                        ? {
                            enabled: true,
                            method: bCfg.artifactPublishing.method,
                            repository: bCfg.artifactPublishing.repositoryName,
                          }
                        : { enabled: false },
                      stages: serializeStagesList(bCfg.stages || []),
                    }
                  : {}),
              };
            }),
          }
        : { stages: stageEntries }),
    },
  };

  return yaml.dump(doc as YamlPipelineDoc, {
    indent: 2,
    lineWidth: 120,
    noRefs: true,
    sortKeys: false,
  });
}

function parseStepNode(rawStep: any, parallelGroupId?: string): PipelineStep {
  const validType = STEP_CATALOG.some((s) => s.type === rawStep.type);
  const stepType: StepType = validType ? rawStep.type : 'ShellScript';
  const spec = rawStep.spec || {};
  const { envVariables: rawEnv, ...restConfig } = spec;

  const envVariables =
    rawEnv && typeof rawEnv === 'object'
      ? Object.entries(rawEnv).map(([key, value]) => ({
          key,
          value: String(value ?? ''),
        }))
      : [];

  const failureRaw = rawStep.failureStrategies?.[0]?.onFailure;

  return {
    id: createId('step'),
    name: String(rawStep.name || stepType),
    identifier: String(rawStep.identifier || slugifyIdentifier(rawStep.name || stepType)),
    type: stepType,
    category: getStepCategory(stepType),
    description: rawStep.description ? String(rawStep.description) : '',
    parallelGroupId,
    enabled: rawStep.enabled !== false,
    config: restConfig,
    envVariables,
    conditionalExecution: rawStep.when || { conditionType: 'OnSuccess' },
    failureStrategy: {
      onFailure: failureRaw?.action || 'Abort',
      retryCount: Number(failureRaw?.retryCount ?? 1),
      retryIntervalSeconds: Number(failureRaw?.retryIntervalSeconds ?? 10),
    },
  };
}

function parseStageNode(rawStage: any, parallelGroupId?: string): PipelineStage {
  const stageType: StageType = VALID_STAGE_TYPES.includes(rawStage.type)
    ? rawStage.type
    : 'Custom';

  const rawSteps = rawStage.spec?.execution?.steps || [];
  const parsedSteps: PipelineStep[] = [];

  for (const item of rawSteps) {
    if (item?.parallel && Array.isArray(item.parallel)) {
      const groupId = createId('pstep');
      for (const pItem of item.parallel) {
        if (pItem?.step) {
          parsedSteps.push(parseStepNode(pItem.step, groupId));
        }
      }
    } else if (item?.step) {
      parsedSteps.push(parseStepNode(item.step));
    }
  }

  const stageVars = Array.isArray(rawStage.variables)
    ? rawStage.variables.map((v: any) => ({
        key: String(v.name || ''),
        value: String(v.value || ''),
        isSecret: v.type === 'Secret',
      }))
    : [];

  const failureRaw = rawStage.failureStrategies?.[0]?.onFailure;

  return {
    id: createId('stage'),
    name: String(rawStage.name || 'Unnamed Stage'),
    identifier: String(rawStage.identifier || slugifyIdentifier(rawStage.name || 'stage')),
    description: String(rawStage.description || ''),
    ...(Array.isArray(rawStage.tags)
      ? { tags: rawStage.tags.map((t: unknown) => String(t).trim()).filter(Boolean) }
      : {}),
    type: stageType,
    executionStrategy: parallelGroupId ? 'Parallel' : 'Sequential',
    parallelGroupId,
    stageConfig: rawStage.spec?.config || {},
    envVariables: stageVars,
    conditionalExecution: rawStage.when || { conditionType: 'OnSuccess' },
    failureStrategy: {
      onFailure: failureRaw?.action || 'Abort',
      retryCount: Number(failureRaw?.retryCount ?? 1),
      retryIntervalSeconds: 15,
    },
    steps: parsedSteps,
  };
}

export function validateAndParsePipelineYaml(
  yamlText: string,
  basePipeline: Pipeline,
  branchName?: string
): { valid: boolean; errors: string[]; pipeline?: Pipeline } {
  const errors: string[] = [];
  let parsed: any;

  try {
    parsed = yaml.load(yamlText);
  } catch (err: any) {
    return {
      valid: false,
      errors: [`YAML syntax error: ${err?.message || 'Unable to parse YAML'}`],
    };
  }

  if (!parsed || typeof parsed !== 'object' || !parsed.pipeline) {
    return {
      valid: false,
      errors: ['Root key "pipeline" is required.'],
    };
  }

  const p = parsed.pipeline;
  if (!p.name || typeof p.name !== 'string') {
    errors.push('Field "pipeline.name" must be a non-empty string.');
  }
  if (!p.identifier || typeof p.identifier !== 'string') {
    errors.push('Field "pipeline.identifier" is required.');
  }
  if (!Array.isArray(p.stages)) {
    errors.push('Field "pipeline.stages" must be an array.');
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const stages: PipelineStage[] = [];
  for (let i = 0; i < p.stages.length; i++) {
    const entry = p.stages[i];
    if (entry?.parallel && Array.isArray(entry.parallel)) {
      const pGroupId = createId('pstage');
      entry.parallel.forEach((pItem: any) => {
        if (pItem?.stage) {
          stages.push(parseStageNode(pItem.stage, pGroupId));
        } else {
          errors.push(`stages[${i}].parallel item missing "stage" object.`);
        }
      });
    } else if (entry?.stage) {
      stages.push(parseStageNode(entry.stage));
    } else {
      errors.push(`stages[${i}] must contain a "stage" or "parallel" block.`);
    }
  }

  const applicationType: ApplicationType = VALID_APP_TYPES.includes(p.applicationType)
    ? p.applicationType
    : basePipeline.applicationType || 'WebApplication';

  const isTerraformPipeline =
    applicationType === 'Infrastructure' &&
    (basePipeline.infraProvider || 'Terraform') === 'Terraform';
  if (isTerraformPipeline) {
    for (const st of stages) {
      if (!(ALLOWED_TERRAFORM_STAGE_TYPES as readonly string[]).includes(st.type)) {
        errors.push(`Stage type "${st.type}" is not permitted in Terraform pipelines.`);
      }
      for (const s of st.steps) {
        if (DISALLOWED_TERRAFORM_STEP_TYPES.has(s.type)) {
          errors.push(`Step type "${s.type}" is not permitted in Terraform pipelines.`);
        }
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const tags: string[] = Array.isArray(p.tags) ? p.tags.map(String) : basePipeline.tags;

  const variables = Array.isArray(p.variables)
    ? p.variables.map((v: any) => ({
        key: String(v.name || ''),
        value: String(v.value || ''),
        isSecret: v.type === 'Secret',
      }))
    : basePipeline.variables;

  if (branchName && basePipeline.multibranchConfig?.branchConfigs[branchName]) {
    const mb = basePipeline.multibranchConfig;
    const bCfg = mb.branchConfigs[branchName];
    return {
      valid: true,
      errors: [],
      pipeline: {
        ...basePipeline,
        name: p.name,
        identifier: p.identifier,
        applicationType,
        description: p.description ?? basePipeline.description,
        tags,
        variables,
        multibranchConfig: {
          ...mb,
          branchConfigs: {
            ...mb.branchConfigs,
            [branchName]: {
              ...bCfg,
              stages,
            },
          },
        },
        updatedAt: new Date().toISOString(),
      },
    };
  }

  return {
    valid: true,
    errors: [],
    pipeline: {
      ...basePipeline,
      name: p.name,
      identifier: p.identifier,
      applicationType,
      description: p.description ?? basePipeline.description,
      tags,
      variables,
      stages,
      updatedAt: new Date().toISOString(),
    },
  };
}
