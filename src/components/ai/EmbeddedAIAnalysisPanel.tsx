import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Loader2,
  MessageSquare,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { AIAnalysisRecord, AIContextRefs } from '../../types/ai';
import { SafeMarkdown } from './SafeMarkdown';
import { useAI } from '../../context/AIContext';

interface EmbeddedAIAnalysisPanelProps {
  title?: string;
  loading?: boolean;
  error?: string | null;
  analysis: AIAnalysisRecord | null;
  contextRefs?: AIContextRefs;
  onFollowUp?: (question: string) => void;
  onSelectAnotherStage?: () => void;
  onClose?: () => void;
}

export const EmbeddedAIAnalysisPanel: React.FC<EmbeddedAIAnalysisPanelProps> = ({
  title = 'AI Copilot Analysis',
  loading = false,
  error = null,
  analysis,
  contextRefs,
  onFollowUp,
  onSelectAnotherStage,
  onClose,
}) => {
  const navigate = useNavigate();
  const { setPageContext } = useAI();
  const [sourcesOpen, setSourcesOpen] = useState(false);

  if (!loading && !error && !analysis) return null;

  const handleContinueInChat = () => {
    if (contextRefs) {
      setPageContext({
        ...contextRefs,
        include_jenkins_logs: true,
        include_git: true,
      });
    }
    navigate('/ai/chat');
  };

  return (
    <div className="rounded-xl border border-[#0C3346]/40 bg-white p-4 space-y-3 shadow-lg">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DCE4EC] pb-2.5">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-md bg-[#EBF2F7] border border-[#0C3346]/40 flex items-center justify-center">
            {loading ? (
              <Loader2 className="w-3.5 h-3.5 text-[#0C3346] animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-[#0C3346]" />
            )}
          </div>
          <div>
            <div className="text-xs font-bold text-[#0C3346]">{title}</div>
            {analysis && (
              <div className="text-[10px] text-[#64748B] font-mono">
                {analysis.total_tokens} tok ({analysis.usage_source}) · {analysis.latency_ms}ms
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {analysis && (
            <button
              type="button"
              onClick={handleContinueInChat}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-[11px] font-semibold text-[#0C3346] cursor-pointer"
            >
              <MessageSquare className="w-3 h-3" />
              <span>Continue in AI Chat</span>
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {loading && (
        <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#475569]">
          <Loader2 className="w-4 h-4 animate-spin text-[#0C3346]" />
          <span>Gathering live evidence and analyzing with AI Copilot...</span>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-700 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {analysis && !loading && (
        <>
          <SafeMarkdown content={analysis.result?.markdown || analysis.summary} />

          {/* Interactive follow-up actions */}
          <div className="pt-2 border-t border-[#DCE4EC] flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {onFollowUp && (
                <>
                  <button
                    type="button"
                    onClick={() => onFollowUp('Explain the exact root-cause error line and failing command in detail.')}
                    className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346]/40 text-[11px] text-[#0F2433] cursor-pointer"
                  >
                    Explain Error
                  </button>
                  <button
                    type="button"
                    onClick={() => onFollowUp('Suggest the minimal exact configuration or code fix for this issue.')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346]/40 text-[11px] text-[#0F2433] cursor-pointer"
                  >
                    <Wrench className="w-3 h-3 text-[#0C3346]" />
                    <span>Suggest Fix</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onFollowUp('Show exact file diffs or Jenkinsfile snippets to review before applying changes.')}
                    className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346]/40 text-[11px] text-[#0F2433] cursor-pointer"
                  >
                    Review Suggested Changes
                  </button>
                </>
              )}
              {onSelectAnotherStage && (
                <button
                  type="button"
                  onClick={onSelectAnotherStage}
                  className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346]/40 text-[11px] text-[#0F2433] cursor-pointer"
                >
                  Analyze Another Stage
                </button>
              )}
            </div>

            {analysis.sources_used && analysis.sources_used.length > 0 && (
              <button
                type="button"
                onClick={() => setSourcesOpen((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] text-[#0C3346] hover:underline cursor-pointer"
              >
                {sourcesOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                <span>Sources Used ({analysis.sources_used.length})</span>
              </button>
            )}
          </div>

          {sourcesOpen && analysis.sources_used && (
            <div className="p-2.5 rounded-lg bg-[#F4F7FA] border border-[#DCE4EC] space-y-1 text-[11px]">
              {analysis.sources_used.map((s, idx) => (
                <div key={idx} className={s.available ? 'text-emerald-700' : 'text-amber-700'}>
                  {s.available ? '✓' : '⚠'} {s.label} {s.detail ? `— ${s.detail}` : ''}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};
