import React, { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Box,
  History,
  Loader2,
  MessageSquare,
  Ship,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { SafeMarkdown } from '../../components/ai/SafeMarkdown';
import { useAI } from '../../context/AIContext';

export const AIBuildTroubleshootingPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    setPageContext,
    contextOptions: options,
    refreshContextOptions,
    buildTroubleshootState,
    updateBuildTroubleshootState,
    runBuildTroubleshooting,
    refreshBuildHistory,
    restoreBuildHistoryItem,
  } = useAI();

  const {
    targetType,
    pipelineId,
    branch,
    buildNumber,
    stageName,
    argoAppId,
    question,
    running,
    error,
    analysis,
    history,
    historyLoading,
  } = buildTroubleshootState;

  useEffect(() => {
    if (!options) {
      refreshContextOptions();
    }
    refreshBuildHistory();
  }, [options, refreshContextOptions, refreshBuildHistory]);

  const selectedPipeline = options?.pipelines.find((p) => p.id === pipelineId);

  const handleContinueInChat = () => {
    setPageContext({
      pipeline_id: pipelineId || null,
      pipeline_name: selectedPipeline?.name || null,
      branch: branch || null,
      build_number: buildNumber ? Number(buildNumber) : null,
      stage_name: stageName || null,
      argocd_application_id: argoAppId || null,
      include_jenkins_logs: targetType === 'build',
      include_nexus: targetType === 'nexus',
      include_harbor: targetType === 'harbor',
      include_git: true,
    });
    navigate('/ai/chat');
  };

  return (
    <Layout
      breadcrumbs={[
        { label: 'AI Copilot', to: '/ai/chat' },
        { label: 'Build & GitOps Troubleshooting' },
      ]}
    >
      <div className="space-y-5">
        <div>
          <h1 className="text-lg font-bold text-[#0C3346] flex items-center gap-2">
            <Wrench className="w-5 h-5 text-[#0C3346]" />
            Build, Artifact & GitOps Troubleshooting
          </h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Run evidence-backed root-cause diagnostics across Jenkins builds, Nexus repositories, Harbor images, and ArgoCD applications.
          </p>
        </div>

        <div className="rounded-xl border border-[#DCE4EC] bg-white p-4 space-y-4 text-xs">
          <div className="flex flex-wrap gap-2">
            {[
              { key: 'build', label: 'Jenkins Build Failure', icon: Activity },
              { key: 'nexus', label: 'Nexus Artifact Publishing', icon: Box },
              { key: 'harbor', label: 'Harbor Docker Image / Push', icon: Ship },
              { key: 'argocd', label: 'ArgoCD Sync & Deployment', icon: Sparkles },
            ].map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => updateBuildTroubleshootState({ targetType: t.key as any })}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-medium cursor-pointer ${
                    targetType === t.key
                      ? 'border-[#0C3346] bg-[#EBF2F7] text-[#0C3346]'
                      : 'border-[#CBD5E1] bg-[#F8FAFC] text-[#475569] hover:text-[#0C3346]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          {targetType === 'argocd' ? (
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                ArgoCD Application
              </label>
              <select
                value={argoAppId}
                onChange={(e) => updateBuildTroubleshootState({ argoAppId: e.target.value })}
                className="w-full md:w-1/2 px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346]"
              >
                <option value="">Select ArgoCD application...</option>
                {(options?.argocd_applications || []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.sync_status} / {a.health_status})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-[#64748B] mb-1">Pipeline</label>
                <select
                  value={pipelineId}
                  onChange={(e) => {
                    const p = options?.pipelines.find((x) => x.id === e.target.value);
                    updateBuildTroubleshootState({
                      pipelineId: e.target.value,
                      ...(p
                        ? {
                            branch: p.branches[0] || 'main',
                            buildNumber: p.builds[0] ? String(p.builds[0].build_number) : '',
                          }
                        : {}),
                    });
                  }}
                  className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346]"
                >
                  <option value="">Select pipeline...</option>
                  {(options?.pipelines || []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#64748B] mb-1">Branch</label>
                <input
                  type="text"
                  value={branch}
                  onChange={(e) => updateBuildTroubleshootState({ branch: e.target.value })}
                  className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346] font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                  Build Number
                </label>
                <select
                  value={buildNumber}
                  onChange={(e) => updateBuildTroubleshootState({ buildNumber: e.target.value })}
                  className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346]"
                >
                  <option value="">Latest</option>
                  {(selectedPipeline?.builds || []).map((b) => (
                    <option key={b.id} value={b.build_number}>
                      #{b.build_number} ({b.branch} · {b.status})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                  Stage Focus (Optional)
                </label>
                <input
                  type="text"
                  value={stageName}
                  onChange={(e) => updateBuildTroubleshootState({ stageName: e.target.value })}
                  placeholder="e.g. Build, Security"
                  className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346]"
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={question}
              onChange={(e) => updateBuildTroubleshootState({ question: e.target.value })}
              placeholder="Optional specific question (e.g. Why did Maven return 401 on Nexus deploy?)"
              className="flex-1 min-w-[240px] px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-[#0C3346]"
            />
            <button
              type="button"
              disabled={running}
              onClick={runBuildTroubleshooting}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-50 text-white font-semibold cursor-pointer"
            >
              {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              <span>{running ? 'Analyzing...' : 'Analyze with AI'}</span>
            </button>
          </div>
        </div>

        {(history.length > 0 || historyLoading) && (
          <div className="rounded-xl border border-[#DCE4EC] bg-white p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between text-[11px] font-semibold text-[#64748B]">
              <span className="flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-[#0C3346]" />
                Previous Troubleshooting Q&amp;A ({history.length})
              </span>
              {historyLoading && <Loader2 className="w-3 h-3 animate-spin text-[#0C3346]" />}
            </div>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {history.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => restoreBuildHistoryItem(item)}
                  className={`shrink-0 max-w-[280px] text-left rounded-lg border px-3 py-2 cursor-pointer ${
                    analysis?.id === item.id
                      ? 'border-[#0C3346] bg-[#EBF2F7]'
                      : 'border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346]/40'
                  }`}
                >
                  <div className="font-semibold text-[#0C3346] truncate uppercase text-[11px]">
                    {item.analysis_type} · {item.target_ref || `#${item.build_number || 'latest'}`}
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

        {analysis && (
          <div className="rounded-xl border border-[#CBD5E1] bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DCE4EC] pb-3">
              <div>
                <div className="text-sm font-bold text-[#0C3346]">
                  AI Diagnosis · {analysis.analysis_type.toUpperCase()}
                </div>
                <div className="text-[11px] text-[#64748B]">
                  Tokens: {analysis.total_tokens} ({analysis.usage_source})
                </div>
              </div>
              <button
                type="button"
                onClick={handleContinueInChat}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-xs font-semibold text-[#0C3346] cursor-pointer"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Continue in AI Chat</span>
              </button>
            </div>

            {analysis.result?.question && (
              <div className="rounded-lg border border-[#DCE4EC] bg-[#F4F7FA] px-3 py-2 text-xs text-[#0F2433]">
                <span className="font-semibold text-[#0C3346] mr-1.5">Question:</span>
                {analysis.result.question}
              </div>
            )}

            <SafeMarkdown content={analysis.result?.markdown || analysis.summary} />

            {analysis.sources_used && analysis.sources_used.length > 0 && (
              <div className="pt-3 border-t border-[#DCE4EC] text-[11px] space-y-1">
                <div className="font-semibold text-[#64748B]">Evidence Sources Checked</div>
                {analysis.sources_used.map((s, idx) => (
                  <div key={idx} className={s.available ? 'text-emerald-700' : 'text-amber-700'}>
                    {s.available ? '✓' : '⚠'} {s.label} {s.detail ? `— ${s.detail}` : ''}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Layout>
  );
};
