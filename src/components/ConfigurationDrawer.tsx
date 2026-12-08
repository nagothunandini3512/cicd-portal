import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Container,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  MessageSquare,
  Plus,
  Save,
  ShieldCheck,
  Tag,
  Terminal,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../services/apiClient';
import { STAGE_METADATA } from '../data/stepCatalog';
import {
  Connector,
  ContainerExecutionMode,
  CustomContainerConfig,
  ImagePullPolicy,
  KeyValuePair,
  Pipeline,
  PipelineStage,
  PipelineStep,
  SecretItem,
} from '../types/cicd';
import {
  buildPythonInstallCommand,
  buildPythonTestCommand,
  generateStepCommandPreview,
} from '../utils/commandGenerator';
import {
  isCommandContainerConfigurable,
  resolveDynamicKubernetesPodSpec,
  resolveSelectedAgentContext,
  validateContainerImage,
  validateK8sContainerName,
  validateK8sCpuQuantity,
  validateK8sMemoryQuantity,
} from '../utils/agentContainers';
import {
  deriveDockerfilePath,
  toRepoRelativeDir,
} from '../utils/appDirectory';
import { slugifyIdentifier } from '../utils/formatters';
import {
  isPlaceholderNexusUrl,
  resolveNexusRepoUrl,
  rewritePlaceholderNexusUrl,
} from '../utils/nexusUrl';
import { ContextualResourceTab } from './ContextualResourceModal';
import { TerraformVariableConfigPanel } from './TerraformVariableConfigPanel';
import { NotificationConnectorModal } from './NotificationConnectorModal';

interface ConfigurationDrawerProps {
  mode: 'stage' | 'step' | null;
  stage: PipelineStage | null;
  step: PipelineStep | null;
  pipeline?: Pipeline | null;
  activeBranch?: string;
  stages?: PipelineStage[];
  onClose: () => void;
  onSaveStage: (updatedStage: PipelineStage) => void;
  onSaveStep: (stageId: string, updatedStep: PipelineStep) => void;
  onOpenResources?: (tab: ContextualResourceTab) => void;
  pipelineRepoContext?: {
    repoUrl?: string;
    branch?: string;
    githubConnectionId?: string;
  };
}

type DrawerTab = 'config' | 'env';

const inputCls =
  'w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346]';
const monoInputCls = `${inputCls} font-mono`;
const labelCls = 'block text-xs font-medium text-[#0F2433] mb-1.5';

const MAVEN_LIFECYCLE_GOALS = [
  'clean',
  'validate',
  'compile',
  'test',
  'package',
  'verify',
  'install',
  'deploy',
] as const;

const MAVEN_SHORTCUTS: string[][] = [
  ['clean', 'test'],
  ['clean', 'package'],
  ['clean', 'verify'],
  ['clean', 'install'],
  ['clean', 'deploy'],
];

const GRADLE_COMMON_TASKS = [
  'clean',
  'compileJava',
  'test',
  'build',
  'assemble',
  'check',
  'publish',
] as const;

