import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookTemplate,
  CheckCircle2,
  FolderGit2,
  GitBranch,
  History,
  Layers,
  Play,
  RefreshCw,
  Search,
  Server,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import {
  BranchBuildConfig,
  BranchBuildTool,
  BranchLanguage,
  ExecutionStatus,
  InfraProvider,
  JenkinsMultibranchJob,
  Pipeline,
  PipelineExecution,
  StageTemplate,
} from '../types/cicd';
import { StatusBadge } from './StatusBadge';
import { formatRelativeTime } from '../utils/formatters';
import {
  getBuildFileForTool,
  getBuildToolsForLanguage,
  getDefaultsForLanguageTool,
  getEffectiveBranchStages,
  getRuntimeVersionsForLanguage,
} from '../services/jenkinsMultibranchService';
import { useApp } from '../context/AppContext';
import { TerraformVariableConfigPanel } from './TerraformVariableConfigPanel';
import {
  deriveJenkinsfilePath,
  normalizeApplicationDirectory,
  normalizeJenkinsfilePath,
  toRepoRelativeDir,
} from '../utils/appDirectory';

interface MultibranchParentViewProps {
  pipeline: Pipeline;
  jenkinsJob?: JenkinsMultibranchJob;
  executions: PipelineExecution[];
  stageTemplates: StageTemplate[];
  onOpenBranch: (branchName: string, initialTab?: 'visual') => void;
  onRunBranch: (branchName: string) => void;
  onScanBranches: (simulatedNewBranch?: string) => void;
  onConfirmOverwrite: (branches: string[]) => void;
  onOpenTemplateLibrary: () => void;
  onUpdateBranchConfig?: (branchName: string, patch: Partial<BranchBuildConfig>) => void;
}

