import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { History, MessageSquare, Search, Sparkles, Trash2 } from 'lucide-react';
import { Layout } from '../../components/Layout';
import { SafeMarkdown } from '../../components/ai/SafeMarkdown';
import { aiService } from '../../services/aiService';
import { useAI } from '../../context/AIContext';
import { AIAnalysisRecord } from '../../types/ai';

export const AIChatHistoryPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    conversations,
    refreshConversations,
    setActiveConversationId,
    restorePipelineHistoryItem,
    restoreCodingHistoryItem,
    restoreBuildHistoryItem,
    restoreSecurityHistoryItem,
  } = useAI();

  const [tab, setTab] = useState<'conversations' | 'analyses'>('conversations');
  const [search, setSearch] = useState('');
  const [analyses, setAnalyses] = useState<AIAnalysisRecord[]>([]);
  const [selectedAnalysis, setSelectedAnalysis] = useState<AIAnalysisRecord | null>(null);

  useEffect(() => {
    refreshConversations(search);
  }, [search, refreshConversations]);

  useEffect(() => {
    aiService
      .listAnalyses()
      .then((res) => setAnalyses(res.analyses || []))
      .catch(() => {});
  }, []);

  const openAnalysisInWorkspace = (a: AIAnalysisRecord) => {
    if (a.analysis_type === 'pipeline_generation') {
      restorePipelineHistoryItem(a);
      navigate('/ai/pipeline-builder');
      return;
    }
    if (a.analysis_type === 'coding_assistant' || a.analysis_type === 'code_patch') {
      restoreCodingHistoryItem(a);
      navigate('/ai/coding-assistant');
      return;
    }
    if (a.analysis_type === 'trivy' || a.analysis_type === 'sonarqube') {
      restoreSecurityHistoryItem(a);
      navigate('/ai/security-analysis');
      return;
    }
    restoreBuildHistoryItem(a);
    navigate('/ai/build-troubleshooting');
  };

  return (
    <Layout
      breadcrumbs={[{ label: 'AI Copilot', to: '/ai/chat' }, { label: 'Chat & Analysis History' }]}
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold text-[#0C3346] flex items-center gap-2">
              <History className="w-5 h-5 text-[#0C3346]" />
              AI Conversations & Analysis History
            </h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              Resume past AI Copilot threads or review stored pipeline, coding, build, SonarQube, Trivy, Nexus, Harbor, and ArgoCD analyses.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setTab('conversations')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                tab === 'conversations'
                  ? 'bg-[#0C3346] text-white'
                  : 'bg-[#F8FAFC] text-[#475569] border border-[#CBD5E1]'
              }`}
            >
              Chat Conversations ({conversations.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('analyses')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                tab === 'analyses'
                  ? 'bg-[#0C3346] text-white'
                  : 'bg-[#F8FAFC] text-[#475569] border border-[#CBD5E1]'
              }`}
            >
              Saved AI Analyses ({analyses.length})
            </button>
          </div>

          <div className="relative w-64">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search history..."
              className="w-full pl-8 pr-3 py-1.5 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-xs text-[#0C3346]"
            />
          </div>
        </div>

        {tab === 'conversations' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {conversations.length === 0 ? (
              <div className="col-span-full p-8 text-center rounded-xl border border-[#DCE4EC] bg-white text-xs text-[#64748B]">
                No AI conversations recorded yet.
              </div>
            ) : (
              conversations.map((c) => (
                <div
                  key={c.id}
                  className="rounded-xl border border-[#DCE4EC] bg-white p-4 flex flex-col justify-between gap-3"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-xs font-bold text-[#0C3346] line-clamp-2">{c.title}</h3>
                      <span className="px-2 py-0.5 rounded bg-[#F8FAFC] text-[10px] font-mono text-[#0C3346] shrink-0">
                        {c.mode}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#64748B] mt-1">
                      Updated {new Date(c.updated_at).toLocaleString()}
                    </div>
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t border-[#DCE4EC]">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveConversationId(c.id);
                        navigate('/ai/chat');
                      }}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0C3346] hover:underline cursor-pointer"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      <span>Open in Chat</span>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await aiService.deleteConversation(c.id);
                        refreshConversations(search);
                      }}
                      className="p-1 rounded text-[#64748B] hover:text-rose-700 cursor-pointer"
                      title="Delete conversation"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 space-y-2">
              {analyses.length === 0 ? (
                <div className="p-8 text-center rounded-xl border border-[#DCE4EC] bg-white text-xs text-[#64748B]">
                  No AI analyses saved yet.
                </div>
              ) : (
                analyses.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setSelectedAnalysis(a)}
                    className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer ${
                      selectedAnalysis?.id === a.id
                        ? 'border-[#0C3346] bg-[#EBF2F7]'
                        : 'border-[#DCE4EC] bg-white hover:border-[#9EB5C9]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-[#0C3346] uppercase">{a.analysis_type}</span>
                      <span className="text-[10px] text-[#64748B]">
                        {new Date(a.created_at).toLocaleString()}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#475569] mt-1 line-clamp-2">
                      {a.result?.question || a.summary}
                    </div>
                  </button>
                ))
              )}
            </div>

            <div className="lg:col-span-7">
              {selectedAnalysis ? (
                <div className="rounded-xl border border-[#DCE4EC] bg-white p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DCE4EC] pb-2">
                    <span className="text-sm font-bold text-[#0C3346] flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-[#0C3346]" />
                      {selectedAnalysis.analysis_type.toUpperCase()} Analysis
                    </span>
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] font-mono text-[#64748B]">
                        {selectedAnalysis.total_tokens} tok ({selectedAnalysis.usage_source})
                      </span>
                      <button
                        type="button"
                        onClick={() => openAnalysisInWorkspace(selectedAnalysis)}
                        className="px-2.5 py-1 rounded bg-[#0C3346] hover:bg-[#134760] text-[11px] font-semibold text-white cursor-pointer"
                      >
                        Open in Tab
                      </button>
                    </div>
                  </div>
                  {selectedAnalysis.result?.question && (
                    <div className="rounded-lg border border-[#DCE4EC] bg-[#F4F7FA] px-3 py-2 text-xs text-[#0F2433]">
                      <span className="font-semibold text-[#0C3346] mr-1.5">Question:</span>
                      {selectedAnalysis.result.question}
                    </div>
                  )}
                  <SafeMarkdown
                    content={selectedAnalysis.result?.markdown || selectedAnalysis.summary}
                  />
                </div>
              ) : (
                <div className="rounded-xl border border-[#DCE4EC] bg-white p-10 text-center text-xs text-[#64748B]">
                  Select an analysis record on the left to inspect its full AI output and sources.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
};
