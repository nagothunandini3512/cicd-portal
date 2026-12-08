import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bug,
  Flame,
  History,
  Info,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { ToolAvailabilityItem } from '../context/AuthContext';
import { useAI } from '../context/AIContext';
import { aiService } from '../services/aiService';
import { apiRequest } from '../services/apiClient';
import { AIAnalysisRecord } from '../types/ai';
import { PipelineExecution, PipelineStage } from '../types/cicd';
import { EmbeddedAIAnalysisPanel } from './ai/EmbeddedAIAnalysisPanel';
import { SonarBuildHeader } from './sonarqube/SonarBuildHeader';
import { SonarHistoryView } from './sonarqube/SonarHistoryView';
import { SonarHotspotsView } from './sonarqube/SonarHotspotsView';
import { SonarIssuesView } from './sonarqube/SonarIssuesView';
import { SonarMeasuresView } from './sonarqube/SonarMeasuresView';
import { SonarOverviewView } from './sonarqube/SonarOverviewView';
import { SonarQualityGateView } from './sonarqube/SonarQualityGateView';
import {
  JenkinsBuildSummary,
  SonarBuildReport,
  SonarBuildResponse,
  SonarInternalTab,
} from './sonarqube/types';

interface BranchSonarQubeTabProps {
  pipelineId?: string;
  pipelineMode?: string;
  backendSynced?: boolean;
  branchName: string;
  executions: PipelineExecution[];
  pipelineStages: PipelineStage[];
  sonarTool?: ToolAvailabilityItem;
  refreshSignal?: string;
  onRunBranch?: () => void;
  onNavigateToExecution?: (execId: string) => void;
}

const INTERNAL_TABS: Array<{
  id: SonarInternalTab;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'overview', label: 'Overview', Icon: ShieldCheck },
  { id: 'quality_gate', label: 'Quality Gate', Icon: Activity },
  { id: 'issues', label: 'Issues', Icon: Bug },
  { id: 'hotspots', label: 'Security Hotspots', Icon: Flame },
  { id: 'measures', label: 'Measures', Icon: BarChart3 },
  { id: 'history', label: 'History', Icon: History },
];