export const MultibranchParentView: React.FC<MultibranchParentViewProps> = ({
  pipeline,
  jenkinsJob,
  executions,
  stageTemplates,
  onOpenBranch,
  onRunBranch,
  onScanBranches,
  onConfirmOverwrite,
  onOpenTemplateLibrary,
  onUpdateBranchConfig,
}) => {
  const { state } = useApp();
  const mb = pipeline.multibranchConfig;
  const isInfra = pipeline.applicationType === 'Infrastructure';
  const defaultInfraProvider: InfraProvider =
    pipeline.infraProvider || mb?.infraProvider || 'Terraform';
  const defaultAwsRegion =
    pipeline.infraAwsDefaults?.awsRegion || mb?.infraAwsDefaults?.awsRegion || 'us-east-1';

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | ExecutionStatus | 'NeverExecuted'>('All');
  const [simulatedBranchInput, setSimulatedBranchInput] = useState(
    isInfra ? 'feature/vpc-module' : 'feature/audit-service'
  );
  const [scanning, setScanning] = useState(false);
  const [settingsBranch, setSettingsBranch] = useState<string | null>(null);
  const [branchDraft, setBranchDraft] = useState<BranchBuildConfig | null>(null);

  if (!mb) return null;

  const parentJobName = jenkinsJob?.parentJobName || `mb-${pipeline.identifier}`;

  const latestExecByBranch = useMemo(() => {
    const map: Record<string, PipelineExecution> = {};
    const sorted = [...executions]
      .filter((e) => e.pipelineId === pipeline.id)
      .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
    for (const ex of sorted) {
      if (!map[ex.branch]) {
        map[ex.branch] = ex;
      }
    }
    return map;
  }, [executions, pipeline.id]);

  const branchRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return mb.selectedBranches
      .map((branchName) => {
        const cfg = mb.branchConfigs[branchName];
        const disc = mb.discoveredBranches.find((d) => d.name === branchName);
        const lastExec = latestExecByBranch[branchName];
        const stages = getEffectiveBranchStages(pipeline, branchName);
        const childJob = jenkinsJob?.childJobs.find((c) => c.branch === branchName);
        const genRec = pipeline.generatedJenkinsfiles?.[branchName];

        const hasTemplateUpdate = false;

        const infraProvider =
          cfg?.infraProvider || disc?.detectedInfraProvider || defaultInfraProvider;
        const awsRegion = cfg?.awsRegion || defaultAwsRegion;
        const iacFile =
          disc?.detectedIacFiles ||
          cfg?.detectedBuildFile ||
          disc?.detectedBuildFile ||
          (infraProvider === 'CloudFormation' ? 'template.yaml' : `${cfg?.workingDirectory || 'terraform/prod'}/main.tf`);

        const buildFile = isInfra
          ? iacFile
          : cfg?.detectedBuildFile ||
            disc?.detectedBuildFile ||
            (cfg ? getBuildFileForTool(cfg.language, cfg.buildTool) : 'pom.xml');
        const language = cfg?.language || disc?.detectedLanguage || 'Java';
        const buildTool = cfg?.buildTool || disc?.detectedBuildTool || 'Maven';
        const runtime = cfg?.runtimeVersion || disc?.detectedRuntime || '21';

        return {
          branchName,
          cfg,
          disc,
          lastExec,
          stages,
          childJob,
          genRec,
          hasTemplateUpdate,
          buildFile,
          language,
          buildTool,
          runtime,
          infraProvider,
          awsRegion,
        };
      })
      .filter((row) => {
        const matchesSearch =
          !q ||
          row.branchName.toLowerCase().includes(q) ||
          row.language.toLowerCase().includes(q) ||
          row.buildTool.toLowerCase().includes(q) ||
          row.buildFile.toLowerCase().includes(q) ||
          row.infraProvider.toLowerCase().includes(q) ||
          row.awsRegion.toLowerCase().includes(q);
        const matchesStatus =
          statusFilter === 'All' ||
          (statusFilter === 'NeverExecuted' && !row.lastExec) ||
          (row.lastExec && row.lastExec.status === statusFilter);
        return matchesSearch && matchesStatus;
      });
  }, [
    mb,
    latestExecByBranch,
    pipeline,
    jenkinsJob,
    stageTemplates,
    search,
    statusFilter,
    isInfra,
    defaultInfraProvider,
    defaultAwsRegion,
  ]);

  const pendingConflicts = Object.values(pipeline.generatedJenkinsfiles || {}).filter(
    (r) => r.status === 'ConflictDetected'
  );

  const handleTriggerScan = (simBranch?: string) => {
    setScanning(true);
    window.setTimeout(() => {
      onScanBranches(simBranch);
      setScanning(false);
    }, 240);
  };

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-7xl mx-auto space-y-5">
        {/* Jenkins Multibranch Parent Job Header Card */}
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <Server className="w-4 h-4 text-[#0C3346]" />
                <h1 className="text-lg font-bold text-[#0C3346] tracking-tight">
                  {pipeline.name}
                </h1>
                <span className="text-xs font-mono text-[#0C3346]">
                  Jenkins Job: {parentJobName}
                </span>
                {pipeline.currentConfigVersion && (
                  <span className="text-xs font-mono text-emerald-700">
                    · Config v{pipeline.currentConfigVersion}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs text-[#64748B]">
                <span className="inline-flex items-center gap-1.5">
                  <FolderGit2 className="w-3.5 h-3.5 text-[#64748B]" />
                  <span>{mb.provider}</span>
                  <span className="font-mono text-[#0F2433]">{mb.repoUrl}</span>
                </span>
                <span className="font-mono text-[11px]">
                  Include: <span className="text-[#0F2433]">{mb.includePattern || '*'}</span>
                </span>
                <span className="font-mono text-[11px]">
                  App Dir:{' '}
                  <span className="text-[#0F2433]">
                    {normalizeApplicationDirectory(pipeline.applicationDirectory || mb.applicationDirectory || './')}
                  </span>
                </span>
                <span className="font-mono text-[11px]">
                  Script Path:{' '}
                  <span className="text-[#0F2433]">
                    {normalizeJenkinsfilePath(
                      mb.defaultJenkinsfilePath ||
                        deriveJenkinsfilePath(pipeline.applicationDirectory || mb.applicationDirectory)
                    )}
                  </span>
                </span>
                {mb.lastScannedAt && (
                  <span className="text-[11px]">
                    Last scanned {formatRelativeTime(mb.lastScannedAt)}
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onOpenTemplateLibrary}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
              >
                <BookTemplate className="w-3.5 h-3.5 text-[#0C3346]" />
                <span>Stage Template Library</span>
              </button>

              <button
                type="button"
                onClick={() => handleTriggerScan()}
                disabled={scanning}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-60 text-xs font-semibold text-white cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
                <span>{scanning ? 'Scanning Branches...' : 'Scan / Refresh Branches'}</span>
              </button>
            </div>
          </div>

          {/* Simulate Future Branch Push Bar */}
          <div className="pt-3 border-t border-[#DCE4EC] flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-[#64748B]">
              {isInfra
                ? 'Each discovered branch functions as an independent IaC child job with branch-scoped AWS credentials, .tfvars, and pipeline stages.'
                : 'Each discovered branch functions as an independent child job with automatic build-file detection and its own branch-scoped pipeline workspace.'}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={simulatedBranchInput}
                onChange={(e) => setSimulatedBranchInput(e.target.value)}
                placeholder={isInfra ? 'Simulate new branch (e.g. feature/vpc-module)' : 'Simulate new branch (e.g. feature/xyz)'}
                className="px-2.5 py-1 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono w-52"
              />
              <button
                type="button"
                onClick={() => handleTriggerScan(simulatedBranchInput)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-3 h-3 text-emerald-700" />
                <span>Discover New Branch</span>
              </button>
            </div>
          </div>
        </div>

        {/* Conflict Banner if pre-existing Jenkinsfile awaits confirmation */}
        {pendingConflicts.length > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <h4 className="text-xs font-semibold text-[#0C3346]">
                  Pre-Existing Jenkinsfile Conflict Detected on{' '}
                  {pendingConflicts.map((c) => c.branch).join(', ')}
                </h4>
                <p className="text-xs text-[#0F2433] mt-0.5">
                  The platform never overwrites customer-managed Jenkinsfiles without explicit confirmation.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onConfirmOverwrite(pendingConflicts.map((c) => c.branch))}
              className="px-3.5 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
            >
              Confirm Overwrite & Index
            </button>
          </div>
        )}

        {/* Branch Search & Filter Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={
                  isInfra
                    ? 'Search branch, IaC provider, AWS region, .tf file...'
                    : 'Search branch name, language, build file...'
                }
                className="pl-8 pr-3 py-1.5 rounded-md bg-white border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] w-72"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className="px-3 py-1.5 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0F2433]"
            >
              <option value="All">All Statuses</option>
              <option value="Success">Success</option>
              <option value="Failed">Failed</option>
              <option value="Running">Running</option>
              <option value="WaitingApproval">Waiting Approval</option>
              <option value="NeverExecuted">Never Executed</option>
            </select>
          </div>

          <div className="text-xs text-[#64748B] font-mono tabular-nums">
            Showing {branchRows.length} of {mb.selectedBranches.length} branch job(s)
          </div>
        </div>

        {/* Jenkins-Style Branch Jobs Table */}
        <div className="rounded-xl border border-[#CBD5E1] bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#DCE4EC] bg-[#F8FAFC] text-[11px] font-semibold text-[#64748B] uppercase tracking-wider">
                  <th className="py-3 px-4">Branch Job</th>
                  <th className="py-3 px-4">
                    {isInfra ? 'IaC Stack & AWS Region' : 'Detected Tech Stack & Runtime'}
                  </th>
                  <th className="py-3 px-4">Pipeline Stages</th>
                  <th className="py-3 px-4">Last Build Status</th>
                  <th className="py-3 px-4">Build #</th>
                  <th className="py-3 px-4">Last Execution</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#DCE4EC]">
                {branchRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-xs text-[#64748B]">
                      No branch jobs match your search or filter.
                    </td>
                  </tr>
                ) : (
                  branchRows.map((row) => {
                    const runtimeLabel =
                      row.language === 'Java'
                        ? `JDK ${row.runtime}`
                        : `${row.language} ${row.runtime}`;
                    return (
                      <tr
                        key={row.branchName}
                        onClick={() => onOpenBranch(row.branchName, 'visual')}
                        className="hover:bg-[#EDF2F7] transition-colors cursor-pointer group"
                      >
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-2.5">
                            <GitBranch className="w-4 h-4 text-[#0C3346] shrink-0" />
                            <div>
                              <div className="text-sm font-mono font-semibold text-[#0C3346] group-hover:text-[#0C3346] transition-colors">
                                {row.branchName}
                              </div>
                              <div className="text-[11px] font-mono text-[#64748B] mt-0.5 flex items-center gap-2">
                                <span>{row.cfg?.jenkinsfilePath || mb.defaultJenkinsfilePath}</span>
                                {row.genRec?.status === 'Committed' && (
                                  <span className="inline-flex items-center gap-1 text-emerald-700">
                                    <CheckCircle2 className="w-3 h-3" />
                                    <span>Synced</span>
                                  </span>
                                )}
                                {row.genRec?.status === 'ConflictDetected' && (
                                  <span className="text-amber-700">Conflict</span>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          {isInfra ? (
                            <>
                              <div className="text-xs text-[#0F2433] font-medium">
                                {row.infraProvider === 'Terraform'
                                  ? 'Terraform (HCL)'
                                  : 'AWS CloudFormation'}{' '}
                                · <span className="font-mono text-[#0C3346]">{row.awsRegion}</span>
                              </div>
                              <div className="text-[11px] font-mono text-[#64748B] mt-0.5">
                                {row.infraProvider === 'Terraform' ? (
                                  <>
                                    Dir: <span className="text-[#475569]">{row.cfg?.workingDirectory || 'terraform/prod'}</span>
                                    {(row.cfg?.varFileMode || 'if-available') !== 'none' &&
                                      row.cfg?.varFile && (
                                        <>
                                          {' · '}
                                          <span className="text-emerald-700">{row.cfg.varFile}</span>
                                        </>
                                      )}
                                  </>
                                ) : (
                                  <>
                                    Template: <span className="text-[#475569]">{row.buildFile}</span>
                                  </>
                                )}
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="text-xs text-[#0F2433] font-medium">
                                {row.language} / {row.buildTool} / {runtimeLabel}
                              </div>
                              <div className="text-[11px] font-mono text-[#64748B] mt-0.5">
                                Detected: <span className="text-[#475569]">{row.buildFile}</span>
                              </div>
                            </>
                          )}
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="inline-flex items-center gap-1 text-[#0F2433] font-mono tabular-nums">
                              <Layers className="w-3.5 h-3.5 text-[#64748B]" />
                              <span>{row.stages.length} stage(s)</span>
                            </span>
                            {row.hasTemplateUpdate && (
                              <span className="text-[11px] font-medium text-amber-700">
                                · Template update available
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          {row.lastExec ? (
                            <StatusBadge status={row.lastExec.status} />
                          ) : (
                            <span className="text-xs text-[#64748B]">Not Built</span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 font-mono text-xs text-[#0C3346] tabular-nums">
                          {row.lastExec ? `#${row.lastExec.executionNumber}` : '—'}
                        </td>

                        <td className="py-3.5 px-4 text-xs text-[#64748B] tabular-nums whitespace-nowrap">
                          {row.lastExec
                            ? formatRelativeTime(row.lastExec.startedAt)
                            : row.disc
                            ? `Commit ${formatRelativeTime(row.disc.updatedAt)}`
                            : '—'}
                        </td>

                        <td
                          className="py-3.5 px-4 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => onOpenBranch(row.branchName, 'visual')}
                              className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
                            >
                              Open
                            </button>
                            <button
                              type="button"
                              onClick={() => onRunBranch(row.branchName)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#0C3346] hover:border-[#0C3346] text-xs font-medium text-[#0C3346] hover:text-white transition-colors cursor-pointer"
                            >
                              <Play className="w-3 h-3" />
                              <span>Run</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSettingsBranch(row.branchName);
                                setBranchDraft(JSON.parse(JSON.stringify(row.cfg)));
                              }}
                              className="p-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[#64748B] hover:text-[#0C3346] cursor-pointer"
                              title="Branch Settings"
                            >
                              <Settings className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Jenkins Indexing Log */}
        {jenkinsJob && jenkinsJob.indexingLog.length > 0 && (
          <div className="rounded-xl border border-[#CBD5E1] bg-white p-4 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#0C3346]">
              <History className="w-4 h-4 text-[#0C3346]" />
              <span>Jenkins Multibranch Indexing Activity</span>
            </div>
            <div className="space-y-1 max-h-36 overflow-y-auto font-mono text-[11px] text-[#64748B]">
              {jenkinsJob.indexingLog.slice(0, 8).map((line, i) => (
                <div key={i} className="py-1 border-b border-[#DCE4EC] last:border-b-0">
                  {line}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {settingsBranch && branchDraft && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4">
          <div className="w-full max-w-2xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-[#0C3346]">
                  {isInfra
                    ? `Branch Infrastructure Settings (${settingsBranch})`
                    : `Branch Build Settings (${settingsBranch})`}
                </h3>
                <p className="text-xs text-[#64748B] mt-0.5">
                  {isInfra
                    ? 'Configure IaC engine, AWS credentials/region, working directory, and .tfvars for this branch.'
                    : 'Configure detected runtime, build commands, and Jenkinsfile path for this branch.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSettingsBranch(null);
                  setBranchDraft(null);
                }}
                className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isInfra ? (
              <div className="p-6 space-y-4 overflow-y-auto flex-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-[#475569] mb-1">IaC Engine</label>
                    <select
                      value={branchDraft.infraProvider || defaultInfraProvider}
                      onChange={(e) =>
                        setBranchDraft({
                          ...branchDraft,
                          infraProvider: e.target.value as InfraProvider,
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                    >
                      <option value="Terraform">Terraform (HCL)</option>
                      <option value="CloudFormation">AWS CloudFormation</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] text-[#475569] mb-1">
                      Deployment Environment
                    </label>
                    <select
                      value={branchDraft.deploymentEnvironment}
                      onChange={(e) =>
                        setBranchDraft({
                          ...branchDraft,
                          deploymentEnvironment: e.target.value as BranchBuildConfig['deploymentEnvironment'],
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                    >
                      <option value="Production">Production</option>
                      <option value="Staging">Staging</option>
                      <option value="QA">QA</option>
                      <option value="Dev Integration">Dev Integration</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-[#475569] mb-1">
                      Jenkins AWS Credentials ID
                    </label>
                    <input
                      type="text"
                      value={
                        branchDraft.awsCredentialsId ??
                        pipeline.infraAwsDefaults?.awsCredentialsId ??
                        mb.infraAwsDefaults?.awsCredentialsId ??
                        ''
                      }
                      onChange={(e) =>
                        setBranchDraft({
                          ...branchDraft,
                          awsAuthMode: 'jenkins_aws_credentials',
                          awsCredentialsId: e.target.value,
                        })
                      }
                      placeholder="aws-prod-credentials"
                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#475569] mb-1">AWS Region</label>
                    <input
                      type="text"
                      value={branchDraft.awsRegion || defaultAwsRegion}
                      onChange={(e) =>
                        setBranchDraft({ ...branchDraft, awsRegion: e.target.value })
                      }
                      placeholder="us-east-1"
                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                </div>

                {(branchDraft.infraProvider || defaultInfraProvider) === 'Terraform' && (
                  <TerraformVariableConfigPanel
                    repoUrl={mb.repoUrl}
                    branch={settingsBranch}
                    githubConnectionId={mb.githubConnectionId || pipeline.githubConnectionId}
                    workingDirectory={branchDraft.workingDirectory || 'terraform/prod'}
                    onWorkingDirectoryChange={(dir) =>
                      setBranchDraft({ ...branchDraft, workingDirectory: dir })
                    }
                    autoLoadedVarFiles={branchDraft.autoLoadedVarFiles || []}
                    selectedVarFiles={branchDraft.selectedVarFiles || []}
                    runtimeVars={branchDraft.runtimeVars || []}
                    planOutFile={branchDraft.planOutFile || 'tfplan'}
                    secrets={state.secrets}
                    compact
                    onChange={(patch) => setBranchDraft({ ...branchDraft, ...patch })}
                  />
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-[#475569] mb-1">
                      Working Directory
                    </label>
                    <input
                      type="text"
                      value={branchDraft.workingDirectory}
                      onChange={(e) =>
                        setBranchDraft({ ...branchDraft, workingDirectory: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#475569] mb-1">
                      Jenkinsfile Path
                    </label>
                    <input
                      type="text"
                      value={branchDraft.jenkinsfilePath}
                      onChange={(e) =>
                        setBranchDraft({ ...branchDraft, jenkinsfilePath: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-6 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] text-[#475569] mb-1">Language</label>
                    <select
                      value={branchDraft.language}
                      onChange={(e) => {
                        const lang = e.target.value as BranchLanguage;
                        const tool = getBuildToolsForLanguage(lang)[0];
                        const defs = getDefaultsForLanguageTool(
                          lang,
                          tool,
                          settingsBranch,
                          pipeline.name,
                          mb.containerization.tagStrategy
                        );
                        setBranchDraft({
                          ...branchDraft,
                          language: lang,
                          buildTool: tool,
                          detectedBuildFile: getBuildFileForTool(lang, tool),
                          runtimeVersion: defs.runtimeVersion,
                          buildCommand: defs.buildCommand,
                          testCommand: defs.testCommand,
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
                      value={branchDraft.buildTool}
                      onChange={(e) => {
                        const tool = e.target.value as BranchBuildTool;
                        const defs = getDefaultsForLanguageTool(
                          branchDraft.language,
                          tool,
                          settingsBranch,
                          pipeline.name,
                          mb.containerization.tagStrategy
                        );
                        setBranchDraft({
                          ...branchDraft,
                          buildTool: tool,
                          detectedBuildFile: getBuildFileForTool(branchDraft.language, tool),
                          buildCommand: defs.buildCommand,
                          testCommand: defs.testCommand,
                        });
                      }}
                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                    >
                      {getBuildToolsForLanguage(branchDraft.language).map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] text-[#475569] mb-1">Runtime Version</label>
                    <select
                      value={branchDraft.runtimeVersion}
                      onChange={(e) =>
                        setBranchDraft({ ...branchDraft, runtimeVersion: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    >
                      {getRuntimeVersionsForLanguage(branchDraft.language).map((v) => (
                        <option key={v} value={v}>
                          {branchDraft.language === 'Java' ? `JDK ${v}` : v}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-[#475569] mb-1">Build Command</label>
                    <input
                      type="text"
                      value={branchDraft.buildCommand}
                      onChange={(e) =>
                        setBranchDraft({ ...branchDraft, buildCommand: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#475569] mb-1">Test Command</label>
                    <input
                      type="text"
                      value={branchDraft.testCommand}
                      onChange={(e) =>
                        setBranchDraft({ ...branchDraft, testCommand: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-[#475569] mb-1">
                      Working Directory
                    </label>
                    <input
                      type="text"
                      value={branchDraft.workingDirectory}
                      onChange={(e) =>
                        setBranchDraft({ ...branchDraft, workingDirectory: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#475569] mb-1">
                      Jenkinsfile Path
                    </label>
                    <input
                      type="text"
                      value={branchDraft.jenkinsfilePath}
                      onChange={(e) =>
                        setBranchDraft({ ...branchDraft, jenkinsfilePath: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setSettingsBranch(null);
                  setBranchDraft(null);
                }}
                className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const normalizedWorkDir = isInfra
                    ? branchDraft.workingDirectory
                    : toRepoRelativeDir(branchDraft.workingDirectory);
                  const normalizedJf = normalizeJenkinsfilePath(branchDraft.jenkinsfilePath);
                  onUpdateBranchConfig?.(settingsBranch, {
                    ...branchDraft,
                    workingDirectory: normalizedWorkDir,
                    jenkinsfilePath: normalizedJf,
                  });
                  setSettingsBranch(null);
                  setBranchDraft(null);
                }}
                className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
              >
                Save Branch Settings
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
