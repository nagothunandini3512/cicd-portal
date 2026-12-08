import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  BookTemplate,
  BookmarkPlus,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  Eye,
  GitBranch,
  MoreVertical,
  Package,
  Play,
  PlugZap,
  Plus,
  Save,
  Settings,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { PipelineCanvas } from '../components/PipelineCanvas';
import { MultibranchParentView } from '../components/MultibranchParentView';
import { BranchLogsTab } from '../components/BranchLogsTab';
import { BranchSonarQubeTab } from '../components/BranchSonarQubeTab';
import { BranchArtifactsTab } from '../components/BranchArtifactsTab';
import { ConfigurationDrawer } from '../components/ConfigurationDrawer';
import { StepPaletteModal } from '../components/StepPaletteModal';
import { AddStageModal } from '../components/AddStageModal';
import { AddStageChoiceModal } from '../components/AddStageChoiceModal';
import { ImportStageTemplateModal } from '../components/ImportStageTemplateModal';
import { StageTemplateEditorModal } from '../components/StageTemplateEditorModal';
import {
  ContextualResourceModal,
  ContextualResourceTab,
} from '../components/ContextualResourceModal';
import { YAMLCodeEditor } from '../components/YAMLCodeEditor';
import { useApp } from '../context/AppContext';
import {
  APPLICATION_TYPE_METADATA,
  applyInfraDefaultsToStep,
  createEmptyStage,
  createStepFromCatalog,
} from '../data/stepCatalog';
import {
  AgentProvisioningMode,
  BranchBuildConfig,
  BranchBuildTool,
  BranchLanguage,
  GeneratedJenkinsfileRecord,
  Pipeline,
  PipelineStage,
  PipelineStep,
  StageTemplate,
  StageType,
  StepType,
} from '../types/cicd';
import { createId, downloadTextFile, formatDuration, formatRelativeTime } from '../utils/formatters';
import { useAuth } from '../context/AuthContext';
import {
  generateExecutableJenkinsfile,
  getBuildFileForTool,
  getBuildToolsForLanguage,
  getDefaultsForLanguageTool,
  getPublishMethodForTool,
  getPublishMethodLabel,
  getRuntimeVersionsForLanguage,
} from '../services/jenkinsMultibranchService';
import {
  deriveDockerfilePath,
  deriveJenkinsfilePath,
  findPipelineJenkinsfileConflicts,
  normalizeApplicationDirectory,
  normalizeJenkinsfilePath,
  toRepoRelativeDir,
  validateApplicationDirectory,
} from '../utils/appDirectory';
import {
  resolveAgentProvisioningMode,
  resolveDynamicKubernetesPodSpec,
} from '../utils/agentContainers';

const APP_DIR_STEP_TYPES = new Set<string>([
  'MavenBuild',
  'GradleBuild',
  'NpmInstall',
  'YarnInstall',
  'NodeBuild',
  'NodeUnitTests',
  'NodePackageCreation',
  'PythonDependencyInstall',
  'PythonBuild',
  'PythonUnitTests',
  'PythonPackageCreation',
  'SonarQubeScan',
  'MavenDeployNexus',
  'NodePublish',
  'GradlePublishNexus',
  'PythonPublish',
  'ExecuteCommand',
  'RunCommand',
  'ShellScript',
  'CustomBuildScript',
  'CustomSecurityScript',
  'CustomScript',
]);

function applyAppDirDefaultsToStep(step: PipelineStep, effectiveDir: string): PipelineStep {
  if (!effectiveDir || effectiveDir === '.') return step;
  const c = step.config || {};
  if (APP_DIR_STEP_TYPES.has(step.type)) {
    const cur = String(c.workingDirectory || '').trim();
    if (!cur || cur === '.' || cur === './') {
      return { ...step, config: { ...c, workingDirectory: effectiveDir } };
    }
    return step;
  }
  if (
    step.type === 'DockerBuildAndTag' ||
    step.type === 'ContainerImageBuild' ||
    step.type === 'DockerPush'
  ) {
    const curCtx = String(c.buildContext || '').trim();
    const curDf = String(c.dockerfilePath || '').trim();
    const nextPatch: Record<string, unknown> = {};
    if (!curCtx || curCtx === '.' || curCtx === './') {
      nextPatch.buildContext = effectiveDir;
    }
    if (!curDf || curDf === 'Dockerfile' || curDf === './Dockerfile') {
      nextPatch.dockerfilePath = deriveDockerfilePath(effectiveDir);
    }
    if (Object.keys(nextPatch).length > 0) {
      return { ...step, config: { ...c, ...nextPatch } };
    }
  }
  return step;
}

function extractRepoDisplayName(repoUrl?: string, fallback?: string): string {
  if (!repoUrl) return fallback || 'repository';
  const cleaned = repoUrl.trim().replace(/\.git$/i, '').replace(/\/+$/, '');
  const parts = cleaned.split('/');
  return parts[parts.length - 1] || fallback || 'repository';
}