export const BranchSonarQubeTab: React.FC<BranchSonarQubeTabProps> = ({
  pipelineId,
  pipelineMode = 'SingleBranch',
  backendSynced,
  branchName,
  pipelineStages,
  sonarTool,
  refreshSignal,
  onRunBranch,
}) => {
  const [jenkinsBuilds, setJenkinsBuilds] = useState<JenkinsBuildSummary[]>([]);
  const [loadingBuilds, setLoadingBuilds] = useState(false);
  const [buildsError, setBuildsError] = useState<string | null>(null);
  const [selectedBuildNum, setSelectedBuildNum] = useState<number | null>(null);
  const topSeenBuildRef = useRef<number | null>(null);

  const [buildReport, setBuildReport] = useState<SonarBuildResponse | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [refreshingReport, setRefreshingReport] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  const [selectedStepKey, setSelectedStepKey] = useState<string>('');
  const [activeTab, setActiveTab] = useState<SonarInternalTab>('overview');

  const { setPageContext } = useAI();
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiAnalysis, setAiAnalysis] = useState<AIAnalysisRecord | null>(null);

  const canQueryBackend = Boolean(pipelineId && backendSynced !== false);

  useEffect(() => {
    if (!pipelineId) return;
    setPageContext({
      pipeline_id: pipelineId,
      branch: branchName,
      build_number: selectedBuildNum ?? undefined,
    });
  }, [pipelineId, branchName, selectedBuildNum, setPageContext]);

  const runSonarAI = async (question?: string) => {
    if (!pipelineId) {
      setAiError('Save/provision this pipeline first so AI Copilot can inspect SonarQube & repository context.');
      return;
    }
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await aiService.analyzeSonarQube({
        pipeline_id: pipelineId,
        branch: branchName,
        build_number: selectedBuildNum ?? undefined,
        question:
          question ||
          `Analyze SonarQube findings, Quality Gate conditions, bugs/vulnerabilities, and security hotspots for branch "${branchName}"${selectedBuildNum != null ? ` (build #${selectedBuildNum})` : ''}, and provide concrete remediation steps.`,
      });
      setAiAnalysis(res.analysis);
    } catch (err: any) {
      setAiError(err?.detail || err?.message || 'SonarQube AI analysis failed.');
    } finally {
      setAiLoading(false);
    }
  };

  const hasConfiguredSonarStep = useMemo(
    () =>
      pipelineStages.some((st) =>
        st.steps.some(
          (s) => s.enabled !== false && (s.type === 'SonarQubeScan' || s.type === 'QualityGate')
        )
      ),
    [pipelineStages]
  );

  const fetchBuilds = useCallback(
    async (silent = false) => {
      if (!canQueryBackend || !pipelineId) return;
      if (!silent) setLoadingBuilds(true);
      try {
        const res = await apiRequest<{ builds?: JenkinsBuildSummary[] }>(
          `/api/pipelines/${pipelineId}/builds?branch=${encodeURIComponent(branchName)}`
        );
        const list = Array.isArray(res.builds) ? res.builds : [];
        setJenkinsBuilds(list);
        setBuildsError(null);
        if (list.length > 0) {
          const newestNum = list[0].number;
          setSelectedBuildNum((prev) => {
            if (prev === null) {
              topSeenBuildRef.current = newestNum;
              return newestNum;
            }
            if (topSeenBuildRef.current !== null && newestNum > topSeenBuildRef.current) {
              topSeenBuildRef.current = newestNum;
              return newestNum;
            }
            topSeenBuildRef.current = Math.max(topSeenBuildRef.current ?? 0, newestNum);
            return list.some((b) => b.number === prev) ? prev : newestNum;
          });
        }
      } catch (err: any) {
        if (!silent) {
          setBuildsError(err?.detail || err?.message || 'Failed to fetch Jenkins builds.');
        }
      } finally {
        if (!silent) setLoadingBuilds(false);
      }
    },
    [canQueryBackend, pipelineId, branchName]
  );

  const fetchSonarForBuild = useCallback(
    async (buildNum: number, stepKey?: string, silent = false) => {
      if (!canQueryBackend || !pipelineId) return;
      if (!silent) setLoadingReport(true);
      setReportError(null);
      try {
        const params = new URLSearchParams({ branch: branchName });
        if (stepKey) params.set('step_key', stepKey);
        const res = await apiRequest<SonarBuildResponse>(
          `/api/pipelines/${pipelineId}/builds/${buildNum}/sonarqube?${params.toString()}`
        );
        setBuildReport(res);
        if (res.selected_report?.step_key) {
          setSelectedStepKey(res.selected_report.step_key);
        }
      } catch (err: any) {
        setReportError(
          err?.detail || err?.message || `Failed to load SonarQube results for build #${buildNum}.`
        );
      } finally {
        if (!silent) setLoadingReport(false);
      }
    },
    [canQueryBackend, pipelineId, branchName]
  );

  useEffect(() => {
    topSeenBuildRef.current = null;
    setSelectedBuildNum(null);
    setJenkinsBuilds([]);
    setBuildReport(null);
    setSelectedStepKey('');
    void fetchBuilds(false);
  }, [fetchBuilds]);

  useEffect(() => {
    if (refreshSignal) {
      void fetchBuilds(true);
    }
  }, [refreshSignal, fetchBuilds]);

  useEffect(() => {
    if (selectedBuildNum === null) return;
    setSelectedStepKey('');
    void fetchSonarForBuild(selectedBuildNum, undefined, false);
  }, [selectedBuildNum, fetchSonarForBuild]);

  // Auto-poll while Jenkins build is running or SonarQube CE task is still processing
  useEffect(() => {
    if (!canQueryBackend || selectedBuildNum === null) return;
    const activeBuild = jenkinsBuilds.find((b) => b.number === selectedBuildNum);
    const isProcessing =
      Boolean(activeBuild?.building) || buildReport?.ui_state === 'PROCESSING';
    if (!isProcessing) return;

    const timer = window.setInterval(() => {
      void fetchBuilds(true);
      void fetchSonarForBuild(selectedBuildNum, selectedStepKey || undefined, true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [
    canQueryBackend,
    selectedBuildNum,
    jenkinsBuilds,
    buildReport?.ui_state,
    selectedStepKey,
    fetchBuilds,
    fetchSonarForBuild,
  ]);

  const handleManualRefresh = async () => {
    if (!canQueryBackend || !pipelineId || selectedBuildNum === null) return;
    setRefreshingReport(true);
    try {
      await fetchBuilds(true);
      await apiRequest(
        `/api/pipelines/${pipelineId}/builds/${selectedBuildNum}/sonarqube/refresh?branch=${encodeURIComponent(
          branchName
        )}`,
        { method: 'POST' }
      );
      await fetchSonarForBuild(selectedBuildNum, selectedStepKey || undefined, false);
    } catch (err: any) {
      setReportError(err?.detail || err?.message || 'Failed to refresh SonarQube analysis.');
    } finally {
      setRefreshingReport(false);
    }
  };

  const handleSelectStepKey = (nextStepKey: string) => {
    setSelectedStepKey(nextStepKey);
    if (selectedBuildNum !== null) {
      void fetchSonarForBuild(selectedBuildNum, nextStepKey, false);
    }
  };

  const selectedReport: SonarBuildReport | null = useMemo(() => {
    if (!buildReport) return null;
    if (selectedStepKey && buildReport.steps?.length > 0) {
      return (
        buildReport.steps.find((s) => s.step_key === selectedStepKey) ||
        buildReport.selected_report ||
        buildReport.steps[0]
      );
    }
    return buildReport.selected_report || buildReport.steps?.[0] || null;
  }, [buildReport, selectedStepKey]);

  // Unsynced draft guard
  if (!canQueryBackend) {
    return (
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl mx-auto rounded-xl border border-[#CBD5E1] bg-white p-10 text-center space-y-3">
          <div className="w-11 h-11 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center mx-auto">
            <ShieldCheck className="w-5 h-5 text-[#0C3346]" />
          </div>
          <h3 className="text-sm font-semibold text-[#0C3346]">
            Save Pipeline to Inspect Build-Specific SonarQube Results
          </h3>
          <p className="text-xs text-[#64748B] max-w-md mx-auto leading-relaxed">
            Save and provision this pipeline to fetch Jenkins builds and per-build SonarQube analysis reports.
          </p>
        </div>
      </div>
    );
  }

  // No Jenkins builds recorded yet
  if (jenkinsBuilds.length === 0) {
    return (
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl mx-auto rounded-xl border border-[#CBD5E1] bg-white p-10 text-center space-y-3">
          <div className="w-11 h-11 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center mx-auto">
            {loadingBuilds ? (
              <Loader2 className="w-5 h-5 text-[#0C3346] animate-spin" />
            ) : (
              <ShieldCheck className="w-5 h-5 text-[#0C3346]" />
            )}
          </div>
          <h3 className="text-sm font-semibold text-[#0C3346]">
            {loadingBuilds
              ? `Checking Jenkins builds for "${branchName}"...`
              : !hasConfiguredSonarStep
              ? 'This pipeline does not contain a SonarQube Scan step.'
              : `No Jenkins builds recorded yet for "${branchName}"`}
          </h3>
          <p className="text-xs text-[#64748B] max-w-md mx-auto leading-relaxed">
            {buildsError
              ? buildsError
              : hasConfiguredSonarStep
              ? 'Run a Jenkins build to execute the SonarQube Scan step and view build-specific code quality results here.'
              : 'Add a SonarQube Scan step to your pipeline and run a build to inspect Quality Gate, Issues, Security Hotspots, and Measures.'}
          </p>
          <div className="pt-2 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => void fetchBuilds(false)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-semibold text-[#0F2433] cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingBuilds ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            {onRunBranch && (
              <button
                type="button"
                onClick={onRunBranch}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Run Pipeline</span>
              </button>
            )}
            {pipelineId && (
              <button
                type="button"
                onClick={() => void runSonarAI()}
                disabled={aiLoading}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-xs font-semibold text-[#0C3346] cursor-pointer disabled:opacity-60"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{aiLoading ? 'Analyzing...' : 'Analyze with AI'}</span>
              </button>
            )}
          </div>
          {(aiLoading || aiError || aiAnalysis) && (
            <div className="pt-4 text-left">
              <EmbeddedAIAnalysisPanel
                title={`AI SonarQube & Code Quality Advisor (${branchName})`}
                loading={aiLoading}
                error={aiError}
                analysis={aiAnalysis}
                contextRefs={{
                  pipeline_id: pipelineId,
                  branch: branchName,
                  build_number: selectedBuildNum ?? undefined,
                }}
                onFollowUp={(q) => void runSonarAI(q)}
                onClose={() => {
                  setAiAnalysis(null);
                  setAiError(null);
                }}
              />
            </div>
          )}
        </div>
      </div>
    );
  }

  const uiState = buildReport?.ui_state;
  const showStateBanner =
    !loadingReport &&
    buildReport &&
    uiState &&
    uiState !== 'READY' &&
    uiState !== 'PARTIAL_DATA';

  const renderStateBanner = () => {
    if (!buildReport || !uiState) return null;

    if (uiState === 'NO_STEP_CONFIGURED') {
      return (
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-10 text-center space-y-2.5">
          <ShieldCheck className="w-7 h-7 text-[#64748B] mx-auto" />
          <h3 className="text-sm font-semibold text-[#0C3346]">
            This pipeline does not contain a SonarQube Scan step.
          </h3>
          <p className="text-xs text-[#64748B] max-w-md mx-auto">
            Add a SonarQube Scan step in the Visual editor and trigger a new build to capture build-specific code quality results.
          </p>
        </div>
      );
    }

    if (uiState === 'PROCESSING') {
      return (
        <div className="rounded-xl border border-[#CBD8E4] bg-white p-10 text-center space-y-2.5">
          <Loader2 className="w-7 h-7 text-[#0C3346] animate-spin mx-auto" />
          <h3 className="text-sm font-semibold text-[#0C3346]">
            SonarQube analysis is currently processing.
          </h3>
          <p className="text-xs text-[#64748B] max-w-md mx-auto">
            Waiting for Jenkins build #{buildReport.build_number} / SonarQube Compute Engine task to complete. This page refreshes automatically.
          </p>
        </div>
      );
    }

    if (uiState === 'ABORTED_BEFORE_SCAN') {
      return (
        <div className="rounded-xl border border-amber-200 bg-white p-10 text-center space-y-2.5">
          <AlertTriangle className="w-7 h-7 text-amber-700 mx-auto" />
          <h3 className="text-sm font-semibold text-[#0C3346]">
            This build was aborted before SonarQube analysis completed.
          </h3>
          <p className="text-xs text-[#64748B] max-w-md mx-auto">
            Build #{buildReport.build_number} stopped before a SonarQube Compute Engine task was submitted.
          </p>
        </div>
      );
    }

    if (uiState === 'FAILED') {
      return (
        <div className="rounded-xl border border-rose-200 bg-white p-10 text-center space-y-2.5">
          <XCircle className="w-7 h-7 text-rose-700 mx-auto" />
          <h3 className="text-sm font-semibold text-[#0C3346]">
            SonarQube analysis failed for this build.
          </h3>
          <p className="text-xs text-[#64748B] max-w-lg mx-auto">
            {selectedReport?.error_detail ||
              'Check the Jenkins console logs for scanner or Compute Engine error details.'}
          </p>
        </div>
      );
    }

    if (uiState === 'UNREACHABLE') {
      return (
        <div className="rounded-xl border border-rose-200 bg-white p-10 text-center space-y-2.5">
          <WifiOff className="w-7 h-7 text-rose-700 mx-auto" />
          <h3 className="text-sm font-semibold text-[#0C3346]">
            Unable to connect to the configured SonarQube instance.
          </h3>
          <p className="text-xs text-[#64748B] max-w-lg mx-auto">
            Verify that your subscription SonarQube instance is healthy and reachable, then click Refresh.
          </p>
        </div>
      );
    }

    if (uiState === 'HISTORICAL_UNAVAILABLE') {
      return (
        <div className="rounded-xl border border-amber-200 bg-white p-10 text-center space-y-2.5">
          <ShieldAlert className="w-7 h-7 text-amber-700 mx-auto" />
          <h3 className="text-sm font-semibold text-[#0C3346]">
            SonarQube analysis results are not available for this historical build.
          </h3>
          <p className="text-xs text-[#64748B] max-w-lg mx-auto">
            {selectedReport?.error_detail ||
              'The historical analysis record is no longer present or was never archived for this build.'}
          </p>
        </div>
      );
    }

    // NOT_EXECUTED
    return (
      <div className="rounded-xl border border-[#CBD5E1] bg-white p-10 text-center space-y-2.5">
        <Info className="w-7 h-7 text-[#64748B] mx-auto" />
        <h3 className="text-sm font-semibold text-[#0C3346]">
          SonarQube analysis was not executed for this build.
        </h3>
        <p className="text-xs text-[#64748B] max-w-md mx-auto">
          No SonarQube report metadata or Compute Engine task ID was recorded during Jenkins build #{buildReport.build_number}.
        </p>
      </div>
    );
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-5">
      {/* Build Selection Header */}
      <SonarBuildHeader
        pipelineMode={pipelineMode}
        branchName={branchName}
        jenkinsBuilds={jenkinsBuilds}
        selectedBuildNumber={selectedBuildNum}
        onSelectBuildNumber={setSelectedBuildNum}
        buildReport={buildReport}
        selectedStepReport={selectedReport}
        selectedStepKey={selectedStepKey}
        onSelectStepKey={handleSelectStepKey}
        loading={loadingReport || loadingBuilds}
        refreshing={refreshingReport}
        onRefresh={() => void handleManualRefresh()}
        sonarServiceUrl={sonarTool?.service_url || undefined}
      />

      {/* Internal SonarQube Navigation */}
      <div className="border-b border-[#DCE4EC] flex items-center justify-between gap-4 overflow-x-auto">
        <div className="flex items-center gap-5">
          {INTERNAL_TABS.map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`py-2.5 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                  active
                    ? 'border-[#0C3346] text-[#0C3346]'
                    : 'border-transparent text-[#64748B] hover:text-[#0C3346]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => void runSonarAI()}
          disabled={aiLoading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 mb-1 rounded-md border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-[11px] font-semibold text-[#0C3346] whitespace-nowrap cursor-pointer disabled:opacity-60"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>{aiLoading ? 'Analyzing SonarQube...' : 'Analyze with AI'}</span>
        </button>
      </div>

      {(aiLoading || aiError || aiAnalysis) && (
        <EmbeddedAIAnalysisPanel
          title={`AI SonarQube Remediation (${branchName}${selectedBuildNum != null ? ` #${selectedBuildNum}` : ''})`}
          loading={aiLoading}
          error={aiError}
          analysis={aiAnalysis}
          contextRefs={{
            pipeline_id: pipelineId,
            branch: branchName,
            build_number: selectedBuildNum ?? undefined,
          }}
          onFollowUp={(q) => void runSonarAI(q)}
          onClose={() => {
            setAiAnalysis(null);
            setAiError(null);
          }}
        />
      )}

      {reportError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
          {reportError}
        </div>
      )}

      {/* History tab can always be inspected per-branch */}
      {activeTab === 'history' && pipelineId ? (
        <SonarHistoryView
          pipelineId={pipelineId}
          branchName={branchName}
          stepKey={selectedStepKey || selectedReport?.step_key}
          selectedBuildNumber={selectedBuildNum}
          onSelectBuildNumber={(bn) => {
            setSelectedBuildNum(bn);
            setActiveTab('overview');
          }}
        />
      ) : loadingReport && !buildReport ? (
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-12 flex items-center justify-center gap-2.5 text-xs text-[#64748B]">
          <Loader2 className="w-5 h-5 text-[#0C3346] animate-spin" />
          <span>Loading SonarQube analysis for build #{selectedBuildNum}...</span>
        </div>
      ) : showStateBanner ? (
        renderStateBanner()
      ) : selectedReport && buildReport ? (
        <>
          {uiState === 'PARTIAL_DATA' && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 flex items-center gap-2.5 text-xs text-amber-700">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                <strong>Some analysis metrics are unavailable.</strong> Historical SonarQube analysis was superseded before detailed issues/hotspots were archived; available Quality Gate and historical metrics for build #{selectedReport.build_number} are shown below.
              </span>
            </div>
          )}

          {activeTab === 'overview' && (
            <SonarOverviewView
              buildReport={buildReport}
              report={selectedReport}
              onNavigateTab={(t) => setActiveTab(t)}
            />
          )}

          {activeTab === 'quality_gate' && (
            <SonarQualityGateView report={selectedReport} />
          )}

          {activeTab === 'issues' && pipelineId && (
            <SonarIssuesView
              pipelineId={pipelineId}
              branchName={branchName}
              buildNumber={selectedReport.build_number}
              report={selectedReport}
            />
          )}

          {activeTab === 'hotspots' && pipelineId && (
            <SonarHotspotsView
              pipelineId={pipelineId}
              branchName={branchName}
              buildNumber={selectedReport.build_number}
              report={selectedReport}
            />
          )}

          {activeTab === 'measures' && (
            <SonarMeasuresView report={selectedReport} />
          )}
        </>
      ) : null}
    </div>
  );
};
