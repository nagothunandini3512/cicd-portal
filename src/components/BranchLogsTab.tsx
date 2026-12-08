import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  Clock,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  Terminal,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../services/apiClient';
import { aiService } from '../services/aiService';
import { AIAnalysisRecord } from '../types/ai';
import { LogEntry, PipelineExecution } from '../types/cicd';
import { LogViewer } from './LogViewer';
import { StatusBadge } from './StatusBadge';
import { EmbeddedAIAnalysisPanel } from './ai/EmbeddedAIAnalysisPanel';
import { formatDuration, formatRelativeTime } from '../utils/formatters';

interface JenkinsBuildCause {
  shortDescription?: string;
  userName?: string;
}

interface JenkinsBuildSummary {
  number: number;
  result: string | null;
  building: boolean;
  timestamp: number;
  duration: number;
  url?: string;
  actions?: Array<{ causes?: JenkinsBuildCause[] }>;
}

interface JenkinsWfStage {
  id: string;
  name: string;
  status: string;
  startTimeMillis?: number;
  durationMillis?: number;
}

interface BranchLogsTabProps {
  pipelineId?: string;
  backendSynced?: boolean;
  branchName: string;
  executions: PipelineExecution[];
  refreshSignal?: string;
  onRunBranch: () => void;
}

function mapJenkinsStatus(result: string | null, building: boolean): PipelineExecution['status'] {
  if (building || !result) return 'Running';
  switch (result.toUpperCase()) {
    case 'SUCCESS':
      return 'Success';
    case 'FAILURE':
      return 'Failed';
    case 'ABORTED':
      return 'Aborted';
    case 'UNSTABLE':
      return 'WaitingApproval';
    default:
      return 'Running';
  }
}

function classifyJenkinsLine(line: string): LogEntry {
  const tsMatch = line.match(/^(\d{2}:\d{2}:\d{2})\s+(.*)$/);
  const timestamp = tsMatch ? tsMatch[1] : '--:--:--';
  const message = tsMatch ? tsMatch[2] : line;

  let level: LogEntry['level'] = 'INFO';
  if (
    /Finished:\s*(FAILURE|ABORTED)|\b(ERROR|FATAL|Exception|OOMKilled)\b|exit code\s*-\d+|not found/i.test(
      message
    )
  ) {
    level = 'ERROR';
  } else if (/Finished:\s*SUCCESS|BUILD SUCCESS|KANIKO_OK/i.test(message)) {
    level = 'SUCCESS';
  } else if (/\b(WARN|WARNING|UNSTABLE)\b|Finished:\s*UNSTABLE/i.test(message)) {
    level = 'WARN';
  } else if (/^(\[Pipeline\]|\+\s)/.test(message.trim())) {
    level = 'CMD';
  }

  return { timestamp, level, message };
}

function parseJenkinsConsole(rawText: string): LogEntry[] {
  if (!rawText) return [];
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.map(classifyJenkinsLine);
}

function splitConsoleByStage(rawText: string): Record<string, LogEntry[]> {
  const map: Record<string, LogEntry[]> = {};
  if (!rawText) return map;
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  let currentStage = 'Pipeline Initialization';
  for (const line of lines) {
    const stageEnter = line.match(/\[Pipeline\]\s+\{\s+\(([^)]+)\)/);
    if (stageEnter) {
      currentStage = stageEnter[1].trim();
    }
    if (!map[currentStage]) map[currentStage] = [];
    map[currentStage].push(classifyJenkinsLine(line));
  }
  return map;
}

function extractCauseLabel(build: JenkinsBuildSummary | null): string {
  if (!build?.actions) return '';
  for (const act of build.actions) {
    if (act?.causes && act.causes.length > 0) {
      return act.causes[0].shortDescription || '';
    }
  }
  return '';
}

