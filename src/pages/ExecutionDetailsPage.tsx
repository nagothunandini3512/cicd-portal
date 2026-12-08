import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  Clock,
  Edit3,
  ExternalLink,
  GitBranch,
  GitCommit,
  Mail,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  StopCircle,
  Terminal,
  X,
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { StatusBadge } from '../components/StatusBadge';
import { ExecutionTimeline } from '../components/ExecutionTimeline';
import { LogViewer } from '../components/LogViewer';
import { EmbeddedAIAnalysisPanel } from '../components/ai/EmbeddedAIAnalysisPanel';
import { useApp } from '../context/AppContext';
import { useAI } from '../context/AIContext';
import { apiRequest } from '../services/apiClient';
import { aiService } from '../services/aiService';
import { AIAnalysisRecord, BuildTrivyReportItem } from '../types/ai';
import { BuildApprovalGate, LogEntry } from '../types/cicd';
import { formatDuration, formatTimestamp, shortCommit } from '../utils/formatters';

export const ExecutionDetailsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const {
    state,
    activeProject,
    startExecution,
    abortExecution,
    approveExecutionStep,
  } = useApp();
  const { setPageContext } = useAI();

  const execution = state.executions.find((e) => e.id === id) || state.executions[0];
  const pipeline = state.pipelines.find((p) => p.id === execution?.pipelineId);

  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'inspector' | 'console' | 'ai' | 'trivy'>('inspector');
  const [inspectorTab, setInspectorTab] = useState<
    'logs' | 'details' | 'input' | 'output' | 'snapshot' | 'error'
  >('logs');
  const [approvalComment, setApprovalComment] = useState('');
  const [approvalGates, setApprovalGates] = useState<BuildApprovalGate[]>([]);
  const [loadingApprovals, setLoadingApprovals] = useState(false);
  const [pendingDecision, setPendingDecision] = useState<{
    stageName: string;
    approved: boolean;
  } | null>(null);
  const [submittingDecision, setSubmittingDecision] = useState(false);
  const [jenkinsLogs, setJenkinsLogs] = useState<string>('');
  const [loadingLogs, setLoadingLogs] = useState(false);

  // AI Build Analysis state
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiAnalysis, setAiAnalysis] = useState<AIAnalysisRecord | null>(null);
  const [focusedStage, setFocusedStage] = useState<string | undefined>(undefined);
  const [stagePickerOpen, setStagePickerOpen] = useState(false);

  // Trivy Scan Reports state
  const [trivyReports, setTrivyReports] = useState<BuildTrivyReportItem[]>([]);
  const [trivyLoading, setTrivyLoading] = useState(false);
  const [trivyError, setTrivyError] = useState<string | null>(null);
  const [trivyAiLoading, setTrivyAiLoading] = useState(false);
  const [trivyAiError, setTrivyAiError] = useState<string | null>(null);
  const [trivyAiAnalysis, setTrivyAiAnalysis] = useState<AIAnalysisRecord | null>(null);

  useEffect(() => {
    if (!execution) return;
    setPageContext({
      pipeline_id: execution.pipelineId,
      pipeline_name: execution.pipelineName,
      branch: execution.branch,
      build_number: execution.executionNumber,
      commit_id: execution.commitId,
      include_jenkins_logs: true,
      include_trivy: true,
      include_sonarqube: true,
    });
  }, [
    execution?.pipelineId,
    execution?.pipelineName,
    execution?.branch,
    execution?.executionNumber,
    execution?.commitId,
    setPageContext,
  ]);

  const loadJenkinsLogs = async () => {
    if (!execution || !pipeline?.backendSynced || !execution.executionNumber) return;
    setLoadingLogs(true);
    try {
      const res = await apiRequest<{ text?: string; has_more?: boolean }>(
        `/api/pipelines/${execution.pipelineId}/builds/${execution.executionNumber}/logs?branch=${encodeURIComponent(execution.branch)}`
      );
      if (typeof res.text === 'string') {
        setJenkinsLogs(res.text);
      }
    } catch {
      // Leave summary output if Jenkins build logs are not yet available in queue
    } finally {
      setLoadingLogs(false);
    }
  };

  const loadTrivyReports = useCallback(
    async (refresh = false) => {
      if (!execution || !execution.pipelineId || !execution.executionNumber) return;
      setTrivyLoading(true);
      setTrivyError(null);
      try {
        const res = await aiService.getBuildTrivyReports(
          execution.pipelineId,
          execution.executionNumber,
          execution.branch,
          refresh
        );
        setTrivyReports(res.reports || []);
      } catch (err: any) {
        setTrivyError(err?.detail || err?.message || 'Unable to load Trivy scan reports.');
      } finally {
        setTrivyLoading(false);
      }
    },
    [execution]
  );

  const loadBuildApprovals = useCallback(async () => {
    if (!execution || !execution.pipelineId || !execution.executionNumber) return;
    setLoadingApprovals(true);
    try {
      const res = await apiRequest<{ approvals?: BuildApprovalGate[] }>(
        `/api/pipelines/${execution.pipelineId}/builds/${execution.executionNumber}/approvals?branch=${encodeURIComponent(execution.branch)}`
      );
      if (Array.isArray(res?.approvals)) {
        setApprovalGates(res.approvals);
      }
    } catch {
      // Ignore transient Jenkins polling errors
    } finally {
      setLoadingApprovals(false);
    }
  }, [execution]);

  useEffect(() => {
    if (execution?.stages.length === 0 && pipeline?.backendSynced) {
      void loadJenkinsLogs();
    }
    if (execution?.pipelineId && execution?.executionNumber) {
      void loadBuildApprovals();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [execution?.id, pipeline?.backendSynced]);

  useEffect(() => {
    const hasActiveGate =
      execution?.status === 'Running' ||
      execution?.status === 'WaitingApproval' ||
      approvalGates.some((g) => g.status === 'WaitingApproval');
    if (!hasActiveGate || !execution?.pipelineId || !execution?.executionNumber) return;
    const timer = window.setInterval(() => {
      void loadBuildApprovals();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [approvalGates, execution?.executionNumber, execution?.pipelineId, execution?.status, loadBuildApprovals]);

  useEffect(() => {
    if (viewMode === 'trivy' && trivyReports.length === 0 && !trivyLoading) {
      void loadTrivyReports(false);
    }
  }, [viewMode, trivyReports.length, trivyLoading, loadTrivyReports]);

  const handleConfirmApprovalDecision = async () => {
    if (!execution || !pendingDecision) return;
    setSubmittingDecision(true);
    try {
      await approveExecutionStep(
        execution.id,
        pendingDecision.approved,
        approvalComment,
        pendingDecision.stageName
      );
      setApprovalComment('');
      setPendingDecision(null);
      await loadBuildApprovals();
    } finally {
      setSubmittingDecision(false);
    }
  };

  const handleAnalyzeBuild = async (stageName?: string, question?: string) => {
    if (!execution) return;
    setFocusedStage(stageName);
    setStagePickerOpen(false);
    setViewMode('ai');
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await aiService.analyzeBuild(execution.pipelineId, {
        branch: execution.branch,
        build_number: execution.executionNumber,
        stage_name: stageName,
        question,
      });
      setAiAnalysis(res.analysis);
    } catch (err: any) {
      setAiError(err?.detail || err?.message || 'Build analysis failed.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleAnalyzeTrivy = async (cveId?: string, question?: string) => {
    if (!execution) return;
    setTrivyAiLoading(true);
    setTrivyAiError(null);
    try {
      const res = await aiService.analyzeTrivy({
        pipeline_id: execution.pipelineId,
        branch: execution.branch,
        build_number: execution.executionNumber,
        cve_id: cveId,
        question,
      });
      setTrivyAiAnalysis(res.analysis);
    } catch (err: any) {
      setTrivyAiError(err?.detail || err?.message || 'Trivy vulnerability analysis failed.');
    } finally {
      setTrivyAiLoading(false);
    }
  };

  const fullConsoleLogs = useMemo<LogEntry[]>(() => {
    if (!execution) return [];
    const lines: LogEntry[] = [
      {
        timestamp: formatTimestamp(execution.startedAt),
        level: 'INFO',
        message: `Started ${execution.pipelineName} #${execution.executionNumber} on branch ${execution.branch} (${shortCommit(execution.commitId)}) · Trigger: ${execution.triggerType} by ${execution.triggeredBy}`,
      },
    ];
    for (const stage of execution.stages) {
      lines.push({
        timestamp: formatTimestamp(execution.startedAt),
        level: 'CMD',
        message: `========== STAGE: ${stage.stageName} (${stage.status} · ${formatDuration(stage.durationMs)}) ==========`,
      });
      for (const step of stage.steps) {
        lines.push({
          timestamp: step.logs[0]?.timestamp || formatTimestamp(execution.startedAt),
          level: 'INFO',
          message: `--- Step: ${step.stepName} [${step.stepType}] (${step.status} · ${formatDuration(step.durationMs)}) ---`,
        });
        for (const entry of step.logs) {
          lines.push({
            timestamp: entry.timestamp,
            level: entry.level,
            message: `[${stage.stageName} / ${step.stepName}] ${entry.message}`,
          });
        }
        if (step.errorMessage) {
          lines.push({
            timestamp: step.logs[step.logs.length - 1]?.timestamp || formatTimestamp(execution.startedAt),
            level: 'ERROR',
            message: `[${stage.stageName} / ${step.stepName}] ${step.errorMessage}`,
          });
        }
      }
    }
    lines.push({
      timestamp: formatTimestamp(execution.endedAt || execution.startedAt),
      level: execution.status === 'Success' ? 'SUCCESS' : execution.status === 'Failed' ? 'ERROR' : 'INFO',
      message: `Finished: ${execution.status} (Total duration: ${formatDuration(execution.durationMs)})`,
    });
    return lines;
  }, [execution]);

  useEffect(() => {
    if (execution && !selectedStepId && execution.stages[0]?.steps[0]) {
      setSelectedStepId(execution.stages[0].steps[0].stepId);
    }
  }, [execution, selectedStepId]);

  const selectedStep = useMemo(() => {
    if (!execution) return null;
    for (const stage of execution.stages) {
      const found = stage.steps.find((s) => s.stepId === selectedStepId);
      if (found) return { stage, step: found };
    }
    if (execution.stages[0]?.steps[0]) {
      return { stage: execution.stages[0], step: execution.stages[0].steps[0] };
    }
    return null;
  }, [execution, selectedStepId]);

  if (!execution) {
    return (
      <Layout breadcrumbs={[{ label: 'Executions', to: '/executions' }, { label: 'Not Found' }]}>
        <div className="p-10 text-center text-sm text-[#64748B]">Execution record not found.</div>
      </Layout>
    );
  }

  const handleRerun = async () => {
    if (!pipeline) return;
    const newExec = await startExecution(pipeline, {
      branch: execution.branch,
      commitId: execution.commitId,
      environment: execution.environment,
      namespace: execution.namespace,
      dryRun: execution.dryRun,
      runtimeVariables: execution.runtimeVariables,
      triggerType: 'Manual',
    });
    if (newExec) {
      navigate(`/executions/${newExec.id}`);
    }
  };

  const renderTrivyPanel = () => {
    const allVulns = trivyReports.flatMap((rep) =>
      (rep.vulnerabilities || []).map((v) => ({
        scanType: rep.scan_type,
        target: rep.target,
        cveId: v.cve_id || v.VulnerabilityID || 'UNKNOWN-CVE',
        pkg: v.package || v.PkgName || '—',
        installed: v.installed_version || v.InstalledVersion || '—',
        fixed: v.fixed_version || v.FixedVersion || 'No fix yet',
        severity: (v.severity || v.Severity || 'UNKNOWN').toUpperCase(),
        title: v.title || v.Title || '',
      }))
    );

    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="w-4 h-4 text-amber-700" />
            <div>
              <div className="text-xs font-semibold text-[#0C3346]">
                Trivy Security Scan Reports — Build #{execution.executionNumber} ({execution.branch})
              </div>
              <div className="text-[11px] text-[#64748B]">
                {trivyReports.length} report(s) collected from Jenkins artifacts · {allVulns.length} CVE(s) parsed
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={trivyLoading}
              onClick={() => void loadTrivyReports(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs text-[#0F2433] cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${trivyLoading ? 'animate-spin' : ''}`} />
              <span>Collect from Jenkins</span>
            </button>
            <button
              type="button"
              disabled={trivyAiLoading}
              onClick={() => void handleAnalyzeTrivy()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-xs font-semibold text-[#0C3346] cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Analyze Vulnerabilities with AI</span>
            </button>
          </div>
        </div>

        <EmbeddedAIAnalysisPanel
          title={`Trivy CVE Remediation Analysis — #${execution.executionNumber}`}
          loading={trivyAiLoading}
          error={trivyAiError}
          analysis={trivyAiAnalysis}
          contextRefs={{
            pipeline_id: execution.pipelineId,
            branch: execution.branch,
            build_number: execution.executionNumber,
            include_trivy: true,
          }}
          onFollowUp={(q) => void handleAnalyzeTrivy(undefined, q)}
          onClose={() => {
            setTrivyAiAnalysis(null);
            setTrivyAiError(null);
          }}
        />

        {trivyError && (
          <div className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-700">
            {trivyError}
          </div>
        )}

        {trivyReports.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {trivyReports.map((rep) => (
              <div
                key={rep.id}
                className="rounded-lg border border-[#CBD5E1] bg-white p-4 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#0C3346] uppercase font-mono">
                    Trivy {rep.scan_type} scan · {rep.target}
                  </div>
                  <div className="text-[11px] text-[#64748B] mt-0.5 truncate font-mono">
                    {rep.artifact_path || rep.image_digest || 'Jenkins archived JSON report'}
                  </div>
                </div>
                <div className="flex items-center gap-2 text-[11px] font-mono shrink-0">
                  <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">
                    C:{rep.summary?.critical || 0}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                    H:{rep.summary?.high || 0}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-[#EBF2F7] text-[#0C3346] border border-[#CBD8E4]">
                    M:{rep.summary?.medium || 0}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        {allVulns.length > 0 ? (
          <div className="rounded-lg border border-[#CBD5E1] bg-white overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#DCE4EC] bg-[#F8FAFC] text-[11px] uppercase tracking-wider text-[#64748B]">
                  <th className="px-4 py-2.5">Severity</th>
                  <th className="px-4 py-2.5">CVE ID</th>
                  <th className="px-4 py-2.5">Package</th>
                  <th className="px-4 py-2.5">Installed</th>
                  <th className="px-4 py-2.5">Fixed In</th>
                  <th className="px-4 py-2.5">Scan</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#DCE4EC]">
                {allVulns.slice(0, 60).map((v, i) => (
                  <tr key={`${v.cveId}-${v.pkg}-${i}`} className="hover:bg-[#EDF2F7]">
                    <td className="px-4 py-2.5 font-mono font-bold">
                      <span
                        className={
                          v.severity === 'CRITICAL'
                            ? 'text-rose-700'
                            : v.severity === 'HIGH'
                            ? 'text-amber-700'
                            : 'text-[#0C3346]'
                        }
                      >
                        {v.severity}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[#0C3346]">{v.cveId}</td>
                    <td className="px-4 py-2.5 font-mono text-[#0F2433]">{v.pkg}</td>
                    <td className="px-4 py-2.5 font-mono text-[#64748B]">{v.installed}</td>
                    <td className="px-4 py-2.5 font-mono text-emerald-700">{v.fixed}</td>
                    <td className="px-4 py-2.5 font-mono text-[#64748B] uppercase">{v.scanType}</td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        disabled={trivyAiLoading}
                        onClick={() =>
                          void handleAnalyzeTrivy(
                            v.cveId,
                            `Explain ${v.cveId} affecting ${v.pkg} (${v.installed}) and provide exact upgrade/mitigation steps (fixed in ${v.fixed}).`
                          )
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-[11px] text-[#0C3346] cursor-pointer disabled:opacity-50"
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>Explain and Fix with AI</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          !trivyLoading && (
            <div className="rounded-lg border border-[#CBD5E1] bg-white p-8 text-center text-xs text-[#64748B]">
              No parsed Trivy JSON reports found for this build yet. Click <span className="text-[#0C3346] font-semibold">Collect from Jenkins</span> or <span className="text-[#0C3346] font-semibold">Analyze Vulnerabilities with AI</span> to inspect raw build output.
            </div>
          )
        )}
      </div>
    );
  };

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Executions', to: '/executions' },
        { label: `${execution.pipelineName} #${execution.executionNumber}` },
      ]}
      headerActions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={aiLoading}
            onClick={() => void handleAnalyzeBuild()}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-semibold cursor-pointer disabled:opacity-50 ${
              execution.status === 'Failed'
                ? 'border-amber-200 bg-amber-50 hover:bg-amber-50 text-amber-700'
                : 'border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-[#0C3346]'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Analyze with AI</span>
          </button>

          {pipeline && (
            <button
              type="button"
              onClick={() =>
                navigate(
                  pipeline.multibranchConfig
                    ? `/studio/${pipeline.id}/branch/${encodeURIComponent(execution.branch)}`
                    : `/studio/${pipeline.id}`
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Edit Pipeline</span>
            </button>
          )}

          {(execution.status === 'Running' || execution.status === 'WaitingApproval') && (
            <button
              type="button"
              onClick={() => abortExecution(execution.id)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-rose-200 bg-rose-50 hover:bg-rose-50 text-xs font-semibold text-rose-700 cursor-pointer"
            >
              <StopCircle className="w-3.5 h-3.5" />
              <span>Abort</span>
            </button>
          )}

          {pipeline && (
            <button
              type="button"
              onClick={handleRerun}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
            >
              {execution.status === 'Failed' ? (
                <RotateCcw className="w-3.5 h-3.5" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>{execution.status === 'Failed' ? 'Retry Pipeline' : 'Rerun'}</span>
            </button>
          )}
        </div>
      }
    >
      <div className="space-y-5">
        {/* Execution Summary Banner */}
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-3">
                <h1 className="text-lg font-bold text-[#0C3346] font-mono tabular-nums">
                  {execution.pipelineName} #{execution.executionNumber}
                </h1>
                <StatusBadge status={execution.status} />
                {execution.dryRun && (
                  <span className="text-xs font-mono text-amber-700">· Dry Run</span>
                )}
              </div>
              <p className="text-xs text-[#64748B] mt-1">{execution.commitMessage}</p>
            </div>

            <div className="flex flex-wrap items-center gap-6 text-xs">
              <div>
                <div className="text-[#64748B]">Started By</div>
                <div className="text-[#0C3346] font-medium mt-0.5">
                  {execution.triggeredBy} ({execution.triggerType})
                </div>
              </div>
              <div>
                <div className="text-[#64748B]">Environment</div>
                <div className="text-[#0C3346] font-medium mt-0.5">
                  {execution.environment} · <span className="font-mono">{execution.namespace}</span>
                </div>
              </div>
              <div>
                <div className="text-[#64748B]">Start Time</div>
                <div className="text-[#0C3346] font-mono tabular-nums mt-0.5">
                  {formatTimestamp(execution.startedAt)}
                </div>
              </div>
              <div>
                <div className="text-[#64748B]">Duration</div>
                <div className="text-[#0C3346] font-mono tabular-nums font-semibold mt-0.5">
                  {formatDuration(execution.durationMs)}
                </div>
              </div>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-[#DCE4EC] flex flex-wrap items-center gap-5 text-xs text-[#475569] font-mono">
            <span className="inline-flex items-center gap-1.5">
              <GitBranch className="w-3.5 h-3.5 text-[#0C3346]" />
              <span>{execution.branch}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <GitCommit className="w-3.5 h-3.5 text-[#64748B]" />
              <span>{shortCommit(execution.commitId)}</span>
            </span>
            <span>Execution ID: {execution.id}</span>
          </div>
        </div>

        {/* Live Jenkins Approval Gates & History */}
        {(execution.status === 'WaitingApproval' || approvalGates.length > 0) && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#0C3346]">
                <ShieldCheck className="w-4 h-4 text-amber-700" />
                <span>Manual Approval Gates & Audit History</span>
              </div>
              <button
                type="button"
                disabled={loadingApprovals}
                onClick={() => void loadBuildApprovals()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${loadingApprovals ? 'animate-spin' : ''}`} />
                <span>Sync Jenkins State</span>
              </button>
            </div>

            {approvalGates.length === 0 && execution.status === 'WaitingApproval' && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-semibold text-[#0C3346]">
                      Manual Approval Required to Proceed
                    </h3>
                    <p className="text-xs text-[#0F2433] mt-0.5">
                      Review upstream CI build and security results before authorizing deployment.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={approvalComment}
                    onChange={(e) => setApprovalComment(e.target.value)}
                    placeholder="Optional review comment..."
                    className="px-3 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] w-56"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setPendingDecision({ stageName: 'Approval', approved: false })
                    }
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-rose-200 bg-rose-50 hover:bg-rose-50 text-xs font-semibold text-rose-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Reject</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingDecision({ stageName: 'Approval', approved: true })
                    }
                    className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Approve & Continue</span>
                  </button>
                </div>
              </div>
            )}

            {approvalGates.map((gate) => {
              const isWaiting = gate.status === 'WaitingApproval';
              const isConfirmingThis = pendingDecision?.stageName === gate.stage_name;
              const showEmailBadge = gate.approval_channel === 'email' || gate.approval_channel === 'both';
              const showTeamsBadge = gate.approval_channel === 'teams' || gate.approval_channel === 'both';

              return (
                <div
                  key={gate.id}
                  className={`rounded-lg border p-4 space-y-3 ${
                    isWaiting
                      ? 'border-amber-200 bg-amber-50'
                      : 'border-[#CBD5E1] bg-white'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[#0C3346]">{gate.approval_name}</span>
                        <span className="text-xs font-mono text-[#64748B]">({gate.stage_name})</span>
                        <StatusBadge
                          status={
                            gate.status === 'Approved'
                              ? 'Success'
                              : gate.status === 'Rejected' || gate.status === 'TimedOut'
                              ? 'Failed'
                              : gate.status === 'Aborted'
                              ? 'Aborted'
                              : 'WaitingApproval'
                          }
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#475569]">
                        <span className="font-mono">
                          Policy: <strong className="text-[#0C3346]">{gate.approval_policy}</strong> (
                          {gate.approved_count}/{gate.required_approvals} approved)
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Clock className="w-3 h-3 text-[#0C3346]" />
                          Timeout: {gate.timeout_minutes}m
                        </span>
                        {showEmailBadge && (
                          <span className="inline-flex items-center gap-1 font-mono text-[#0F2433]">
                            <Mail className="w-3 h-3 text-[#0C3346]" />
                            Email: {gate.notification_status?.email || 'Configured'}
                          </span>
                        )}
                        {showTeamsBadge && (
                          <span className="inline-flex items-center gap-1 font-mono text-[#0F2433]">
                            <MessageSquare className="w-3 h-3 text-[#0C3346]" />
                            Teams: {gate.notification_status?.teams || 'Configured'}
                          </span>
                        )}
                      </div>
                    </div>

                    {gate.jenkins_proceed_url && (
                      <a
                        href={gate.jenkins_proceed_url.replace(/proceedEmpty$/, '')}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs text-[#0C3346]"
                      >
                        <span>Review in Jenkins</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>

                  {gate.authorized_approvers.length > 0 && (
                    <div className="text-[11px] text-[#64748B]">
                      Authorized Approvers:{' '}
                      <span className="font-mono text-[#0F2433]">
                        {gate.authorized_approvers.map((a) => a.jenkins_username || a.username).join(', ')}
                      </span>
                    </div>
                  )}

                  {gate.approvals.length > 0 && (
                    <div className="rounded border border-[#DCE4EC] bg-[#F4F7FA] divide-y divide-[#DCE4EC]">
                      {gate.approvals.map((entry, idx) => (
                        <div
                          key={`${entry.username}-${idx}`}
                          className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`font-semibold uppercase text-[10px] px-1.5 py-0.5 rounded ${
                                entry.decision === 'approved'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-rose-50 text-rose-700'
                              }`}
                            >
                              {entry.decision}
                            </span>
                            <span className="text-[#0C3346] font-medium">
                              {entry.full_name || entry.username}
                            </span>
                            {entry.comment && (
                              <span className="text-[#475569]">— "{entry.comment}"</span>
                            )}
                          </div>
                          <span className="text-[11px] font-mono text-[#64748B]">
                            {formatTimestamp(entry.decided_at)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {isWaiting && (
                    <div className="pt-2 border-t border-amber-200 flex flex-wrap items-center justify-between gap-3">
                      <input
                        type="text"
                        value={approvalComment}
                        onChange={(e) => setApprovalComment(e.target.value)}
                        placeholder="Add review comment..."
                        className="px-3 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] flex-1 min-w-[200px]"
                      />
                      {isConfirmingThis ? (
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-amber-700 font-medium">
                            Confirm {pendingDecision?.approved ? 'approval' : 'rejection'}?
                          </span>
                          <button
                            type="button"
                            disabled={submittingDecision}
                            onClick={() => void handleConfirmApprovalDecision()}
                            className={`px-3 py-1.5 rounded-md text-xs font-semibold text-white cursor-pointer disabled:opacity-50 ${
                              pendingDecision?.approved
                                ? 'bg-emerald-600 hover:bg-emerald-500'
                                : 'bg-rose-600 hover:bg-rose-500'
                            }`}
                          >
                            {submittingDecision ? 'Submitting...' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            disabled={submittingDecision}
                            onClick={() => setPendingDecision(null)}
                            className="px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setPendingDecision({ stageName: gate.stage_name, approved: false })
                            }
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-rose-200 bg-rose-50 hover:bg-rose-50 text-xs font-semibold text-rose-700 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                            <span>Reject</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setPendingDecision({ stageName: gate.stage_name, approved: true })
                            }
                            className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Approve & Continue</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {pendingDecision && approvalGates.length === 0 && (
              <div className="rounded-lg border border-amber-200 bg-[#F8FAFC] p-3 flex items-center justify-between gap-3">
                <span className="text-xs text-amber-700">
                  Confirm {pendingDecision.approved ? 'approval' : 'rejection'} for build #
                  {execution.executionNumber}?
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={submittingDecision}
                    onClick={() => void handleConfirmApprovalDecision()}
                    className="px-3 py-1 rounded bg-[#0C3346] text-xs font-semibold text-white cursor-pointer"
                  >
                    {submittingDecision ? 'Submitting...' : 'Confirm'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingDecision(null)}
                    className="px-2.5 py-1 rounded border border-[#CBD5E1] text-xs text-[#0F2433] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Mode Switcher Bar (Available for both Stage Timeline builds and Live Jenkins Builds) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DCE4EC] pb-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setViewMode('inspector')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                viewMode === 'inspector'
                  ? 'bg-[#F8FAFC] text-[#0C3346] border border-[#0C3346]/40'
                  : 'text-[#64748B] hover:text-[#0C3346] border border-transparent'
              }`}
            >
              {execution.stages.length > 0 ? 'Stage Timeline & Step Inspector' : 'Jenkins Console Output'}
            </button>
            {execution.stages.length > 0 && (
              <button
                type="button"
                onClick={() => setViewMode('console')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  viewMode === 'console'
                    ? 'bg-[#F8FAFC] text-[#0C3346] border border-[#0C3346]/40'
                    : 'text-[#64748B] hover:text-[#0C3346] border border-transparent'
                }`}
              >
                <Terminal className="w-3.5 h-3.5" />
                <span>Full Console Output</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setViewMode('ai');
                if (!aiAnalysis && !aiLoading) {
                  void handleAnalyzeBuild();
                }
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                viewMode === 'ai'
                  ? 'bg-[#F8FAFC] text-[#0C3346] border border-[#0C3346]/40'
                  : 'text-[#64748B] hover:text-[#0C3346] border border-transparent'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-[#0C3346]" />
              <span>AI Analysis</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('trivy')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                viewMode === 'trivy'
                  ? 'bg-[#F8FAFC] text-[#0C3346] border border-[#0C3346]/40'
                  : 'text-[#64748B] hover:text-[#0C3346] border border-transparent'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5 text-amber-700" />
              <span>Trivy Security Scan</span>
            </button>
          </div>
          {execution.stages.length > 0 && (
            <span className="text-[11px] font-mono text-[#64748B]">
              {execution.stages.length} stage(s) ·{' '}
              {execution.stages.reduce((acc, st) => acc + st.steps.length, 0)} step(s)
            </span>
          )}
        </div>

        {/* AI Analysis View */}
        {viewMode === 'ai' && (
          <div className="space-y-3">
            {stagePickerOpen && execution.stages.length > 0 && (
              <div className="rounded-lg border border-[#CBD5E1] bg-white p-3 flex flex-wrap items-center gap-2">
                <span className="text-xs text-[#64748B]">Select stage to analyze:</span>
                {execution.stages.map((st) => (
                  <button
                    key={st.stageId}
                    type="button"
                    onClick={() => void handleAnalyzeBuild(st.stageName)}
                    className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346] text-xs text-[#0C3346] cursor-pointer"
                  >
                    {st.stageName} ({st.status})
                  </button>
                ))}
              </div>
            )}

            <EmbeddedAIAnalysisPanel
              title={
                focusedStage
                  ? `AI Build Analysis — ${execution.pipelineName} #${execution.executionNumber} · Stage: ${focusedStage}`
                  : `AI Build Analysis — ${execution.pipelineName} #${execution.executionNumber}`
              }
              loading={aiLoading}
              error={aiError}
              analysis={aiAnalysis}
              contextRefs={{
                pipeline_id: execution.pipelineId,
                pipeline_name: execution.pipelineName,
                branch: execution.branch,
                build_number: execution.executionNumber,
                stage_name: focusedStage,
                commit_id: execution.commitId,
                include_jenkins_logs: true,
                include_trivy: true,
              }}
              onFollowUp={(q) => void handleAnalyzeBuild(focusedStage, q)}
              onSelectAnotherStage={
                execution.stages.length > 0 ? () => setStagePickerOpen((v) => !v) : undefined
              }
              onClose={() => setViewMode('inspector')}
            />
          </div>
        )}

        {/* Trivy Security Scan View */}
        {viewMode === 'trivy' && renderTrivyPanel()}

        {/* Console / Stage Inspector Views */}
        {viewMode === 'console' && execution.stages.length > 0 && (
          <LogViewer
            logs={fullConsoleLogs}
            title={`Full Console Output — ${execution.pipelineName} #${execution.executionNumber} (${execution.branch})`}
            filename={`${execution.pipelineName}-${execution.executionNumber}-full-console.log`}
          />
        )}

        {viewMode === 'inspector' &&
          (execution.stages.length > 0 ? (
            <>
              <ExecutionTimeline
                stages={execution.stages}
                selectedStepId={selectedStep?.step.stepId || null}
                onSelectStep={(_, step) => {
                  setSelectedStepId(step.stepId);
                  if (step.errorMessage) setInspectorTab('error');
                  else setInspectorTab('logs');
                }}
                onAskStageAI={(stageName) => void handleAnalyzeBuild(stageName)}
              />

              {/* Step Inspector Panel */}
              {selectedStep && (
                <div className="rounded-lg border border-[#CBD5E1] bg-white overflow-hidden">
                  <div className="px-5 py-3 border-b border-[#DCE4EC] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-semibold text-[#0C3346]">
                        {selectedStep.stage.stageName} / {selectedStep.step.stepName}
                      </span>
                      <StatusBadge status={selectedStep.step.status} />
                    </div>
                    <div className="flex items-center gap-4">
                      {[
                        { id: 'logs', label: 'Execution Logs' },
                        { id: 'details', label: 'Step Details' },
                        { id: 'input', label: 'Input' },
                        { id: 'output', label: 'Output' },
                        ...(execution.configSnapshot
                          ? [{ id: 'snapshot', label: `Config Snapshot v${execution.configSnapshot.version}` }]
                          : []),
                        ...(selectedStep.step.errorMessage ? [{ id: 'error', label: 'Error Details' }] : []),
                      ].map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setInspectorTab(t.id as any)}
                          className={`text-xs font-medium pb-1 border-b-2 transition-colors cursor-pointer ${
                            inspectorTab === t.id
                              ? 'border-[#0C3346] text-[#0C3346]'
                              : 'border-transparent text-[#64748B] hover:text-[#0C3346]'
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="p-4">
                    {inspectorTab === 'logs' && (
                      <LogViewer
                        logs={selectedStep.step.logs}
                        title={selectedStep.step.stepName}
                        filename={`${execution.pipelineName}-${execution.executionNumber}-${selectedStep.step.stepId}.log`}
                      />
                    )}

                    {inspectorTab === 'details' && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs p-2">
                        <div>
                          <div className="text-[#64748B]">Step Type</div>
                          <div className="text-[#0C3346] font-mono mt-1">{selectedStep.step.stepType}</div>
                        </div>
                        <div>
                          <div className="text-[#64748B]">Category</div>
                          <div className="text-[#0C3346] mt-1">{selectedStep.step.category}</div>
                        </div>
                        <div>
                          <div className="text-[#64748B]">Duration</div>
                          <div className="text-[#0C3346] font-mono tabular-nums mt-1">
                            {formatDuration(selectedStep.step.durationMs)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[#64748B]">Status</div>
                          <div className="mt-1">
                            <StatusBadge status={selectedStep.step.status} />
                          </div>
                        </div>
                      </div>
                    )}

                    {inspectorTab === 'input' && (
                      <pre className="p-4 rounded bg-[#082433] border border-[#16445B] text-xs font-mono text-[#D8E6EE] overflow-x-auto">
                        {JSON.stringify(selectedStep.step.inputs, null, 2)}
                      </pre>
                    )}

                    {inspectorTab === 'output' && (
                      <pre className="p-4 rounded bg-[#082433] border border-[#16445B] text-xs font-mono text-emerald-300 overflow-x-auto">
                        {JSON.stringify(selectedStep.step.outputs, null, 2)}
                      </pre>
                    )}

                    {inspectorTab === 'snapshot' && execution.configSnapshot && (
                      <pre className="p-4 rounded bg-[#082433] border border-[#16445B] text-xs font-mono text-[#A3D42B] overflow-x-auto">
                        {JSON.stringify(execution.configSnapshot, null, 2)}
                      </pre>
                    )}

                    {inspectorTab === 'error' && selectedStep.step.errorMessage && (
                      <div className="p-4 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-700 font-mono">
                        {selectedStep.step.errorMessage}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              {pipeline?.backendSynced && (
                <div className="flex items-center justify-between">
                  <span className="text-xs text-[#64748B]">
                    Live console output from your tenant Jenkins controller
                  </span>
                  <button
                    type="button"
                    disabled={loadingLogs}
                    onClick={() => void loadJenkinsLogs()}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs text-[#0C3346] cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingLogs ? 'animate-spin' : ''}`} />
                    <span>{loadingLogs ? 'Fetching Logs...' : 'Refresh Console Output'}</span>
                  </button>
                </div>
              )}
              <LogViewer
                logs={
                  jenkinsLogs.trim()
                    ? jenkinsLogs
                        .split(/\r?\n/)
                        .filter(Boolean)
                        .map((line) => ({
                          timestamp: formatTimestamp(execution.startedAt),
                          level: line.includes('ERROR')
                            ? ('ERROR' as const)
                            : line.includes('SUCCESS')
                            ? ('SUCCESS' as const)
                            : ('INFO' as const),
                          message: line,
                        }))
                    : [
                        {
                          timestamp: formatTimestamp(execution.startedAt),
                          level: 'INFO',
                          message: `Execution #${execution.executionNumber} (${execution.status}) — Triggered via tenant Jenkins (${execution.branch}). Click "Refresh Console Output" if build is still starting in Jenkins queue.`,
                        },
                      ]
                }
                title={`Jenkins Console Output — ${execution.pipelineName} #${execution.executionNumber}`}
              />
            </div>
          ))}
      </div>
    </Layout>
  );
};