export const PipelineStudioPage: React.FC = () => {
  const { id, '*': branchWildcard } = useParams<{ id: string; '*'?: string }>();
  const [searchParams] = useSearchParams();
  const activeBranch = branchWildcard ? decodeURIComponent(branchWildcard) : undefined;

  const navigate = useNavigate();
  const { provisionedNexusUrl, tools } = useAuth();
  const sonarTool = tools.find((t) => t.tool_type === 'sonarqube');
  const {
    state,
    activeProject,
    saveAndProvisionPipelineAsync,
    activePipelineTask,
    retryActivePipelineTask,
    dismissPipelineTask,
    deletePipeline,
    clonePipeline,
    savePipelineAsTemplate,
    upsertStageTemplate,
    reindexMultibranchPipeline,
    openRunModal,
    addToast,
  } = useApp();

  const sourcePipeline = state.pipelines.find((p) => p.id === id) || state.pipelines[0] || null;
  const [draft, setDraft] = useState<Pipeline | null>(() =>
    sourcePipeline ? JSON.parse(JSON.stringify(sourcePipeline)) : null
  );
  const [dirty, setDirty] = useState(false);

  const [studioTab, setStudioTab] = useState<
    'visual' | 'jenkinsfile' | 'logs' | 'sonarqube' | 'artifacts' | 'settings'
  >('visual');
  const [conflictModalRecords, setConflictModalRecords] = useState<GeneratedJenkinsfileRecord[]>([]);
  const [dismissedConflictTaskId, setDismissedConflictTaskId] = useState<string | null>(null);
  const [savingProvision, setSavingProvision] = useState(false);
  const [settingsSubTab, setSettingsSubTab] = useState<
    | 'branch'
    | 'general'
    | 'variables'
    | 'notifications'
    | 'permissions'
    | 'failure'
    | 'execution'
    | 'advanced'
  >('general');

  // Selection state for right-hand ConfigurationDrawer
  const [drawerMode, setDrawerMode] = useState<'stage' | 'step' | null>(null);
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);

  // Modals
  const [stageChoiceModal, setStageChoiceModal] = useState<{
    open: boolean;
    parallelTargetId?: string;
  }>({ open: false });
  const [addStageModal, setAddStageModal] = useState<{
    open: boolean;
    parallelTargetId?: string;
  }>({ open: false });
  const [addStepModal, setAddStepModal] = useState<{
    open: boolean;
    stageId: string;
    parallelWithStepId?: string;
  }>({ open: false, stageId: '' });
  const [saveAsTemplateStage, setSaveAsTemplateStage] = useState<PipelineStage | null>(null);
  const [importTemplateModalOpen, setImportTemplateModalOpen] = useState(false);
  const [resourceModal, setResourceModal] = useState<{
    open: boolean;
    tab: ContextualResourceTab;
  }>({ open: false, tab: 'connectors' });
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  useEffect(() => {
    if (sourcePipeline && (!draft || sourcePipeline.id !== draft.id)) {
      setDraft(JSON.parse(JSON.stringify(sourcePipeline)));
      setDirty(false);
      setDrawerMode(null);
      setSelectedStageId(null);
      setSelectedStepId(null);
    } else if (
      sourcePipeline &&
      draft &&
      sourcePipeline.id === draft.id &&
      !dirty &&
      sourcePipeline.updatedAt !== draft.updatedAt
    ) {
      setDraft(JSON.parse(JSON.stringify(sourcePipeline)));
    }
  }, [sourcePipeline, draft, dirty, activeBranch]);

  useEffect(() => {
    const requestedTab = searchParams.get('tab');
    const normalizedTab = requestedTab === 'yaml' ? 'jenkinsfile' : requestedTab;
    if (activeBranch) {
      if (
        normalizedTab === 'jenkinsfile' ||
        normalizedTab === 'logs' ||
        normalizedTab === 'sonarqube' ||
        normalizedTab === 'artifacts'
      ) {
        setStudioTab(normalizedTab);
      } else {
        setStudioTab('visual');
      }
      setSettingsSubTab('branch');
    } else {
      if (
        normalizedTab === 'jenkinsfile' ||
        normalizedTab === 'logs' ||
        normalizedTab === 'sonarqube' ||
        normalizedTab === 'artifacts' ||
        normalizedTab === 'settings'
      ) {
        setStudioTab(normalizedTab);
      } else {
        setStudioTab('visual');
      }
      setSettingsSubTab('general');
    }
    setDrawerMode(null);
    setSelectedStageId(null);
    setSelectedStepId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBranch, searchParams]);

  const getTaskConflictRecords = (
    task: NonNullable<typeof activePipelineTask>
  ): GeneratedJenkinsfileRecord[] => {
    const defaultPath =
      draft?.multibranchConfig?.defaultJenkinsfilePath ||
      draft?.singleBranchRepo?.jenkinsfilePath ||
      deriveJenkinsfilePath(draft?.applicationDirectory);
    const metaConflicts = (task.metadata?.conflicts as Array<{ branch?: string; jenkinsfile_path?: string }>) || [];
    if (metaConflicts.length > 0) {
      return metaConflicts
        .filter((c) => c.branch)
        .map((c) => ({
          branch: c.branch as string,
          jenkinsfilePath: c.jenkinsfile_path || defaultPath,
          content: '',
          contentHash: '',
          status: 'ConflictDetected' as const,
          conflictMessage: 'Existing Jenkinsfile detected in target GitHub branch.',
        }));
    }
    const metaBranches = (task.metadata?.conflict_branches as string[]) || [];
    const parsedFromError =
      metaBranches.length === 0 && task.error
        ? (task.error.match(/Existing Jenkinsfile detected on branch\(es\): ([^.]+)\./)?.[1] || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    const branches = metaBranches.length > 0 ? metaBranches : parsedFromError;
    return branches.map((br) => ({
      branch: br,
      jenkinsfilePath: defaultPath,
      content: '',
      contentHash: '',
      status: 'ConflictDetected' as const,
      conflictMessage: 'Existing Jenkinsfile detected in target GitHub branch.',
    }));
  };

  // Surface backend SSE conflict automatically
  useEffect(() => {
    if (
      activePipelineTask &&
      activePipelineTask.status === 'CONFLICT' &&
      activePipelineTask.id !== dismissedConflictTaskId &&
      draft &&
      conflictModalRecords.length === 0
    ) {
      const records = getTaskConflictRecords(activePipelineTask);
      if (records.length > 0) {
        setConflictModalRecords(records);
      }
    }
  }, [activePipelineTask, draft, conflictModalRecords.length, dismissedConflictTaskId]);

  const isMultibranch = Boolean(draft?.multibranchConfig);
  const isParentMultibranchView = Boolean(isMultibranch && !activeBranch);
  const isBranchWorkspace = Boolean(isMultibranch && activeBranch);

  const activeBranchCfg: BranchBuildConfig | undefined =
    draft && isBranchWorkspace && activeBranch
      ? draft.multibranchConfig?.branchConfigs[activeBranch]
      : undefined;

  const effectiveAppDir = useMemo(() => {
    if (!draft) return '.';
    if (
      isBranchWorkspace &&
      activeBranchCfg?.workingDirectory &&
      toRepoRelativeDir(activeBranchCfg.workingDirectory) !== '.'
    ) {
      return toRepoRelativeDir(activeBranchCfg.workingDirectory);
    }
    return toRepoRelativeDir(
      draft.applicationDirectory ||
        draft.multibranchConfig?.applicationDirectory ||
        draft.singleBranchRepo?.applicationDirectory ||
        './'
    );
  }, [draft, isBranchWorkspace, activeBranchCfg]);

  const singleBranchConflicts = useMemo(() => {
    if (!draft || isMultibranch) return [];
    const repoUrl = draft.singleBranchRepo?.repoUrl || draft.gitSource?.repoUrl || '';
    const branch =
      draft.singleBranch || draft.singleBranchRepo?.branch || draft.gitSource?.branch || 'main';
    const jfPath = normalizeJenkinsfilePath(
      draft.singleBranchRepo?.jenkinsfilePath ||
        draft.gitSource?.yamlPath ||
        deriveJenkinsfilePath(draft.applicationDirectory)
    );
    return findPipelineJenkinsfileConflicts(
      {
        excludePipelineId: draft.id,
        repoUrl,
        targets: [{ branch, jenkinsfilePath: jfPath }],
      },
      state.pipelines
    );
  }, [draft, isMultibranch, state.pipelines]);

  const activeStages: PipelineStage[] = useMemo(() => {
    if (!draft) return [];
    if (isBranchWorkspace) {
      return activeBranchCfg?.stages || [];
    }
    return draft.stages;
  }, [draft, isBranchWorkspace, activeBranchCfg]);

  // Execution History strictly scoped to the branch in Branch Workspace!
  const scopedExecutions = useMemo(() => {
    if (!draft) return [];
    return state.executions.filter((e) => {
      if (e.pipelineId !== draft.id) return false;
      if (isBranchWorkspace && activeBranch) {
        return e.branch === activeBranch;
      }
      return true;
    });
  }, [state.executions, draft, isBranchWorkspace, activeBranch]);

  if (!sourcePipeline || !draft) {
    return (
      <Layout breadcrumbs={[{ label: 'Pipelines', to: '/pipelines' }, { label: 'Not Found' }]}>
        <div className="p-10 text-center">
          <p className="text-sm text-[#64748B]">Pipeline not found.</p>
          <button
            type="button"
            onClick={() => navigate('/pipelines')}
            className="mt-4 px-4 py-2 rounded-md bg-[#0C3346] text-xs font-semibold text-white cursor-pointer"
          >
            Back to Pipelines
          </button>
        </div>
      </Layout>
    );
  }

  const effectivePreviewBranch =
    activeBranch ||
    draft.singleBranch ||
    draft.singleBranchRepo?.branch ||
    draft.gitSource?.branch ||
    'main';

  const syncDraft = (next: Pipeline) => {
    const mode = next.pipelineMode || (next.multibranchConfig ? 'Multibranch' : 'SingleBranch');
    const nextGenerated: Record<string, GeneratedJenkinsfileRecord> = {
      ...(next.generatedJenkinsfiles || {}),
    };
    if (mode === 'Multibranch' && next.multibranchConfig) {
      const branchesToRecalc =
        isBranchWorkspace && activeBranch
          ? [activeBranch]
          : next.multibranchConfig.selectedBranches || [];
      for (const br of branchesToRecalc) {
        const bCfg = next.multibranchConfig.branchConfigs[br];
        if (!bCfg) continue;
        const content = generateExecutableJenkinsfile(next, br);
        const existingRec = nextGenerated[br];
        nextGenerated[br] = {
          ...(existingRec || { status: 'Generated' as const }),
          branch: br,
          jenkinsfilePath:
            bCfg.jenkinsfilePath ||
            next.multibranchConfig.defaultJenkinsfilePath ||
            deriveJenkinsfilePath(next.applicationDirectory),
          content,
          contentHash: String(content.length),
          status: existingRec?.status || 'Generated',
        };
      }
    } else {
      const br =
        next.singleBranch ||
        next.singleBranchRepo?.branch ||
        next.gitSource?.branch ||
        'main';
      const content = generateExecutableJenkinsfile(next, br);
      const existingRec = nextGenerated[br];
      nextGenerated[br] = {
        ...(existingRec || { status: 'Generated' as const }),
        branch: br,
        jenkinsfilePath:
          next.singleBranchRepo?.jenkinsfilePath ||
          next.gitSource?.yamlPath ||
          deriveJenkinsfilePath(next.applicationDirectory),
        content,
        contentHash: String(content.length),
        status: existingRec?.status || 'Generated',
      };
    }
    setDraft({ ...next, generatedJenkinsfiles: nextGenerated });
    setDirty(true);
  };

  const updateActiveStages = (updater: (prevStages: PipelineStage[]) => PipelineStage[]) => {
    if (isBranchWorkspace && activeBranch && draft.multibranchConfig) {
      const mb = draft.multibranchConfig;
      const bCfg = mb.branchConfigs[activeBranch];
      if (!bCfg) return;
      const nextBranchStages = updater(bCfg.stages || []);
      syncDraft({
        ...draft,
        multibranchConfig: {
          ...mb,
          branchConfigs: {
            ...mb.branchConfigs,
            [activeBranch]: {
              ...bCfg,
              stages: nextBranchStages,
            },
          },
        },
      });
      return;
    }

    syncDraft({
      ...draft,
      stages: updater(draft.stages),
    });
  };

  const updateBranchConfig = (patch: Partial<BranchBuildConfig>) => {
    if (!isBranchWorkspace || !activeBranch || !draft.multibranchConfig) return;
    const mb = draft.multibranchConfig;
    const bCfg = mb.branchConfigs[activeBranch];
    if (!bCfg) return;
    syncDraft({
      ...draft,
      multibranchConfig: {
        ...mb,
        branchConfigs: {
          ...mb.branchConfigs,
          [activeBranch]: {
            ...bCfg,
            ...patch,
          },
        },
      },
    });
  };

  const handleSavePipeline = async (confirmedOverwriteBranches: string[] = []) => {
    const appDirErr = validateApplicationDirectory(draft.applicationDirectory);
    if (appDirErr) {
      addToast({ type: 'error', title: 'Invalid Application Directory', description: appDirErr });
      return;
    }
    if (!isMultibranch && singleBranchConflicts.length > 0) {
      const first = singleBranchConflicts[0];
      addToast({
        type: 'error',
        title: 'Jenkinsfile Path Conflict',
        description: `Path "${first.jenkinsfilePath}" on branch "${first.branch}" is already used by pipeline "${first.conflictingPipelineName}".`,
      });
      return;
    }
    const targetBranch = isBranchWorkspace ? activeBranch : undefined;
    setSavingProvision(true);
    try {
      const prov = await saveAndProvisionPipelineAsync(
        draft,
        confirmedOverwriteBranches,
        targetBranch
      );
      setDraft(prov.updatedPipeline);
      setDirty(false);
      if (prov.conflicts.length > 0) setConflictModalRecords(prov.conflicts);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Pipeline Save Failed',
        description: err?.message || 'Check Python runtime and step configuration.',
      });
    } finally {
      setSavingProvision(false);
    }
  };

  const handleTabSwitch = (nextTab: typeof studioTab) => {
    setStudioTab(nextTab);
  };

  const handleAddEmptyStage = (params: {
    type: StageType;
    name: string;
    identifier: string;
    description: string;
    tags: string[];
  }) => {
    const { parallelTargetId } = addStageModal;

    updateActiveStages((prevStages) => {
      let nextStages = [...prevStages];
      let pGroupId: string | undefined;

      if (parallelTargetId) {
        const target = nextStages.find(
          (s) => s.id === parallelTargetId || s.parallelGroupId === parallelTargetId
        );
        if (target) {
          pGroupId = target.parallelGroupId || createId('pstage');
          nextStages = nextStages.map((s) =>
            s.id === target.id
              ? { ...s, parallelGroupId: pGroupId, executionStrategy: 'Parallel' }
              : s
          );
        }
      }

      const newStage = createEmptyStage(
        params.type,
        params.name,
        params.identifier,
        params.description,
        pGroupId,
        params.tags
      );
      nextStages.push(newStage);
      return nextStages;
    });

    setDrawerMode(null);
    setSelectedStageId(null);
    setSelectedStepId(null);
  };

  const handleImportStagesFromTemplate = (
    importedStages: PipelineStage[],
    template: StageTemplate,
    mode: 'append' | 'replace' = 'append'
  ) => {
    const { parallelTargetId } = stageChoiceModal;
    const baseAwsDefaults = draft.infraAwsDefaults || draft.multibranchConfig?.infraAwsDefaults;
    const effectiveAwsDefaults = activeBranchCfg
      ? {
          awsAuthMode:
            activeBranchCfg.awsAuthMode ||
            baseAwsDefaults?.awsAuthMode ||
            'jenkins_aws_credentials',
          awsConnectorRef:
            activeBranchCfg.awsConnectorRef ?? baseAwsDefaults?.awsConnectorRef,
          awsCredentialsId:
            activeBranchCfg.awsCredentialsId ?? baseAwsDefaults?.awsCredentialsId,
          awsSecretRef:
            activeBranchCfg.awsSecretRef ?? baseAwsDefaults?.awsSecretRef,
          awsRegion: activeBranchCfg.awsRegion || baseAwsDefaults?.awsRegion,
          workingDirectory:
            activeBranchCfg.workingDirectory || baseAwsDefaults?.workingDirectory,
          varFileMode: activeBranchCfg.varFileMode || baseAwsDefaults?.varFileMode,
          varFile:
            activeBranchCfg.varFile !== undefined
              ? activeBranchCfg.varFile
              : baseAwsDefaults?.varFile,
          autoLoadedVarFiles:
            activeBranchCfg.autoLoadedVarFiles ?? baseAwsDefaults?.autoLoadedVarFiles,
          selectedVarFiles:
            activeBranchCfg.selectedVarFiles ?? baseAwsDefaults?.selectedVarFiles,
          runtimeVars:
            activeBranchCfg.runtimeVars ?? baseAwsDefaults?.runtimeVars,
          planOutFile:
            activeBranchCfg.planOutFile || baseAwsDefaults?.planOutFile,
        }
      : baseAwsDefaults;
    const repoContext = {
      repoUrl:
        draft.singleBranchRepo?.repoUrl ||
        draft.multibranchConfig?.repoUrl ||
        draft.gitSource?.repoUrl,
      branch: effectivePreviewBranch,
    };

    let stagesToInsert =
      draft.applicationType === 'Infrastructure'
        ? importedStages.map((st) => ({
            ...st,
            steps: st.steps.map((step) =>
              applyInfraDefaultsToStep(step, effectiveAwsDefaults, repoContext)
            ),
          }))
        : importedStages.map((st) => ({
            ...st,
            steps: st.steps.map((step) => applyAppDirDefaultsToStep(step, effectiveAppDir)),
          }));

    updateActiveStages((prevStages) => {
      if (mode === 'replace') {
        return stagesToInsert;
      }

      let nextStages = [...prevStages];
      if (parallelTargetId && stagesToInsert.length === 1) {
        const target = nextStages.find(
          (s) => s.id === parallelTargetId || s.parallelGroupId === parallelTargetId
        );
        if (target) {
          const pGroupId = target.parallelGroupId || createId('pstage');
          nextStages = nextStages.map((s) =>
            s.id === target.id
              ? { ...s, parallelGroupId: pGroupId, executionStrategy: 'Parallel' }
              : s
          );
          stagesToInsert = [
            {
              ...stagesToInsert[0],
              parallelGroupId: pGroupId,
              executionStrategy: 'Parallel',
            },
          ];
        }
      }

      return [...nextStages, ...stagesToInsert];
    });

    setDrawerMode(null);
    setSelectedStageId(stagesToInsert[0]?.id || null);
    setSelectedStepId(null);
    addToast({
      type: 'success',
      title: `Imported "${template.name}"`,
      description: `${importedStages.length} independent stage(s) populated into ${effectivePreviewBranch}.`,
    });
  };

  const handleRenameStage = (stageId: string, newName: string) => {
    updateActiveStages((prev) =>
      prev.map((s) => (s.id === stageId ? { ...s, name: newName } : s))
    );
  };

  const handleDuplicateStage = (stageId: string) => {
    updateActiveStages((prev) => {
      const idx = prev.findIndex((s) => s.id === stageId);
      if (idx < 0) return prev;
      const source = prev[idx];
      const clonedStage: PipelineStage = {
        ...JSON.parse(JSON.stringify(source)),
        id: createId('stage'),
        name: `${source.name} (Copy)`,
        identifier: `${source.identifier}_copy_${Math.random().toString(36).slice(2, 5)}`,
        parallelGroupId: undefined,
        steps: source.steps.map((st) => ({
          ...JSON.parse(JSON.stringify(st)),
          id: createId('step'),
          identifier: `${st.identifier}_copy_${Math.random().toString(36).slice(2, 5)}`,
        })),
      };
      const next = [...prev];
      next.splice(idx + 1, 0, clonedStage);
      addToast({ type: 'success', title: 'Stage Duplicated', description: clonedStage.name });
      return next;
    });
  };

  const handleDeleteStage = (stageId: string) => {
    updateActiveStages((prev) => prev.filter((s) => s.id !== stageId));
    if (selectedStageId === stageId) {
      setDrawerMode(null);
      setSelectedStageId(null);
      setSelectedStepId(null);
    }
  };

  const handleMoveStage = (stageId: string, dir: -1 | 1) => {
    updateActiveStages((prev) => {
      const idx = prev.findIndex((s) => s.id === stageId);
      const targetIdx = idx + dir;
      if (idx < 0 || targetIdx < 0 || targetIdx >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[targetIdx]] = [next[targetIdx], next[idx]];
      return next;
    });
  };

  const handleReorderStages = (fromStageId: string, toStageId: string) => {
    updateActiveStages((prev) => {
      const next = [...prev];
      const fromIdx = next.findIndex((s) => s.id === fromStageId);
      const toIdx = next.findIndex((s) => s.id === toStageId);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return prev;
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  };

  const appendStepToStage = (
    st: PipelineStage,
    newStep: PipelineStep,
    parallelWithStepId?: string
  ): PipelineStage => {
    let steps = [...st.steps];
    if (parallelWithStepId) {
      const target = steps.find((s) => s.id === parallelWithStepId);
      const pgId = target?.parallelGroupId || createId('pstep');
      steps = steps.map((s) =>
        s.id === parallelWithStepId ? { ...s, parallelGroupId: pgId } : s
      );
      newStep.parallelGroupId = pgId;
    }
    steps.push(newStep);
    return { ...st, steps };
  };

  const handleAddStep = (stepType: StepType) => {
    const { stageId, parallelWithStepId } = addStepModal;
    const rawStep = createStepFromCatalog(stepType);
    const withInfra = applyInfraDefaultsToStep(
      rawStep,
      draft.infraAwsDefaults || draft.multibranchConfig?.infraAwsDefaults,
      {
        repoUrl:
          draft.singleBranchRepo?.repoUrl ||
          draft.multibranchConfig?.repoUrl ||
          draft.gitSource?.repoUrl,
        branch: effectivePreviewBranch,
      }
    );
    const newStep =
      draft.applicationType === 'Infrastructure'
        ? withInfra
        : applyAppDirDefaultsToStep(withInfra, effectiveAppDir);
    updateActiveStages((prev) =>
      prev.map((st) =>
        st.id === stageId ? appendStepToStage(st, newStep, parallelWithStepId) : st
      )
    );
    setAddStepModal({ open: false, stageId: '' });
    setSelectedStageId(stageId);
    setSelectedStepId(newStep.id);
    setDrawerMode('step');
  };

  const handleDuplicateStep = (stageId: string, stepId: string) => {
    updateActiveStages((prev) =>
      prev.map((st) => {
        if (st.id !== stageId) return st;
        const idx = st.steps.findIndex((s) => s.id === stepId);
        if (idx < 0) return st;
        const source = st.steps[idx];
        const copy: PipelineStep = {
          ...JSON.parse(JSON.stringify(source)),
          id: createId('step'),
          name: `${source.name} (Copy)`,
          identifier: `${source.identifier}_copy_${Math.random().toString(36).slice(2, 5)}`,
          parallelGroupId: undefined,
        };
        const steps = [...st.steps];
        steps.splice(idx + 1, 0, copy);
        return { ...st, steps };
      })
    );
  };

  const handleDeleteStep = (stageId: string, stepId: string) => {
    updateActiveStages((prev) =>
      prev.map((st) =>
        st.id === stageId ? { ...st, steps: st.steps.filter((s) => s.id !== stepId) } : st
      )
    );
    if (selectedStepId === stepId) {
      setDrawerMode(null);
      setSelectedStepId(null);
    }
  };

  const handleReorderSteps = (stageId: string, fromStepId: string, toStepId: string) => {
    updateActiveStages((prev) =>
      prev.map((st) => {
        if (st.id !== stageId) return st;
        const list = [...st.steps];
        const fromIdx = list.findIndex((s) => s.id === fromStepId);
        const toIdx = list.findIndex((s) => s.id === toStepId);
        if (fromIdx < 0 || toIdx < 0) return st;
        const [moved] = list.splice(fromIdx, 1);
        list.splice(toIdx, 0, moved);
        return { ...st, steps: list };
      })
    );
  };

  const activeStage = activeStages.find((s) => s.id === selectedStageId) || null;
  const activeStep = activeStage?.steps.find((s) => s.id === selectedStepId) || null;
  const stepModalStageType: StageType =
    activeStages.find((s) => s.id === addStepModal.stageId)?.type || 'Build';

  // scopedExecutions moved cleanly above early return to satisfy React Hooks ordering


  const repoDisplayName = extractRepoDisplayName(
    draft.multibranchConfig?.repoUrl || draft.singleBranchRepo?.repoUrl || draft.gitSource?.repoUrl,
    draft.name
  );

  const breadcrumbs = isBranchWorkspace
    ? [
        { label: 'Multibranch Pipeline', to: '/pipelines' },
        { label: repoDisplayName, to: `/studio/${draft.id}` },
        { label: activeBranch! },
      ]
    : isParentMultibranchView
    ? [
        { label: activeProject.name, to: '/' },
        { label: 'Multibranch Pipeline', to: '/pipelines' },
        { label: repoDisplayName },
      ]
    : [
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Pipelines', to: '/pipelines' },
        { label: draft.name },
      ];

  const nexusConnectors = state.connectors.filter((c) => c.type === 'Nexus');

  return (
    <Layout
      noPadding
      breadcrumbs={breadcrumbs}
      headerActions={
        isParentMultibranchView ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setResourceModal({ open: true, tab: 'connectors' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer whitespace-nowrap"
            >
              <PlugZap className="w-3.5 h-3.5 text-[#0C3346]" />
              <span>Resources</span>
            </button>

            <button
              type="button"
              onClick={() => navigate('/stage-templates')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer whitespace-nowrap"
            >
              <BookTemplate className="w-3.5 h-3.5 text-[#0C3346]" />
              <span>Stage Template Library</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            {isBranchWorkspace && (
              <button
                type="button"
                onClick={() => navigate(`/studio/${draft.id}`)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5 text-[#0C3346]" />
                <span>All Branches</span>
              </button>
            )}

            <span className="hidden xl:inline-flex items-center gap-1.5 text-[11px] text-[#64748B] mr-1">
              {dirty ? (
                <span className="text-amber-700">Unsaved changes</span>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Saved {formatRelativeTime(draft.lastSavedAt)}</span>
                </>
              )}
            </span>

            <button
              type="button"
              onClick={() => setImportTemplateModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer whitespace-nowrap"
            >
              <BookTemplate className="w-3.5 h-3.5 text-[#0C3346]" />
              <span>Stage Templates</span>
            </button>

            <button
              type="button"
              onClick={() => setResourceModal({ open: true, tab: 'connectors' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer whitespace-nowrap"
            >
              <PlugZap className="w-3.5 h-3.5 text-[#0C3346]" />
              <span>Resources</span>
            </button>

            <button
              type="button"
              onClick={() => handleTabSwitch(studioTab === 'jenkinsfile' ? 'visual' : 'jenkinsfile')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer whitespace-nowrap"
            >
              {studioTab === 'jenkinsfile' ? <Eye className="w-3.5 h-3.5" /> : <Code2 className="w-3.5 h-3.5" />}
              <span>{studioTab === 'jenkinsfile' ? 'Visual View' : 'Jenkinsfile'}</span>
            </button>

            <button
              type="button"
              disabled={savingProvision}
              onClick={() => void handleSavePipeline()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] disabled:opacity-60 text-xs font-semibold text-[#0C3346] cursor-pointer"
            >
              <Save className="w-3.5 h-3.5 text-[#0C3346]" />
              <span>{savingProvision ? 'Provisioning...' : 'Save'}</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                if (dirty) {
                  setSavingProvision(true);
                  try {
                    const prov = await saveAndProvisionPipelineAsync(
                      draft,
                      [],
                      isBranchWorkspace ? activeBranch : undefined
                    );
                    setDraft(prov.updatedPipeline);
                    setDirty(false);
                    openRunModal(prov.updatedPipeline, activeBranch);
                  } catch (err: any) {
                    addToast({
                      type: 'error',
                      title: 'Pipeline Validation Failed',
                      description: err?.message || 'Unable to provision pipeline before running.',
                    });
                  } finally {
                    setSavingProvision(false);
                  }
                  return;
                }
                openRunModal(draft, activeBranch);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Run</span>
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setMoreMenuOpen((v) => !v)}
                className="p-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[#475569] hover:text-[#0C3346] cursor-pointer"
                aria-label="More Actions"
              >
                <MoreVertical className="w-4 h-4" />
              </button>
              {moreMenuOpen && (
                <div className="absolute right-0 top-9 z-40 w-48 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] shadow-xl py-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      const cloned = clonePipeline(draft.id);
                      if (cloned) navigate(`/studio/${cloned.id}`);
                    }}
                    className="w-full px-3 py-2 text-left text-xs text-[#0F2433] hover:bg-[#EDF2F7] flex items-center gap-2"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Clone Pipeline</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      savePipelineAsTemplate(
                        draft,
                        draft.pipelineType === 'CI'
                          ? 'CI'
                          : draft.pipelineType === 'CD'
                          ? 'CD'
                          : 'CI/CD'
                      );
                    }}
                    className="w-full px-3 py-2 text-left text-xs text-[#0F2433] hover:bg-[#EDF2F7] flex items-center gap-2"
                  >
                    <BookmarkPlus className="w-3.5 h-3.5" />
                    <span>Save as Template</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      downloadTextFile(
                        `Jenkinsfile${activeBranch ? `-${activeBranch.replace(/\//g, '-')}` : ''}`,
                        generateExecutableJenkinsfile(draft, effectivePreviewBranch),
                        'text/plain'
                      );
                    }}
                    className="w-full px-3 py-2 text-left text-xs text-[#0F2433] hover:bg-[#EDF2F7] flex items-center gap-2"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export Jenkinsfile</span>
                  </button>
                  <div className="my-1 border-t border-[#CBD5E1]" />
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      deletePipeline(draft.id);
                      navigate('/pipelines');
                    }}
                    className="w-full px-3 py-2 text-left text-xs text-rose-700 hover:bg-rose-50 flex items-center gap-2"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Pipeline</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )
      }
    >
      {/* Real-time Backend Pipeline Provisioning / PR / Conflict Banner */}
      {(activePipelineTask && activePipelineTask.pipeline_id === draft.id) && (
        <div className="px-6 py-3 border-b border-[#CBD5E1] bg-white space-y-2 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 text-xs">
              <span className="font-semibold text-[#0C3346]">
                Pipeline Provisioning ({activePipelineTask.status})
              </span>
              <span className="font-mono text-[#0C3346]">{activePipelineTask.current_step}</span>
              {activePipelineTask.metadata?.pull_request_url && (
                <a
                  href={activePipelineTask.metadata.pull_request_url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-semibold text-emerald-700 hover:underline"
                >
                  View Pull Request →
                </a>
              )}
            </div>
            <div className="flex items-center gap-2">
              {activePipelineTask.status === 'FAILED' && (
                <button
                  type="button"
                  onClick={() => void retryActivePipelineTask([])}
                  className="px-2.5 py-1 rounded bg-[#0C3346] hover:bg-[#134760] text-[11px] font-semibold text-white cursor-pointer"
                >
                  Retry Task
                </button>
              )}
              {activePipelineTask.status === 'CONFLICT' && (
                <button
                  type="button"
                  onClick={() => {
                    const records = getTaskConflictRecords(activePipelineTask);
                    if (records.length > 0) {
                      setConflictModalRecords(records);
                    } else {
                      const targetBr =
                        activeBranch ||
                        draft.singleBranch ||
                        draft.singleBranchRepo?.branch ||
                        'main';
                      void retryActivePipelineTask([targetBr]);
                    }
                  }}
                  className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-[11px] font-semibold text-white cursor-pointer"
                >
                  Confirm Overwrite &amp; Push
                </button>
              )}
              <button
                type="button"
                onClick={dismissPipelineTask}
                className="px-2 py-1 rounded border border-[#CBD5E1] text-[11px] text-[#475569] hover:text-[#0C3346] cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>

          {activePipelineTask.steps.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {activePipelineTask.steps.map((st) => (
                <span
                  key={st.key}
                  title={st.message || st.label}
                  className={`px-2 py-0.5 rounded text-[11px] border font-medium ${
                    st.status === 'SUCCEEDED'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : st.status === 'FAILED'
                      ? 'border-rose-200 bg-rose-50 text-rose-700'
                      : st.status === 'RUNNING'
                      ? 'border-[#0C3346]/40 bg-[#EBF2F7] text-[#0C3346]'
                      : 'border-[#CBD5E1] bg-[#F8FAFC] text-[#64748B]'
                  }`}
                >
                  {st.label}
                </span>
              ))}
            </div>
          )}

          {activePipelineTask.error && (
            <div className="text-xs text-rose-700 font-mono">{activePipelineTask.error}</div>
          )}
        </div>
      )}

      {draft.pullRequestUrl && (!activePipelineTask || activePipelineTask.pipeline_id !== draft.id) && (
        <div className="px-6 py-2.5 border-b border-emerald-200 bg-emerald-50 flex items-center justify-between text-xs shrink-0">
          <span className="text-emerald-700">
            Protected branch Jenkinsfile change opened as a GitHub Pull Request for review.
          </span>
          <a
            href={draft.pullRequestUrl}
            target="_blank"
            rel="noreferrer"
            className="font-semibold text-emerald-700 hover:underline"
          >
            Open Pull Request →
          </a>
        </div>
      )}

      {/* Parent Multibranch Job View (/studio/:id) */}
      {isParentMultibranchView ? (
        <MultibranchParentView
          pipeline={draft}
          jenkinsJob={(state.jenkinsJobs || []).find((j) => j.pipelineId === draft.id)}
          executions={state.executions}
          stageTemplates={state.stageTemplates || []}
          onOpenBranch={(branchName) => {
            const encoded = encodeURIComponent(branchName);
            navigate(`/studio/${draft.id}/branch/${encoded}`);
          }}
          onRunBranch={(branchName) => openRunModal(draft, branchName)}
          onScanBranches={(simBranch) => reindexMultibranchPipeline(draft.id, simBranch)}
          onConfirmOverwrite={(branches) => void handleSavePipeline(branches)}
          onOpenTemplateLibrary={() => navigate('/stage-templates')}
          onUpdateBranchConfig={async (branchName, patch) => {
            if (!draft.multibranchConfig) return;
            const bCfg = draft.multibranchConfig.branchConfigs[branchName];
            if (!bCfg) return;
            const mergedCfg = { ...bCfg, ...patch };
            const syncedStages =
              draft.applicationType === 'Infrastructure' && mergedCfg.stages.length > 0
                ? mergedCfg.stages.map((st) => ({
                    ...st,
                    steps: st.steps.map((step) =>
                      applyInfraDefaultsToStep(
                        step,
                        {
                          awsAuthMode:
                            mergedCfg.awsAuthMode ||
                            draft.multibranchConfig?.infraAwsDefaults?.awsAuthMode ||
                            'jenkins_aws_credentials',
                          awsConnectorRef:
                            mergedCfg.awsConnectorRef ??
                            draft.multibranchConfig?.infraAwsDefaults?.awsConnectorRef,
                          awsCredentialsId:
                            mergedCfg.awsCredentialsId ??
                            draft.multibranchConfig?.infraAwsDefaults?.awsCredentialsId,
                          awsRegion:
                            mergedCfg.awsRegion ||
                            draft.multibranchConfig?.infraAwsDefaults?.awsRegion,
                          workingDirectory: mergedCfg.workingDirectory,
                          varFileMode: mergedCfg.varFileMode,
                          varFile: mergedCfg.varFile,
                          autoLoadedVarFiles: mergedCfg.autoLoadedVarFiles,
                          selectedVarFiles: mergedCfg.selectedVarFiles,
                          runtimeVars: mergedCfg.runtimeVars,
                          planOutFile: mergedCfg.planOutFile,
                        },
                        {
                          repoUrl: draft.multibranchConfig?.repoUrl,
                          branch: branchName,
                        }
                      )
                    ),
                  }))
                : mergedCfg.stages;
            const nextPipeline: Pipeline = {
              ...draft,
              multibranchConfig: {
                ...draft.multibranchConfig,
                branchConfigs: {
                  ...draft.multibranchConfig.branchConfigs,
                  [branchName]: {
                    ...mergedCfg,
                    stages: syncedStages,
                  },
                },
              },
            };
            const prov = await saveAndProvisionPipelineAsync(nextPipeline, [], branchName);
            setDraft(prov.updatedPipeline);
            setDirty(false);
          }}
        />
      ) : (
        <>
          {/* Studio Sub-Header Tabs (Single Branch or Dedicated Branch Workspace) */}
          <div className="px-6 border-b border-[#DCE4EC] bg-white flex items-center justify-between gap-4 shrink-0 overflow-x-auto">
            <div className="flex items-center gap-6">
              {(isBranchWorkspace
                ? draft.applicationType === 'Infrastructure'
                  ? [
                      { id: 'visual', label: 'Visual', Icon: Eye },
                      { id: 'jenkinsfile', label: 'Jenkinsfile', Icon: Code2 },
                      { id: 'logs', label: 'Logs', Icon: Terminal },
                    ]
                  : [
                      { id: 'visual', label: 'Visual', Icon: Eye },
                      { id: 'jenkinsfile', label: 'Jenkinsfile', Icon: Code2 },
                      { id: 'logs', label: 'Logs', Icon: Terminal },
                      { id: 'sonarqube', label: 'SonarQube Results', Icon: ShieldCheck },
                      { id: 'artifacts', label: 'Artifacts', Icon: Package },
                    ]
                : draft.applicationType === 'Infrastructure'
                ? [
                    { id: 'visual', label: 'Visual', Icon: Eye },
                    { id: 'jenkinsfile', label: 'Jenkinsfile', Icon: Code2 },
                    { id: 'logs', label: 'Logs', Icon: Terminal },
                    { id: 'settings', label: 'Settings', Icon: Settings },
                  ]
                : [
                    { id: 'visual', label: 'Visual', Icon: Eye },
                    { id: 'jenkinsfile', label: 'Jenkinsfile', Icon: Code2 },
                    { id: 'logs', label: 'Logs', Icon: Terminal },
                    { id: 'sonarqube', label: 'SonarQube Results', Icon: ShieldCheck },
                    { id: 'artifacts', label: 'Artifacts', Icon: Package },
                    { id: 'settings', label: 'Settings', Icon: Settings },
                  ]
              ).map((t) => {
                const Icon = t.Icon;
                const active = studioTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => handleTabSwitch(t.id as any)}
                    className={`py-3 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                      active
                        ? 'border-[#0C3346] text-[#0C3346]'
                        : 'border-transparent text-[#64748B] hover:text-[#0C3346]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Detected Build Metadata Strip */}
            <div className="hidden md:flex items-center gap-2 text-[11px] text-[#64748B] font-mono">
              {isBranchWorkspace && activeBranchCfg ? (
                draft.applicationType === 'Infrastructure' ? (
                  <>
                    <span className="inline-flex items-center gap-1 text-[#0C3346]">
                      <GitBranch className="w-3 h-3" />
                      <span>{activeBranch}</span>
                    </span>
                    <span>·</span>
                    <span className="text-[#0F2433]">
                      {(draft.infraProvider || draft.multibranchConfig?.infraProvider || 'Terraform') === 'Terraform'
                        ? '*.tf (HCL)'
                        : 'template.yaml'}
                    </span>
                    <span>·</span>
                    <span className="text-emerald-700">
                      {draft.infraProvider || draft.multibranchConfig?.infraProvider || 'Terraform'}
                    </span>
                    <span>·</span>
                    <span>{activeBranchCfg.deploymentEnvironment}</span>
                    <span>·</span>
                    <span>{activeStages.length} Stage(s)</span>
                  </>
                ) : (
                  <>
                    <span className="inline-flex items-center gap-1 text-[#0C3346]">
                      <GitBranch className="w-3 h-3" />
                      <span>{activeBranch}</span>
                    </span>
                    <span>·</span>
                    <span className="text-[#0F2433]">
                      {activeBranchCfg.detectedBuildFile ||
                        getBuildFileForTool(activeBranchCfg.language, activeBranchCfg.buildTool)}
                    </span>
                    <span>·</span>
                    <span className="text-emerald-700">
                      {activeBranchCfg.language} / {activeBranchCfg.buildTool} /{' '}
                      {activeBranchCfg.language === 'Java'
                        ? `JDK ${activeBranchCfg.runtimeVersion}`
                        : activeBranchCfg.runtimeVersion}
                    </span>
                    <span>·</span>
                    <span>{activeBranchCfg.deploymentEnvironment}</span>
                    <span>·</span>
                    <span>{activeStages.length} Stage(s)</span>
                  </>
                )
              ) : (
                <>
                  <span className="text-[#0C3346]">
                    {APPLICATION_TYPE_METADATA[draft.applicationType || 'WebApplication'].studioTitle}
                  </span>
                  {draft.applicationType === 'Infrastructure' && (
                    <>
                      <span>·</span>
                      <span className="text-emerald-700">
                        {draft.infraProvider || draft.multibranchConfig?.infraProvider || 'Terraform'}
                      </span>
                    </>
                  )}
                  {draft.singleBranch && (
                    <>
                      <span>·</span>
                      <span>Branch: {draft.singleBranch}</span>
                    </>
                  )}
                  {effectiveAppDir !== '.' && (
                    <>
                      <span>·</span>
                      <span>Dir: {effectiveAppDir}</span>
                    </>
                  )}
                  <span>·</span>
                  <span>{activeStages.length} Stages</span>
                  <span>·</span>
                  <span>{activeStages.reduce((acc, s) => acc + s.steps.length, 0)} Steps</span>
                  <span>·</span>
                  <span>{draft.store} Store</span>
                </>
              )}
            </div>
          </div>

          {/* Branch Workspace Build Summary Banner */}
          {isBranchWorkspace && activeBranchCfg && studioTab === 'visual' && (
            <div className="px-6 py-2 border-b border-[#DCE4EC] bg-[#F4F7FA] flex flex-wrap items-center justify-between gap-3 text-xs">
              {draft.applicationType === 'Infrastructure' ? (
                <div className="flex flex-wrap items-center gap-4 text-[#475569]">
                  <span>
                    IaC Engine:{' '}
                    <code className="text-emerald-700 font-mono">
                      {draft.infraProvider || draft.multibranchConfig?.infraProvider || 'Terraform'}
                    </code>
                  </span>
                  <span>
                    Template:{' '}
                    <code className="text-[#0C3346] font-mono">
                      {(draft.infraProvider || draft.multibranchConfig?.infraProvider || 'Terraform') === 'Terraform'
                        ? 'main.tf / *.tf'
                        : 'template.yaml'}
                    </code>
                  </span>
                  <span>
                    Flow:{' '}
                    <code className="text-[#0C3346] font-mono">
                      {(draft.infraProvider || draft.multibranchConfig?.infraProvider || 'Terraform') === 'Terraform'
                        ? 'fmt -> validate -> scan -> plan -> approve -> apply'
                        : 'validate -> package -> scan -> changeset -> approve -> deploy'}
                    </code>
                  </span>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-4 text-[#475569]">
                  <span>
                    Detected File:{' '}
                    <code className="text-[#0C3346] font-mono">
                      {activeBranchCfg.detectedBuildFile ||
                        getBuildFileForTool(activeBranchCfg.language, activeBranchCfg.buildTool)}
                    </code>
                  </span>
                  <span>
                    Build:{' '}
                    <code className="text-[#0C3346] font-mono">{activeBranchCfg.buildCommand}</code>
                  </span>
                  <span>
                    Test:{' '}
                    <code className="text-[#0F2433] font-mono">{activeBranchCfg.testCommand}</code>
                  </span>
                </div>
              )}
              <span className="text-[11px] font-mono text-[#64748B]">
                Env: <span className="text-[#0F2433]">{activeBranchCfg.deploymentEnvironment}</span>
              </span>
            </div>
          )}

          {/* Missing Branch Guard */}
          {isBranchWorkspace && !activeBranchCfg ? (
            <div className="flex-1 flex items-center justify-center p-10">
              <div className="text-center space-y-3">
                <p className="text-sm text-[#64748B]">
                  Branch "{activeBranch}" is not currently onboarded in this Multibranch Pipeline.
                </p>
                <button
                  type="button"
                  onClick={() => navigate(`/studio/${draft.id}`)}
                  className="px-4 py-2 rounded-md bg-[#0C3346] text-xs font-semibold text-white cursor-pointer"
                >
                  Back to Branch Jobs List
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Visual Tab */}
              {studioTab === 'visual' && (
                <div className="flex-1 flex min-h-0 overflow-hidden">
                  <PipelineCanvas
                    pipeline={draft}
                    stagesOverride={activeStages}
                    stageTemplates={state.stageTemplates || []}
                    emptyDescription={
                      draft.applicationType === 'Infrastructure'
                        ? (draft.infraProvider ||
                            draft.multibranchConfig?.infraProvider ||
                            'Terraform') === 'CloudFormation'
                          ? 'Add CloudFormation stages stage-by-stage (Source Control, Validate, Package, IaC Security, Change Set, Approval, Deploy) or import a saved Infrastructure Stage Template.'
                          : 'Add Terraform stages stage-by-stage (Source Control, Format, Validate, IaC Security, Plan, Approval, Apply, Destroy) or import a saved Infrastructure Stage Template.'
                        : undefined
                    }
                    selectedStageId={selectedStageId}
                    selectedStepId={selectedStepId}
                    onSelectStage={(stage) => {
                      setSelectedStageId(stage.id);
                      setSelectedStepId(null);
                      setDrawerMode('stage');
                    }}
                    onSelectStep={(stage, step) => {
                      setSelectedStageId(stage.id);
                      setSelectedStepId(step.id);
                      setDrawerMode('step');
                    }}
                    onOpenAddStage={(parallelTargetId) =>
                      setStageChoiceModal({ open: true, parallelTargetId })
                    }
                    onRenameStage={handleRenameStage}
                    onDuplicateStage={handleDuplicateStage}
                    onDeleteStage={handleDeleteStage}
                    onMoveStage={handleMoveStage}
                    onReorderStages={handleReorderStages}
                    onOpenAddStep={(stageId, parallelWithStepId) =>
                      setAddStepModal({
                        open: true,
                        stageId,
                        parallelWithStepId,
                      })
                    }
                    onDuplicateStep={handleDuplicateStep}
                    onDeleteStep={handleDeleteStep}
                    onReorderSteps={handleReorderSteps}
                    onSaveStageAsTemplate={(stage) => setSaveAsTemplateStage(stage)}
                  />

                  <ConfigurationDrawer
                    mode={drawerMode}
                    stage={activeStage}
                    step={activeStep}
                    pipeline={draft}
                    activeBranch={effectivePreviewBranch}
                    stages={activeStages}
                    pipelineRepoContext={{
                      repoUrl:
                        draft.multibranchConfig?.repoUrl ||
                        draft.singleBranchRepo?.repoUrl ||
                        draft.gitSource?.repoUrl,
                      branch: effectivePreviewBranch,
                      githubConnectionId:
                        draft.githubConnectionId ||
                        draft.multibranchConfig?.githubConnectionId ||
                        draft.singleBranchRepo?.githubConnectionId,
                    }}
                    onClose={() => {
                      setDrawerMode(null);
                      setSelectedStepId(null);
                    }}
                    onOpenResources={(tab) => setResourceModal({ open: true, tab })}
                    onSaveStage={(updatedStage) => {
                      updateActiveStages((prev) =>
                        prev.map((s) => (s.id === updatedStage.id ? updatedStage : s))
                      );
                      addToast({
                        type: 'success',
                        title: 'Stage Updated',
                        description: updatedStage.name,
                      });
                    }}
                    onSaveStep={(stageId, updatedStep) => {
                      updateActiveStages((prev) =>
                        prev.map((st) =>
                          st.id === stageId
                            ? {
                                ...st,
                                steps: st.steps.map((s) =>
                                  s.id === updatedStep.id ? updatedStep : s
                                ),
                              }
                            : st
                        )
                      );
                      addToast({
                        type: 'success',
                        title: 'Step Updated',
                        description: updatedStep.name,
                      });
                    }}
                  />
                </div>
              )}

              {/* Jenkinsfile Tab (Strictly scoped to active branch in Branch Workspace) */}
              {studioTab === 'jenkinsfile' && (
                <div className="flex-1 overflow-y-auto p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#0F2433]">
                      <Code2 className="w-4 h-4 text-[#0C3346]" />
                      <span>Generated Jenkinsfile</span>
                    </div>

                    <div className="flex items-center gap-3 text-xs">
                      <span className="font-mono text-[#0C3346]">
                        Branch: {effectivePreviewBranch}
                      </span>
                      <span className="text-[#64748B] font-mono">
                        Auto-generated from {effectivePreviewBranch} stages (read-only)
                      </span>
                    </div>
                  </div>

                  <YAMLCodeEditor
                    key={`jf-${effectivePreviewBranch}-${provisionedNexusUrl}`}
                    value={generateExecutableJenkinsfile(draft, effectivePreviewBranch)}
                    onChange={() => {}}
                    onValidate={() => ({ valid: true, errors: [] })}
                    language="groovy"
                    readOnly
                    filename={
                      activeBranchCfg?.jenkinsfilePath ||
                      draft.singleBranchRepo?.jenkinsfilePath ||
                      'Jenkinsfile'
                    }
                  />
                </div>
              )}


              {/* Logs Tab (Live Jenkins builds & console output for Save / GitHub push / Run) */}
              {studioTab === 'logs' && (
                <BranchLogsTab
                  pipelineId={draft.id}
                  backendSynced={draft.backendSynced}
                  branchName={activeBranch || draft.singleBranchRepo?.branch || 'main'}
                  executions={scopedExecutions}
                  refreshSignal={`${activePipelineTask?.id || ''}:${activePipelineTask?.status || ''}:${draft.updatedAt || ''}`}
                  onRunBranch={() => openRunModal(draft, activeBranch)}
                />
              )}

              {/* SonarQube Results Tab (Single-Branch & Multibranch Branch Workspace) */}
              {((isBranchWorkspace && activeBranch) || !isMultibranch) &&
                draft.applicationType !== 'Infrastructure' &&
                studioTab === 'sonarqube' && (
                  <BranchSonarQubeTab
                    pipelineId={draft.id}
                    pipelineMode={draft.pipelineMode || (isMultibranch ? 'Multibranch' : 'SingleBranch')}
                    backendSynced={draft.backendSynced}
                    branchName={
                      activeBranch ||
                      draft.singleBranchRepo?.branch ||
                      draft.singleBranch ||
                      draft.gitSource?.branch ||
                      'main'
                    }
                    executions={scopedExecutions}
                    pipelineStages={activeStages}
                    sonarTool={sonarTool}
                    refreshSignal={`${activePipelineTask?.id || ''}:${activePipelineTask?.status || ''}:${draft.updatedAt || ''}`}
                    onRunBranch={() => openRunModal(draft, activeBranch)}
                    onNavigateToExecution={(execId) => navigate(`/executions/${execId}`)}
                  />
                )}

              {/* Artifacts Tab (Single-Branch & Multibranch Branch Workspace) */}
              {((isBranchWorkspace && activeBranch) || !isMultibranch) &&
                draft.applicationType !== 'Infrastructure' &&
                studioTab === 'artifacts' && (
                  <BranchArtifactsTab
                    branchName={
                      activeBranch ||
                      draft.singleBranchRepo?.branch ||
                      draft.singleBranch ||
                      draft.gitSource?.branch ||
                      'main'
                    }
                    pipelineId={draft.id}
                    executions={scopedExecutions}
                    globalArtifacts={state.artifacts}
                    onNavigateToExecution={(execId) => navigate(`/executions/${execId}`)}
                  />
                )}

              {/* Settings Tab (Single Branch Pipelines only) */}
              {!isBranchWorkspace && studioTab === 'settings' && (
                <div className="flex-1 overflow-y-auto p-6">
                  <div className="max-w-4xl mx-auto flex flex-col md:flex-row gap-6">
                    <div className="w-full md:w-52 shrink-0 space-y-1">
                      {[
                        ...(isBranchWorkspace
                          ? [{ id: 'branch', label: 'Branch Build & Env' }]
                          : []),
                        { id: 'general', label: 'General' },
                        { id: 'variables', label: 'Variables' },
                        { id: 'notifications', label: 'Notifications' },
                        { id: 'permissions', label: 'Permissions' },
                        { id: 'failure', label: 'Failure Strategy' },
                        { id: 'execution', label: 'Execution Strategy' },
                        { id: 'advanced', label: 'Advanced Settings' },
                      ].map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setSettingsSubTab(s.id as any)}
                          className={`w-full text-left px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                            settingsSubTab === s.id
                              ? 'bg-[#EBF2F7] text-[#0C3346]'
                              : 'text-[#475569] hover:text-[#0C3346] hover:bg-[#EDF2F7]'
                          }`}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex-1 rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
                      {settingsSubTab === 'branch' && isBranchWorkspace && activeBranchCfg && (
                        <>
                          <div className="flex items-center justify-between border-b border-[#DCE4EC] pb-3">
                            <div>
                              <h3 className="text-sm font-semibold text-[#0C3346]">
                                Branch Build & Runtime Settings ({activeBranch})
                              </h3>
                              <p className="text-xs text-[#64748B] mt-0.5">
                                Automatically detected from{' '}
                                <span className="font-mono text-[#0F2433]">
                                  {activeBranchCfg.detectedBuildFile ||
                                    getBuildFileForTool(
                                      activeBranchCfg.language,
                                      activeBranchCfg.buildTool
                                    )}
                                </span>
                                . Customize commands, environment variables, and artifact publishing for this branch.
                              </p>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                              <label className="block text-[11px] text-[#475569] mb-1">Language</label>
                              <select
                                value={activeBranchCfg.language}
                                onChange={(e) => {
                                  const lang = e.target.value as BranchLanguage;
                                  const tool = getBuildToolsForLanguage(lang)[0];
                                  const defs = getDefaultsForLanguageTool(
                                    lang,
                                    tool,
                                    activeBranchCfg.branch,
                                    draft.name,
                                    draft.multibranchConfig?.containerization.tagStrategy
                                  );
                                  updateBranchConfig({
                                    language: lang,
                                    buildTool: tool,
                                    detectedBuildFile: getBuildFileForTool(lang, tool),
                                    runtimeVersion: defs.runtimeVersion,
                                    buildCommand: defs.buildCommand,
                                    testCommand: defs.testCommand,
                                    artifactPublishing: {
                                      ...activeBranchCfg.artifactPublishing,
                                      method: getPublishMethodForTool(lang, tool),
                                      repositoryName: defs.artifactPublishing.repositoryName,
                                      packaging: defs.artifactPublishing.packaging,
                                    },
                                  });
                                }}
                                className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                              >
                                <option value="Java">Java</option>
                                <option value="Python">Python</option>
                                <option value="Node.js">Node.js</option>
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] text-[#475569] mb-1">Build Tool</label>
                              <select
                                value={activeBranchCfg.buildTool}
                                onChange={(e) => {
                                  const tool = e.target.value as BranchBuildTool;
                                  const defs = getDefaultsForLanguageTool(
                                    activeBranchCfg.language,
                                    tool,
                                    activeBranchCfg.branch,
                                    draft.name,
                                    draft.multibranchConfig?.containerization.tagStrategy
                                  );
                                  updateBranchConfig({
                                    buildTool: tool,
                                    detectedBuildFile: getBuildFileForTool(
                                      activeBranchCfg.language,
                                      tool
                                    ),
                                    buildCommand: defs.buildCommand,
                                    testCommand: defs.testCommand,
                                    artifactPublishing: {
                                      ...activeBranchCfg.artifactPublishing,
                                      method: getPublishMethodForTool(
                                        activeBranchCfg.language,
                                        tool
                                      ),
                                    },
                                  });
                                }}
                                className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                              >
                                {getBuildToolsForLanguage(activeBranchCfg.language).map((t) => (
                                  <option key={t} value={t}>
                                    {t}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] text-[#475569] mb-1">
                                Runtime Version
                              </label>
                              {activeBranchCfg.language === 'Python' ? (
                                <>
                                  <input
                                    type="text"
                                    list="studio-python-runtime-versions"
                                    value={activeBranchCfg.runtimeVersion}
                                    onChange={(e) =>
                                      updateBranchConfig({ runtimeVersion: e.target.value })
                                    }
                                    placeholder="3.10, 3.10.5, 3.12, 3.13"
                                    className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                                  />
                                  <datalist id="studio-python-runtime-versions">
                                    {getRuntimeVersionsForLanguage('Python').map((v) => (
                                      <option key={v} value={v} />
                                    ))}
                                    <option value="3.10.5" />
                                  </datalist>
                                </>
                              ) : (
                                <select
                                  value={activeBranchCfg.runtimeVersion}
                                  onChange={(e) =>
                                    updateBranchConfig({ runtimeVersion: e.target.value })
                                  }
                                  className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                                >
                                  {getRuntimeVersionsForLanguage(activeBranchCfg.language).map((v) => (
                                    <option key={v} value={v}>
                                      {activeBranchCfg.language === 'Java' ? `JDK ${v}` : v}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>
                          </div>

                          {activeBranchCfg.language === 'Python' &&
                            activeBranchCfg.buildTool === 'Poetry' && (
                              <div>
                                <label className="block text-[11px] text-[#475569] mb-1">
                                  Poetry Version *
                                </label>
                                <input
                                  type="text"
                                  value={activeBranchCfg.poetryVersion || ''}
                                  onChange={(e) =>
                                    updateBranchConfig({ poetryVersion: e.target.value })
                                  }
                                  placeholder="e.g. 1.1.13, 1.8.5, or 2.1.0"
                                  className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                                />
                              </div>
                            )}

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-[11px] text-[#475569] mb-1">
                                Build Command
                              </label>
                              <input
                                type="text"
                                value={activeBranchCfg.buildCommand}
                                onChange={(e) =>
                                  updateBranchConfig({ buildCommand: e.target.value })
                                }
                                className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-[#475569] mb-1">
                                Test Command
                              </label>
                              <input
                                type="text"
                                value={activeBranchCfg.testCommand}
                                onChange={(e) =>
                                  updateBranchConfig({ testCommand: e.target.value })
                                }
                                className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                              <label className="block text-[11px] text-[#475569] mb-1">
                                Working Directory
                              </label>
                              <input
                                type="text"
                                value={activeBranchCfg.workingDirectory}
                                onChange={(e) =>
                                  updateBranchConfig({ workingDirectory: e.target.value })
                                }
                                className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-[#475569] mb-1">
                                Deployment Environment
                              </label>
                              <select
                                value={activeBranchCfg.deploymentEnvironment}
                                onChange={(e) =>
                                  updateBranchConfig({ deploymentEnvironment: e.target.value })
                                }
                                className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                              >
                                {state.environments.map((env) => (
                                  <option key={env.id} value={env.name}>
                                    {env.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] text-[#475569] mb-1">
                                Jenkinsfile Path
                              </label>
                              <input
                                type="text"
                                value={activeBranchCfg.jenkinsfilePath}
                                onChange={(e) =>
                                  updateBranchConfig({ jenkinsfilePath: e.target.value })
                                }
                                className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                              />
                            </div>
                          </div>

                          <div className="pt-2 border-t border-[#DCE4EC] grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                            <div>
                              <label className="block text-[11px] text-[#475569] mb-1">
                                Kubernetes Agent Provisioning
                              </label>
                              <select
                                value={resolveAgentProvisioningMode(draft, activeBranchCfg)}
                                onChange={(e) => {
                                  const nextMode = e.target.value as AgentProvisioningMode;
                                  updateBranchConfig({
                                    agentMode: nextMode,
                                    agentConfig: {
                                      ...(activeBranchCfg.agentConfig || {}),
                                      mode: nextMode,
                                    },
                                  });
                                }}
                                className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                              >
                                <option value="dynamic">Dynamic Kubernetes Agent (Recommended)</option>
                                <option value="predefined">Predefined Agent Template (Legacy)</option>
                              </select>
                            </div>
                            <div className="text-[11px] text-[#475569] bg-[#F8FAFC] border border-[#CBD5E1] rounded px-3 py-2">
                              <div className="font-semibold text-[#0C3346]">
                                Resolved Containers ({activeBranch})
                              </div>
                              <div className="font-mono mt-0.5 break-all">
                                {resolveDynamicKubernetesPodSpec(draft, activeBranch)
                                  .containers.map((c) => `${c.name} (${c.image})`)
                                  .join(', ')}
                              </div>
                            </div>
                          </div>

                          {/* Branch Environment Variables */}
                          <div className="pt-2 border-t border-[#DCE4EC] space-y-2">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold text-[#0C3346]">
                                Branch Environment Variables
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  updateBranchConfig({
                                    envVariables: [
                                      ...activeBranchCfg.envVariables,
                                      { key: '', value: '' },
                                    ],
                                  })
                                }
                                className="inline-flex items-center gap-1 text-xs text-[#0C3346] hover:underline cursor-pointer"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>Add Variable</span>
                              </button>
                            </div>
                            {activeBranchCfg.envVariables.map((kv, idx) => (
                              <div key={idx} className="flex items-center gap-2">
                                <input
                                  type="text"
                                  value={kv.key}
                                  placeholder="KEY"
                                  onChange={(e) => {
                                    const next = [...activeBranchCfg.envVariables];
                                    next[idx] = { ...next[idx], key: e.target.value };
                                    updateBranchConfig({ envVariables: next });
                                  }}
                                  className="flex-1 px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                                />
                                <input
                                  type="text"
                                  value={kv.value}
                                  placeholder="VALUE"
                                  onChange={(e) => {
                                    const next = [...activeBranchCfg.envVariables];
                                    next[idx] = { ...next[idx], value: e.target.value };
                                    updateBranchConfig({ envVariables: next });
                                  }}
                                  className="flex-1 px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateBranchConfig({
                                      envVariables: activeBranchCfg.envVariables.filter(
                                        (_, i) => i !== idx
                                      ),
                                    })
                                  }
                                  className="p-1.5 text-[#64748B] hover:text-rose-700 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>

                          {/* Branch Artifact Publishing */}
                          <div className="pt-3 border-t border-[#DCE4EC] space-y-3">
                            <label className="flex items-center gap-2.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={activeBranchCfg.artifactPublishing.enabled}
                                onChange={(e) =>
                                  updateBranchConfig({
                                    artifactPublishing: {
                                      ...activeBranchCfg.artifactPublishing,
                                      enabled: e.target.checked,
                                    },
                                  })
                                }
                              />
                              <span className="text-xs font-semibold text-[#0C3346]">
                                Publish artifacts to Nexus for this branch
                              </span>
                            </label>

                            {activeBranchCfg.artifactPublishing.enabled && (
                              <div className="p-3.5 rounded-md border border-[#CBD5E1] bg-[#F4F7FA] space-y-3">
                                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0C3346]">
                                  <Package className="w-3.5 h-3.5" />
                                  <span>
                                    {getPublishMethodLabel(
                                      activeBranchCfg.artifactPublishing.method
                                    )}
                                  </span>
                                </span>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                  <div>
                                    <label className="block text-[11px] text-[#475569] mb-1">
                                      Nexus Connector
                                    </label>
                                    <select
                                      value={activeBranchCfg.artifactPublishing.connectorRef}
                                      onChange={(e) =>
                                        updateBranchConfig({
                                          artifactPublishing: {
                                            ...activeBranchCfg.artifactPublishing,
                                            connectorRef: e.target.value,
                                          },
                                        })
                                      }
                                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                                    >
                                      {nexusConnectors.length > 0 ? (
                                        nexusConnectors.map((c) => (
                                          <option key={c.id} value={c.identifier}>
                                            {c.name} ({c.identifier})
                                          </option>
                                        ))
                                      ) : (
                                        <option value="nexus_releases">nexus_releases</option>
                                      )}
                                    </select>
                                  </div>
                                  <div>
                                    <label className="block text-[11px] text-[#475569] mb-1">
                                      Repository Name
                                    </label>
                                    <input
                                      type="text"
                                      value={activeBranchCfg.artifactPublishing.repositoryName}
                                      onChange={(e) =>
                                        updateBranchConfig({
                                          artifactPublishing: {
                                            ...activeBranchCfg.artifactPublishing,
                                            repositoryName: e.target.value,
                                          },
                                        })
                                      }
                                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                                    />
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        </>
                      )}

                      {settingsSubTab === 'general' && (
                        <>
                          <h3 className="text-sm font-semibold text-[#0C3346]">
                            General Pipeline Metadata
                          </h3>
                          <div>
                            <label className="block text-xs text-[#0F2433] mb-1">
                              Pipeline Name
                            </label>
                            <input
                              type="text"
                              value={draft.name}
                              onChange={(e) => syncDraft({ ...draft, name: e.target.value })}
                              className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                            />
                          </div>
                          {!isMultibranch && (
                            <div className="p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] space-y-3">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                                    Application Directory
                                  </label>
                                  <input
                                    type="text"
                                    value={draft.applicationDirectory ?? draft.singleBranchRepo?.applicationDirectory ?? './'}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      const prevDerived = deriveJenkinsfilePath(
                                        draft.applicationDirectory ?? draft.singleBranchRepo?.applicationDirectory ?? './'
                                      );
                                      const curJf = normalizeJenkinsfilePath(
                                        draft.singleBranchRepo?.jenkinsfilePath || draft.gitSource?.yamlPath || prevDerived
                                      );
                                      const nextDerived = deriveJenkinsfilePath(raw);
                                      const shouldSyncJf = !curJf || curJf === prevDerived;
                                      const nextJf = shouldSyncJf ? nextDerived : curJf;
                                      syncDraft({
                                        ...draft,
                                        applicationDirectory: raw,
                                        singleBranchRepo: draft.singleBranchRepo
                                          ? {
                                              ...draft.singleBranchRepo,
                                              applicationDirectory: raw,
                                              jenkinsfilePath: nextJf,
                                            }
                                          : undefined,
                                        gitSource: draft.gitSource
                                          ? { ...draft.gitSource, yamlPath: nextJf }
                                          : undefined,
                                      });
                                    }}
                                    placeholder="./ or services/api"
                                    className="w-full px-3 py-2 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                                  />
                                  <p className="text-[11px] text-[#64748B] mt-1">
                                    Defaults to <code className="font-mono">./</code>. Used for build commands and Docker context.
                                  </p>
                                </div>
                                <div>
                                  <div className="flex items-center justify-between mb-1">
                                    <label className="text-xs font-medium text-[#0F2433]">
                                      Jenkinsfile Script Path
                                    </label>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const normDir = normalizeApplicationDirectory(
                                          draft.applicationDirectory ?? draft.singleBranchRepo?.applicationDirectory ?? './'
                                        );
                                        const nextJf = deriveJenkinsfilePath(normDir);
                                        syncDraft({
                                          ...draft,
                                          applicationDirectory: normDir,
                                          singleBranchRepo: draft.singleBranchRepo
                                            ? {
                                                ...draft.singleBranchRepo,
                                                applicationDirectory: normDir,
                                                jenkinsfilePath: nextJf,
                                              }
                                            : undefined,
                                          gitSource: draft.gitSource
                                            ? { ...draft.gitSource, yamlPath: nextJf }
                                            : undefined,
                                        });
                                      }}
                                      className="text-[11px] text-[#0C3346] hover:underline cursor-pointer"
                                    >
                                      Auto-sync from Dir
                                    </button>
                                  </div>
                                  <input
                                    type="text"
                                    value={draft.singleBranchRepo?.jenkinsfilePath || draft.gitSource?.yamlPath || deriveJenkinsfilePath(draft.applicationDirectory)}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      syncDraft({
                                        ...draft,
                                        singleBranchRepo: draft.singleBranchRepo
                                          ? { ...draft.singleBranchRepo, jenkinsfilePath: val }
                                          : undefined,
                                        gitSource: draft.gitSource
                                          ? { ...draft.gitSource, yamlPath: val }
                                          : undefined,
                                      });
                                    }}
                                    className="w-full px-3 py-2 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                                  />
                                  <p className="text-[11px] text-[#64748B] mt-1">
                                    Configured as Jenkins job Script Path.
                                  </p>
                                </div>
                              </div>
                              {singleBranchConflicts.length > 0 && (
                                <div className="p-2.5 rounded border border-rose-200 bg-rose-50 text-[11px] text-rose-700">
                                  Path conflict: <code className="font-mono">{singleBranchConflicts[0].jenkinsfilePath}</code> on branch{' '}
                                  <code className="font-mono">{singleBranchConflicts[0].branch}</code> is already owned by{' '}
                                  <strong>{singleBranchConflicts[0].conflictingPipelineName}</strong>.
                                </div>
                              )}
                            </div>
                          )}
                          <div>
                            <label className="block text-xs text-[#0F2433] mb-1">
                              Description
                            </label>
                            <textarea
                              rows={3}
                              value={draft.description}
                              onChange={(e) =>
                                syncDraft({ ...draft, description: e.target.value })
                              }
                              className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-[#0F2433] mb-1">
                              Tags (comma separated)
                            </label>
                            <input
                              type="text"
                              value={draft.tags.join(', ')}
                              onChange={(e) =>
                                syncDraft({
                                  ...draft,
                                  tags: e.target.value
                                    .split(',')
                                    .map((t) => t.trim())
                                    .filter(Boolean),
                                })
                              }
                              className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                            />
                          </div>
                        </>
                      )}

                      {settingsSubTab === 'variables' && (
                        <>
                          <div className="flex items-center justify-between">
                            <h3 className="text-sm font-semibold text-[#0C3346]">
                              Pipeline Variables & Secret Refs
                            </h3>
                            <button
                              type="button"
                              onClick={() =>
                                syncDraft({
                                  ...draft,
                                  variables: [
                                    ...draft.variables,
                                    { key: '', value: '', isSecret: false },
                                  ],
                                })
                              }
                              className="inline-flex items-center gap-1 text-xs text-[#0C3346] hover:underline"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>Add Variable</span>
                            </button>
                          </div>
                          <div className="space-y-2">
                            {draft.variables.map((v, idx) => (
                              <div key={idx} className="flex items-center gap-2">
                                <input
                                  type="text"
                                  placeholder="NAME"
                                  value={v.key}
                                  onChange={(e) => {
                                    const vars = [...draft.variables];
                                    vars[idx] = { ...vars[idx], key: e.target.value };
                                    syncDraft({ ...draft, variables: vars });
                                  }}
                                  className="flex-1 px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                                />
                                <input
                                  type={v.isSecret ? 'password' : 'text'}
                                  placeholder="Value"
                                  value={v.value}
                                  onChange={(e) => {
                                    const vars = [...draft.variables];
                                    vars[idx] = { ...vars[idx], value: e.target.value };
                                    syncDraft({ ...draft, variables: vars });
                                  }}
                                  className="flex-1 px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    syncDraft({
                                      ...draft,
                                      variables: draft.variables.filter((_, i) => i !== idx),
                                    })
                                  }
                                  className="p-1.5 text-[#64748B] hover:text-rose-700"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </>
                      )}

                      {settingsSubTab === 'notifications' && (
                        <>
                          <h3 className="text-sm font-semibold text-[#0C3346]">
                            Notification Channels
                          </h3>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-xs text-[#0F2433] mb-1">
                                Slack Channel
                              </label>
                              <input
                                type="text"
                                value={draft.settings.notifications.slackChannel}
                                onChange={(e) =>
                                  syncDraft({
                                    ...draft,
                                    settings: {
                                      ...draft.settings,
                                      notifications: {
                                        ...draft.settings.notifications,
                                        slackChannel: e.target.value,
                                      },
                                    },
                                  })
                                }
                                className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                              />
                            </div>
                            <div>
                              <label className="block text-xs text-[#0F2433] mb-1">
                                Email Recipients
                              </label>
                              <input
                                type="text"
                                value={draft.settings.notifications.emailRecipients}
                                onChange={(e) =>
                                  syncDraft({
                                    ...draft,
                                    settings: {
                                      ...draft.settings,
                                      notifications: {
                                        ...draft.settings.notifications,
                                        emailRecipients: e.target.value,
                                      },
                                    },
                                  })
                                }
                                className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                              />
                            </div>
                          </div>
                          <div className="space-y-2 pt-2">
                            {[
                              ['onSuccess', 'Notify on Pipeline Success'],
                              ['onFailure', 'Notify on Pipeline Failure'],
                              ['onApprovalRequired', 'Notify when Approval Gate is reached'],
                            ].map(([k, lbl]) => (
                              <label key={k} className="flex items-center gap-2 text-xs text-[#0F2433]">
                                <input
                                  type="checkbox"
                                  checked={(draft.settings.notifications as any)[k]}
                                  onChange={(e) =>
                                    syncDraft({
                                      ...draft,
                                      settings: {
                                        ...draft.settings,
                                        notifications: {
                                          ...draft.settings.notifications,
                                          [k]: e.target.checked,
                                        },
                                      },
                                    })
                                  }
                                />
                                <span>{lbl}</span>
                              </label>
                            ))}
                          </div>
                        </>
                      )}

                      {settingsSubTab === 'permissions' && (
                        <>
                          <h3 className="text-sm font-semibold text-[#0C3346]">
                            RBAC Execution Permissions
                          </h3>
                          <label className="flex items-center gap-2 text-xs text-[#0F2433]">
                            <input
                              type="checkbox"
                              checked={draft.settings.permissions.requireApprovalForProd}
                              onChange={(e) =>
                                syncDraft({
                                  ...draft,
                                  settings: {
                                    ...draft.settings,
                                    permissions: {
                                      ...draft.settings.permissions,
                                      requireApprovalForProd: e.target.checked,
                                    },
                                  },
                                })
                              }
                            />
                            <span>
                              Enforce mandatory approval stage for Production environments
                            </span>
                          </label>
                          <div>
                            <label className="block text-xs text-[#0F2433] mb-1">
                              Allowed Executor Roles
                            </label>
                            <input
                              type="text"
                              value={draft.settings.permissions.allowedRoles.join(', ')}
                              onChange={(e) =>
                                syncDraft({
                                  ...draft,
                                  settings: {
                                    ...draft.settings,
                                    permissions: {
                                      ...draft.settings.permissions,
                                      allowedRoles: e.target.value
                                        .split(',')
                                        .map((s) => s.trim())
                                        .filter(Boolean),
                                    },
                                  },
                                })
                              }
                              className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                            />
                          </div>
                        </>
                      )}

                      {settingsSubTab === 'failure' && (
                        <>
                          <h3 className="text-sm font-semibold text-[#0C3346]">
                            Default Pipeline Failure Strategy
                          </h3>
                          <div>
                            <label className="block text-xs text-[#0F2433] mb-1">
                              On Unhandled Failure
                            </label>
                            <select
                              value={draft.settings.defaultFailureStrategy.onFailure}
                              onChange={(e) =>
                                syncDraft({
                                  ...draft,
                                  settings: {
                                    ...draft.settings,
                                    defaultFailureStrategy: {
                                      ...draft.settings.defaultFailureStrategy,
                                      onFailure: e.target.value as any,
                                    },
                                  },
                                })
                              }
                              className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                            >
                              <option value="Abort">Abort Pipeline</option>
                              <option value="RollbackStage">Rollback Stage</option>
                              <option value="RollbackPipeline">Rollback Entire Pipeline</option>
                              <option value="ManualIntervention">
                                Pause for Manual Intervention
                              </option>
                            </select>
                          </div>
                        </>
                      )}

                      {settingsSubTab === 'execution' && (
                        <>
                          <h3 className="text-sm font-semibold text-[#0C3346]">
                            Concurrency & Queue Policy
                          </h3>
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <label className="block text-xs text-[#0F2433] mb-1">
                                Max Concurrent Runs
                              </label>
                              <input
                                type="number"
                                min={1}
                                max={20}
                                value={draft.settings.maxConcurrency}
                                onChange={(e) =>
                                  syncDraft({
                                    ...draft,
                                    settings: {
                                      ...draft.settings,
                                      maxConcurrency: Number(e.target.value),
                                    },
                                  })
                                }
                                className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                              />
                            </div>
                            <div>
                              <label className="block text-xs text-[#0F2433] mb-1">
                                Queue Overflow Strategy
                              </label>
                              <select
                                value={draft.settings.queueOverflowStrategy}
                                onChange={(e) =>
                                  syncDraft({
                                    ...draft,
                                    settings: {
                                      ...draft.settings,
                                      queueOverflowStrategy: e.target.value as any,
                                    },
                                  })
                                }
                                className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                              >
                                <option value="Queue">Queue Excess Runs</option>
                                <option value="AbortOldest">Abort Oldest Running Execution</option>
                                <option value="RejectNew">Reject New Triggers</option>
                              </select>
                            </div>
                          </div>

                          <div className="pt-3 border-t border-[#DCE4EC] space-y-2">
                            <h4 className="text-xs font-semibold text-[#0C3346]">
                              Kubernetes Agent Provisioning
                            </h4>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                              <div>
                                <label className="block text-xs text-[#0F2433] mb-1">
                                  Provisioning Mode
                                </label>
                                <select
                                  value={resolveAgentProvisioningMode(draft)}
                                  onChange={(e) => {
                                    const nextMode = e.target.value as AgentProvisioningMode;
                                    syncDraft({
                                      ...draft,
                                      agentMode: nextMode,
                                      agentConfig: {
                                        ...(draft.agentConfig || {}),
                                        mode: nextMode,
                                      },
                                    });
                                  }}
                                  className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                                >
                                  <option value="dynamic">Dynamic Kubernetes Agent (Recommended)</option>
                                  <option value="predefined">Predefined Agent Template (Legacy)</option>
                                </select>
                              </div>
                              <div className="text-[11px] text-[#475569] bg-[#F8FAFC] border border-[#CBD5E1] rounded px-3 py-2">
                                <div className="font-semibold text-[#0C3346]">
                                  Active Pod Containers
                                </div>
                                <div className="font-mono mt-0.5 break-all">
                                  {resolveDynamicKubernetesPodSpec(draft, effectivePreviewBranch)
                                    .containers.map((c) => c.name)
                                    .join(', ')}
                                </div>
                              </div>
                            </div>
                          </div>
                        </>
                      )}

                      {settingsSubTab === 'advanced' && (
                        <>
                          <h3 className="text-sm font-semibold text-[#0C3346]">
                            Advanced Timeout & Manual Trigger
                          </h3>
                          <div>
                            <label className="block text-xs text-[#0F2433] mb-1">
                              Global Pipeline Timeout
                            </label>
                            <input
                              type="text"
                              value={draft.settings.timeout}
                              onChange={(e) =>
                                syncDraft({
                                  ...draft,
                                  settings: { ...draft.settings, timeout: e.target.value },
                                })
                              }
                              className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                            />
                          </div>
                          <label className="flex items-center gap-2 text-xs text-[#0F2433]">
                            <input
                              type="checkbox"
                              checked={draft.settings.allowManualRun}
                              onChange={(e) =>
                                syncDraft({
                                  ...draft,
                                  settings: {
                                    ...draft.settings,
                                    allowManualRun: e.target.checked,
                                  },
                                })
                              }
                            />
                            <span>Allow manual execution from Pipeline Studio</span>
                          </label>
                        </>
                      )}

                      <div className="pt-3 border-t border-[#DCE4EC] flex justify-end">
                        <button
                          type="button"
                          onClick={() => handleSavePipeline()}
                          className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
                        >
                          {isBranchWorkspace ? 'Save Branch Settings & Sync' : 'Save Pipeline Settings'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* Modals */}
      <AddStageChoiceModal
        isOpen={stageChoiceModal.open}
        stageTemplates={state.stageTemplates || []}
        applicationType={draft.applicationType || 'WebApplication'}
        infraProvider={draft.infraProvider || draft.multibranchConfig?.infraProvider || 'Terraform'}
        isParallel={Boolean(stageChoiceModal.parallelTargetId)}
        resolutionContext={{
          appName: draft.name,
          branchName: effectivePreviewBranch,
          buildNumber: String((draft.currentConfigVersion || 0) + 1),
          environment: activeBranchCfg?.deploymentEnvironment || 'Dev Integration',
        }}
        onClose={() => setStageChoiceModal({ open: false })}
        onChooseCreateNew={() =>
          setAddStageModal({ open: true, parallelTargetId: stageChoiceModal.parallelTargetId })
        }
        onImportStagesFromTemplate={(stages, tpl) =>
          handleImportStagesFromTemplate(stages, tpl, 'append')
        }
        onOpenTemplateLibrary={() => navigate('/stage-templates')}
      />

      <ImportStageTemplateModal
        isOpen={importTemplateModalOpen}
        stageTemplates={state.stageTemplates || []}
        branchName={effectivePreviewBranch}
        existingStageCount={activeStages.length}
        applicationType={draft.applicationType || 'WebApplication'}
        infraProvider={draft.infraProvider || draft.multibranchConfig?.infraProvider || 'Terraform'}
        onClose={() => setImportTemplateModalOpen(false)}
        onImportTemplate={handleImportStagesFromTemplate}
        onOpenTemplateLibrary={() => navigate('/stage-templates')}
      />

      <AddStageModal
        isOpen={addStageModal.open}
        applicationType={draft.applicationType || 'WebApplication'}
        infraProvider={draft.infraProvider || draft.multibranchConfig?.infraProvider || 'Terraform'}
        isParallel={Boolean(addStageModal.parallelTargetId)}
        onClose={() => setAddStageModal({ open: false })}
        onAddStage={handleAddEmptyStage}
      />

      <StepPaletteModal
        isOpen={addStepModal.open}
        applicationType={draft.applicationType || 'WebApplication'}
        infraProvider={draft.infraProvider || draft.multibranchConfig?.infraProvider || 'Terraform'}
        stageType={stepModalStageType}
        isParallel={Boolean(addStepModal.parallelWithStepId)}
        onClose={() => setAddStepModal({ open: false, stageId: '' })}
        onSelectStep={handleAddStep}
      />

      <StageTemplateEditorModal
        isOpen={Boolean(saveAsTemplateStage)}
        sourceStage={saveAsTemplateStage}
        applicationType={draft.applicationType || 'WebApplication'}
        infraProvider={draft.infraProvider || draft.multibranchConfig?.infraProvider || 'Terraform'}
        onClose={() => setSaveAsTemplateStage(null)}
        onSaveTemplate={(tpl) => upsertStageTemplate(tpl)}
      />

      <ContextualResourceModal
        isOpen={resourceModal.open}
        initialTab={resourceModal.tab}
        onClose={() => setResourceModal({ open: false, tab: 'connectors' })}
      />

      {conflictModalRecords.length > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4">
          <div className="w-full max-w-lg rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-700" />
              <h3 className="text-sm font-semibold text-[#0C3346]">
                Confirm Overwrite of Existing Jenkinsfile
              </h3>
            </div>
            <div className="p-6 space-y-3 text-xs text-[#0F2433]">
              <p>
                An existing customer-authored Jenkinsfile was detected on the following branch(es). Our platform never overwrites existing Jenkinsfiles without explicit confirmation:
              </p>
              <div className="space-y-2">
                {conflictModalRecords.map((rec) => (
                  <div
                    key={rec.branch}
                    className="p-3 rounded-md border border-amber-200 bg-amber-50 font-mono text-[11px]"
                  >
                    <div className="text-[#0C3346] font-semibold">Branch: {rec.branch}</div>
                    <div className="text-amber-700 mt-0.5">Path: {rec.jenkinsfilePath}</div>
                  </div>
                ))}
              </div>
            </div>
            <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  if (activePipelineTask?.status === 'CONFLICT') {
                    setDismissedConflictTaskId(activePipelineTask.id);
                  }
                  setConflictModalRecords([]);
                }}
                className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
              >
                Skip Conflicting Branch(es)
              </button>
              <button
                type="button"
                onClick={() => {
                  const branches = conflictModalRecords.map((c) => c.branch);
                  setConflictModalRecords([]);
                  if (activePipelineTask?.status === 'CONFLICT') {
                    void retryActivePipelineTask(branches);
                  } else {
                    void handleSavePipeline(branches);
                  }
                }}
                className="px-4 py-2 rounded-md bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white cursor-pointer"
              >
                Confirm Overwrite & Push
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
};

