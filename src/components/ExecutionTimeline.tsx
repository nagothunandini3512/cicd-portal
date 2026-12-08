import React from 'react';
import { ArrowRight, CheckCircle2, Clock, Loader2, PauseCircle, SkipForward, Sparkles, XCircle } from 'lucide-react';
import { ExecutionStageRun, ExecutionStatus, ExecutionStepRun } from '../types/cicd';
import { formatDuration } from '../utils/formatters';

interface ExecutionTimelineProps {
  stages: ExecutionStageRun[];
  selectedStepId: string | null;
  onSelectStep: (stageId: string, step: ExecutionStepRun) => void;
  onAskStageAI?: (stageName: string) => void;
}

function StepIcon({ status }: { status: ExecutionStatus }) {
  switch (status) {
    case 'Success':
      return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />;
    case 'Failed':
    case 'Aborted':
      return <XCircle className="w-3.5 h-3.5 text-rose-700 shrink-0" />;
    case 'Running':
      return <Loader2 className="w-3.5 h-3.5 text-[#0C3346] animate-spin shrink-0" />;
    case 'WaitingApproval':
      return <PauseCircle className="w-3.5 h-3.5 text-amber-700 shrink-0" />;
    case 'Skipped':
      return <SkipForward className="w-3.5 h-3.5 text-slate-500 shrink-0" />;
    default:
      return <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />;
  }
}

export const ExecutionTimeline: React.FC<ExecutionTimelineProps> = ({
  stages,
  selectedStepId,
  onSelectStep,
  onAskStageAI,
}) => {
  return (
    <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 overflow-x-auto">
      <div className="inline-flex items-start gap-3 min-w-max">
        {stages.map((stage, sIdx) => (
          <React.Fragment key={stage.stageId}>
            {sIdx > 0 && (
              <div className="pt-8 text-[#0C3346]">
                <ArrowRight className="w-4 h-4" />
              </div>
            )}

            <div className="w-64 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] overflow-hidden">
              <div className="px-3 py-2 border-b border-[#DCE4EC] bg-[#F8FAFC] flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <StepIcon status={stage.status} />
                  <span className="text-xs font-semibold text-[#0C3346] truncate">
                    {stage.stageName}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="text-[11px] font-mono text-[#64748B] tabular-nums">
                    {stage.durationMs ? formatDuration(stage.durationMs) : '—'}
                  </span>
                  {onAskStageAI && (
                    <button
                      type="button"
                      onClick={() => onAskStageAI(stage.stageName)}
                      title={`Analyze stage "${stage.stageName}" with AI`}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-[10px] font-semibold text-[#0C3346] cursor-pointer"
                    >
                      <Sparkles className="w-2.5 h-2.5" />
                      <span>Ask AI</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="p-2 space-y-1.5">
                {stage.steps.map((step) => {
                  const selected = selectedStepId === step.stepId;
                  return (
                    <button
                      key={step.stepId}
                      type="button"
                      onClick={() => onSelectStep(stage.stageId, step)}
                      className={`w-full px-2.5 py-2 rounded-md border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        selected
                          ? 'border-[#0C3346] bg-[#EBF2F7]'
                          : 'border-[#CBD5E1] bg-white hover:border-[#9EB5C9]'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <StepIcon status={step.status} />
                        <span className="text-xs text-[#0F2433] truncate">{step.stepName}</span>
                      </div>
                      <span className="text-[11px] font-mono text-[#64748B] tabular-nums shrink-0">
                        {step.durationMs ? formatDuration(step.durationMs) : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </React.Fragment>
        ))}
      </div>
    </div>
  );
};