export const BranchLogsTab: React.FC<BranchLogsTabProps> = ({
  pipelineId,
  backendSynced,
  branchName,
  executions,
  refreshSignal,
  onRunBranch,
}) => {
  const [jenkinsBuilds, setJenkinsBuilds] = useState<JenkinsBuildSummary[]>([]);
  const [loadingBuilds, setLoadingBuilds] = useState<boolean>(false);
  const [buildsError, setBuildsError] = useState<string | null>(null);
  const [selectedBuildNum, setSelectedBuildNum] = useState<number | null>(null);
  const topSeenBuildRef = useRef<number | null>(null);

  const [consoleText, setConsoleText] = useState<string>('');
  const [hasMoreConsole, setHasMoreConsole] = useState<boolean>(false);
  const [loadingConsole, setLoadingConsole] = useState<boolean>(false);
  const [wfStages, setWfStages] = useState<JenkinsWfStage[]>([]);
  const nextStartRef = useRef<number>(0);

  const [selectedExecId, setSelectedExecId] = useState<string>(executions[0]?.id || '');
  const [viewMode, setViewMode] = useState<'complete' | 'step'>('complete');
  const [selectedStageId, setSelectedStageId] = useState<string>('');
  const [selectedStepId, setSelectedStepId] = useState<string>('');
  const [selectedJenkinsStage, setSelectedJenkinsStage] = useState<string>('');

  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiAnalysis, setAiAnalysis] = useState<AIAnalysisRecord | null>(null);
  const [aiStageTarget, setAiStageTarget] = useState<string | undefined>(undefined);

  const canQueryBackend = Boolean(pipelineId && backendSynced !== false);

  const runBuildAI = async (buildNumber?: number, stageName?: string, question?: string) => {
    const targetId = pipelineId || executions[0]?.pipelineId;
    if (!targetId) {
      setAiError('Save/provision this pipeline first so AI Copilot can inspect its build context.');
      return;
    }
    setAiStageTarget(stageName);
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await aiService.analyzeBuild(targetId, {
        branch: branchName,
        build_number: buildNumber,
        stage_name: stageName,
        question,
      });
      setAiAnalysis(res.analysis);
    } catch (err: any) {
      setAiError(err?.detail || err?.message || 'Build AI analysis failed.');
    } finally {
      setAiLoading(false);
    }
  };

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

  useEffect(() => {
    topSeenBuildRef.current = null;
    setSelectedBuildNum(null);
    setJenkinsBuilds([]);
    void fetchBuilds(false);
  }, [fetchBuilds]);

  useEffect(() => {
    if (refreshSignal) {
      void fetchBuilds(true);
    }
  }, [refreshSignal, fetchBuilds]);

  useEffect(() => {
    if (!canQueryBackend) return;
    const timer = window.setInterval(() => {
      void fetchBuilds(true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [canQueryBackend, fetchBuilds]);

  const selectedJenkinsBuild = useMemo(
    () => jenkinsBuilds.find((b) => b.number === selectedBuildNum) || jenkinsBuilds[0] || null,
    [jenkinsBuilds, selectedBuildNum]
  );

  const loadConsoleAndStages = useCallback(
    async (buildNum: number, reset: boolean) => {
      if (!canQueryBackend || !pipelineId) return;
      if (reset) {
        setLoadingConsole(true);
        nextStartRef.current = 0;
      }
      try {
        const startOffset = reset ? 0 : nextStartRef.current;
        const [logRes, detailRes] = await Promise.all([
          apiRequest<{ text?: string; next_start?: number; has_more?: boolean }>(
            `/api/pipelines/${pipelineId}/builds/${buildNum}/logs?branch=${encodeURIComponent(
              branchName
            )}&start=${startOffset}`
          ),
          apiRequest<{ wfapi_stages?: JenkinsWfStage[] }>(
            `/api/pipelines/${pipelineId}/builds/${buildNum}?branch=${encodeURIComponent(branchName)}`
          ).catch(() => ({ wfapi_stages: [] })),
        ]);
        const chunk = typeof logRes.text === 'string' ? logRes.text : '';
        if (reset) {
          setConsoleText(chunk);
        } else if (chunk) {
          setConsoleText((prev) => prev + chunk);
        }
        if (typeof logRes.next_start === 'number') {
          nextStartRef.current = logRes.next_start;
        }
        setHasMoreConsole(Boolean(logRes.has_more));
        if (Array.isArray(detailRes?.wfapi_stages)) {
          setWfStages(detailRes.wfapi_stages);
        }
      } catch {
        // Ignore transient errors while build is starting in queue
      } finally {
        if (reset) setLoadingConsole(false);
      }
    },
    [canQueryBackend, pipelineId, branchName]
  );

  useEffect(() => {
    if (!selectedJenkinsBuild) {
      setConsoleText('');
      setWfStages([]);
      setHasMoreConsole(false);
      return;
    }
    void loadConsoleAndStages(selectedJenkinsBuild.number, true);
  }, [selectedJenkinsBuild?.number, loadConsoleAndStages]);

  const prevBuildingRef = useRef<boolean>(false);
  useEffect(() => {
    if (!selectedJenkinsBuild) return;
    const isRunning = Boolean(selectedJenkinsBuild.building || hasMoreConsole);
    if (prevBuildingRef.current && !selectedJenkinsBuild.building) {
      void loadConsoleAndStages(selectedJenkinsBuild.number, false);
    }
    prevBuildingRef.current = Boolean(selectedJenkinsBuild.building);

    if (!isRunning) return;
    const timer = window.setInterval(() => {
      void loadConsoleAndStages(selectedJenkinsBuild.number, false);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [selectedJenkinsBuild?.number, selectedJenkinsBuild?.building, hasMoreConsole, loadConsoleAndStages]);

  const jenkinsConsoleEntries = useMemo(() => parseJenkinsConsole(consoleText), [consoleText]);
  const stageLogMap = useMemo(() => splitConsoleByStage(consoleText), [consoleText]);

  const jenkinsStageNames = useMemo(() => {
    const names = wfStages.map((s) => s.name);
    for (const k of Object.keys(stageLogMap)) {
      if (!names.includes(k)) names.push(k);
    }
    return names;
  }, [wfStages, stageLogMap]);

  useEffect(() => {
    if (jenkinsStageNames.length > 0 && !jenkinsStageNames.includes(selectedJenkinsStage)) {
      setSelectedJenkinsStage(jenkinsStageNames[0]);
    }
  }, [jenkinsStageNames, selectedJenkinsStage]);

  const selectedExec = useMemo(
    () => executions.find((e) => e.id === selectedExecId) || executions[0] || null,
    [executions, selectedExecId]
  );

  useEffect(() => {
    if (executions.length > 0 && !executions.some((e) => e.id === selectedExecId)) {
      setSelectedExecId(executions[0].id);
    }
  }, [executions, selectedExecId]);

  useEffect(() => {
    if (!selectedExec) return;
    const firstStage = selectedExec.stages[0];
    if (firstStage) {
      setSelectedStageId((prev) =>
        selectedExec.stages.some((s) => s.stageId === prev) ? prev : firstStage.stageId
      );
      const activeStage =
        selectedExec.stages.find((s) => s.stageId === selectedStageId) || firstStage;
      if (activeStage.steps[0]) {
        setSelectedStepId((prev) =>
          activeStage.steps.some((st) => st.stepId === prev) ? prev : activeStage.steps[0].stepId
        );
      } else {
        setSelectedStepId('');
      }
    }
  }, [selectedExec, selectedStageId]);

  const completeConsoleLogs: LogEntry[] = useMemo(() => {
    if (!selectedExec) return [];
    const lines: LogEntry[] = [];
    selectedExec.stages.forEach((stage) => {
      lines.push({
        timestamp: stage.startedAt ? stage.startedAt.slice(11, 23) : '00:00:00.000',
        level: 'INFO',
        message: `=== Stage: ${stage.stageName} (${stage.status}) ===`,
      });
      stage.steps.forEach((step) => {
        lines.push({
          timestamp: step.startedAt ? step.startedAt.slice(11, 23) : '00:00:00.000',
          level: 'INFO',
          message: `--- Step: ${step.stepName} [${step.status}] ---`,
        });
        if (step.logs.length > 0) {
          lines.push(...step.logs);
        }
      });
    });
    return lines;
  }, [selectedExec]);

  const activeStage = useMemo(
    () =>
      selectedExec?.stages.find((s) => s.stageId === selectedStageId) ||
      selectedExec?.stages[0] ||
      null,
    [selectedExec, selectedStageId]
  );

  const activeStep = useMemo(
    () =>
      activeStage?.steps.find((st) => st.stepId === selectedStepId) ||
      activeStage?.steps[0] ||
      null,
    [activeStage, selectedStepId]
  );

  if (jenkinsBuilds.length > 0 && selectedJenkinsBuild) {
    const buildStatus = mapJenkinsStatus(selectedJenkinsBuild.result, selectedJenkinsBuild.building);
    const causeLabel = extractCauseLabel(selectedJenkinsBuild);

    return (
      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        <div className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <label className="block text-[10px] uppercase tracking-wider text-[#64748B] mb-1">
                Jenkins Build ({branchName})
              </label>
              <select
                value={selectedJenkinsBuild.number}
                onChange={(e) => setSelectedBuildNum(Number(e.target.value))}
                className="px-3 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] font-mono"
              >
                {jenkinsBuilds.map((b) => (
                  <option key={b.number} value={b.number}>
                    #{b.number} — {b.building ? 'RUNNING' : b.result || 'UNKNOWN'} (
                    {formatRelativeTime(new Date(b.timestamp).toISOString())})
                  </option>
                ))}
              </select>
            </div>

            <div className="h-8 w-px bg-[#EDF2F7] hidden sm:block" />

            <div className="flex flex-wrap items-center gap-2.5">
              <StatusBadge status={buildStatus} />
              <span className="inline-flex items-center gap-1 text-xs text-[#475569] font-mono tabular-nums">
                <Clock className="w-3 h-3" />
                <span>{formatDuration(selectedJenkinsBuild.duration || 0)}</span>
              </span>
              {causeLabel && (
                <>
                  <span className="text-xs text-[#64748B]">·</span>
                  <span className="text-xs text-[#475569] truncate max-w-[260px]" title={causeLabel}>
                    {causeLabel}
                  </span>
                </>
              )}
              {(selectedJenkinsBuild.building || hasMoreConsole) && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0C3346]">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Streaming live</span>
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={aiLoading}
              onClick={() => void runBuildAI(selectedJenkinsBuild.number)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-xs font-semibold text-[#0C3346] cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Analyze with AI</span>
            </button>

            <button
              type="button"
              onClick={() => {
                void fetchBuilds(false);
                void loadConsoleAndStages(selectedJenkinsBuild.number, true);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingConsole || loadingBuilds ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            <div className="inline-flex items-center rounded-md bg-[#F4F7FA] border border-[#CBD5E1] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('complete')}
                className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer ${
                  viewMode === 'complete'
                    ? 'bg-[#0C3346] text-white'
                    : 'text-[#64748B] hover:text-[#0C3346]'
                }`}
              >
                Complete Console Output
              </button>
              <button
                type="button"
                onClick={() => setViewMode('step')}
                className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer ${
                  viewMode === 'step'
                    ? 'bg-[#0C3346] text-white'
                    : 'text-[#64748B] hover:text-[#0C3346]'
                }`}
              >
                Stage Logs
              </button>
            </div>
          </div>
        </div>

        <EmbeddedAIAnalysisPanel
          title={
            aiStageTarget
              ? `Build #${selectedJenkinsBuild.number} AI Analysis · Stage: ${aiStageTarget}`
              : `Build #${selectedJenkinsBuild.number} AI Analysis (${branchName})`
          }
          loading={aiLoading}
          error={aiError}
          analysis={aiAnalysis}
          contextRefs={{
            pipeline_id: pipelineId,
            branch: branchName,
            build_number: selectedJenkinsBuild.number,
            stage_name: aiStageTarget,
            include_jenkins_logs: true,
          }}
          onFollowUp={(q) => void runBuildAI(selectedJenkinsBuild.number, aiStageTarget, q)}
          onClose={() => {
            setAiAnalysis(null);
            setAiError(null);
          }}
        />

        {viewMode === 'complete' ? (
          <LogViewer
            logs={jenkinsConsoleEntries}
            title={`Jenkins Console Output — ${branchName} #${selectedJenkinsBuild.number}`}
            filename={`${branchName.replace(/\//g, '-')}-build-${selectedJenkinsBuild.number}-console.log`}
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-4 rounded-lg border border-[#CBD5E1] bg-white overflow-hidden flex flex-col max-h-[480px]">
              <div className="px-4 py-2.5 border-b border-[#DCE4EC] bg-[#F8FAFC] flex items-center gap-2">
                <Layers className="w-3.5 h-3.5 text-[#0C3346]" />
                <span className="text-xs font-semibold text-[#0C3346]">Jenkins Stages</span>
              </div>
              <div className="p-2 overflow-y-auto space-y-1.5">
                {jenkinsStageNames.length === 0 ? (
                  <div className="p-4 text-xs text-[#64748B] text-center">
                    No stages reported yet for build #{selectedJenkinsBuild.number}.
                  </div>
                ) : (
                  jenkinsStageNames.map((stageName) => {
                    const wf = wfStages.find((s) => s.name === stageName);
                    const isActive = selectedJenkinsStage === stageName;
                    const st = wf?.status?.toUpperCase() || '';
                    return (
                      <button
                        key={stageName}
                        type="button"
                        onClick={() => setSelectedJenkinsStage(stageName)}
                        className={`w-full px-3 py-2.5 rounded-md border flex items-center justify-between text-left text-xs cursor-pointer transition-colors ${
                          isActive
                            ? 'border-[#0C3346] bg-[#EBF2F7] text-[#0C3346]'
                            : 'border-[#DCE4EC] bg-[#F4F7FA] text-[#475569] hover:bg-[#EDF2F7] hover:text-[#0C3346]'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {st === 'SUCCESS' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                          ) : st === 'FAILED' ? (
                            <XCircle className="w-3.5 h-3.5 text-rose-700 shrink-0" />
                          ) : st === 'IN_PROGRESS' ? (
                            <Loader2 className="w-3.5 h-3.5 text-[#0C3346] animate-spin shrink-0" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                          )}
                          <span className="truncate font-medium">{stageName}</span>
                        </div>
                        <span className="text-[10px] font-mono text-[#64748B] shrink-0 ml-2 tabular-nums">
                          {wf?.durationMillis ? formatDuration(wf.durationMillis) : st || 'LOG'}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="lg:col-span-8 space-y-2">
              {selectedJenkinsStage && (
                <div className="flex items-center justify-between px-3 py-2 rounded-lg border border-[#CBD5E1] bg-white">
                  <span className="text-xs text-[#0F2433] font-semibold">
                    Stage: {selectedJenkinsStage}
                  </span>
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => void runBuildAI(selectedJenkinsBuild.number, selectedJenkinsStage)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-[11px] font-semibold text-[#0C3346] cursor-pointer disabled:opacity-50"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>Ask AI about Stage</span>
                  </button>
                </div>
              )}
              <LogViewer
                logs={stageLogMap[selectedJenkinsStage] || jenkinsConsoleEntries}
                title={
                  selectedJenkinsStage
                    ? `${selectedJenkinsStage} — #${selectedJenkinsBuild.number}`
                    : `Build #${selectedJenkinsBuild.number}`
                }
                filename={`${branchName.replace(/\//g, '-')}-${selectedJenkinsStage
                  .toLowerCase()
                  .replace(/\s+/g, '-')}-build-${selectedJenkinsBuild.number}.log`}
              />
            </div>
          </div>
        )}
      </div>
    );
  }

  if (executions.length === 0 || !selectedExec) {
    return (
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl mx-auto rounded-xl border border-[#CBD5E1] bg-white p-10 text-center space-y-3">
          <div className="w-11 h-11 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center mx-auto">
            {loadingBuilds ? (
              <Loader2 className="w-5 h-5 text-[#0C3346] animate-spin" />
            ) : (
              <Terminal className="w-5 h-5 text-[#0C3346]" />
            )}
          </div>
          <h3 className="text-sm font-semibold text-[#0C3346]">
            {loadingBuilds
              ? `Checking Jenkins builds for branch "${branchName}"...`
              : `No Jenkins builds recorded yet for branch "${branchName}"`}
          </h3>
          <p className="text-xs text-[#64748B] max-w-md mx-auto">
            {buildsError
              ? buildsError
              : 'Click Save (which pushes and triggers Jenkins) or Run to execute this branch—live Jenkins console logs appear here automatically.'}
          </p>
          <div className="pt-2 flex items-center justify-center gap-2">
            {canQueryBackend && (
              <button
                type="button"
                onClick={() => void fetchBuilds(false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-semibold text-[#0F2433] cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingBuilds ? 'animate-spin' : ''}`} />
                <span>Refresh Jenkins Logs</span>
              </button>
            )}
            <button
              type="button"
              onClick={onRunBranch}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Run Pipeline on {branchName}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-4">
      <div className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-[#64748B] mb-1">
              Branch Execution ({branchName})
            </label>
            <select
              value={selectedExec.id}
              onChange={(e) => setSelectedExecId(e.target.value)}
              className="px-3 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] font-mono"
            >
              {executions.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  #{ex.executionNumber} — {ex.status} ({formatRelativeTime(ex.startedAt)})
                </option>
              ))}
            </select>
          </div>

          <div className="h-8 w-px bg-[#EDF2F7] hidden sm:block" />

          <div className="flex items-center gap-2.5">
            <StatusBadge status={selectedExec.status} />
            <span className="text-xs text-[#475569] font-mono">
              commit {selectedExec.commitId.slice(0, 7)}
            </span>
            <span className="text-xs text-[#64748B]">·</span>
            <span className="inline-flex items-center gap-1 text-xs text-[#475569] font-mono tabular-nums">
              <Clock className="w-3 h-3" />
              <span>{formatDuration(selectedExec.durationMs)}</span>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={aiLoading}
            onClick={() => void runBuildAI(selectedExec.executionNumber)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-xs font-semibold text-[#0C3346] cursor-pointer disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Analyze with AI</span>
          </button>

          <div className="inline-flex items-center rounded-md bg-[#F4F7FA] border border-[#CBD5E1] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('complete')}
              className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer ${
                viewMode === 'complete'
                  ? 'bg-[#0C3346] text-white'
                  : 'text-[#64748B] hover:text-[#0C3346]'
              }`}
            >
              Complete Console Output
            </button>
            <button
              type="button"
              onClick={() => setViewMode('step')}
              className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer ${
                viewMode === 'step'
                  ? 'bg-[#0C3346] text-white'
                  : 'text-[#64748B] hover:text-[#0C3346]'
              }`}
            >
              Stage & Step Logs
            </button>
          </div>
        </div>
      </div>

      <EmbeddedAIAnalysisPanel
        title={
          aiStageTarget
            ? `Execution #${selectedExec.executionNumber} AI Analysis · Stage: ${aiStageTarget}`
            : `Execution #${selectedExec.executionNumber} AI Analysis (${branchName})`
        }
        loading={aiLoading}
        error={aiError}
        analysis={aiAnalysis}
        contextRefs={{
          pipeline_id: pipelineId || selectedExec.pipelineId,
          branch: branchName,
          build_number: selectedExec.executionNumber,
          stage_name: aiStageTarget,
          include_jenkins_logs: true,
        }}
        onFollowUp={(q) => void runBuildAI(selectedExec.executionNumber, aiStageTarget, q)}
        onClose={() => {
          setAiAnalysis(null);
          setAiError(null);
        }}
      />

      {viewMode === 'complete' ? (
        <LogViewer
          logs={completeConsoleLogs}
          title={`Complete Console Output — ${branchName} #${selectedExec.executionNumber}`}
          filename={`${branchName.replace(/\//g, '-')}-exec-${selectedExec.executionNumber}-console.log`}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 rounded-lg border border-[#CBD5E1] bg-white overflow-hidden flex flex-col max-h-[480px]">
            <div className="px-4 py-2.5 border-b border-[#DCE4EC] bg-[#F8FAFC] flex items-center gap-2">
              <Layers className="w-3.5 h-3.5 text-[#0C3346]" />
              <span className="text-xs font-semibold text-[#0C3346]">Stages & Steps</span>
            </div>
            <div className="p-2 overflow-y-auto space-y-2">
              {selectedExec.stages.length === 0 ? (
                <div className="p-4 text-xs text-[#64748B] text-center">
                  No stages ran in this execution.
                </div>
              ) : (
                selectedExec.stages.map((stage) => {
                  const isStageActive = activeStage?.stageId === stage.stageId;
                  return (
                    <div
                      key={stage.stageId}
                      className="rounded-md border border-[#DCE4EC] bg-[#F4F7FA] overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedStageId(stage.stageId);
                          if (stage.steps[0]) setSelectedStepId(stage.steps[0].stepId);
                        }}
                        className={`w-full px-3 py-2 flex items-center justify-between text-left text-xs font-semibold cursor-pointer ${
                          isStageActive
                            ? 'bg-[#F8FAFC] text-[#0C3346]'
                            : 'text-[#0F2433] hover:bg-[#EDF2F7]'
                        }`}
                      >
                        <span className="truncate">{stage.stageName}</span>
                        <span className="text-[11px] font-mono text-[#64748B] shrink-0 ml-2">
                          {stage.status}
                        </span>
                      </button>
                      <div className="divide-y divide-[#DCE4EC]">
                        {stage.steps.map((step) => {
                          const isStepActive = activeStep?.stepId === step.stepId;
                          return (
                            <button
                              key={step.stepId}
                              type="button"
                              onClick={() => {
                                setSelectedStageId(stage.stageId);
                                setSelectedStepId(step.stepId);
                              }}
                              className={`w-full px-3 py-2 pl-5 flex items-center justify-between text-left text-xs cursor-pointer transition-colors ${
                                isStepActive
                                  ? 'bg-[#EBF2F7] text-[#0C3346]'
                                  : 'text-[#475569] hover:bg-[#EDF2F7] hover:text-[#0C3346]'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {step.status === 'Success' ? (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                                ) : step.status === 'Failed' ? (
                                  <XCircle className="w-3.5 h-3.5 text-rose-700 shrink-0" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                                )}
                                <span className="truncate">{step.stepName}</span>
                              </div>
                              <span className="text-[10px] font-mono text-[#64748B] shrink-0 ml-2 tabular-nums">
                                {formatDuration(step.durationMs || 0)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="lg:col-span-8">
            <LogViewer
              logs={activeStep?.logs || []}
              title={
                activeStep
                  ? `${activeStage?.stageName} / ${activeStep.stepName}`
                  : 'Select a step to inspect logs'
              }
              filename={`${branchName.replace(/\//g, '-')}-${activeStep?.stepName.toLowerCase().replace(/\s+/g, '-') || 'step'}.log`}
            />
          </div>
        </div>
      )}
    </div>
  );
};
