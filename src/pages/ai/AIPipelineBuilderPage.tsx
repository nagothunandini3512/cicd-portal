import React, { useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  GitBranch,
  History,
  Layers,
  Loader2,
  Plus,
  Rocket,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { useApp } from '../../context/AppContext';
import { useAI } from '../../context/AIContext';
import {
  AIPipelineGeneratedConfig,
  AIPipelineStageDraft,
} from '../../types/ai';
import {
  createEmptyStage,
  createStepFromCatalog,
  STAGE_METADATA,
  STEP_CATALOG,
} from '../../data/stepCatalog';
import { DEFAULT_PIPELINE_SETTINGS } from '../../data/mockData';
import { generateExecutableJenkinsfile } from '../../services/jenkinsMultibranchService';
import {
  BranchBuildConfig,
  BranchBuildTool,
  BranchLanguage,
  Pipeline,
  PipelineStage,
  StageType,
  StepType,
} from '../../types/cicd';
import { createId, slugifyIdentifier } from '../../utils/formatters';

function normalizeFrontendStageType(rawType?: string, stageName?: string): StageType {
  if (rawType && rawType in STAGE_METADATA) {
    return rawType as StageType;
  }
  const key = `${rawType || ''} ${stageName || ''}`.toLowerCase();
  if (key.includes('source') || key.includes('checkout') || key.includes('git')) return 'SourceControl';
  if (key.includes('security') || key.includes('sonar') || key.includes('trivy') || key.includes('quality')) {
    return 'Security';
  }
  if (key.includes('nexus') || key.includes('artifact')) return 'ArtifactManagement';
  if (key.includes('docker') || key.includes('container') || key.includes('image')) return 'Containerization';
  if (key.includes('deploy') || key.includes('argo') || key.includes('helm') || key.includes('k8s')) {
    return 'Deployment';
  }
  if (key.includes('approv')) return 'Approval';
  if (key.includes('terraform') || key.includes('infra')) return 'InfrastructureProvisioning';
  if (key.includes('ansible')) return 'ConfigurationManagement';
  if (key.includes('build') || key.includes('test') || key.includes('ci')) return 'Build';
  return 'Custom';
}

function mapDraftToPipeline(
  draft: AIPipelineGeneratedConfig,
  orgId: string,
  projectId: string,
  createdBy: string,
  githubConnId?: string | null
): Pipeline {
  const isMb = draft.pipeline_type === 'Multibranch';
  const lang: BranchLanguage =
    draft.detected_language?.toLowerCase().includes('python')
      ? 'Python'
      : draft.detected_language?.toLowerCase().includes('node')
      ? 'Node.js'
      : 'Java';

  const tool: BranchBuildTool =
    draft.detected_build_tool === 'Gradle'
      ? 'Gradle'
      : draft.detected_build_tool === 'Poetry'
      ? 'Poetry'
      : draft.detected_build_tool === 'pip'
      ? 'pip'
      : draft.detected_build_tool === 'yarn'
      ? 'yarn'
      : draft.detected_build_tool === 'npm'
      ? 'npm'
      : lang === 'Python'
      ? 'pip'
      : lang === 'Node.js'
      ? 'npm'
      : 'Maven';

  const stages: PipelineStage[] = (draft.stages || []).map((st) => {
    const validType = normalizeFrontendStageType(st.type, st.name);
    const stage = createEmptyStage(validType, st.name || 'Stage');
    stage.steps = (st.steps || []).map((stepDraft) => {
      const catEntry = STEP_CATALOG.find((c) => c.type === (stepDraft.type as StepType));
      const baseStep = createStepFromCatalog(
        (catEntry?.type || 'RunCommand') as StepType,
        stepDraft.name
      );
      baseStep.config = {
        ...baseStep.config,
        ...(stepDraft.config || {}),
      };
      return baseStep;
    });
    return stage;
  });

  const branches = draft.branches?.length ? draft.branches : ['main'];
  const primaryBranch = branches[0];
  const branchConfigs: Record<string, BranchBuildConfig> = {};
  for (const b of branches) {
    branchConfigs[b] = {
      branch: b,
      language: lang,
      buildTool: tool,
      runtimeVersion: draft.runtime_version || (lang === 'Java' ? '21' : lang === 'Python' ? '3.12' : '20'),
      buildCommand:
        lang === 'Java'
          ? 'mvn -B clean package -DskipTests'
          : lang === 'Python'
          ? 'pip install -r requirements.txt'
          : 'npm run build',
      testCommand: lang === 'Java' ? 'mvn -B test' : lang === 'Python' ? 'pytest' : 'npm test',
      workingDirectory: '.',
      deploymentEnvironment: b === 'main' ? 'Production' : 'Dev',
      envVariables: [],
      jenkinsfilePath: draft.jenkinsfile_path || 'Jenkinsfile',
      dockerImageTag: `${b}-\${BUILD_NUMBER}`,
      securityOverride: {
        enabled: false,
        sonarQubeScan: true,
        sonarQubeQualityGate: true,
        trivyFsScan: true,
        trivyFsTarget: '.',
        trivyFsReportName: 'trivy-fs-report.html',
        trivyImageScan: true,
        trivyImageTarget: 'app:latest',
        trivyImageReportName: 'trivy-image-report.html',
      },
      artifactPublishing: {
        enabled: false,
        method:
          lang === 'Java'
            ? 'MavenDeployNexus'
            : lang === 'Python'
            ? 'PythonPublishNexus'
            : 'NpmPublishNexus',
        connectorRef: 'nexus_releases',
        repositoryName: 'maven-releases',
        artifactId: draft.identifier || 'service',
        version: '1.0.0',
        packaging: 'JAR',
        credentialsRef: 'nexus-credentials',
      },
      stages: JSON.parse(JSON.stringify(stages)),
    };
  }

  return {
    id: createId('pipe'),
    name: draft.pipeline_name || 'ai-generated-pipeline',
    identifier: slugifyIdentifier(draft.identifier || draft.pipeline_name || 'ai_pipeline'),
    description: draft.explanation || 'Generated via AI Pipeline Builder',
    projectId,
    orgId,
    applicationType: 'WebApplication',
    pipelineMode: isMb ? 'Multibranch' : 'SingleBranch',
    singleBranch: !isMb ? primaryBranch : undefined,
    singleBranchRepo: !isMb
      ? {
          provider: 'GitHub',
          repoUrl: draft.repository_url || '',
          connectorId: githubConnId || '',
          githubConnectionId: githubConnId || undefined,
          credentialsRef: githubConnId || '',
          branch: primaryBranch,
          jenkinsfilePath: draft.jenkinsfile_path || 'Jenkinsfile',
        }
      : undefined,
    multibranchConfig: isMb
      ? {
          provider: 'GitHub',
          repoUrl: draft.repository_url || '',
          connectorId: githubConnId || '',
          githubConnectionId: githubConnId || undefined,
          credentialsRef: githubConnId || '',
          defaultJenkinsfilePath: draft.jenkinsfile_path || 'Jenkinsfile',
          discoveredBranches: [],
          selectedBranches: branches,
          includePattern: '*',
          excludePattern: '',
          futureBranchDiscovery: true,
          futureBranchPatterns: ['feature/*', 'release/*'],
          globalSecurity: {
            sonarQubeScan: true,
            sonarQubeConnectorRef: 'sonarqube_default',
            sonarQubeProjectKeyPrefix: draft.identifier || 'app',
            sonarQubeQualityGate: true,
            trivyFsScan: true,
            trivyFsTarget: '.',
            trivyFsReportName: 'trivy-fs-report.html',
            trivyImageScan: true,
            trivyImageReportName: 'trivy-image-report.html',
          },
          containerization: {
            enableDockerBuildAndTag: true,
            enableDockerPush: true,
            dockerfilePath: 'Dockerfile',
            imageName: draft.identifier || 'app',
            tagStrategy: 'BranchAndBuild',
            registryConnectorRef: 'harbor',
            registryUrl: '',
            repository: draft.identifier || 'app',
            credentialsRef: 'harbor-credentials',
          },
          branchConfigs,
        }
      : undefined,
    githubConnectionId: githubConnId || undefined,
    store: 'Git',
    tags: ['ai-generated', lang.toLowerCase()],
    stages,
    variables: [],
    settings: JSON.parse(JSON.stringify(DEFAULT_PIPELINE_SETTINGS)),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastSavedAt: new Date().toISOString(),
    createdBy,
  };
}

export const AIPipelineBuilderPage: React.FC = () => {
  const navigate = useNavigate();
  const { activeProject, githubConnections, saveAndProvisionPipelineAsync, addToast } = useApp();
  const {
    contextOptions: options,
    refreshContextOptions,
    pipelineBuilderState,
    updatePipelineBuilderState,
    generatePipelineDraft,
    refinePipelineDraft,
    refreshPipelineHistory,
    restorePipelineHistoryItem,
  } = useAI();

  const {
    prompt,
    refinePrompt,
    repositoryUrl,
    githubConnId,
    branch,
    generating,
    saving,
    error,
    draft,
    previewBranch,
    history,
    historyLoading,
  } = pipelineBuilderState;

  useEffect(() => {
    if (!options) {
      refreshContextOptions();
    }
    refreshPipelineHistory();
  }, [options, refreshContextOptions, refreshPipelineHistory]);

  const setDraft = (next: AIPipelineGeneratedConfig | null) => {
    updatePipelineBuilderState({ draft: next });
  };

  const liveJenkinsfile = useMemo(() => {
    if (!draft) return '';
    if (draft.jenkinsfile_previews && draft.jenkinsfile_previews[previewBranch]) {
      return draft.jenkinsfile_previews[previewBranch];
    }
    try {
      const mapped = mapDraftToPipeline(
        draft,
        activeProject.orgId,
        activeProject.id,
        'AI Copilot',
        githubConnId
      );
      return generateExecutableJenkinsfile(mapped, previewBranch || 'main');
    } catch (err: any) {
      return `// Jenkinsfile preview fallback: ${err?.message || 'Unable to render preview.'}`;
    }
  }, [draft, previewBranch, activeProject.orgId, activeProject.id, githubConnId]);

  const moveStage = (idx: number, dir: -1 | 1) => {
    if (!draft) return;
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= draft.stages.length) return;
    const copy = [...draft.stages];
    const [removed] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, removed);
    setDraft({ ...draft, stages: copy, jenkinsfile_previews: {} });
  };

  const removeStage = (idx: number) => {
    if (!draft) return;
    setDraft({
      ...draft,
      stages: draft.stages.filter((_, i) => i !== idx),
      jenkinsfile_previews: {},
    });
  };

  const addStage = () => {
    if (!draft) return;
    const newStage: AIPipelineStageDraft = {
      name: 'Custom Step',
      type: 'Custom',
      steps: [{ name: 'Run Command', type: 'RunCommand', config: { command: 'echo "Running custom step"' } }],
    };
    setDraft({ ...draft, stages: [...draft.stages, newStage], jenkinsfile_previews: {} });
  };

  const handleApproveAndCreate = async () => {
    if (!draft) return;
    const effectiveRepo = (repositoryUrl || draft.repository_url || '').trim();
    if (!effectiveRepo) {
      updatePipelineBuilderState({
        error: 'Select or enter a GitHub repository URL before creating the pipeline.',
      });
      return;
    }
    updatePipelineBuilderState({ saving: true, error: null });
    try {
      const pipeline = mapDraftToPipeline(
        { ...draft, repository_url: effectiveRepo },
        activeProject.orgId,
        activeProject.id,
        'AI Copilot',
        githubConnId || githubConnections[0]?.id || null
      );
      const res = await saveAndProvisionPipelineAsync(pipeline);
      addToast({
        type: 'success',
        title: 'AI Pipeline Submitted for Provisioning',
        description: `${res.updatedPipeline.name} is creating its Jenkinsfile & Jenkins job.`,
      });
      navigate(`/studio/${res.updatedPipeline.id}`);
    } catch (err: any) {
      updatePipelineBuilderState({ error: err?.message || 'Failed creating pipeline.' });
    } finally {
      updatePipelineBuilderState({ saving: false });
    }
  };

  return (
    <Layout
      breadcrumbs={[
        { label: 'AI Copilot', to: '/ai/chat' },
        { label: 'AI Pipeline Builder' },
      ]}
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold text-[#0C3346] flex items-center gap-2">
              <Wand2 className="w-5 h-5 text-[#0C3346]" />
              Natural-Language AI Pipeline Builder
            </h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              Describe your CI/CD pipeline in plain English. Review detected language/runtime, edit stages visually, inspect generated Jenkinsfile, and explicitly approve creation.
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-[#DCE4EC] bg-white p-4 space-y-3 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-2">
              <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                Target GitHub Repository (Optional for inspection)
              </label>
              <select
                value={repositoryUrl}
                onChange={(e) => {
                  const val = e.target.value;
                  const match = options?.repositories.find((r) => (r.html_url || r.clone_url) === val);
                  updatePipelineBuilderState({
                    repositoryUrl: val,
                    githubConnId: match?.github_connection_id || githubConnId,
                    branch: match?.default_branch || branch,
                  });
                }}
                className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346]"
              >
                <option value="">Select repository (optional for draft)...</option>
                {(options?.repositories || []).map((r) => {
                  const url = r.html_url || r.clone_url || '';
                  return (
                    <option key={url || r.full_name} value={url}>
                      {r.full_name}
                    </option>
                  );
                })}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                Primary Branch
              </label>
              <input
                type="text"
                value={branch}
                onChange={(e) => updatePipelineBuilderState({ branch: e.target.value })}
                className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346] font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
              Describe Your Pipeline
            </label>
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => updatePipelineBuilderState({ prompt: e.target.value })}
              className="w-full rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] p-3 text-xs text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
              placeholder="e.g. Create a Python FastAPI pipeline with pytest, SonarQube scan, Trivy FS & image scan, Docker push to Harbor, and ArgoCD sync..."
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {[
                'Java Maven + SonarQube + Nexus + Trivy + Docker + ArgoCD',
                'Python FastAPI + pytest + Trivy + Harbor',
                'Node.js + npm test + SonarQube + Docker',
                'Terraform Plan -> Approval -> Apply (AWS)',
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => updatePipelineBuilderState({ prompt: `Create a CI/CD pipeline for ${preset}` })}
                  className="px-2 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346]/40 text-[11px] text-[#475569] cursor-pointer"
                >
                  {preset}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={generating || !prompt.trim()}
              onClick={generatePipelineDraft}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
            >
              {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              <span>{generating ? 'Generating Pipeline Draft...' : 'Generate Pipeline Draft'}</span>
            </button>
          </div>
        </div>

        {(history.length > 0 || historyLoading) && (
          <div className="rounded-xl border border-[#DCE4EC] bg-white p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between text-[11px] font-semibold text-[#64748B]">
              <span className="flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-[#0C3346]" />
                Previous Pipeline Questions &amp; Drafts ({history.length})
              </span>
              {historyLoading && <Loader2 className="w-3 h-3 animate-spin text-[#0C3346]" />}
            </div>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {history.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => restorePipelineHistoryItem(item)}
                  className="shrink-0 max-w-[300px] text-left rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346]/40 px-3 py-2 cursor-pointer"
                >
                  <div className="font-semibold text-[#0C3346] truncate">
                    {item.target_ref || 'Pipeline Draft'}
                  </div>
                  <div className="text-[11px] text-[#475569] truncate mt-0.5">
                    {item.result?.question || item.summary}
                  </div>
                  <div className="text-[10px] text-[#64748B] mt-1">
                    {new Date(item.created_at).toLocaleString()}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-700 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {draft && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#CBD5E1] bg-white p-4 grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
              <div>
                <div className="text-[10px] text-[#64748B] uppercase">Pipeline Name</div>
                <input
                  value={draft.pipeline_name}
                  onChange={(e) => setDraft({ ...draft, pipeline_name: e.target.value })}
                  className="mt-1 w-full px-2 py-1 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-[#0C3346] font-semibold"
                />
              </div>
              <div>
                <div className="text-[10px] text-[#64748B] uppercase">Type</div>
                <select
                  value={draft.pipeline_type}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      pipeline_type: e.target.value as 'SingleBranch' | 'Multibranch',
                    })
                  }
                  className="mt-1 w-full px-2 py-1 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-[#0C3346]"
                >
                  <option value="SingleBranch">SingleBranch</option>
                  <option value="Multibranch">Multibranch</option>
                </select>
              </div>
              <div>
                <div className="text-[10px] text-[#64748B] uppercase">Detected Stack</div>
                <div className="mt-1.5 font-semibold text-[#0C3346]">
                  {draft.detected_language} · {draft.detected_build_tool}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-[#64748B] uppercase">Runtime</div>
                <input
                  value={draft.runtime_version || ''}
                  onChange={(e) => setDraft({ ...draft, runtime_version: e.target.value })}
                  className="mt-1 w-full px-2 py-1 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-[#0C3346] font-mono"
                />
              </div>
              <div>
                <div className="text-[10px] text-[#64748B] uppercase">Branches</div>
                <input
                  value={(draft.branches || []).join(', ')}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      branches: e.target.value
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                  className="mt-1 w-full px-2 py-1 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-[#0C3346] font-mono"
                />
              </div>
            </div>

            {draft.explanation && (
              <div className="p-3 rounded-lg border border-[#DCE4EC] bg-white text-xs text-[#0F2433]">
                {draft.explanation}
              </div>
            )}

            {draft.missing_inputs && draft.missing_inputs.length > 0 && (
              <div className="p-3 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-700">
                <span className="font-semibold">Inputs to confirm: </span>
                {draft.missing_inputs.join(' · ')}
              </div>
            )}

            <div className="rounded-xl border border-[#DCE4EC] bg-white p-3 flex flex-wrap items-center gap-2 text-xs">
              <input
                type="text"
                value={refinePrompt}
                onChange={(e) => updatePipelineBuilderState({ refinePrompt: e.target.value })}
                placeholder="Refine this draft (e.g. 'Add Trivy image scan stage after Docker build and enable SonarQube Quality Gate')"
                className="flex-1 min-w-[240px] px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-[#0C3346]"
              />
              <button
                type="button"
                disabled={generating || !refinePrompt.trim()}
                onClick={refinePipelineDraft}
                className="px-3.5 py-2 rounded-md border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-[#0C3346] font-semibold cursor-pointer disabled:opacity-40"
              >
                Refine with AI
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-xl border border-[#DCE4EC] bg-white p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-[#0C3346] flex items-center gap-2">
                    <Layers className="w-4 h-4 text-[#0C3346]" />
                    <span>Editable Stages ({draft.stages.length})</span>
                  </div>
                  <button
                    type="button"
                    onClick={addStage}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0C3346] cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Add Stage</span>
                  </button>
                </div>

                <div className="space-y-2.5 max-h-[460px] overflow-y-auto pr-1">
                  {draft.stages.map((st, sIdx) => (
                    <div
                      key={`${st.name}-${sIdx}`}
                      className="rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-3 space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-1 min-w-0">
                          <input
                            value={st.name}
                            onChange={(e) => {
                              const next = [...draft.stages];
                              next[sIdx] = { ...st, name: e.target.value };
                              setDraft({ ...draft, stages: next, jenkinsfile_previews: {} });
                            }}
                            className="px-2 py-1 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-[#0C3346] font-semibold text-xs flex-1"
                          />
                          <span className="px-2 py-0.5 rounded bg-[#F8FAFC] text-[10px] font-mono text-[#0C3346]">
                            {st.type}
                          </span>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => moveStage(sIdx, -1)}
                            className="p-1 rounded hover:bg-[#EDF2F7] text-[#64748B] cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveStage(sIdx, 1)}
                            className="p-1 rounded hover:bg-[#EDF2F7] text-[#64748B] cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeStage(sIdx)}
                            className="p-1 rounded hover:bg-rose-50 text-rose-700 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1.5 pl-2 border-l border-[#CBD5E1]">
                        {st.steps.map((step, kIdx) => (
                          <div
                            key={`${step.type}-${kIdx}`}
                            className="flex flex-wrap items-center justify-between gap-2 bg-[#F4F7FA] px-2.5 py-1.5 rounded border border-[#DCE4EC]"
                          >
                            <input
                              value={step.name}
                              onChange={(e) => {
                                const nextStages = [...draft.stages];
                                const nextSteps = [...st.steps];
                                nextSteps[kIdx] = { ...step, name: e.target.value };
                                nextStages[sIdx] = { ...st, steps: nextSteps };
                                setDraft({ ...draft, stages: nextStages, jenkinsfile_previews: {} });
                              }}
                              className="bg-transparent text-[11px] font-medium text-[#0C3346] focus:outline-none flex-1"
                            />
                            <span className="text-[10px] font-mono text-[#64748B]">{step.type}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-[#DCE4EC] bg-white p-4 flex flex-col">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <div className="text-xs font-bold text-[#0C3346] flex items-center gap-2">
                    <GitBranch className="w-4 h-4 text-[#0C3346]" />
                    <span>Generated Jenkinsfile Preview</span>
                  </div>
                  <select
                    value={previewBranch}
                    onChange={(e) => updatePipelineBuilderState({ previewBranch: e.target.value })}
                    className="px-2 py-1 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[11px] text-[#0C3346] font-mono"
                  >
                    {(draft.branches || ['main']).map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
                <pre className="flex-1 max-h-[460px] overflow-auto p-3 rounded-lg bg-[#082433] border border-[#16445B] font-mono text-[11px] leading-relaxed text-[#D8E6EE] whitespace-pre">
                  {liveJenkinsfile}
                </pre>
              </div>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-xs text-emerald-700">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>
                  Review stages and Jenkinsfile above. Clicking <strong>Approve & Create Pipeline</strong> submits
                  through your normal platform pipeline creation, GitHub push, and Jenkins provisioning workflow.
                </span>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={handleApproveAndCreate}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Rocket className="w-4 h-4" />}
                <span>Approve & Create Pipeline</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
};