export const ConfigurationDrawer: React.FC<ConfigurationDrawerProps> = ({
  mode,
  stage,
  step,
  pipeline,
  activeBranch,
  stages,
  onClose,
  onSaveStage,
  onSaveStep,
  onOpenResources,
  pipelineRepoContext,
}) => {
  const { state, notificationConnectors, refreshNotificationConnectors, upsertConnector, upsertSecret, addToast } = useApp();
  const { provisionedNexusUrl, user } = useAuth();
  const [activeTab, setActiveTab] = useState<DrawerTab>('config');
  const [draftStage, setDraftStage] = useState<PipelineStage | null>(null);
  const [draftStep, setDraftStep] = useState<PipelineStep | null>(null);
  const [stageTagInput, setStageTagInput] = useState('');
  const [error, setError] = useState('');
  const [showAwsSyncForm, setShowAwsSyncForm] = useState(false);
  const [inlineAwsKey, setInlineAwsKey] = useState('');
  const [inlineAwsSecret, setInlineAwsSecret] = useState('');
  const [showInlineAwsSecret, setShowInlineAwsSecret] = useState(false);
  const [syncingAwsCreds, setSyncingAwsCreds] = useState(false);
  const [syncedAwsMsg, setSyncedAwsMsg] = useState('');
  const [workspaceUsers, setWorkspaceUsers] = useState<
    Array<{
      id: string;
      username: string;
      full_name?: string;
      email?: string;
      role?: string;
      jenkins_username: string;
    }>
  >([]);
  const [customApproverInput, setCustomApproverInput] = useState('');
  const [notifModalType, setNotifModalType] = useState<'EmailSMTP' | 'MicrosoftTeams' | null>(null);
  const [showContainerAdvanced, setShowContainerAdvanced] = useState(false);
  const [manualExistingContainer, setManualExistingContainer] = useState(false);
  const [pyRuntimeCheck, setPyRuntimeCheck] = useState<{
    checking: boolean;
    valid?: boolean;
    message?: string;
    image?: string;
    agentLabel?: string;
  }>({ checking: false });

  useEffect(() => {
    setActiveTab('config');
    setStageTagInput('');
    setCustomApproverInput('');
    setError('');
    setShowAwsSyncForm(false);
    setInlineAwsKey('');
    setInlineAwsSecret('');
    setShowInlineAwsSecret(false);
    setSyncedAwsMsg('');
    setPyRuntimeCheck({ checking: false });
    if (mode === 'stage' && stage) {
      setDraftStage(JSON.parse(JSON.stringify(stage)));
      setDraftStep(null);
      setShowContainerAdvanced(false);
      setManualExistingContainer(false);
    } else if (mode === 'step' && step) {
      const cloned: PipelineStep = JSON.parse(JSON.stringify(step));
      setDraftStep(cloned);
      setDraftStage(null);
      const cc = cloned.config?.customContainer;
      setShowContainerAdvanced(
        Boolean(
          cc?.registryCredentials?.trim() ||
            cc?.imagePullPolicy ||
            cc?.cpuLimit?.trim() ||
            cc?.memoryLimit?.trim()
        )
      );
      setManualExistingContainer(false);
    } else {
      setDraftStage(null);
      setDraftStep(null);
      setShowContainerAdvanced(false);
      setManualExistingContainer(false);
    }
  }, [mode, stage, step]);

  const validatePythonVersion = async (rawVersion: string) => {
    const clean = (rawVersion || '').trim();
    if (!clean) {
      setPyRuntimeCheck({ checking: false, valid: false, message: 'Python Runtime Version is required.' });
      return;
    }
    const fmt = clean.match(/^(\d+)\.(\d+)(?:\.(\d+))?$/);
    if (!fmt || Number(fmt[1]) < 3) {
      setPyRuntimeCheck({
        checking: false,
        valid: false,
        message: `Invalid Python version "${clean}". Use 3.x major.minor or major.minor.patch (e.g. 3.10, 3.10.5, 3.12, 3.13).`,
      });
      return;
    }
    setPyRuntimeCheck({ checking: true });
    try {
      const res = await apiRequest<{
        valid: boolean;
        image: string;
        agent_label: string;
      }>(`/api/runtimes/python/validate?version=${encodeURIComponent(clean)}`);
      setPyRuntimeCheck({
        checking: false,
        valid: Boolean(res?.valid),
        image: res?.image,
        agentLabel: res?.agent_label,
        message: res?.valid ? `Verified ${res.image} (Jenkins agent: ${res.agent_label})` : undefined,
      });
    } catch (err: any) {
      setPyRuntimeCheck({
        checking: false,
        valid: false,
        message: err?.message || `Python runtime image python:${clean}-slim was not found.`,
      });
    }
  };

  useEffect(() => {
    const isApprovalStep =
      mode === 'step' &&
      (step?.type === 'ManualApproval' ||
        step?.type === 'EnvironmentApproval' ||
        step?.type === 'DeploymentApproval');
    if (!isApprovalStep) return;
    let active = true;
    void apiRequest<{ users: any[] }>('/api/workspace/users')
      .then((res) => {
        if (active && Array.isArray(res?.users)) {
          setWorkspaceUsers(res.users);
        }
      })
      .catch(() => {
        // Fallback silently if workspace users endpoint is unavailable
      });
    return () => {
      active = false;
    };
  }, [mode, step?.type]);

  if (!mode || (!draftStage && !draftStep)) return null;

  const updateStepCfg = (key: string, val: unknown) => {
    if (!draftStep) return;
    setDraftStep({
      ...draftStep,
      config: { ...draftStep.config, [key]: val },
    });
  };

  const updateStepCfgBatch = (patch: Record<string, unknown>) => {
    if (!draftStep) return;
    setDraftStep({
      ...draftStep,
      config: { ...draftStep.config, ...patch },
    });
  };

  const renderResourceLink = (tab: ContextualResourceTab, text: string) => {
    if (!onOpenResources) return null;
    return (
      <button
        type="button"
        onClick={() => onOpenResources(tab)}
        className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0C3346] hover:underline cursor-pointer"
      >
        <span>{text}</span>
        <ExternalLink className="w-3 h-3" />
      </button>
    );
  };

  const renderKeyValues = (items: KeyValuePair[], onChange: (next: KeyValuePair[]) => void) => (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="text-xs font-medium text-[#0F2433]">Environment Variables</span>
          {renderResourceLink('secrets', 'Manage Secrets')}
        </div>
        <button
          type="button"
          onClick={() => onChange([...items, { key: '', value: '', isSecret: false }])}
          className="inline-flex items-center gap-1 text-xs font-medium text-[#0C3346] hover:underline cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Variable</span>
        </button>
      </div>
      {items.length === 0 && (
        <p className="text-xs text-[#64748B] py-4 text-center border border-dashed border-[#CBD5E1] rounded-md">
          No variables configured at this scope.
        </p>
      )}
      {items.map((v, idx) => (
        <div key={idx} className="flex items-center gap-2">
          <input
            type="text"
            placeholder="KEY"
            value={v.key}
            onChange={(e) => {
              const next = [...items];
              next[idx] = { ...next[idx], key: e.target.value };
              onChange(next);
            }}
            className={monoInputCls}
          />
          <input
            type={v.isSecret ? 'password' : 'text'}
            placeholder="Value or <+secrets.getValue(...)>"
            value={v.value}
            onChange={(e) => {
              const next = [...items];
              next[idx] = { ...next[idx], value: e.target.value };
              onChange(next);
            }}
            className={monoInputCls}
          />
          <label className="flex items-center gap-1 text-[11px] text-[#64748B] shrink-0">
            <input
              type="checkbox"
              checked={Boolean(v.isSecret)}
              onChange={(e) => {
                const next = [...items];
                next[idx] = { ...next[idx], isSecret: e.target.checked };
                onChange(next);
              }}
            />
            <span>Secret</span>
          </label>
          <button
            type="button"
            onClick={() => onChange(items.filter((_, i) => i !== idx))}
            className="p-1.5 text-[#64748B] hover:text-rose-700 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );

  const addDraftStageTag = (raw: string) => {
    if (!draftStage) return;
    const cleaned = raw.trim().replace(/^,+|,+$/g, '');
    if (!cleaned) return;
    const parts = cleaned
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    const existing = draftStage.tags || [];
    const next = [...existing];
    for (const p of parts) {
      if (!next.some((t) => t.toLowerCase() === p.toLowerCase())) {
        next.push(p);
      }
    }
    setDraftStage({ ...draftStage, tags: next });
    setStageTagInput('');
  };

  const removeDraftStageTag = (tagToRemove: string) => {
    if (!draftStage) return;
    setDraftStage({
      ...draftStage,
      tags: (draftStage.tags || []).filter((t) => t !== tagToRemove),
    });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'stage' && draftStage) {
      if (!draftStage.name.trim()) {
        setError('Stage Name is required.');
        return;
      }
      const pending = stageTagInput.trim();
      const existingTags = draftStage.tags || [];
      const finalTags =
        pending && !existingTags.some((t) => t.toLowerCase() === pending.toLowerCase())
          ? [...existingTags, pending]
          : existingTags;
      onSaveStage({
        ...draftStage,
        name: draftStage.name.trim(),
        identifier: draftStage.identifier || slugifyIdentifier(draftStage.name),
        tags: finalTags,
      });
      onClose();
    } else if (mode === 'step' && draftStep && stage) {
      if (!draftStep.name.trim()) {
        setError('Step Name is required.');
        return;
      }
      if (
        draftStep.type === 'ManualApproval' ||
        draftStep.type === 'EnvironmentApproval' ||
        draftStep.type === 'DeploymentApproval'
      ) {
        const ch = (draftStep.config.approvalChannel || 'email').toLowerCase();
        if ((ch === 'email' || ch === 'both') && !String(draftStep.config.emailTo || '').trim()) {
          setError('Email recipient address(es) are required when Email notification is enabled.');
          return;
        }
        if (
          (ch === 'teams' || ch === 'both') &&
          !String(draftStep.config.teamsConnectorId || draftStep.config.teamsCredentialId || '').trim()
        ) {
          setError('Select or create a Microsoft Teams connector when Microsoft Teams notification is enabled.');
          return;
        }
      }
      if (draftStep.type.startsWith('Python')) {
        const pyVer = String(draftStep.config.pythonVersion || '3.12').trim();
        const pyMatch = pyVer.match(/^(\d+)\.(\d+)(?:\.(\d+))?$/);
        if (!pyMatch || Number(pyMatch[1]) < 3) {
          setError('Specify a valid Python 3.x runtime version (e.g., 3.10, 3.10.5, 3.12, 3.13).');
          return;
        }
        if (
          draftStep.type === 'PythonDependencyInstall' &&
          (draftStep.config.dependencyManager || 'pip') === 'Poetry' &&
          !String(draftStep.config.poetryVersion || '').trim()
        ) {
          setError('Poetry Version is mandatory when Poetry is selected (e.g., 1.1.13, 1.8.5, or 2.1.0).');
          return;
        }
      }
      if (isCommandContainerConfigurable(draftStep, stage.type)) {
        const containerMode = draftStep.config.containerMode || 'default';
        if (containerMode === 'existing') {
          const existingName = (draftStep.config.existingContainerName || '').trim();
          if (!existingName) {
            setError('Select or enter an Existing Agent Container name.');
            return;
          }
        } else if (containerMode === 'custom') {
          const cc = draftStep.config.customContainer || { name: '', image: '' };
          const nameErr = validateK8sContainerName(cc.name || '');
          if (nameErr) {
            setError(nameErr);
            return;
          }
          const imgErr = validateContainerImage(cc.image || '');
          if (imgErr) {
            setError(imgErr);
            return;
          }
          const cpuErr = validateK8sCpuQuantity(cc.cpuLimit || '');
          if (cpuErr) {
            setError(cpuErr);
            return;
          }
          const memErr = validateK8sMemoryQuantity(cc.memoryLimit || '');
          if (memErr) {
            setError(memErr);
            return;
          }
        }
        const candidateStep: PipelineStep = {
          ...draftStep,
          name: draftStep.name.trim(),
          identifier: draftStep.identifier || slugifyIdentifier(draftStep.name),
        };
        const candidateStages = (stages && stages.length > 0 ? stages : [stage]).map((st) =>
          st.id === stage.id
            ? {
                ...st,
                steps: (st.steps || []).some((sp) => sp.id === candidateStep.id)
                  ? st.steps.map((sp) => (sp.id === candidateStep.id ? candidateStep : sp))
                  : [...(st.steps || []), candidateStep],
              }
            : st
        );
        const podCheck = resolveDynamicKubernetesPodSpec(pipeline, activeBranch, candidateStages);
        if (podCheck.validationErrors.length > 0) {
          setError(podCheck.validationErrors[0]);
          return;
        }
      }
      onSaveStep(stage.id, {
        ...draftStep,
        name: draftStep.name.trim(),
        identifier: draftStep.identifier || slugifyIdentifier(draftStep.name),
      });
      onClose();
    }
  };

  const toggleGoalItem = (
    list: string[],
    item: string,
    key: 'mavenGoals' | 'gradleTasksList'
  ) => {
    const exists = list.includes(item);
    const next = exists ? list.filter((g) => g !== item) : [...list, item];
    updateStepCfg(key, next);
  };

  const moveGoalItem = (
    list: string[],
    idx: number,
    dir: -1 | 1,
    key: 'mavenGoals' | 'gradleTasksList'
  ) => {
    const target = idx + dir;
    if (target < 0 || target >= list.length) return;
    const next = [...list];
    [next[idx], next[target]] = [next[target], next[idx]];
    updateStepCfg(key, next);
  };

  const effectivePipelineAppDir = (() => {
    if (!pipeline || pipeline.applicationType === 'Infrastructure') return '.';
    const bCfg =
      activeBranch && pipeline.multibranchConfig?.branchConfigs
        ? pipeline.multibranchConfig.branchConfigs[activeBranch]
        : undefined;
    const rawBranchDir = bCfg?.workingDirectory ? toRepoRelativeDir(bCfg.workingDirectory) : '.';
    if (rawBranchDir && rawBranchDir !== '.') return rawBranchDir;
    return toRepoRelativeDir(
      pipeline.applicationDirectory ||
        pipeline.multibranchConfig?.applicationDirectory ||
        pipeline.singleBranchRepo?.applicationDirectory ||
        './'
    );
  })();

  const renderCommandPreviewBox = (s: PipelineStep) => {
    let previewStep = s;
    if (effectivePipelineAppDir !== '.') {
      const sc = s.config || {};
      if (
        s.type === 'DockerBuildAndTag' ||
        s.type === 'ContainerImageBuild' ||
        s.type === 'DockerPush'
      ) {
        const curCtx = String(sc.buildContext || '').trim();
        const curDf = String(sc.dockerfilePath || '').trim();
        const ctxResolved =
          curCtx && toRepoRelativeDir(curCtx) !== '.'
            ? toRepoRelativeDir(curCtx)
            : curDf && curDf !== 'Dockerfile' && curDf !== './Dockerfile'
            ? '.'
            : effectivePipelineAppDir;
        const dfResolved = deriveDockerfilePath(
          ctxResolved !== '.' ? ctxResolved : effectivePipelineAppDir,
          curDf
        );
        previewStep = {
          ...s,
          config: { ...sc, buildContext: ctxResolved, dockerfilePath: dfResolved },
        };
      } else if (
        (s.type === 'ExecuteCommand' || s.type === 'RunCommand') &&
        (!sc.workingDirectory || sc.workingDirectory.trim() === '.' || sc.workingDirectory.trim() === './')
      ) {
        previewStep = {
          ...s,
          config: { ...sc, workingDirectory: effectivePipelineAppDir },
        };
      }
    }
    const preview = generateStepCommandPreview(previewStep, state.connectors);
    return (
      <div className="p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0C3346]">
            <Terminal className="w-3.5 h-3.5" />
            <span>Generated Command Preview</span>
          </div>
          {preview.missingRequired.length > 0 && (
            <span className="inline-flex items-center gap-1 text-[11px] text-amber-700">
              <AlertTriangle className="w-3 h-3" />
              <span>{preview.missingRequired.length} warning(s)</span>
            </span>
          )}
        </div>

        <pre className="p-2.5 rounded bg-[#082433] border border-[#16445B] text-[11px] font-mono text-[#D8E6EE] whitespace-pre-wrap break-all">
          {preview.command}
        </pre>

        {preview.jenkinsCommandBlock && (
          <div>
            <div className="text-[11px] font-medium text-[#64748B] mb-1">
              {s.type.startsWith('Terraform') || s.type.startsWith('CloudFormation')
                ? 'Jenkins Pipeline Execution (AWS Credentials Binding)'
                : 'Jenkins Pipeline Execution'}
            </div>
            <pre className="p-2.5 rounded bg-[#082433] border border-[#16445B] text-[11px] font-mono text-emerald-300 whitespace-pre-wrap break-all">
              {preview.jenkinsCommandBlock}
            </pre>
          </div>
        )}

        {preview.missingRequired.length > 0 && (
          <div className="text-[11px] text-amber-700 space-y-0.5">
            {preview.missingRequired.map((m, i) => (
              <div key={i}>• {m}</div>
            ))}
          </div>
        )}

        {preview.notes && <p className="text-[11px] text-[#64748B] leading-relaxed">{preview.notes}</p>}
        {preview.requiresBackendNote && (
          <p className="text-[11px] text-[#64748B] italic">{preview.requiresBackendNote}</p>
        )}
      </div>
    );
  };

  const renderStepSpecificFields = (s: PipelineStep) => {
    const c = s.config;
    switch (s.type) {
      // ========================
      // JAVA: MAVEN BUILD
      // ========================
      case 'MavenBuild': {
        const selectedGoals = c.mavenGoals || ['clean', 'test', 'package'];
        return (
          <div className="space-y-4">
            {/* Maven Settings */}
            <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="text-xs font-semibold text-[#0C3346]">Maven Settings</div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Maven Version</label>
                  <select
                    value={c.mavenVersion || '3.9.6'}
                    onChange={(e) => updateStepCfg('mavenVersion', e.target.value)}
                    className={inputCls}
                  >
                    <option value="3.8.8">Maven 3.8.8</option>
                    <option value="3.9.6">Maven 3.9.6</option>
                    <option value="3.9.9">Maven 3.9.9</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>JDK Version</label>
                  <select
                    value={c.jdkVersion || '21'}
                    onChange={(e) => updateStepCfg('jdkVersion', e.target.value)}
                    className={inputCls}
                  >
                    <option value="11">JDK 11</option>
                    <option value="17">JDK 17</option>
                    <option value="21">JDK 21</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>pom.xml Path</label>
                  <input
                    type="text"
                    value={c.pomPath || 'pom.xml'}
                    onChange={(e) => updateStepCfg('pomPath', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Working Directory</label>
                  <input
                    type="text"
                    value={c.workingDirectory || '.'}
                    onChange={(e) => updateStepCfg('workingDirectory', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              </div>
            </div>

            {/* Maven Execution Section */}
            <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="text-xs font-semibold text-[#0C3346]">
                Maven Execution & Lifecycle Goals
              </div>

              <div>
                <label className={labelCls}>Quick Goal Combinations</label>
                <div className="flex flex-wrap gap-1.5">
                  {MAVEN_SHORTCUTS.map((combo) => {
                    const label = combo.join(' ');
                    const isSame =
                      selectedGoals.length === combo.length &&
                      combo.every((g, i) => selectedGoals[i] === g);
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() => updateStepCfg('mavenGoals', [...combo])}
                        className={`px-2.5 py-1 rounded text-[11px] font-mono border transition-colors cursor-pointer ${
                          isSame
                            ? 'border-[#0C3346] bg-[#EBF2F7] text-[#0C3346]'
                            : 'border-[#CBD5E1] bg-[#F4F7FA] text-[#475569] hover:text-[#0C3346]'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className={labelCls}>Select Lifecycle Goals</label>
                <div className="grid grid-cols-4 gap-1.5">
                  {MAVEN_LIFECYCLE_GOALS.map((goal) => {
                    const active = selectedGoals.includes(goal);
                    return (
                      <button
                        key={goal}
                        type="button"
                        onClick={() => toggleGoalItem(selectedGoals, goal, 'mavenGoals')}
                        className={`px-2 py-1.5 rounded text-xs font-mono border transition-colors cursor-pointer ${
                          active
                            ? 'border-[#0C3346] bg-[#EBF2F7] text-[#0C3346]'
                            : 'border-[#CBD5E1] bg-[#F4F7FA] text-[#64748B] hover:text-[#0C3346]'
                        }`}
                      >
                        {goal}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className={labelCls}>Execution Order ({selectedGoals.length} selected)</label>
                {selectedGoals.length === 0 ? (
                  <p className="text-[11px] text-amber-700">
                    Select one or more Maven goals above.
                  </p>
                ) : (
                  <div className="space-y-1">
                    {selectedGoals.map((g, idx) => (
                      <div
                        key={`${g}-${idx}`}
                        className="flex items-center justify-between px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1]"
                      >
                        <span className="text-xs font-mono text-[#0C3346] tabular-nums">
                          {idx + 1}. {g}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveGoalItem(selectedGoals, idx, -1, 'mavenGoals')}
                            className="p-1 text-[#64748B] hover:text-[#0C3346] disabled:opacity-30 cursor-pointer"
                            title="Move up"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === selectedGoals.length - 1}
                            onClick={() => moveGoalItem(selectedGoals, idx, 1, 'mavenGoals')}
                            className="p-1 text-[#64748B] hover:text-[#0C3346] disabled:opacity-30 cursor-pointer"
                            title="Move down"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Maven Profiles (-P)</label>
                  <input
                    type="text"
                    value={c.mavenProfiles || ''}
                    onChange={(e) => updateStepCfg('mavenProfiles', e.target.value)}
                    placeholder="prod,integration"
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Test Failure Handling</label>
                  <select
                    value={c.testFailureHandling || 'FailBuild'}
                    onChange={(e) => updateStepCfg('testFailureHandling', e.target.value)}
                    className={inputCls}
                  >
                    <option value="FailBuild">Fail Build on Test Failure</option>
                    <option value="IgnoreFailures">Ignore Test Failures</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-[#0F2433]">
                <input
                  type="checkbox"
                  checked={Boolean(c.skipTests)}
                  onChange={(e) => updateStepCfg('skipTests', e.target.checked)}
                />
                <span>Skip Tests (-DskipTests)</span>
              </label>

              <div>
                <label className={labelCls}>Additional Maven Arguments</label>
                <input
                  type="text"
                  value={c.additionalArgs || ''}
                  onChange={(e) => updateStepCfg('additionalArgs', e.target.value)}
                  placeholder="-B -U -T 1C"
                  className={monoInputCls}
                />
              </div>
            </div>

            {/* Environment Section */}
            <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#0C3346]">Maven Environment</span>
                {renderResourceLink('secrets', 'Manage Secrets')}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Maven settings.xml Path</label>
                  <input
                    type="text"
                    value={c.mavenSettingsXml || ''}
                    onChange={(e) => updateStepCfg('mavenSettingsXml', e.target.value)}
                    placeholder="settings.xml"
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Repository Credentials Ref</label>
                  <input
                    type="text"
                    value={c.repoCredentialsRef || ''}
                    onChange={(e) => updateStepCfg('repoCredentialsRef', e.target.value)}
                    placeholder='<+secrets.getValue("nexus-credentials")>'
                    className={monoInputCls}
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('env')}
                className="text-[11px] text-[#0C3346] hover:underline cursor-pointer"
              >
                Configure custom step Environment Variables ({s.envVariables.length}) →
              </button>
            </div>
          </div>
        );
      }

      // ========================
      // JAVA: GRADLE BUILD
      // ========================
      case 'GradleBuild': {
        const selectedTasks = c.gradleTasksList || ['clean', 'build'];
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="text-xs font-semibold text-[#0C3346]">Gradle Build Configuration</div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Gradle Version</label>
                <select
                  value={c.gradleVersion || '8.7'}
                  onChange={(e) => updateStepCfg('gradleVersion', e.target.value)}
                  className={inputCls}
                >
                  <option value="7.6">Gradle 7.6</option>
                  <option value="8.5">Gradle 8.5</option>
                  <option value="8.7">Gradle 8.7</option>
                  <option value="8.10">Gradle 8.10</option>
                </select>
              </div>
              <div>
                <label className={labelCls}>JDK Version</label>
                <select
                  value={c.jdkVersion || '17'}
                  onChange={(e) => updateStepCfg('jdkVersion', e.target.value)}
                  className={inputCls}
                >
                  <option value="11">JDK 11</option>
                  <option value="17">JDK 17</option>
                  <option value="21">JDK 21</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>build.gradle Path</label>
                <input
                  type="text"
                  value={c.buildGradlePath || 'build.gradle'}
                  onChange={(e) => updateStepCfg('buildGradlePath', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Working Directory</label>
                <input
                  type="text"
                  value={c.workingDirectory || '.'}
                  onChange={(e) => updateStepCfg('workingDirectory', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>

            <div>
              <label className={labelCls}>Gradle Tasks</label>
              <div className="grid grid-cols-4 gap-1.5">
                {GRADLE_COMMON_TASKS.map((t) => {
                  const active = selectedTasks.includes(t);
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => toggleGoalItem(selectedTasks, t, 'gradleTasksList')}
                      className={`px-2 py-1.5 rounded text-xs font-mono border transition-colors cursor-pointer ${
                        active
                          ? 'border-[#0C3346] bg-[#EBF2F7] text-[#0C3346]'
                          : 'border-[#CBD5E1] bg-[#F4F7FA] text-[#64748B] hover:text-[#0C3346]'
                      }`}
                    >
                      {t}
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedTasks.length > 0 && (
              <div className="space-y-1">
                <label className={labelCls}>Task Execution Order</label>
                {selectedTasks.map((t, idx) => (
                  <div
                    key={`${t}-${idx}`}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1]"
                  >
                    <span className="text-xs font-mono text-[#0C3346] tabular-nums">
                      {idx + 1}. {t}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveGoalItem(selectedTasks, idx, -1, 'gradleTasksList')}
                        className="p-1 text-[#64748B] hover:text-[#0C3346] disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === selectedTasks.length - 1}
                        onClick={() => moveGoalItem(selectedTasks, idx, 1, 'gradleTasksList')}
                        className="p-1 text-[#64748B] hover:text-[#0C3346] disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Custom Tasks</label>
                <input
                  type="text"
                  value={c.customGradleTasks || ''}
                  onChange={(e) => updateStepCfg('customGradleTasks', e.target.value)}
                  placeholder="spotlessCheck jacocoTestReport"
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Gradle Properties (comma separated)</label>
                <input
                  type="text"
                  value={c.gradleProperties || ''}
                  onChange={(e) => updateStepCfg('gradleProperties', e.target.value)}
                  placeholder="env=prod,skipLint=false"
                  className={monoInputCls}
                />
              </div>
            </div>

            <div>
              <label className={labelCls}>Additional Arguments</label>
              <input
                type="text"
                value={c.additionalArgs || ''}
                onChange={(e) => updateStepCfg('additionalArgs', e.target.value)}
                placeholder="--no-daemon --stacktrace"
                className={monoInputCls}
              />
            </div>
          </div>
        );
      }

      // ========================
      // PYTHON BUILD STEPS
      // ========================
      case 'PythonDependencyInstall': {
        const mgr = c.dependencyManager || 'pip';
        const manifestValue =
          c.manifestFile !== undefined
            ? c.manifestFile
            : mgr === 'Poetry'
            ? 'pyproject.toml'
            : 'requirements.txt';
        const effectiveInstallCmd = c.buildCommand?.trim()
          ? c.buildCommand
          : buildPythonInstallCommand(c);

        const handleManagerChange = (nextMgr: 'pip' | 'Poetry') => {
          const prevAuto = buildPythonInstallCommand(c);
          const curManifest = (c.manifestFile || '').trim();
          const nextManifest =
            nextMgr === 'Poetry'
              ? !curManifest || curManifest === 'requirements.txt'
                ? 'pyproject.toml'
                : curManifest
              : !curManifest || curManifest === 'pyproject.toml'
              ? 'requirements.txt'
              : curManifest;
          const nextCfg = {
            ...c,
            dependencyManager: nextMgr,
            manifestFile: nextManifest,
          };
          const prevCmd = (c.buildCommand || '').trim();
          const isStalePipCmd = nextMgr === 'Poetry' && /^pip\s+install\s+-r\s+\S+$/i.test(prevCmd);
          const isStalePoetryCmd =
            nextMgr !== 'Poetry' && /pip\s+install\s+poetry==/i.test(prevCmd) && /poetry\s+install/i.test(prevCmd);
          const shouldAutoUpdateCmd = !prevCmd || prevCmd === prevAuto || isStalePipCmd || isStalePoetryCmd;
          updateStepCfgBatch({
            dependencyManager: nextMgr,
            manifestFile: nextManifest,
            ...(shouldAutoUpdateCmd ? { buildCommand: buildPythonInstallCommand(nextCfg) } : {}),
          });
        };

        const handleManifestChange = (nextManifest: string) => {
          const prevAuto = buildPythonInstallCommand(c);
          const nextCfg = { ...c, manifestFile: nextManifest };
          const prevCmd = (c.buildCommand || '').trim();
          const shouldAutoUpdateCmd = !prevCmd || prevCmd === prevAuto;
          updateStepCfgBatch({
            manifestFile: nextManifest,
            ...(shouldAutoUpdateCmd ? { buildCommand: buildPythonInstallCommand(nextCfg) } : {}),
          });
        };

        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="text-xs font-semibold text-[#0C3346]">
              Python Dependency Installation
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Python Runtime Version *</label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    list="python-runtime-versions-list"
                    value={c.pythonVersion ?? '3.12'}
                    onChange={(e) => {
                      setPyRuntimeCheck({ checking: false });
                      updateStepCfg('pythonVersion', e.target.value);
                    }}
                    onBlur={(e) => void validatePythonVersion(e.target.value)}
                    placeholder="3.10, 3.10.5, 3.12, 3.13"
                    className={monoInputCls}
                  />
                  <button
                    type="button"
                    onClick={() => void validatePythonVersion(c.pythonVersion || '3.12')}
                    disabled={pyRuntimeCheck.checking}
                    className="px-2.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] font-medium text-[#0F2433] shrink-0 cursor-pointer"
                  >
                    {pyRuntimeCheck.checking ? '...' : 'Verify'}
                  </button>
                </div>
                <datalist id="python-runtime-versions-list">
                  <option value="3.13" />
                  <option value="3.12" />
                  <option value="3.11" />
                  <option value="3.10" />
                  <option value="3.10.5" />
                </datalist>
              </div>
              <div>
                <label className={labelCls}>Dependency Manager</label>
                <select
                  value={mgr}
                  onChange={(e) => handleManagerChange(e.target.value as 'pip' | 'Poetry')}
                  className={inputCls}
                >
                  <option value="pip">pip (requirements.txt)</option>
                  <option value="Poetry">Poetry (pyproject.toml)</option>
                </select>
              </div>
            </div>

            {pyRuntimeCheck.message && (
              <div
                className={`text-[11px] px-2.5 py-1.5 rounded border ${
                  pyRuntimeCheck.valid
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-rose-200 bg-rose-50 text-rose-700'
                }`}
              >
                {pyRuntimeCheck.message}
              </div>
            )}

            {mgr === 'Poetry' && (
              <div>
                <label className={labelCls}>Poetry Version *</label>
                <input
                  type="text"
                  value={c.poetryVersion || ''}
                  onChange={(e) => updateStepCfg('poetryVersion', e.target.value)}
                  placeholder="e.g. 1.1.13, 1.8.5, or 2.1.0"
                  className={monoInputCls}
                />
                {!String(c.poetryVersion || '').trim() && (
                  <p className="text-[11px] text-amber-700 mt-1">
                    Required: specify the exact Poetry version for{' '}
                    <span className="font-mono">POETRY_VERSION</span>.
                  </p>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>
                  {mgr === 'Poetry' ? 'Manifest File Path' : 'Requirements File Path'}
                </label>
                <input
                  type="text"
                  value={manifestValue}
                  onChange={(e) => handleManifestChange(e.target.value)}
                  placeholder={mgr === 'Poetry' ? 'pyproject.toml' : 'requirements.txt'}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Working Directory</label>
                <input
                  type="text"
                  value={c.workingDirectory || '.'}
                  onChange={(e) => updateStepCfg('workingDirectory', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>

            <div>
              <label className={labelCls}>Generated Installation Command</label>
              {mgr === 'Poetry' ? (
                <textarea
                  rows={2}
                  value={effectiveInstallCmd}
                  onChange={(e) => updateStepCfg('buildCommand', e.target.value)}
                  className={monoInputCls}
                />
              ) : (
                <input
                  type="text"
                  value={effectiveInstallCmd}
                  onChange={(e) => updateStepCfg('buildCommand', e.target.value)}
                  className={monoInputCls}
                />
              )}
              {mgr === 'Poetry' && (
                <p className="text-[11px] text-[#64748B] mt-1">
                  Exports{' '}
                  <span className="font-mono text-[#0F2433]">
                    POETRY_VERSION={c.poetryVersion || '<required>'}
                  </span>
                  ,{' '}
                  <span className="font-mono text-[#0F2433]">
                    POETRY_VIRTUALENVS_IN_PROJECT=true
                  </span>
                  , and{' '}
                  <span className="font-mono text-[#0F2433]">POETRY_NO_INTERACTION=1</span> in
                  Jenkinsfile environment.
                </p>
              )}
            </div>
          </div>
        );
      }

      case 'PythonUnitTests': {
        const mgr = c.dependencyManager || 'pip';
        const effectiveTestCmd = c.testCommand?.trim()
          ? c.testCommand
          : buildPythonTestCommand(c);

        const updateTestField = (patch: Record<string, unknown>) => {
          const prevAuto = buildPythonTestCommand(c);
          const nextCfg = { ...c, ...patch };
          const prevCmd = (c.testCommand || '').trim();
          const nextMgr = (nextCfg.dependencyManager as string | undefined) || 'pip';
          const isStalePipTest = nextMgr === 'Poetry' && /^pytest(?:\s|$)/i.test(prevCmd);
          const isStalePoetryTest = nextMgr !== 'Poetry' && /^poetry\s+run\s+pytest(?:\s|$)/i.test(prevCmd);
          const shouldAutoUpdateCmd = !prevCmd || prevCmd === prevAuto || isStalePipTest || isStalePoetryTest;
          updateStepCfgBatch({
            ...patch,
            ...(shouldAutoUpdateCmd ? { testCommand: buildPythonTestCommand(nextCfg) } : {}),
          });
        };

        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="text-xs font-semibold text-[#0C3346]">
              Python Unit Tests Configuration
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Python Runtime Version *</label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    list="python-runtime-versions-list"
                    value={c.pythonVersion ?? '3.12'}
                    onChange={(e) => {
                      setPyRuntimeCheck({ checking: false });
                      updateStepCfg('pythonVersion', e.target.value);
                    }}
                    onBlur={(e) => void validatePythonVersion(e.target.value)}
                    placeholder="3.10, 3.10.5, 3.12, 3.13"
                    className={monoInputCls}
                  />
                  <button
                    type="button"
                    onClick={() => void validatePythonVersion(c.pythonVersion || '3.12')}
                    disabled={pyRuntimeCheck.checking}
                    className="px-2.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] font-medium text-[#0F2433] shrink-0 cursor-pointer"
                  >
                    {pyRuntimeCheck.checking ? '...' : 'Verify'}
                  </button>
                </div>
                <datalist id="python-runtime-versions-list">
                  <option value="3.13" />
                  <option value="3.12" />
                  <option value="3.11" />
                  <option value="3.10" />
                  <option value="3.10.5" />
                </datalist>
              </div>
              <div>
                <label className={labelCls}>Dependency Manager</label>
                <select
                  value={mgr}
                  onChange={(e) =>
                    updateTestField({ dependencyManager: e.target.value as 'pip' | 'Poetry' })
                  }
                  className={inputCls}
                >
                  <option value="pip">pip (pytest)</option>
                  <option value="Poetry">Poetry (poetry run pytest)</option>
                </select>
              </div>
            </div>

            {pyRuntimeCheck.message && (
              <div
                className={`text-[11px] px-2.5 py-1.5 rounded border ${
                  pyRuntimeCheck.valid
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-rose-200 bg-rose-50 text-rose-700'
                }`}
              >
                {pyRuntimeCheck.message}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Test Directory</label>
                <input
                  type="text"
                  value={c.testDirectory ?? 'tests'}
                  onChange={(e) => updateTestField({ testDirectory: e.target.value })}
                  placeholder="tests"
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Working Directory</label>
                <input
                  type="text"
                  value={c.workingDirectory || '.'}
                  onChange={(e) => updateStepCfg('workingDirectory', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-[#0F2433] pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(c.enableCoverage)}
                onChange={(e) => updateTestField({ enableCoverage: e.target.checked })}
              />
              <span>Enable Code Coverage (--cov / coverage.xml)</span>
            </label>

            {c.enableCoverage && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Coverage Source Directory</label>
                  <input
                    type="text"
                    value={c.coverageSource ?? 'src'}
                    onChange={(e) => updateTestField({ coverageSource: e.target.value })}
                    placeholder="src"
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Coverage Report Path</label>
                  <input
                    type="text"
                    value={c.coverageReportPath ?? 'coverage.xml'}
                    onChange={(e) => updateTestField({ coverageReportPath: e.target.value })}
                    placeholder="coverage.xml"
                    className={monoInputCls}
                  />
                </div>
              </div>
            )}

            <div>
              <label className={labelCls}>Test Command</label>
              <input
                type="text"
                value={effectiveTestCmd}
                onChange={(e) => updateStepCfg('testCommand', e.target.value)}
                className={monoInputCls}
              />
            </div>
          </div>
        );
      }

      case 'PythonBuild':
      case 'PythonPackageCreation':
      case 'PythonPublish':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="text-xs font-semibold text-[#0C3346]">Python Build Configuration</div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Python Runtime Version *</label>
                <input
                  type="text"
                  list="python-runtime-versions-list"
                  value={c.pythonVersion ?? '3.12'}
                  onChange={(e) => {
                    setPyRuntimeCheck({ checking: false });
                    updateStepCfg('pythonVersion', e.target.value);
                  }}
                  onBlur={(e) => void validatePythonVersion(e.target.value)}
                  placeholder="3.10, 3.10.5, 3.12, 3.13"
                  className={monoInputCls}
                />
                <datalist id="python-runtime-versions-list">
                  <option value="3.13" />
                  <option value="3.12" />
                  <option value="3.11" />
                  <option value="3.10" />
                  <option value="3.10.5" />
                </datalist>
              </div>
              <div>
                <label className={labelCls}>Dependency Manager</label>
                <select
                  value={c.dependencyManager || 'pip'}
                  onChange={(e) => updateStepCfg('dependencyManager', e.target.value)}
                  className={inputCls}
                >
                  <option value="pip">pip</option>
                  <option value="Poetry">Poetry</option>
                </select>
              </div>
            </div>
            {pyRuntimeCheck.message && (
              <div
                className={`text-[11px] px-2.5 py-1.5 rounded border ${
                  pyRuntimeCheck.valid
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-rose-200 bg-rose-50 text-rose-700'
                }`}
              >
                {pyRuntimeCheck.message}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Manifest File</label>
                <input
                  type="text"
                  value={c.manifestFile || 'pyproject.toml'}
                  onChange={(e) => updateStepCfg('manifestFile', e.target.value)}
                  placeholder="requirements.txt or pyproject.toml"
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Working Directory</label>
                <input
                  type="text"
                  value={c.workingDirectory || '.'}
                  onChange={(e) => updateStepCfg('workingDirectory', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Execution Command</label>
              <input
                type="text"
                value={c.buildCommand || ''}
                onChange={(e) => updateStepCfg('buildCommand', e.target.value)}
                className={monoInputCls}
              />
            </div>
            {s.type === 'PythonPublish' && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <label className={labelCls}>Publish Registry / Repo</label>
                  <input
                    type="text"
                    value={c.publishRegistry || ''}
                    onChange={(e) => updateStepCfg('publishRegistry', e.target.value)}
                    placeholder="nexus-pypi"
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-medium text-[#0F2433]">Credentials Ref</label>
                    {renderResourceLink('secrets', 'Secrets')}
                  </div>
                  <input
                    type="text"
                    value={c.repoCredentialsRef || ''}
                    onChange={(e) => updateStepCfg('repoCredentialsRef', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              </div>
            )}
          </div>
        );

      // ========================
      // NODE.JS BUILD STEPS
      // ========================
      case 'NpmInstall':
      case 'YarnInstall':
      case 'NodeBuild':
      case 'NodeUnitTests':
      case 'NodePackageCreation':
      case 'NodePublish':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="text-xs font-semibold text-[#0C3346]">Node.js Build Configuration</div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Node Version</label>
                <select
                  value={c.nodeVersion || '20'}
                  onChange={(e) => updateStepCfg('nodeVersion', e.target.value)}
                  className={inputCls}
                >
                  <option value="18">Node 18 LTS</option>
                  <option value="20">Node 20 LTS</option>
                  <option value="22">Node 22 Current</option>
                </select>
              </div>
              <div>
                <label className={labelCls}>Package Manager</label>
                <select
                  value={c.packageManager || 'npm'}
                  onChange={(e) => updateStepCfg('packageManager', e.target.value)}
                  className={inputCls}
                >
                  <option value="npm">npm</option>
                  <option value="yarn">yarn</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>package.json Path</label>
                <input
                  type="text"
                  value={c.packageJsonPath || 'package.json'}
                  onChange={(e) => updateStepCfg('packageJsonPath', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Working Directory</label>
                <input
                  type="text"
                  value={c.workingDirectory || '.'}
                  onChange={(e) => updateStepCfg('workingDirectory', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>
                {s.type === 'NodeUnitTests' ? 'Test Command' : 'Execution Command'}
              </label>
              <input
                type="text"
                value={s.type === 'NodeUnitTests' ? c.testCommand || '' : c.buildCommand || ''}
                onChange={(e) =>
                  updateStepCfg(
                    s.type === 'NodeUnitTests' ? 'testCommand' : 'buildCommand',
                    e.target.value
                  )
                }
                className={monoInputCls}
              />
            </div>
            {s.type === 'NodePublish' && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <label className={labelCls}>Registry URL</label>
                  <input
                    type="text"
                    value={
                      isPlaceholderNexusUrl(c.publishRegistry)
                        ? rewritePlaceholderNexusUrl(c.publishRegistry, provisionedNexusUrl)
                        : c.publishRegistry || ''
                    }
                    onChange={(e) => updateStepCfg('publishRegistry', e.target.value)}
                    placeholder={`${provisionedNexusUrl}/repository/npm-internal/`}
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-medium text-[#0F2433]">Credentials Ref</label>
                    {renderResourceLink('secrets', 'Secrets')}
                  </div>
                  <input
                    type="text"
                    value={c.repoCredentialsRef || ''}
                    onChange={(e) => updateStepCfg('repoCredentialsRef', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              </div>
            )}
          </div>
        );

      // ========================
      // SECURITY: SONARQUBE & SAST
      // ========================
      case 'SonarQubeScan':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0C3346]">SonarQube Scan</span>
              {renderResourceLink('connectors', 'Manage Connectors')}
            </div>
            <div>
              <label className={labelCls}>SonarQube Connector</label>
              <select
                value={c.connectorRef || 'sonarqube_prod'}
                onChange={(e) => updateStepCfg('connectorRef', e.target.value)}
                className={inputCls}
              >
                {state.connectors
                  .filter((cn) => cn.type === 'SonarQube')
                  .map((cn) => (
                    <option key={cn.id} value={cn.identifier}>
                      {cn.name} ({cn.identifier})
                    </option>
                  ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Project Key *</label>
                <input
                  type="text"
                  value={c.projectKey || ''}
                  onChange={(e) => updateStepCfg('projectKey', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Project Name</label>
                <input
                  type="text"
                  value={c.projectName || ''}
                  onChange={(e) => updateStepCfg('projectName', e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Source Directory</label>
                <input
                  type="text"
                  value={c.sourceDirectory || 'src/'}
                  onChange={(e) => updateStepCfg('sourceDirectory', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Test Directory (sonar.tests)</label>
                <input
                  type="text"
                  value={c.testDirectory || ''}
                  onChange={(e) => updateStepCfg('testDirectory', e.target.value)}
                  placeholder="tests"
                  className={monoInputCls}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Scanner Configuration</label>
                <select
                  value={c.scannerConfig || 'sonar-scanner'}
                  onChange={(e) => updateStepCfg('scannerConfig', e.target.value)}
                  className={inputCls}
                >
                  <option value="sonar-scanner">SonarScanner CLI</option>
                  <option value="maven">Maven Sonar Plugin (mvn sonar:sonar)</option>
                  <option value="gradle">Gradle Sonar Plugin (./gradlew sonar)</option>
                </select>
              </div>
              <div>
                <label className={labelCls}>Python Runtime Version (Optional)</label>
                <input
                  type="text"
                  value={c.pythonVersion || ''}
                  onChange={(e) => updateStepCfg('pythonVersion', e.target.value)}
                  placeholder="e.g. 3.10 or 3.12"
                  className={monoInputCls}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Coverage Report Path</label>
                <input
                  type="text"
                  value={c.coverageReportPath || ''}
                  onChange={(e) => updateStepCfg('coverageReportPath', e.target.value)}
                  placeholder="coverage.xml"
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Exclusions (sonar.exclusions)</label>
                <input
                  type="text"
                  value={c.exclusions || ''}
                  onChange={(e) => updateStepCfg('exclusions', e.target.value)}
                  placeholder="**/.venv/**,**/__pycache__/**"
                  className={monoInputCls}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Additional Arguments</label>
              <input
                type="text"
                value={c.additionalArgs || ''}
                onChange={(e) => updateStepCfg('additionalArgs', e.target.value)}
                placeholder="-Dsonar.log.level=INFO"
                className={monoInputCls}
              />
            </div>
          </div>
        );

      case 'QualityGate':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-teal-700">SonarQube Quality Gate</span>
              {renderResourceLink('connectors', 'Manage Connectors')}
            </div>
            <div>
              <label className={labelCls}>SonarQube Connector</label>
              <select
                value={c.connectorRef || 'sonarqube_prod'}
                onChange={(e) => updateStepCfg('connectorRef', e.target.value)}
                className={inputCls}
              >
                {state.connectors
                  .filter((cn) => cn.type === 'SonarQube')
                  .map((cn) => (
                    <option key={cn.id} value={cn.identifier}>
                      {cn.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Project Key *</label>
                <input
                  type="text"
                  value={c.projectKey || ''}
                  onChange={(e) => updateStepCfg('projectKey', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Quality Gate Timeout</label>
                <input
                  type="text"
                  value={c.qualityGateTimeout || '5m'}
                  onChange={(e) => updateStepCfg('qualityGateTimeout', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-[#0F2433]">
              <input
                type="checkbox"
                checked={c.failOnQualityGateError !== false}
                onChange={(e) => updateStepCfg('failOnQualityGateError', e.target.checked)}
              />
              <span>Fail Pipeline if Quality Gate Fails</span>
            </label>
          </div>
        );

      case 'SASTScan':
      case 'SecretDetection':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="text-xs font-semibold text-amber-700">Static Security Analysis</div>
            {s.type === 'SASTScan' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>SAST Engine</label>
                  <select
                    value={c.sastEngine || 'Semgrep'}
                    onChange={(e) => updateStepCfg('sastEngine', e.target.value)}
                    className={inputCls}
                  >
                    <option value="Semgrep">Semgrep</option>
                    <option value="Checkmarx">Checkmarx</option>
                    <option value="Snyk">Snyk Code</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Ruleset Path / Profile</label>
                  <input
                    type="text"
                    value={c.rulesetPath || 'p/security-audit'}
                    onChange={(e) => updateStepCfg('rulesetPath', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              </div>
            )}
            <div>
              <label className={labelCls}>Source Directory</label>
              <input
                type="text"
                value={c.sourceDirectory || '.'}
                onChange={(e) => updateStepCfg('sourceDirectory', e.target.value)}
                className={monoInputCls}
              />
            </div>
          </div>
        );

      // ========================
      // TRIVY (STRICT MAPPING TO vars/trivyScan.groovy)
      // ONLY: scanType, target, reportName
      // ========================
      case 'TrivyFSScan':
      case 'TrivyImageScan': {
        const currentScanType = c.scanType || (s.type === 'TrivyImageScan' ? 'image' : 'fs');
        const currentReportName = c.reportName || `trivy-${currentScanType}-report.html`;
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-amber-700">
                Trivy Scan (vars/trivyScan.groovy)
              </span>
              <span className="text-[11px] font-mono text-[#64748B]">--format table</span>
            </div>

            <div>
              <label className={labelCls}>Scan Type</label>
              <select
                value={currentScanType}
                onChange={(e) => {
                  const nextType = e.target.value as 'fs' | 'image';
                  const prevDefault = `trivy-${currentScanType}-report.html`;
                  const nextReport =
                    !c.reportName || c.reportName === prevDefault
                      ? `trivy-${nextType}-report.html`
                      : c.reportName;
                  const nextTarget =
                    !c.target || c.target === '.' || c.target === 'myapp:1.0'
                      ? nextType === 'image'
                        ? 'myapp:1.0'
                        : '.'
                      : c.target;
                  updateStepCfgBatch({
                    scanType: nextType,
                    reportName: nextReport,
                    target: nextTarget,
                  });
                }}
                className={inputCls}
              >
                <option value="fs">fs — Filesystem Scan</option>
                <option value="image">image — Container Image Scan</option>
              </select>
            </div>

            <div>
              <label className={labelCls}>
                Target * ({currentScanType === 'image' ? 'Image Name & Tag' : 'Directory Path'})
              </label>
              <input
                type="text"
                value={c.target ?? (currentScanType === 'image' ? 'myapp:1.0' : '.')}
                onChange={(e) => updateStepCfg('target', e.target.value)}
                placeholder={currentScanType === 'image' ? 'myapp:1.0' : '.'}
                className={monoInputCls}
              />
            </div>

            <div>
              <label className={labelCls}>Report Name</label>
              <input
                type="text"
                value={currentReportName}
                onChange={(e) => updateStepCfg('reportName', e.target.value)}
                placeholder={`trivy-${currentScanType}-report.html`}
                className={monoInputCls}
              />
            </div>
          </div>
        );
      }

      // ========================
      // ARTIFACT MANAGEMENT
      // ========================
      case 'MavenDeployNexus': {
        const goals = c.mavenGoals || ['clean', 'deploy'];
        return (
          <div className="space-y-4">
            <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="text-xs font-semibold text-indigo-700">Maven Settings</div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Maven Version</label>
                  <select
                    value={c.mavenVersion || '3.9.6'}
                    onChange={(e) => updateStepCfg('mavenVersion', e.target.value)}
                    className={inputCls}
                  >
                    <option value="3.8.8">Maven 3.8.8</option>
                    <option value="3.9.6">Maven 3.9.6</option>
                    <option value="3.9.9">Maven 3.9.9</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>JDK Version</label>
                  <select
                    value={c.jdkVersion || '21'}
                    onChange={(e) => updateStepCfg('jdkVersion', e.target.value)}
                    className={inputCls}
                  >
                    <option value="11">JDK 11</option>
                    <option value="17">JDK 17</option>
                    <option value="21">JDK 21</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>pom.xml Path</label>
                  <input
                    type="text"
                    value={c.pomPath || 'pom.xml'}
                    onChange={(e) => updateStepCfg('pomPath', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Working Directory</label>
                  <input
                    type="text"
                    value={c.workingDirectory || '.'}
                    onChange={(e) => updateStepCfg('workingDirectory', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              </div>
            </div>

            <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-indigo-700">
                  Nexus Repository Configuration
                </span>
                {renderResourceLink('connectors', 'Manage Connectors')}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Nexus Connector</label>
                  <select
                    value={c.connectorRef || 'nexus_releases'}
                    onChange={(e) => updateStepCfg('connectorRef', e.target.value)}
                    className={inputCls}
                  >
                    {state.connectors
                      .filter((cn) => cn.type === 'Nexus')
                      .map((cn) => (
                        <option key={cn.id} value={cn.identifier}>
                          {cn.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Nexus Repository *</label>
                  <input
                    type="text"
                    value={c.nexusRepo || 'maven-releases'}
                    onChange={(e) => updateStepCfg('nexusRepo', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              </div>
              <div>
                <label className={labelCls}>Nexus Repository URL</label>
                <input
                  type="text"
                  value={
                    isPlaceholderNexusUrl(c.nexusRepoUrl)
                      ? rewritePlaceholderNexusUrl(c.nexusRepoUrl, provisionedNexusUrl)
                      : c.nexusRepoUrl || ''
                  }
                  onChange={(e) => updateStepCfg('nexusRepoUrl', e.target.value)}
                  placeholder={resolveNexusRepoUrl('', c.nexusRepo || 'maven-releases', provisionedNexusUrl, true)}
                  className={monoInputCls}
                />
                <p className="text-[11px] text-[#64748B] mt-1 font-mono">
                  Defaults to Ansible-provisioned Nexus: {resolveNexusRepoUrl('', c.nexusRepo || 'maven-releases', provisionedNexusUrl, true)}
                </p>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-[#0F2433]">
                    Credentials Reference
                  </label>
                  {renderResourceLink('secrets', 'Manage Secrets')}
                </div>
                <input
                  type="text"
                  value={c.uploadCredentialsRef || ''}
                  onChange={(e) => updateStepCfg('uploadCredentialsRef', e.target.value)}
                  placeholder='<+secrets.getValue("nexus-credentials")>'
                  className={monoInputCls}
                />
              </div>
            </div>

            <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="text-xs font-semibold text-indigo-700">Maven Deploy Goals & Options</div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Maven Goals (space separated)</label>
                  <input
                    type="text"
                    value={goals.join(' ')}
                    onChange={(e) =>
                      updateStepCfg(
                        'mavenGoals',
                        e.target.value.split(/\s+/).filter(Boolean)
                      )
                    }
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>settings.xml Path (optional)</label>
                  <input
                    type="text"
                    value={c.mavenSettingsXml || ''}
                    onChange={(e) => updateStepCfg('mavenSettingsXml', e.target.value)}
                    placeholder="Auto-generated from nexus-credentials (or e.g. settings.xml)"
                    className={monoInputCls}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Maven Profile</label>
                  <input
                    type="text"
                    value={c.mavenProfiles || ''}
                    onChange={(e) => updateStepCfg('mavenProfiles', e.target.value)}
                    placeholder="release"
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Version Override</label>
                  <input
                    type="text"
                    value={c.versionOverride || ''}
                    onChange={(e) => updateStepCfg('versionOverride', e.target.value)}
                    placeholder="1.14.0"
                    className={monoInputCls}
                  />
                </div>
              </div>
              <div>
                <label className={labelCls}>Additional Maven Arguments</label>
                <input
                  type="text"
                  value={c.additionalArgs || ''}
                  onChange={(e) => updateStepCfg('additionalArgs', e.target.value)}
                  placeholder="-B -DskipTests"
                  className={monoInputCls}
                />
              </div>
            </div>
          </div>
        );
      }

      case 'GradlePublishNexus':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-indigo-700">
                Gradle Publish to Nexus
              </span>
              {renderResourceLink('connectors', 'Manage Connectors')}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Nexus Connector</label>
                <select
                  value={c.connectorRef || 'nexus_releases'}
                  onChange={(e) => updateStepCfg('connectorRef', e.target.value)}
                  className={inputCls}
                >
                  {state.connectors
                    .filter((cn) => cn.type === 'Nexus')
                    .map((cn) => (
                      <option key={cn.id} value={cn.identifier}>
                        {cn.name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Nexus Repository *</label>
                <input
                  type="text"
                  value={c.nexusRepo || 'maven-releases'}
                  onChange={(e) => updateStepCfg('nexusRepo', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Repository URL</label>
              <input
                type="text"
                value={
                  isPlaceholderNexusUrl(c.nexusRepoUrl)
                    ? rewritePlaceholderNexusUrl(c.nexusRepoUrl, provisionedNexusUrl)
                    : c.nexusRepoUrl || ''
                }
                onChange={(e) => updateStepCfg('nexusRepoUrl', e.target.value)}
                placeholder={resolveNexusRepoUrl('', c.nexusRepo || 'maven-releases', provisionedNexusUrl, true)}
                className={monoInputCls}
              />
              <p className="text-[11px] text-[#64748B] mt-1 font-mono">
                Defaults to Ansible-provisioned Nexus: {resolveNexusRepoUrl('', c.nexusRepo || 'maven-releases', provisionedNexusUrl, true)}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>build.gradle Path</label>
                <input
                  type="text"
                  value={c.buildGradlePath || 'build.gradle'}
                  onChange={(e) => updateStepCfg('buildGradlePath', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Publish Task</label>
                <input
                  type="text"
                  value={c.publishTask || 'publish'}
                  onChange={(e) => updateStepCfg('publishTask', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Version</label>
                <input
                  type="text"
                  value={c.version || '1.0.0'}
                  onChange={(e) => updateStepCfg('version', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-[#0F2433]">Credentials Ref</label>
                  {renderResourceLink('secrets', 'Secrets')}
                </div>
                <input
                  type="text"
                  value={c.uploadCredentialsRef || ''}
                  onChange={(e) => updateStepCfg('uploadCredentialsRef', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Additional Arguments</label>
              <input
                type="text"
                value={c.additionalArgs || ''}
                onChange={(e) => updateStepCfg('additionalArgs', e.target.value)}
                className={monoInputCls}
              />
            </div>
          </div>
        );

      case 'UploadGenericArtifact':
      case 'DownloadGenericArtifact':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-indigo-700">
                {s.type === 'UploadGenericArtifact'
                  ? 'Generic Artifact Upload'
                  : 'Download Generic Artifact'}
              </span>
              {renderResourceLink('connectors', 'Manage Connectors')}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Nexus / Artifact Connector</label>
                <select
                  value={c.connectorRef || 'nexus_releases'}
                  onChange={(e) => updateStepCfg('connectorRef', e.target.value)}
                  className={inputCls}
                >
                  {state.connectors
                    .filter((cn) => cn.type === 'Nexus' || cn.type === 'AWS')
                    .map((cn) => (
                      <option key={cn.id} value={cn.identifier}>
                        {cn.name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Repository</label>
                <input
                  type="text"
                  value={c.nexusRepo || 'raw-releases'}
                  onChange={(e) => updateStepCfg('nexusRepo', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Repository URL</label>
              <input
                type="text"
                value={
                  isPlaceholderNexusUrl(c.nexusRepoUrl)
                    ? rewritePlaceholderNexusUrl(c.nexusRepoUrl, provisionedNexusUrl)
                    : c.nexusRepoUrl || ''
                }
                onChange={(e) => updateStepCfg('nexusRepoUrl', e.target.value)}
                placeholder={resolveNexusRepoUrl('', c.nexusRepo || 'raw-releases', provisionedNexusUrl, false)}
                className={monoInputCls}
              />
              <p className="text-[11px] text-[#64748B] mt-1 font-mono">
                Defaults to Ansible-provisioned Nexus: {resolveNexusRepoUrl('', c.nexusRepo || 'raw-releases', provisionedNexusUrl, false)}
              </p>
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className={labelCls}>Artifact Name *</label>
                <input
                  type="text"
                  value={c.artifactName || ''}
                  onChange={(e) => updateStepCfg('artifactName', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Version</label>
                <input
                  type="text"
                  value={c.version || '1.0.0'}
                  onChange={(e) => updateStepCfg('version', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Packaging</label>
                <select
                  value={c.packaging || 'ZIP'}
                  onChange={(e) => updateStepCfg('packaging', e.target.value)}
                  className={inputCls}
                >
                  <option value="ZIP">ZIP</option>
                  <option value="TAR">TAR</option>
                  <option value="TGZ">TGZ</option>
                  <option value="BIN">BIN</option>
                  <option value="JAR">JAR</option>
                  <option value="WAR">WAR</option>
                </select>
              </div>
            </div>
            {s.type === 'UploadGenericArtifact' ? (
              <>
                <div>
                  <label className={labelCls}>File Path *</label>
                  <input
                    type="text"
                    value={c.filePath || ''}
                    onChange={(e) => updateStepCfg('filePath', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-medium text-[#0F2433]">Credentials Ref</label>
                    {renderResourceLink('secrets', 'Secrets')}
                  </div>
                  <input
                    type="text"
                    value={c.uploadCredentialsRef || ''}
                    onChange={(e) => updateStepCfg('uploadCredentialsRef', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              </>
            ) : (
              <div>
                <label className={labelCls}>Download Destination</label>
                <input
                  type="text"
                  value={c.downloadDestination || './artifacts/'}
                  onChange={(e) => updateStepCfg('downloadDestination', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            )}
          </div>
        );

      // ========================
      // CONTAINERIZATION (ONLY TWO STEPS)
      // ========================
      case 'DockerBuildAndTag':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="text-xs font-semibold text-[#0C3346]">Docker Build & Tag</div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Dockerfile Path</label>
                <input
                  type="text"
                  value={c.dockerfilePath || 'Dockerfile'}
                  onChange={(e) => updateStepCfg('dockerfilePath', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Build Context</label>
                <input
                  type="text"
                  value={c.buildContext || '.'}
                  onChange={(e) => updateStepCfg('buildContext', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Image Name *</label>
                <input
                  type="text"
                  value={c.imageName || ''}
                  onChange={(e) => updateStepCfg('imageName', e.target.value)}
                  placeholder="myapp"
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Image Tag *</label>
                <input
                  type="text"
                  value={c.imageTag || ''}
                  onChange={(e) => updateStepCfg('imageTag', e.target.value)}
                  placeholder="1.0"
                  className={monoInputCls}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Target Stage (Multi-stage)</label>
                <input
                  type="text"
                  value={c.targetStage || ''}
                  onChange={(e) => updateStepCfg('targetStage', e.target.value)}
                  placeholder="runtime"
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Docker Engine / Runtime</label>
                <select
                  value={c.dockerEngineConfig || 'BuildKit'}
                  onChange={(e) => updateStepCfg('dockerEngineConfig', e.target.value)}
                  className={inputCls}
                >
                  <option value="BuildKit">BuildKit (Default)</option>
                  <option value="DockerSocket">Docker Socket Daemon</option>
                  <option value="DockerBuildx">Docker Buildx (Multi-arch)</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Build Cache</label>
                <select
                  value={c.buildCache || 'enabled'}
                  onChange={(e) => updateStepCfg('buildCache', e.target.value)}
                  className={inputCls}
                >
                  <option value="enabled">Layer Cache Enabled</option>
                  <option value="no-cache">Disable Cache (--no-cache)</option>
                  <option value="cache-from">Remote Cache (--cache-from)</option>
                </select>
              </div>
              {c.buildCache === 'cache-from' && (
                <div>
                  <label className={labelCls}>Cache Repository</label>
                  <input
                    type="text"
                    value={c.cacheRepo || ''}
                    onChange={(e) => updateStepCfg('cacheRepo', e.target.value)}
                    placeholder="registry.example.com/myapp:cache"
                    className={monoInputCls}
                  />
                </div>
              )}
            </div>
            <div>
              <label className={labelCls}>Build Arguments (comma separated KEY=VAL)</label>
              <input
                type="text"
                value={c.buildArgs || ''}
                onChange={(e) => updateStepCfg('buildArgs', e.target.value)}
                placeholder="NODE_ENV=production,APP_VERSION=1.0"
                className={monoInputCls}
              />
            </div>
          </div>
        );

      case 'DockerPush':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0C3346]">Docker Push</span>
              {renderResourceLink('connectors', 'Manage Connectors')}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Container Registry Connector</label>
                <select
                  value={c.registryConnector || 'docker_ghcr'}
                  onChange={(e) => updateStepCfg('registryConnector', e.target.value)}
                  className={inputCls}
                >
                  {state.connectors
                    .filter((cn) => cn.type === 'DockerRegistry' || cn.type === 'AWS')
                    .map((cn) => (
                      <option key={cn.id} value={cn.identifier}>
                        {cn.name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Registry URL</label>
                <input
                  type="text"
                  value={c.registryUrl || ''}
                  onChange={(e) => updateStepCfg('registryUrl', e.target.value)}
                  placeholder="registry.example.com"
                  className={monoInputCls}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Image Name *</label>
                <input
                  type="text"
                  value={c.imageName || ''}
                  onChange={(e) => {
                    const nextImg = e.target.value;
                    if (!c.repository || c.repository === 'myapp' || c.repository === c.imageName) {
                      updateStepCfgBatch({ imageName: nextImg, repository: nextImg });
                    } else {
                      updateStepCfg('imageName', nextImg);
                    }
                  }}
                  placeholder="myapp"
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Image Tag *</label>
                <input
                  type="text"
                  value={c.imageTag || ''}
                  onChange={(e) => updateStepCfg('imageTag', e.target.value)}
                  placeholder="1.0"
                  className={monoInputCls}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Repository Path</label>
                <input
                  type="text"
                  value={c.repository || ''}
                  onChange={(e) => updateStepCfg('repository', e.target.value)}
                  placeholder="org/myapp"
                  className={monoInputCls}
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-[#0F2433]">Credentials Ref</label>
                  {renderResourceLink('secrets', 'Secrets')}
                </div>
                <input
                  type="text"
                  value={c.credentialsRef || ''}
                  onChange={(e) => updateStepCfg('credentialsRef', e.target.value)}
                  placeholder='<+secrets.getValue("harbor-credentials")>'
                  className={monoInputCls}
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-[#0F2433] pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(c.insecureRegistry) || /^http:\/\//i.test(c.registryUrl || '')}
                onChange={(e) => updateStepCfg('insecureRegistry', e.target.checked)}
              />
              <span>
                Allow insecure HTTP registry (--insecure); HTTPS Harbor endpoints verify TLS
                automatically
              </span>
            </label>
          </div>
        );

      // ========================
      // DEPLOYMENT STEPS
      // ========================
      case 'KubernetesDeploy':
      case 'KubernetesApply':
      case 'KubernetesRollback':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-700">
                Kubernetes Rollout Configuration
              </span>
              {renderResourceLink('infrastructure', 'Manage Infrastructure')}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Target Cluster</label>
                <input
                  type="text"
                  value={c.cluster || ''}
                  onChange={(e) => updateStepCfg('cluster', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Namespace</label>
                <input
                  type="text"
                  value={c.namespace || 'default'}
                  onChange={(e) => updateStepCfg('namespace', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            {s.type !== 'KubernetesRollback' && (
              <div>
                <label className={labelCls}>Manifest Path</label>
                <input
                  type="text"
                  value={c.manifestPath || ''}
                  onChange={(e) => updateStepCfg('manifestPath', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            )}
            {s.type !== 'KubernetesApply' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Deployment Name</label>
                  <input
                    type="text"
                    value={c.deploymentName || ''}
                    onChange={(e) => updateStepCfg('deploymentName', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
                {s.type === 'KubernetesRollback' ? (
                  <div>
                    <label className={labelCls}>Rollback Revision (0 = previous)</label>
                    <input
                      type="text"
                      value={c.rollbackRevision || '0'}
                      onChange={(e) => updateStepCfg('rollbackRevision', e.target.value)}
                      className={monoInputCls}
                    />
                  </div>
                ) : (
                  <div>
                    <label className={labelCls}>Replicas</label>
                    <input
                      type="number"
                      min={1}
                      value={c.replicas ?? 2}
                      onChange={(e) => updateStepCfg('replicas', Number(e.target.value))}
                      className={monoInputCls}
                    />
                  </div>
                )}
              </div>
            )}
            {s.type === 'KubernetesDeploy' && (
              <div>
                <label className={labelCls}>Container Image</label>
                <input
                  type="text"
                  value={c.containerImage || ''}
                  onChange={(e) => updateStepCfg('containerImage', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            )}
          </div>
        );

      case 'HelmDeploy':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-700">
                Helm Upgrade / Install
              </span>
              {renderResourceLink('environments', 'Environments')}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Helm Release Name</label>
                <input
                  type="text"
                  value={c.helmRelease || ''}
                  onChange={(e) => updateStepCfg('helmRelease', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Namespace</label>
                <input
                  type="text"
                  value={c.namespace || 'default'}
                  onChange={(e) => updateStepCfg('namespace', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Helm Chart URI / Path *</label>
              <input
                type="text"
                value={c.helmChart || ''}
                onChange={(e) => updateStepCfg('helmChart', e.target.value)}
                className={monoInputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Values File</label>
              <input
                type="text"
                value={c.helmValuesFile || ''}
                onChange={(e) => updateStepCfg('helmValuesFile', e.target.value)}
                className={monoInputCls}
              />
            </div>
          </div>
        );

      case 'ArgoCDSync':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-700">
                Argo CD GitOps Sync
              </span>
              {renderResourceLink('connectors', 'Connectors')}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Argo CD Connector</label>
                <select
                  value={c.connectorRef || 'argocd_prod'}
                  onChange={(e) => updateStepCfg('connectorRef', e.target.value)}
                  className={inputCls}
                >
                  {state.connectors
                    .filter((cn) => cn.type === 'ArgoCD')
                    .map((cn) => (
                      <option key={cn.id} value={cn.identifier}>
                        {cn.name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Application Name *</label>
                <input
                  type="text"
                  value={c.argoAppName || ''}
                  onChange={(e) => updateStepCfg('argoAppName', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>GitOps Repository URL</label>
              <input
                type="text"
                value={c.repoUrl || ''}
                onChange={(e) => updateStepCfg('repoUrl', e.target.value)}
                className={monoInputCls}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Target Revision</label>
                <input
                  type="text"
                  value={c.targetRevision || 'main'}
                  onChange={(e) => updateStepCfg('targetRevision', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Sync Strategy</label>
                <select
                  value={c.syncStrategy || 'AutomatedWithPrune'}
                  onChange={(e) => updateStepCfg('syncStrategy', e.target.value)}
                  className={inputCls}
                >
                  <option value="Automated">Automated</option>
                  <option value="AutomatedWithPrune">Automated + Prune</option>
                  <option value="Manual">Manual Sync Trigger</option>
                </select>
              </div>
            </div>
          </div>
        );

      case 'DeploymentVerification':
      case 'HealthCheck':
      case 'HTTPRequest':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="text-xs font-semibold text-[#0C3346]">HTTP & Verification Settings</div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>Method</label>
                <select
                  value={c.httpMethod || 'GET'}
                  onChange={(e) => updateStepCfg('httpMethod', e.target.value)}
                  className={inputCls}
                >
                  <option value="GET">GET</option>
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                  <option value="DELETE">DELETE</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className={labelCls}>Endpoint URL *</label>
                <input
                  type="text"
                  value={c.httpUrl || ''}
                  onChange={(e) => updateStepCfg('httpUrl', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Expected Status Code</label>
                <input
                  type="number"
                  value={c.expectedStatus ?? 200}
                  onChange={(e) => updateStepCfg('expectedStatus', Number(e.target.value))}
                  className={monoInputCls}
                />
              </div>
              {s.type === 'DeploymentVerification' && (
                <div>
                  <label className={labelCls}>Verification Duration</label>
                  <input
                    type="text"
                    value={c.verificationDuration || '5m'}
                    onChange={(e) => updateStepCfg('verificationDuration', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              )}
            </div>
            <div>
              <label className={labelCls}>Headers (JSON)</label>
              <input
                type="text"
                value={c.headers || ''}
                onChange={(e) => updateStepCfg('headers', e.target.value)}
                className={monoInputCls}
              />
            </div>
          </div>
        );

      // ========================
      // INFRASTRUCTURE STEPS
      // ========================
      case 'GitCheckout':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0C3346]">Git Repository Checkout</span>
              {renderResourceLink('connectors', 'Manage Connectors')}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Git Connector</label>
                <select
                  value={c.connectorRef || 'github_enterprise_conn'}
                  onChange={(e) => updateStepCfg('connectorRef', e.target.value)}
                  className={inputCls}
                >
                  {state.connectors
                    .filter((cn) => ['GitHub', 'GitLab', 'Bitbucket'].includes(cn.type))
                    .map((cn) => (
                      <option key={cn.id} value={cn.identifier}>
                        {cn.name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Branch</label>
                <input
                  type="text"
                  value={c.branch || 'main'}
                  onChange={(e) => updateStepCfg('branch', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Repository URL</label>
              <input
                type="text"
                value={c.repoUrl || ''}
                onChange={(e) => updateStepCfg('repoUrl', e.target.value)}
                className={monoInputCls}
              />
            </div>
          </div>
        );

      case 'TerraformInit':
      case 'TerraformFormat':
      case 'TerraformValidate':
      case 'TerraformPlan':
      case 'TerraformApply':
      case 'TerraformDestroy': {
        const needsAwsCreds =
          s.type === 'TerraformInit' ||
          s.type === 'TerraformPlan' ||
          s.type === 'TerraformApply' ||
          s.type === 'TerraformDestroy';
        const awsConnectors = state.connectors.filter((cn) => cn.type === 'AWS');
        const varMode = c.varFileMode || (c.varFile ? 'always' : 'none');

        return (
          <div className="space-y-4">
            <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="text-xs font-semibold text-emerald-700">Terraform Configuration</div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Terraform Version</label>
                  <input
                    type="text"
                    value={c.terraformVersion || '1.9.5'}
                    onChange={(e) => updateStepCfg('terraformVersion', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Working Directory</label>
                  <input
                    type="text"
                    value={c.workingDirectory || 'terraform/prod'}
                    onChange={(e) => updateStepCfg('workingDirectory', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              </div>
              {s.type === 'TerraformFormat' && (
                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-xs text-[#0F2433]">
                    <input
                      type="checkbox"
                      checked={c.fmtCheckOnly !== false}
                      onChange={(e) => updateStepCfg('fmtCheckOnly', e.target.checked)}
                    />
                    <span>Check Formatting Only (-check)</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs text-[#0F2433]">
                    <input
                      type="checkbox"
                      checked={c.fmtRecursive !== false}
                      onChange={(e) => updateStepCfg('fmtRecursive', e.target.checked)}
                    />
                    <span>Recursive Subdirectories (-recursive)</span>
                  </label>
                </div>
              )}
              {s.type === 'TerraformInit' && (
                <div>
                  <label className={labelCls}>Backend Config File (-backend-config)</label>
                  <input
                    type="text"
                    value={c.backendConfig || ''}
                    onChange={(e) => updateStepCfg('backendConfig', e.target.value)}
                    placeholder="backend-prod.hcl"
                    className={monoInputCls}
                  />
                </div>
              )}
              {s.type === 'TerraformApply' && (
                <>
                  <div className="px-3 py-2 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-700">
                    Executes the saved execution plan (<code className="font-mono">{c.planOutFile || 'tfplan'}</code>) directly using <code className="font-mono">-input=false</code> without re-passing <code className="font-mono">-var-file</code> or runtime variables.
                  </div>
                  <div>
                    <label className={labelCls}>Saved Plan File</label>
                    <input
                      type="text"
                      value={c.planOutFile || 'tfplan'}
                      onChange={(e) => updateStepCfg('planOutFile', e.target.value)}
                      className={monoInputCls}
                    />
                  </div>
                </>
              )}
              {s.type === 'TerraformPlan' && (
                <TerraformVariableConfigPanel
                  repoUrl={pipelineRepoContext?.repoUrl}
                  branch={pipelineRepoContext?.branch || 'main'}
                  githubConnectionId={pipelineRepoContext?.githubConnectionId}
                  workingDirectory={c.workingDirectory || 'terraform/prod'}
                  autoLoadedVarFiles={c.autoLoadedVarFiles || []}
                  selectedVarFiles={c.selectedVarFiles || []}
                  runtimeVars={c.runtimeVars || []}
                  planOutFile={c.planOutFile || 'tfplan'}
                  secrets={state.secrets}
                  compact
                  hidePlanPreview
                  onChange={(patch) => updateStepCfgBatch(patch)}
                />
              )}
              {s.type === 'TerraformDestroy' && (
                <div className="space-y-2.5 pt-1 border-t border-[#DCE4EC]">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={labelCls}>.tfvars File Handling</label>
                      <select
                        value={varMode}
                        onChange={(e) =>
                          updateStepCfg(
                            'varFileMode',
                            e.target.value as 'none' | 'always' | 'if-available'
                          )
                        }
                        className={inputCls}
                      >
                        <option value="if-available">Use .tfvars if file exists</option>
                        <option value="always">Always pass -var-file</option>
                        <option value="none">Do not use .tfvars</option>
                      </select>
                    </div>
                    {varMode !== 'none' && (
                      <div>
                        <label className={labelCls}>Variables File (-var-file)</label>
                        <input
                          type="text"
                          value={c.varFile ?? ''}
                          onChange={(e) => updateStepCfg('varFile', e.target.value)}
                          placeholder="terraform.tfvars or prod.tfvars"
                          className={monoInputCls}
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}
              {(s.type === 'TerraformApply' || s.type === 'TerraformDestroy') && (
                <label className="flex items-center gap-2 text-xs text-[#0F2433]">
                  <input
                    type="checkbox"
                    checked={s.type === 'TerraformApply' ? c.autoApprove !== false : Boolean(c.autoApprove)}
                    onChange={(e) => updateStepCfg('autoApprove', e.target.checked)}
                  />
                  <span>Auto Approve (-auto-approve)</span>
                </label>
              )}
            </div>

            {needsAwsCreds && (
              <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-amber-700">
                    AWS Credentials & Target Region
                  </span>
                  <div className="flex items-center gap-3">
                    {renderResourceLink('connectors', 'Manage Connectors')}
                    {renderResourceLink('secrets', 'Secrets')}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Authentication Method</label>
                    <select
                      value={c.awsAuthMode || 'jenkins_aws_credentials'}
                      onChange={(e) => updateStepCfg('awsAuthMode', e.target.value)}
                      className={inputCls}
                    >
                      <option value="jenkins_aws_credentials">
                        Jenkins AWS Credentials (Access / Secret Key)
                      </option>
                      <option value="iam_instance_role">
                        Jenkins Agent IAM Role / OIDC Profile
                      </option>
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>AWS Region</label>
                    <input
                      type="text"
                      value={c.awsRegion || 'us-east-1'}
                      onChange={(e) => updateStepCfg('awsRegion', e.target.value)}
                      placeholder="us-east-1"
                      className={monoInputCls}
                    />
                  </div>
                </div>

                {(c.awsAuthMode || 'jenkins_aws_credentials') === 'jenkins_aws_credentials' && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className={labelCls}>AWS Connector</label>
                        <select
                          value={c.awsConnectorRef || ''}
                          onChange={(e) => {
                            const connId = e.target.value;
                            const found = awsConnectors.find((cn) => cn.identifier === connId);
                            updateStepCfgBatch({
                              awsConnectorRef: connId,
                              ...(found?.config?.region ? { awsRegion: found.config.region } : {}),
                              ...(connId
                                ? {
                                    awsCredentialsId:
                                      found?.config?.jenkinsCredentialsId || connId,
                                  }
                                : {}),
                            });
                          }}
                          className={inputCls}
                        >
                          <option value="">Custom Jenkins Credential ID</option>
                          {awsConnectors.map((cn) => (
                            <option key={cn.id} value={cn.identifier}>
                              {cn.name} ({cn.config?.region || 'us-east-1'})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className={labelCls}>Jenkins AWS Credentials ID *</label>
                        <input
                          type="text"
                          value={c.awsCredentialsId || ''}
                          onChange={(e) => updateStepCfg('awsCredentialsId', e.target.value)}
                          placeholder="aws-prod-credentials"
                          className={monoInputCls}
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <button
                        type="button"
                        onClick={() => setShowAwsSyncForm((v) => !v)}
                        className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-700 hover:text-amber-700 cursor-pointer"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        {showAwsSyncForm
                          ? 'Hide AWS Credential Sync Form'
                          : 'Create / Update AWS Access Keys in Jenkins'}
                      </button>
                      {syncedAwsMsg && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {syncedAwsMsg}
                        </span>
                      )}
                    </div>

                    {showAwsSyncForm && (
                      <div className="space-y-2.5 p-3 rounded-md border border-amber-200 bg-[#F4F7FA]">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label className={labelCls}>AWS Access Key ID *</label>
                            <input
                              type="text"
                              value={inlineAwsKey}
                              onChange={(e) => setInlineAwsKey(e.target.value)}
                              placeholder="AKIAIOSFODNN7EXAMPLE"
                              className={monoInputCls}
                            />
                          </div>
                          <div>
                            <label className={labelCls}>AWS Secret Access Key *</label>
                            <div className="relative">
                              <input
                                type={showInlineAwsSecret ? 'text' : 'password'}
                                value={inlineAwsSecret}
                                onChange={(e) => setInlineAwsSecret(e.target.value)}
                                placeholder="wJalrXUtnFEMI/K7MDENG/..."
                                className={`${monoInputCls} pr-8`}
                              />
                              <button
                                type="button"
                                onClick={() => setShowInlineAwsSecret((v) => !v)}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0C3346] cursor-pointer"
                              >
                                {showInlineAwsSecret ? (
                                  <EyeOff className="w-3.5 h-3.5" />
                                ) : (
                                  <Eye className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-[#64748B]">
                            Installs <span className="font-mono text-[#0F2433]">aws-credentials</span> plugin if missing &amp; saves{' '}
                            <span className="font-mono text-amber-700">{c.awsCredentialsId?.trim() || 'aws-prod-credentials'}</span>
                          </span>
                          <button
                            type="button"
                            disabled={syncingAwsCreds}
                            onClick={async () => {
                              const credId = (c.awsCredentialsId || '').trim() || 'aws-prod-credentials';
                              const reg = (c.awsRegion || 'us-east-1').trim() || 'us-east-1';
                              if (!inlineAwsKey.trim() || !inlineAwsSecret.trim()) {
                                setError('Enter both AWS Access Key ID and Secret Access Key to sync.');
                                return;
                              }
                              setError('');
                              setSyncingAwsCreds(true);
                              try {
                                const res = await apiRequest<{
                                  credentials_id: string;
                                  credential_reference: string;
                                  jenkins_synced: boolean;
                                  message: string;
                                }>('/api/credentials/aws', {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    credentials_id: credId,
                                    access_key_id: inlineAwsKey.trim(),
                                    secret_access_key: inlineAwsSecret.trim(),
                                    region: reg,
                                    description: `AWS IAM credentials (${credId})`,
                                    sync_to_jenkins: true,
                                  }),
                                });
                                const now = new Date().toISOString();
                                const secId = `${slugifyIdentifier(credId)}_aws_secret`;
                                const connId = slugifyIdentifier(`${credId}_conn`);
                                const secItem: SecretItem = {
                                  id: `sec_${Date.now().toString(36)}`,
                                  name: `${credId} AWS Credentials`,
                                  identifier: secId,
                                  type: 'Text',
                                  description: `Encrypted AWS IAM Access Key bound to Jenkins "${res.credentials_id}" (${reg}).`,
                                  scope: 'Project',
                                  maskedPreview: `AKIA••••••••${inlineAwsKey.trim().slice(-4)} / ••••••••••••••••`,
                                  referencedByCount: 1,
                                  allowedPipelines: [],
                                  createdAt: now,
                                  updatedAt: now,
                                  createdBy: user?.username || 'admin',
                                };
                                upsertSecret(secItem);
                                const connObj: Connector = {
                                  id: `conn_${Date.now().toString(36)}`,
                                  name: `${credId} (AWS)`,
                                  identifier: connId,
                                  type: 'AWS',
                                  description: `AWS Access Key bound in Jenkins as "${res.credentials_id}" (${reg}).`,
                                  status: 'Connected',
                                  lastTestedAt: now,
                                  config: {
                                    authMethod: 'AccessKey',
                                    region: reg,
                                    jenkinsCredentialsId: res.credentials_id,
                                    backendSecretRef: res.credential_reference,
                                  },
                                  createdAt: now,
                                };
                                upsertConnector(connObj);
                                updateStepCfgBatch({
                                  awsCredentialsId: res.credentials_id,
                                  awsConnectorRef: connObj.identifier,
                                  awsRegion: reg,
                                });
                                setSyncedAwsMsg(`Synced '${res.credentials_id}'`);
                                setInlineAwsSecret('');
                                setShowAwsSyncForm(false);
                                addToast({
                                  type: res.jenkins_synced ? 'success' : 'info',
                                  title: res.jenkins_synced
                                    ? 'AWS Credentials Synced in Jenkins'
                                    : 'AWS Credentials Saved',
                                  description: res.message,
                                });
                              } catch (err: any) {
                                setError(err?.message || 'Failed to sync AWS credentials to Jenkins.');
                              } finally {
                                setSyncingAwsCreds(false);
                              }
                            }}
                            className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-[11px] font-semibold text-white cursor-pointer"
                          >
                            {syncingAwsCreds ? 'Syncing...' : 'Sync to Jenkins'}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
                <p className="text-[11px] text-[#64748B]">
                  {(c.awsAuthMode || 'jenkins_aws_credentials') === 'iam_instance_role'
                    ? 'Relies on the Jenkins build agent IAM role or OIDC web identity with AWS_DEFAULT_REGION injected.'
                    : 'Wraps Terraform execution in Jenkins AmazonWebServicesCredentialsBinding (AWS_ACCESS_KEY_ID & AWS_SECRET_ACCESS_KEY).'}
                </p>
              </div>
            )}
          </div>
        );
      }

      case 'CloudFormationValidate':
      case 'CloudFormationLint':
      case 'CloudFormationPackage':
      case 'CloudFormationChangeSet':
      case 'CloudFormationDeploy':
      case 'CloudFormationDelete': {
        const awsConnectors = state.connectors.filter((cn) => cn.type === 'AWS');
        const needsAwsCreds = s.type !== 'CloudFormationLint';
        return (
          <div className="space-y-4">
            <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="text-xs font-semibold text-amber-700">
                AWS CloudFormation Configuration
              </div>
              {s.type !== 'CloudFormationDelete' && (
                <div>
                  <label className={labelCls}>Template File Path *</label>
                  <input
                    type="text"
                    value={c.cfnTemplateFile || 'infra/template.yaml'}
                    onChange={(e) => updateStepCfg('cfnTemplateFile', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                {s.type !== 'CloudFormationLint' && (
                  <div>
                    <label className={labelCls}>AWS Region</label>
                    <input
                      type="text"
                      value={c.cfnRegion || c.awsRegion || 'us-east-1'}
                      onChange={(e) =>
                        updateStepCfgBatch({ cfnRegion: e.target.value, awsRegion: e.target.value })
                      }
                      className={monoInputCls}
                    />
                  </div>
                )}
                {(s.type === 'CloudFormationChangeSet' ||
                  s.type === 'CloudFormationDeploy' ||
                  s.type === 'CloudFormationDelete') && (
                  <div>
                    <label className={labelCls}>Stack Name *</label>
                    <input
                      type="text"
                      value={c.cfnStackName || 'acme-infra-prod'}
                      onChange={(e) => updateStepCfg('cfnStackName', e.target.value)}
                      className={monoInputCls}
                    />
                  </div>
                )}
              </div>
              {s.type === 'CloudFormationPackage' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>S3 Artifacts Bucket *</label>
                    <input
                      type="text"
                      value={c.cfnS3Bucket || 'acme-cfn-artifacts'}
                      onChange={(e) => updateStepCfg('cfnS3Bucket', e.target.value)}
                      className={monoInputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Output Template File</label>
                    <input
                      type="text"
                      value={c.cfnOutputTemplateFile || 'packaged-template.yaml'}
                      onChange={(e) => updateStepCfg('cfnOutputTemplateFile', e.target.value)}
                      className={monoInputCls}
                    />
                  </div>
                </div>
              )}
              {(s.type === 'CloudFormationChangeSet' || s.type === 'CloudFormationDeploy') && (
                <>
                  <div>
                    <label className={labelCls}>IAM Capabilities</label>
                    <input
                      type="text"
                      value={c.cfnCapabilities || 'CAPABILITY_IAM CAPABILITY_NAMED_IAM'}
                      onChange={(e) => updateStepCfg('cfnCapabilities', e.target.value)}
                      className={monoInputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Parameter Overrides</label>
                    <input
                      type="text"
                      value={c.cfnParameterOverrides || ''}
                      onChange={(e) => updateStepCfg('cfnParameterOverrides', e.target.value)}
                      placeholder="Environment=prod InstanceType=t3.medium"
                      className={monoInputCls}
                    />
                  </div>
                </>
              )}
            </div>

            {needsAwsCreds && (
              <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-amber-700">
                    AWS Credentials Binding
                  </span>
                  <div className="flex items-center gap-3">
                    {renderResourceLink('connectors', 'Manage Connectors')}
                    {renderResourceLink('secrets', 'Secrets')}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Authentication Method</label>
                    <select
                      value={c.awsAuthMode || 'jenkins_aws_credentials'}
                      onChange={(e) => updateStepCfg('awsAuthMode', e.target.value)}
                      className={inputCls}
                    >
                      <option value="jenkins_aws_credentials">Jenkins AWS Credentials</option>
                      <option value="iam_instance_role">Agent IAM Role / OIDC</option>
                    </select>
                  </div>
                  {(c.awsAuthMode || 'jenkins_aws_credentials') === 'jenkins_aws_credentials' && (
                    <div>
                      <label className={labelCls}>AWS Connector</label>
                      <select
                        value={c.awsConnectorRef || ''}
                        onChange={(e) => {
                          const connId = e.target.value;
                          const found = awsConnectors.find((cn) => cn.identifier === connId);
                          updateStepCfgBatch({
                            awsConnectorRef: connId,
                            ...(found?.config?.region
                              ? { cfnRegion: found.config.region, awsRegion: found.config.region }
                              : {}),
                            ...(connId
                              ? {
                                  awsCredentialsId:
                                    found?.config?.jenkinsCredentialsId || connId,
                                }
                              : {}),
                          });
                        }}
                        className={inputCls}
                      >
                        <option value="">Custom Jenkins Credential ID</option>
                        {awsConnectors.map((cn) => (
                          <option key={cn.id} value={cn.identifier}>
                            {cn.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
                {(c.awsAuthMode || 'jenkins_aws_credentials') === 'jenkins_aws_credentials' && (
                  <>
                    <div>
                      <label className={labelCls}>Jenkins AWS Credentials ID *</label>
                      <input
                        type="text"
                        value={c.awsCredentialsId || ''}
                        onChange={(e) => updateStepCfg('awsCredentialsId', e.target.value)}
                        placeholder="aws-prod-credentials"
                        className={monoInputCls}
                      />
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <button
                        type="button"
                        onClick={() => setShowAwsSyncForm((v) => !v)}
                        className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-700 hover:text-amber-700 cursor-pointer"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        {showAwsSyncForm
                          ? 'Hide AWS Credential Sync Form'
                          : 'Create / Update AWS Access Keys in Jenkins'}
                      </button>
                      {syncedAwsMsg && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {syncedAwsMsg}
                        </span>
                      )}
                    </div>

                    {showAwsSyncForm && (
                      <div className="space-y-2.5 p-3 rounded-md border border-amber-200 bg-[#F4F7FA]">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label className={labelCls}>AWS Access Key ID *</label>
                            <input
                              type="text"
                              value={inlineAwsKey}
                              onChange={(e) => setInlineAwsKey(e.target.value)}
                              placeholder="AKIAIOSFODNN7EXAMPLE"
                              className={monoInputCls}
                            />
                          </div>
                          <div>
                            <label className={labelCls}>AWS Secret Access Key *</label>
                            <div className="relative">
                              <input
                                type={showInlineAwsSecret ? 'text' : 'password'}
                                value={inlineAwsSecret}
                                onChange={(e) => setInlineAwsSecret(e.target.value)}
                                placeholder="wJalrXUtnFEMI/K7MDENG/..."
                                className={`${monoInputCls} pr-8`}
                              />
                              <button
                                type="button"
                                onClick={() => setShowInlineAwsSecret((v) => !v)}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0C3346] cursor-pointer"
                              >
                                {showInlineAwsSecret ? (
                                  <EyeOff className="w-3.5 h-3.5" />
                                ) : (
                                  <Eye className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-[#64748B]">
                            Installs <span className="font-mono text-[#0F2433]">aws-credentials</span> plugin if missing &amp; saves{' '}
                            <span className="font-mono text-amber-700">{c.awsCredentialsId?.trim() || 'aws-prod-credentials'}</span>
                          </span>
                          <button
                            type="button"
                            disabled={syncingAwsCreds}
                            onClick={async () => {
                              const credId = (c.awsCredentialsId || '').trim() || 'aws-prod-credentials';
                              const reg = (c.cfnRegion || c.awsRegion || 'us-east-1').trim() || 'us-east-1';
                              if (!inlineAwsKey.trim() || !inlineAwsSecret.trim()) {
                                setError('Enter both AWS Access Key ID and Secret Access Key to sync.');
                                return;
                              }
                              setError('');
                              setSyncingAwsCreds(true);
                              try {
                                const res = await apiRequest<{
                                  credentials_id: string;
                                  credential_reference: string;
                                  jenkins_synced: boolean;
                                  message: string;
                                }>('/api/credentials/aws', {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    credentials_id: credId,
                                    access_key_id: inlineAwsKey.trim(),
                                    secret_access_key: inlineAwsSecret.trim(),
                                    region: reg,
                                    description: `AWS IAM credentials (${credId})`,
                                    sync_to_jenkins: true,
                                  }),
                                });
                                const now = new Date().toISOString();
                                const secId = `${slugifyIdentifier(credId)}_aws_secret`;
                                const connId = slugifyIdentifier(`${credId}_conn`);
                                const secItem: SecretItem = {
                                  id: `sec_${Date.now().toString(36)}`,
                                  name: `${credId} AWS Credentials`,
                                  identifier: secId,
                                  type: 'Text',
                                  description: `Encrypted AWS IAM Access Key bound to Jenkins "${res.credentials_id}" (${reg}).`,
                                  scope: 'Project',
                                  maskedPreview: `AKIA••••••••${inlineAwsKey.trim().slice(-4)} / ••••••••••••••••`,
                                  referencedByCount: 1,
                                  allowedPipelines: [],
                                  createdAt: now,
                                  updatedAt: now,
                                  createdBy: user?.username || 'admin',
                                };
                                upsertSecret(secItem);
                                const connObj: Connector = {
                                  id: `conn_${Date.now().toString(36)}`,
                                  name: `${credId} (AWS)`,
                                  identifier: connId,
                                  type: 'AWS',
                                  description: `AWS Access Key bound in Jenkins as "${res.credentials_id}" (${reg}).`,
                                  status: 'Connected',
                                  lastTestedAt: now,
                                  config: {
                                    authMethod: 'AccessKey',
                                    region: reg,
                                    jenkinsCredentialsId: res.credentials_id,
                                    backendSecretRef: res.credential_reference,
                                  },
                                  createdAt: now,
                                };
                                upsertConnector(connObj);
                                updateStepCfgBatch({
                                  awsCredentialsId: res.credentials_id,
                                  awsConnectorRef: connObj.identifier,
                                  awsRegion: reg,
                                  cfnRegion: reg,
                                });
                                setSyncedAwsMsg(`Synced '${res.credentials_id}'`);
                                setInlineAwsSecret('');
                                setShowAwsSyncForm(false);
                                addToast({
                                  type: res.jenkins_synced ? 'success' : 'info',
                                  title: res.jenkins_synced
                                    ? 'AWS Credentials Synced in Jenkins'
                                    : 'AWS Credentials Saved',
                                  description: res.message,
                                });
                              } catch (err: any) {
                                setError(err?.message || 'Failed to sync AWS credentials to Jenkins.');
                              } finally {
                                setSyncingAwsCreds(false);
                              }
                            }}
                            className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-[11px] font-semibold text-white cursor-pointer"
                          >
                            {syncingAwsCreds ? 'Syncing...' : 'Sync to Jenkins'}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        );
      }

      case 'AnsiblePlaybook':
      case 'AnsibleInventory':
      case 'AnsibleValidation':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="text-xs font-semibold text-[#0C3346]">Ansible Configuration</div>
            {s.type !== 'AnsibleInventory' && (
              <div>
                <label className={labelCls}>Playbook Path *</label>
                <input
                  type="text"
                  value={c.ansiblePlaybookPath || 'playbooks/site.yml'}
                  onChange={(e) => updateStepCfg('ansiblePlaybookPath', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            )}
            <div>
              <label className={labelCls}>Inventory Path</label>
              <input
                type="text"
                value={c.ansibleInventoryPath || 'inventory/prod.ini'}
                onChange={(e) => updateStepCfg('ansibleInventoryPath', e.target.value)}
                className={monoInputCls}
              />
            </div>
            {s.type === 'AnsiblePlaybook' && (
              <>
                <div>
                  <label className={labelCls}>Host Limit (--limit)</label>
                  <input
                    type="text"
                    value={c.ansibleLimit || ''}
                    onChange={(e) => updateStepCfg('ansibleLimit', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-[#0F2433]">
                  <input
                    type="checkbox"
                    checked={Boolean(c.ansibleCheckMode)}
                    onChange={(e) => updateStepCfg('ansibleCheckMode', e.target.checked)}
                  />
                  <span>Dry Run Check Mode (--check)</span>
                </label>
              </>
            )}
          </div>
        );

      case 'ClusterConfiguration':
      case 'NamespaceManagement':
      case 'KubernetesResourceDeployment':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-indigo-700">
                Kubernetes Infrastructure
              </span>
              {renderResourceLink('infrastructure', 'Manage Infrastructure')}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Cluster Name</label>
                <input
                  type="text"
                  value={c.cluster || 'eks-us-east-prod-01'}
                  onChange={(e) => updateStepCfg('cluster', e.target.value)}
                  className={monoInputCls}
                />
              </div>
              {s.type !== 'ClusterConfiguration' && (
                <div>
                  <label className={labelCls}>Namespace</label>
                  <input
                    type="text"
                    value={c.namespace || 'platform-core'}
                    onChange={(e) => updateStepCfg('namespace', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              )}
            </div>
            {s.type === 'KubernetesResourceDeployment' && (
              <div>
                <label className={labelCls}>Manifest Path</label>
                <input
                  type="text"
                  value={c.manifestPath || 'infra/k8s/'}
                  onChange={(e) => updateStepCfg('manifestPath', e.target.value)}
                  className={monoInputCls}
                />
              </div>
            )}
          </div>
        );

      case 'IaCSecurityScanning':
      case 'ConfigurationValidation':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="text-xs font-semibold text-amber-700">
              Infrastructure Security & Validation
            </div>
            {s.type === 'IaCSecurityScanning' && (
              <div>
                <label className={labelCls}>IaC Scanner</label>
                <select
                  value={c.iacScanner || 'tfsec'}
                  onChange={(e) => updateStepCfg('iacScanner', e.target.value)}
                  className={inputCls}
                >
                  <option value="tfsec">tfsec (Terraform)</option>
                  <option value="checkov">Checkov (Terraform / CloudFormation)</option>
                  <option value="cfn_nag">cfn_nag (AWS CloudFormation)</option>
                  <option value="trivy-config">Trivy Config</option>
                </select>
              </div>
            )}
            <div>
              <label className={labelCls}>Target Directory</label>
              <input
                type="text"
                value={c.sourceDirectory || '.'}
                onChange={(e) => updateStepCfg('sourceDirectory', e.target.value)}
                className={monoInputCls}
              />
            </div>
          </div>
        );

      // ========================
      // LLM & ML STEPS
      // ========================
      case 'ModelDownload':
      case 'ModelPackaging':
      case 'ModelValidation':
      case 'ContainerImageBuild':
      case 'ModelServingDeployment':
      case 'InferenceTesting':
      case 'DatasetPreparation':
      case 'ModelTraining':
      case 'ModelEvaluation':
      case 'MLModelPackaging':
      case 'ModelRegistry':
      case 'ModelDeployment':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="text-xs font-semibold text-violet-700">
              AI / ML Workload Configuration
            </div>
            {(s.type === 'ModelDownload' ||
              s.type === 'ModelPackaging' ||
              s.type === 'ModelRegistry') && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Model Name</label>
                  <input
                    type="text"
                    value={c.modelName || ''}
                    onChange={(e) => updateStepCfg('modelName', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Model Format</label>
                  <select
                    value={c.modelFormat || 'SafeTensors'}
                    onChange={(e) => updateStepCfg('modelFormat', e.target.value)}
                    className={inputCls}
                  >
                    <option value="SafeTensors">SafeTensors</option>
                    <option value="GGUF">GGUF</option>
                    <option value="ONNX">ONNX</option>
                    <option value="PyTorch">PyTorch</option>
                    <option value="MLflow">MLflow</option>
                  </select>
                </div>
              </div>
            )}
            {s.type === 'ContainerImageBuild' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Image Name</label>
                  <input
                    type="text"
                    value={c.imageName || 'llm-serving-api'}
                    onChange={(e) => updateStepCfg('imageName', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Image Tag</label>
                  <input
                    type="text"
                    value={c.imageTag || '1.0.0'}
                    onChange={(e) => updateStepCfg('imageTag', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              </div>
            )}
            {(s.type === 'ModelServingDeployment' || s.type === 'ModelDeployment') && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Serving Runtime</label>
                  <select
                    value={c.servingRuntime || 'vLLM'}
                    onChange={(e) => updateStepCfg('servingRuntime', e.target.value)}
                    className={inputCls}
                  >
                    <option value="vLLM">vLLM</option>
                    <option value="TGI">Hugging Face TGI</option>
                    <option value="Triton">NVIDIA Triton</option>
                    <option value="KServe">KServe</option>
                    <option value="BentoML">BentoML</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Namespace</label>
                  <input
                    type="text"
                    value={c.namespace || 'llm-prod'}
                    onChange={(e) => updateStepCfg('namespace', e.target.value)}
                    className={monoInputCls}
                  />
                </div>
              </div>
            )}
            <div>
              <label className={labelCls}>Execution Command / Endpoint / URI</label>
              <input
                type="text"
                value={
                  c.command ||
                  c.buildCommand ||
                  c.trainingScript ||
                  c.inferenceEndpoint ||
                  c.datasetUri ||
                  ''
                }
                onChange={(e) => {
                  const field =
                    s.type === 'ModelTraining'
                      ? 'trainingScript'
                      : s.type === 'InferenceTesting'
                      ? 'inferenceEndpoint'
                      : s.type === 'ModelPackaging' || s.type === 'MLModelPackaging'
                      ? 'buildCommand'
                      : 'command';
                  updateStepCfg(field, e.target.value);
                }}
                className={monoInputCls}
              />
            </div>
          </div>
        );

      // ========================
      // APPROVAL STEPS (Clean Declarative Email / Teams / Both)
      // ========================
      case 'ManualApproval':
      case 'EnvironmentApproval':
      case 'DeploymentApproval': {
        const channel = (c.approvalChannel || 'email') as 'email' | 'teams' | 'both';
        const showEmail = channel === 'email' || channel === 'both';
        const showTeams = channel === 'teams' || channel === 'both';
        const emailConnectors = notificationConnectors.filter((n) => n.ui_type === 'EmailSMTP');
        const teamsConnectors = notificationConnectors.filter((n) => n.ui_type === 'MicrosoftTeams');
        const currentApprovers = (c.approvers || []).filter((a) => !a.startsWith('usr_'));
        const currentDetails = c.approverDetails || [];

        const addApproverEntry = (rawVal: string, detail?: {
          userId?: string;
          username: string;
          fullName?: string;
          email?: string;
          jenkinsUsername: string;
        }) => {
          const clean = (detail?.jenkinsUsername || rawVal || '')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9._-]/g, '.')
            .replace(/^\.+|\.+$/g, '');
          if (!clean) return;
          const nextApprovers = currentApprovers.includes(clean)
            ? currentApprovers
            : [...currentApprovers, clean];
          const nextDetails = detail
            ? [
                ...currentDetails.filter((d) => d.jenkinsUsername !== clean),
                { ...detail, jenkinsUsername: clean },
              ]
            : currentDetails;
          updateStepCfgBatch({ approvers: nextApprovers, approverDetails: nextDetails });
        };

        const removeApproverEntry = (jUser: string) => {
          updateStepCfgBatch({
            approvers: currentApprovers.filter((a) => a !== jUser),
            approverDetails: currentDetails.filter((d) => d.jenkinsUsername !== jUser),
          });
        };

        return (
          <div className="space-y-4">
            {/* General Approval Info */}
            <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-orange-700">Approval Gate</span>
                <span className="text-[11px] font-mono text-[#64748B]">Declarative Jenkins input</span>
              </div>
              <div>
                <label className={labelCls}>Approval Name</label>
                <input
                  type="text"
                  value={c.approvalName || ''}
                  onChange={(e) => updateStepCfg('approvalName', e.target.value)}
                  placeholder="Production Deployment Approval"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Approval Prompt Message</label>
                <textarea
                  rows={2}
                  value={c.approvalMessage || ''}
                  onChange={(e) => updateStepCfg('approvalMessage', e.target.value)}
                  placeholder="Approve deployment to production?"
                  className={inputCls}
                />
              </div>

              <div>
                <label className={labelCls}>Notification Channel</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'email', label: 'Email Only', Icon: Mail },
                    { id: 'teams', label: 'Microsoft Teams', Icon: MessageSquare },
                    { id: 'both', label: 'Both Email & Teams', Icon: ShieldCheck },
                  ].map(({ id, label, Icon }) => {
                    const active = channel === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => updateStepCfg('approvalChannel', id)}
                        className={`px-2.5 py-2 rounded-md border text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                          active
                            ? 'border-[#0C3346] bg-[#EBF2F7] text-[#0C3346]'
                            : 'border-[#CBD5E1] bg-[#F4F7FA] text-[#64748B] hover:text-[#0C3346]'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 text-[#0C3346] shrink-0" />
                        <span className="truncate">{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Email Settings */}
            {showEmail && (
              <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0C3346]">
                    <Mail className="w-3.5 h-3.5" />
                    <span>Email Notification (Jenkins emailext)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setNotifModalType('EmailSMTP')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-[11px] font-medium text-[#0C3346] cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Create Email Connector</span>
                  </button>
                </div>

                <div>
                  <label className={labelCls}>SMTP Email Connector</label>
                  <select
                    value={c.emailConnectorId || ''}
                    onChange={(e) => updateStepCfg('emailConnectorId', e.target.value)}
                    className={inputCls}
                  >
                    <option value="">
                      {emailConnectors.length > 0
                        ? 'Use Active Jenkins SMTP Connector'
                        : 'No Email/SMTP connector created yet — click Create Email Connector'}
                    </option>
                    {emailConnectors.map((conn) => (
                      <option key={conn.id} value={conn.id}>
                        {conn.name} ({conn.smtp_host}:{conn.smtp_port}
                        {conn.is_active_smtp ? ' · Active Jenkins SMTP' : ''})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>
                      To Email(s) <span className="text-rose-700">*</span>
                    </label>
                    <input
                      type="text"
                      value={c.emailTo || ''}
                      onChange={(e) => updateStepCfg('emailTo', e.target.value)}
                      placeholder="manager@example.com, sre@example.com"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>CC Email(s) (Optional)</label>
                    <input
                      type="text"
                      value={c.emailCc || ''}
                      onChange={(e) => updateStepCfg('emailCc', e.target.value)}
                      placeholder="audit@example.com"
                      className={inputCls}
                    />
                  </div>
                </div>

                <div>
                  <label className={labelCls}>Email Subject</label>
                  <input
                    type="text"
                    value={c.emailSubject || ''}
                    onChange={(e) => updateStepCfg('emailSubject', e.target.value)}
                    placeholder="Approval Required - Production Release"
                    className={inputCls}
                  />
                </div>

                <div>
                  <label className={labelCls}>Email Body Message (Optional override)</label>
                  <textarea
                    rows={2}
                    value={c.emailMessage || ''}
                    onChange={(e) => updateStepCfg('emailMessage', e.target.value)}
                    placeholder="Uses approval prompt message if left blank"
                    className={inputCls}
                  />
                </div>
              </div>
            )}

            {/* Microsoft Teams Settings */}
            {showTeams && (
              <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0C3346]">
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>Microsoft Teams Notification</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setNotifModalType('MicrosoftTeams')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-[11px] font-medium text-[#0C3346] cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Create Teams Connector</span>
                  </button>
                </div>

                <div>
                  <label className={labelCls}>
                    Microsoft Teams Connector <span className="text-rose-700">*</span>
                  </label>
                  <select
                    value={c.teamsConnectorId || ''}
                    onChange={(e) => {
                      const picked = teamsConnectors.find((t) => t.id === e.target.value);
                      if (picked) {
                        updateStepCfgBatch({
                          teamsConnectorId: picked.id,
                          teamsCredentialId:
                            picked.jenkins_credential_id || `teams-${picked.identifier}`,
                          teamsConnectorIdentifier: picked.identifier,
                        });
                      } else {
                        updateStepCfgBatch({
                          teamsConnectorId: '',
                          teamsCredentialId: 'teams-webhook-url',
                          teamsConnectorIdentifier: '',
                        });
                      }
                    }}
                    className={inputCls}
                  >
                    <option value="">
                      {teamsConnectors.length > 0
                        ? 'Select a Microsoft Teams connector...'
                        : 'No Teams connector found — click Create Teams Connector'}
                    </option>
                    {teamsConnectors.map((conn) => (
                      <option key={conn.id} value={conn.id}>
                        {conn.name}
                        {conn.channel_name ? ` (${conn.channel_name})` : ''} · Credential:{' '}
                        {conn.jenkins_credential_id || `teams-${conn.identifier}`}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-[#64748B] mt-1">
                    Webhook URL stays encrypted and is injected securely via Jenkins Secret Text{' '}
                    <span className="font-mono text-[#475569]">
                      {c.teamsCredentialId || 'teams-webhook-url'}
                    </span>
                    .
                  </p>
                </div>

                <div>
                  <label className={labelCls}>Teams Adaptive Card Message (Optional override)</label>
                  <textarea
                    rows={2}
                    value={c.teamsMessage || ''}
                    onChange={(e) => updateStepCfg('teamsMessage', e.target.value)}
                    placeholder="Uses approval prompt message if left blank"
                    className={inputCls}
                  />
                </div>
              </div>
            )}

            {/* Authorized Approvers, Access Mode, Quorum Policy, Timeout */}
            <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#0C3346]">
                  Authorized Approvers & Governance
                </span>
                <span className="text-[11px] font-mono text-[#64748B]">
                  Jenkins submitter list
                </span>
              </div>

              {workspaceUsers.length > 0 && (
                <div>
                  <div className="text-[11px] text-[#64748B] mb-1.5">
                    Workspace Users (auto-provisioned in Jenkins with approval permissions):
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {workspaceUsers.map((wu) => {
                      const selected = currentApprovers.includes(wu.jenkins_username);
                      return (
                        <button
                          key={wu.id}
                          type="button"
                          onClick={() =>
                            selected
                              ? removeApproverEntry(wu.jenkins_username)
                              : addApproverEntry(wu.jenkins_username, {
                                  userId: wu.id,
                                  username: wu.username,
                                  fullName: wu.full_name,
                                  email: wu.email,
                                  jenkinsUsername: wu.jenkins_username,
                                })
                          }
                          className={`px-2 py-1 rounded border text-[11px] cursor-pointer transition-colors ${
                            selected
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : 'border-[#CBD5E1] bg-[#F4F7FA] text-[#475569] hover:text-[#0C3346]'
                          }`}
                        >
                          <span>{wu.full_name || wu.username}</span>
                          <span className="ml-1 font-mono text-[10px] opacity-75">
                            ({wu.jenkins_username})
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <label className={labelCls}>Add Authorized Jenkins Approver Username</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={customApproverInput}
                    onChange={(e) => setCustomApproverInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addApproverEntry(customApproverInput);
                        setCustomApproverInput('');
                      }
                    }}
                    placeholder="e.g., release-manager or alice.smith"
                    className={monoInputCls}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      addApproverEntry(customApproverInput);
                      setCustomApproverInput('');
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0C3346] shrink-0 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5 text-[#0C3346]" />
                    <span>Add</span>
                  </button>
                </div>
                {currentApprovers.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {currentApprovers.map((ap) => (
                      <span
                        key={ap}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[11px] font-mono text-[#0F2433]"
                      >
                        <span>{ap}</span>
                        <button
                          type="button"
                          onClick={() => removeApproverEntry(ap)}
                          className="text-[#64748B] hover:text-rose-700 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className={labelCls}>Approval Access Mode</label>
                  <select
                    value={c.accessMode || 'native_jenkins'}
                    onChange={(e) => updateStepCfg('accessMode', e.target.value)}
                    className={inputCls}
                  >
                    <option value="native_jenkins">Native Jenkins Approval (${'{env.BUILD_URL}'}input/)</option>
                    <option value="platform">Platform-Based Review Link</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Approval Quorum Policy</label>
                  <select
                    value={c.approvalPolicy || 'Any'}
                    onChange={(e) => {
                      const val = e.target.value as 'Any' | 'All' | 'MinimumN';
                      updateStepCfgBatch({
                        approvalPolicy: val,
                        minApprovals: val === 'Any' ? 1 : c.minApprovals || 2,
                      });
                    }}
                    className={inputCls}
                  >
                    <option value="Any">Any Authorized Approver (1 approval)</option>
                    <option value="All">All Authorized Approvers</option>
                    <option value="MinimumN">Minimum N Approvers</option>
                  </select>
                </div>
              </div>

              {c.approvalPolicy === 'MinimumN' && (
                <div>
                  <label className={labelCls}>Minimum Required Approvals</label>
                  <input
                    type="number"
                    min={1}
                    value={c.minApprovals ?? 2}
                    onChange={(e) =>
                      updateStepCfg('minApprovals', Math.max(1, Number(e.target.value) || 1))
                    }
                    className={monoInputCls}
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3 text-[#0C3346]" />
                      <span>Approval Timeout</span>
                    </span>
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      min={1}
                      value={c.timeoutValue ?? 24}
                      onChange={(e) =>
                        updateStepCfg('timeoutValue', Math.max(1, Number(e.target.value) || 1))
                      }
                      className={monoInputCls}
                    />
                    <select
                      value={c.timeoutUnit || 'HOURS'}
                      onChange={(e) => updateStepCfg('timeoutUnit', e.target.value)}
                      className={inputCls}
                    >
                      <option value="MINUTES">MINUTES</option>
                      <option value="HOURS">HOURS</option>
                      <option value="DAYS">DAYS</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className={labelCls}>On Rejection / Timeout</label>
                  <select
                    value={c.rejectionStrategy || 'Abort'}
                    onChange={(e) =>
                      updateStepCfgBatch({
                        rejectionStrategy: e.target.value,
                        timeoutBehavior: e.target.value === 'Fail' ? 'Fail' : 'Abort',
                      })
                    }
                    className={inputCls}
                  >
                    <option value="Abort">Abort Build (ABORTED)</option>
                    <option value="Fail">Mark Build Failed (FAILURE)</option>
                  </select>
                </div>
              </div>
            </div>
          </div>
        );
      }

      // ========================
      // CUSTOM / UTILITY STEPS
      // ========================
      case 'Wait':
        return (
          <div className="p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <label className={labelCls}>Wait Duration (e.g., 30s, 5m)</label>
            <input
              type="text"
              value={c.waitDuration || '30s'}
              onChange={(e) => updateStepCfg('waitDuration', e.target.value)}
              className={monoInputCls}
            />
          </div>
        );

      case 'ConditionalExecutionStep':
        return (
          <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
            <div className="text-xs font-semibold text-[#0C3346]">Conditional Gate</div>
            <div>
              <label className={labelCls}>JEXL Condition Expression</label>
              <input
                type="text"
                value={c.conditionExpression || '<+pipeline.branch> == "main"'}
                onChange={(e) => updateStepCfg('conditionExpression', e.target.value)}
                className={monoInputCls}
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-[#0F2433]">
              <input
                type="checkbox"
                checked={Boolean(c.failIfConditionFalse)}
                onChange={(e) => updateStepCfg('failIfConditionFalse', e.target.checked)}
              />
              <span>Fail step if condition evaluates to false</span>
            </label>
          </div>
        );

      default: {
        const showContainerConfig = isCommandContainerConfigurable(s, stage?.type);
        const containerMode: ContainerExecutionMode = c.containerMode || 'default';
        const effectiveStages =
          stages && stages.length > 0 ? stages : stage ? [stage] : [];
        const agentCtx = showContainerConfig
          ? resolveSelectedAgentContext(pipeline, activeBranch, effectiveStages)
          : null;
        const customContainer: CustomContainerConfig = c.customContainer || {
          name: '',
          image: '',
          registryCredentials: '',
          imagePullPolicy: '',
          cpuLimit: '',
          memoryLimit: '',
        };
        const updateCustomContainer = (patch: Partial<CustomContainerConfig>) => {
          updateStepCfg('customContainer', {
            ...customContainer,
            ...patch,
          });
        };
        const knownExistingNames = (agentCtx?.existingContainers || []).map((ec) => ec.name);
        const currentExistingName = (c.existingContainerName || '').trim();
        const isManualExisting =
          manualExistingContainer ||
          (Boolean(currentExistingName) && !knownExistingNames.includes(currentExistingName));

        const registrySecretOptions = Array.from(
          new Set([
            ...state.secrets.map((sec) => sec.name),
            ...state.connectors
              .filter((cn) => cn.type === 'DockerRegistry')
              .map((cn) => cn.identifier),
          ])
        );

        return (
          <div className="space-y-4">
            <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="text-xs font-semibold text-[#0C3346]">Command Execution</div>
              <div className={showContainerConfig ? 'grid grid-cols-2 gap-3' : undefined}>
                <div>
                  <label className={labelCls}>Shell</label>
                  <select
                    value={c.shell || 'bash'}
                    onChange={(e) => updateStepCfg('shell', e.target.value)}
                    className={inputCls}
                  >
                    <option value="bash">bash</option>
                    <option value="sh">sh</option>
                    <option value="pwsh">pwsh</option>
                  </select>
                </div>
                {showContainerConfig && (
                  <div>
                    <label className={labelCls}>Working Directory</label>
                    <input
                      type="text"
                      value={c.workingDirectory || '.'}
                      onChange={(e) => updateStepCfg('workingDirectory', e.target.value)}
                      placeholder="."
                      className={monoInputCls}
                    />
                  </div>
                )}
              </div>
              <div>
                <label className={labelCls}>
                  {s.type === 'ExecuteCommand' || s.type === 'RunCommand'
                    ? 'Command'
                    : 'Command / Script'}
                </label>
                <textarea
                  rows={5}
                  value={
                    s.type === 'ExecuteCommand' || s.type === 'RunCommand'
                      ? c.command || ''
                      : c.script || c.command || ''
                  }
                  onChange={(e) =>
                    updateStepCfg(
                      s.type === 'ExecuteCommand' || s.type === 'RunCommand' ? 'command' : 'script',
                      e.target.value
                    )
                  }
                  placeholder="Enter command to run..."
                  className={monoInputCls}
                />
              </div>
            </div>

            {showContainerConfig && agentCtx && (
              <div className="space-y-3 p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0C3346]">
                    <Container className="w-3.5 h-3.5 text-[#0C3346]" />
                    <span>Container Configuration</span>
                  </div>
                  <span className="text-[11px] font-mono text-[#475569] bg-white px-2 py-0.5 rounded border border-[#CBD5E1]">
                    Agent: {agentCtx.displayName}
                  </span>
                </div>

                <div className="space-y-2">
                  {(
                    [
                      {
                        id: 'default' as ContainerExecutionMode,
                        title: 'Use Default Agent Container',
                        desc: `Execute directly in the selected agent's default container (${agentCtx.defaultContainer}). No container() block is emitted.`,
                      },
                      {
                        id: 'existing' as ContainerExecutionMode,
                        title: 'Use Existing Agent Container',
                        desc: `Run inside a container already configured on ${agentCtx.displayName} using container('<name>').`,
                      },
                      {
                        id: 'custom' as ContainerExecutionMode,
                        title: 'Configure Custom Container',
                        desc: `Merge a custom container into ${agentCtx.displayName} pod spec and execute inside container('<name>').`,
                      },
                    ]
                  ).map((opt) => {
                    const active = containerMode === opt.id;
                    return (
                      <label
                        key={opt.id}
                        className={`flex items-start gap-2.5 p-2.5 rounded-md border cursor-pointer transition-colors ${
                          active
                            ? 'border-[#0C3346] bg-[#EDF5F9]'
                            : 'border-[#CBD5E1] bg-white hover:border-[#9EB5C9]'
                        }`}
                      >
                        <input
                          type="radio"
                          name={`container-mode-${s.id}`}
                          checked={active}
                          onChange={() => {
                            if (opt.id === 'existing') {
                              const fallbackName =
                                currentExistingName ||
                                agentCtx.existingContainers.find((ec) => ec.name !== 'jnlp')?.name ||
                                agentCtx.existingContainers[0]?.name ||
                                '';
                              updateStepCfgBatch({
                                containerMode: 'existing',
                                existingContainerName: fallbackName,
                              });
                              setManualExistingContainer(false);
                            } else {
                              updateStepCfg('containerMode', opt.id);
                            }
                          }}
                          className="mt-0.5 accent-[#0C3346]"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#0C3346]">{opt.title}</div>
                          <div className="text-[11px] text-[#64748B] leading-snug mt-0.5">
                            {opt.desc}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>

                {containerMode === 'existing' && (
                  <div className="pt-2 border-t border-[#DCE4EC] space-y-2.5">
                    <div>
                      <label className={labelCls}>
                        Existing Agent Container <span className="text-rose-700">*</span>
                      </label>
                      <select
                        value={isManualExisting ? '__manual__' : currentExistingName}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__manual__') {
                            setManualExistingContainer(true);
                            if (knownExistingNames.includes(currentExistingName)) {
                              updateStepCfg('existingContainerName', '');
                            }
                          } else {
                            setManualExistingContainer(false);
                            updateStepCfg('existingContainerName', val);
                          }
                        }}
                        className={inputCls}
                      >
                        {agentCtx.existingContainers.map((ec) => (
                          <option key={ec.name} value={ec.name}>
                            {ec.name} ({ec.image}){ec.source === 'custom' ? ' [custom pod container]' : ''}
                          </option>
                        ))}
                        <option value="__manual__">Enter container name manually...</option>
                      </select>
                    </div>

                    {isManualExisting && (
                      <div>
                        <label className={labelCls}>
                          Container Name <span className="text-rose-700">*</span>
                        </label>
                        <input
                          type="text"
                          value={c.existingContainerName || ''}
                          onChange={(e) => updateStepCfg('existingContainerName', e.target.value)}
                          placeholder="e.g., python, node, kaniko, trivy"
                          className={monoInputCls}
                        />
                      </div>
                    )}
                  </div>
                )}

                {containerMode === 'custom' && (
                  <div className="pt-2 border-t border-[#DCE4EC] space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className={labelCls}>
                          Container Name <span className="text-rose-700">*</span>
                        </label>
                        <input
                          type="text"
                          value={customContainer.name || ''}
                          onChange={(e) =>
                            updateCustomContainer({ name: e.target.value.toLowerCase() })
                          }
                          placeholder="e.g., golang-cli"
                          className={monoInputCls}
                        />
                        <p className="text-[10px] text-[#64748B] mt-1">
                          Lowercase alphanumeric or hyphens (used in{' '}
                          <code>container(&apos;name&apos;)</code>).
                        </p>
                      </div>
                      <div>
                        <label className={labelCls}>
                          Container Image <span className="text-rose-700">*</span>
                        </label>
                        <input
                          type="text"
                          value={customContainer.image || ''}
                          onChange={(e) => updateCustomContainer({ image: e.target.value })}
                          placeholder="e.g., golang:1.22-alpine"
                          className={monoInputCls}
                        />
                      </div>
                    </div>

                    <div className="rounded-md border border-[#CBD5E1] bg-white">
                      <button
                        type="button"
                        onClick={() => setShowContainerAdvanced((prev) => !prev)}
                        className="w-full px-3 py-2 flex items-center justify-between text-xs font-medium text-[#0C3346] hover:bg-[#F8FAFC] cursor-pointer"
                      >
                        <span>Advanced Settings (Optional)</span>
                        {showContainerAdvanced ? (
                          <ChevronDown className="w-3.5 h-3.5 text-[#64748B]" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 text-[#64748B]" />
                        )}
                      </button>

                      {showContainerAdvanced && (
                        <div className="p-3 pt-2 border-t border-[#DCE4EC] space-y-3">
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <div className="flex items-center justify-between mb-1.5">
                                <label className="text-xs font-medium text-[#0F2433]">
                                  Registry Credentials
                                </label>
                                {renderResourceLink('secrets', 'Secrets')}
                              </div>
                              <input
                                type="text"
                                list={`reg-cred-opts-${s.id}`}
                                value={customContainer.registryCredentials || ''}
                                onChange={(e) =>
                                  updateCustomContainer({ registryCredentials: e.target.value })
                                }
                                placeholder="e.g., harbor-credentials"
                                className={monoInputCls}
                              />
                              <datalist id={`reg-cred-opts-${s.id}`}>
                                {registrySecretOptions.map((opt) => (
                                  <option key={opt} value={opt} />
                                ))}
                              </datalist>
                              <p className="text-[10px] text-[#64748B] mt-1">
                                Added to pod <code>imagePullSecrets</code>.
                              </p>
                            </div>

                            <div>
                              <label className={labelCls}>Image Pull Policy</label>
                              <select
                                value={customContainer.imagePullPolicy || ''}
                                onChange={(e) =>
                                  updateCustomContainer({
                                    imagePullPolicy: e.target.value as ImagePullPolicy,
                                  })
                                }
                                className={inputCls}
                              >
                                <option value="">Default (Cluster Policy)</option>
                                <option value="IfNotPresent">IfNotPresent</option>
                                <option value="Always">Always</option>
                                <option value="Never">Never</option>
                              </select>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <label className={labelCls}>CPU Limit</label>
                              <input
                                type="text"
                                value={customContainer.cpuLimit || ''}
                                onChange={(e) =>
                                  updateCustomContainer({ cpuLimit: e.target.value })
                                }
                                placeholder="e.g., 500m or 1"
                                className={monoInputCls}
                              />
                            </div>
                            <div>
                              <label className={labelCls}>Memory Limit</label>
                              <input
                                type="text"
                                value={customContainer.memoryLimit || ''}
                                onChange={(e) =>
                                  updateCustomContainer({ memoryLimit: e.target.value })
                                }
                                placeholder="e.g., 512Mi or 1Gi"
                                className={monoInputCls}
                              />
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      }
    }
  };

  return (
    <div className="w-[520px] max-w-full shrink-0 border-l border-[#CBD5E1] bg-white flex flex-col h-full shadow-2xl">
      {/* Drawer Header */}
      <div className="px-5 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[11px] font-medium text-[#0C3346]">
            {mode === 'stage' && draftStage
              ? 'Stage Configuration'
              : `${draftStep?.category} · ${draftStep?.type}`}
          </div>
          <h3 className="text-sm font-semibold text-[#0C3346] truncate mt-0.5">
            {mode === 'stage' ? draftStage?.name : draftStep?.name}
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Step Mode: ONLY Configuration & Environment Variables tabs */}
      {mode === 'step' && (
        <div className="px-5 border-b border-[#DCE4EC] bg-[#F4F7FA] flex items-center gap-5">
          {(
            [
              { id: 'config', label: 'Configuration' },
              { id: 'env', label: 'Environment Variables' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === t.id
                  ? 'border-[#0C3346] text-[#0C3346]'
                  : 'border-transparent text-[#64748B] hover:text-[#0C3346]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      {/* Form */}
      <form onSubmit={handleSave} className="flex-1 flex flex-col overflow-hidden">
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="px-3 py-2 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {error}
            </div>
          )}

          {/* STAGE MODE: ONLY Stage Name and Tags */}
          {mode === 'stage' && draftStage && (
            <div className="space-y-5">
              <div>
                <label className={labelCls}>
                  Stage Name <span className="text-rose-700">*</span>
                </label>
                <input
                  type="text"
                  value={draftStage.name}
                  onChange={(e) => setDraftStage({ ...draftStage, name: e.target.value })}
                  placeholder="Enter stage name"
                  className={inputCls}
                />
              </div>

              <div>
                <label className={labelCls}>Tags</label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Tag className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={stageTagInput}
                      onChange={(e) => setStageTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ',') {
                          e.preventDefault();
                          addDraftStageTag(stageTagInput);
                        }
                      }}
                      placeholder="Add a tag and press Enter"
                      className="w-full pl-8 pr-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => addDraftStageTag(stageTagInput)}
                    disabled={!stageTagInput.trim()}
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] disabled:opacity-40 text-xs font-medium text-[#0F2433] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </div>

                {(draftStage.tags || []).length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2.5">
                    {(draftStage.tags || []).map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                      >
                        <span>{tag}</span>
                        <button
                          type="button"
                          onClick={() => removeDraftStageTag(tag)}
                          className="text-[#64748B] hover:text-rose-700 cursor-pointer"
                          aria-label={`Remove ${tag}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* STEP MODE: ONLY Configuration & Environment Variables */}
          {mode === 'step' && draftStep && (
            <>
              {activeTab === 'config' && (
                <div className="space-y-4">
                  <div>
                    <label className={labelCls}>
                      Step Name <span className="text-rose-700">*</span>
                    </label>
                    <input
                      type="text"
                      value={draftStep.name}
                      onChange={(e) => setDraftStep({ ...draftStep, name: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                  {renderStepSpecificFields(draftStep)}
                  {renderCommandPreviewBox(draftStep)}
                </div>
              )}

              {activeTab === 'env' &&
                renderKeyValues(draftStep.envVariables, (next) =>
                  setDraftStep({ ...draftStep, envVariables: next })
                )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save</span>
          </button>
        </div>
      </form>

      {notifModalType && (
        <NotificationConnectorModal
          isOpen
          initialType={notifModalType}
          onClose={() => setNotifModalType(null)}
          onSaved={(saved) => {
            void refreshNotificationConnectors();
            if (saved.ui_type === 'EmailSMTP') {
              updateStepCfg('emailConnectorId', saved.id);
            } else {
              updateStepCfgBatch({
                teamsConnectorId: saved.id,
                teamsCredentialId: saved.jenkins_credential_id || `teams-${saved.identifier}`,
                teamsConnectorIdentifier: saved.identifier,
              });
            }
            setNotifModalType(null);
          }}
        />
      )}
    </div>
  );
};

