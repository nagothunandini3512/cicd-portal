import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, LogOut, RefreshCw, RotateCcw, Save, Server, Shield, Sparkles } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../services/apiClient';
import { aiService } from '../services/aiService';
import { AIEntitlementItem, AIUsageSummary } from '../types/ai';

const AI_FEATURE_KEYS = [
  'ai_chat',
  'ai_coding_assistant',
  'ai_pipeline_generation',
  'ai_build_analysis',
  'ai_security_analysis',
  'ai_repository_assistant',
];

export const AdminDashboardPage: React.FC = () => {
  const { user, logout } = useAuth();
  const [subscriptions, setSubscriptions] = useState<any[]>([]);
  const [toolHealth, setToolHealth] = useState<any[]>([]);
  const [pipelineFailures, setPipelineFailures] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [aiUsage, setAiUsage] = useState<AIUsageSummary | null>(null);
  const [entitlements, setEntitlements] = useState<AIEntitlementItem[]>([]);
  const [savingSubId, setSavingSubId] = useState<string | null>(null);
  const [entitlementNotice, setEntitlementNotice] = useState<string>('');
  const [selectedLogs, setSelectedLogs] = useState<{ taskId: string; logs: string; error?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [subs, health, failures, audits, usageRes, entRes] = await Promise.all([
        apiRequest<any[]>('/api/admin/subscriptions'),
        apiRequest<any[]>('/api/admin/tools/health'),
        apiRequest<any[]>('/api/admin/pipeline-failures'),
        apiRequest<any[]>('/api/admin/audit-logs'),
        aiService.getUsage(30).catch(() => null),
        aiService.listEntitlements().catch(() => ({ entitlements: [] })),
      ]);
      setSubscriptions(subs);
      setToolHealth(health);
      setPipelineFailures(failures);
      setAuditLogs(audits);
      if (usageRes) setAiUsage(usageRes);
      setEntitlements(entRes?.entitlements || []);
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Failed to load admin operations telemetry.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleInspectLogs = async (taskId: string) => {
    try {
      const res = await apiRequest<any>(`/api/admin/provisioning/${taskId}/logs`);
      setSelectedLogs({
        taskId,
        logs: res.sanitized_logs || '',
        error: res.sanitized_error || undefined,
      });
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Unable to fetch logs.');
    }
  };

  const handleRetryProvisioning = async (taskId: string) => {
    try {
      await apiRequest(`/api/admin/provisioning/${taskId}/retry`, { method: 'POST' });
      await loadAll();
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Retry request failed.');
    }
  };

  const updateLocalEntitlement = (subscriptionId: string, updater: (cur: AIEntitlementItem) => AIEntitlementItem) => {
    setEntitlements((prev) => prev.map((e) => (e.subscription_id === subscriptionId ? updater(e) : e)));
  };

  const handleSaveEntitlement = async (item: AIEntitlementItem) => {
    setSavingSubId(item.subscription_id);
    setEntitlementNotice('');
    setError('');
    try {
      const updated = await aiService.updateEntitlements({
        subscription_id: item.subscription_id,
        ai_enabled: item.ai_enabled,
        features: item.features,
        monthly_token_limit: item.monthly_token_limit,
        daily_request_limit: item.daily_request_limit,
      });
      setEntitlements((prev) =>
        prev.map((e) => (e.subscription_id === item.subscription_id ? updated : e))
      );
      setEntitlementNotice(`Saved AI entitlement policy for ${item.subscription_id}.`);
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Failed to save AI entitlement policy.');
    } finally {
      setSavingSubId(null);
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F7FA] text-[#0F2433] flex flex-col">
      <header className="h-14 border-b border-[#DCE4EC] bg-white px-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Shield className="w-5 h-5 text-[#0C3346]" />
          <span className="text-sm font-bold text-[#0C3346]">DevForge Platform Operations</span>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <Link to="/pipelines" className="text-[#475569] hover:text-[#0C3346]">
            Workspace
          </Link>
          <span className="text-[#64748B]">|</span>
          <span className="text-[#0C3346] font-medium">{user?.username} (Admin)</span>
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[#0F2433] cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto p-6 space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">Customer Subscriptions &amp; Infrastructure</h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              Inspect Ansible provisioning runs, verify tenant Jenkins/Argo CD health, manage AI Copilot quotas, and audit platform actions.
            </p>
          </div>
          <button
            type="button"
            onClick={loadAll}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0C3346] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {error && (
          <div className="px-4 py-3 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-700">
            {error}
          </div>
        )}

        {entitlementNotice && (
          <div className="px-4 py-3 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-700">
            {entitlementNotice}
          </div>
        )}

        {/* Subscriptions Table */}
        <section className="rounded-lg border border-[#CBD5E1] bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#DCE4EC] flex items-center gap-2 text-xs font-semibold text-[#0C3346]">
            <Server className="w-4 h-4 text-[#0C3346]" />
            <span>Tenant Subscriptions ({subscriptions.length})</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F4F7FA] text-[#64748B] border-b border-[#DCE4EC]">
                <tr>
                  <th className="px-4 py-2.5">Subscription</th>
                  <th className="px-4 py-2.5">Customer</th>
                  <th className="px-4 py-2.5">Namespace</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Tools</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#DCE4EC]">
                {subscriptions.map((s) => (
                  <tr key={s.id} className="hover:bg-[#EDF2F7]">
                    <td className="px-4 py-3 font-mono text-[#0C3346]">{s.id}</td>
                    <td className="px-4 py-3">
                      <div className="text-[#0C3346] font-medium">{s.username}</div>
                      <div className="text-[#64748B]">{s.organization}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[#475569]">{s.namespace}</td>
                    <td className="px-4 py-3 font-mono text-[#0C3346]">{s.status}</td>
                    <td className="px-4 py-3 text-[#475569]">
                      {(s.tools || []).map((t: any) => `${t.tool_type}:${t.status}`).join(', ') || 'Pending'}
                    </td>
                    <td className="px-4 py-3 text-right space-x-2">
                      {s.latest_task_id && (
                        <button
                          type="button"
                          onClick={() => handleInspectLogs(s.latest_task_id)}
                          className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0C3346] cursor-pointer"
                        >
                          View Logs
                        </button>
                      )}
                      {s.status === 'FAILED' && s.latest_task_id && (
                        <button
                          type="button"
                          onClick={() => handleRetryProvisioning(s.latest_task_id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-[11px] text-white cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Retry</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {subscriptions.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-[#64748B]">
                      No customer subscriptions recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* AI Copilot Usage & Subscription Entitlements */}
        <section className="rounded-lg border border-[#CBD5E1] bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#DCE4EC] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#0C3346]">
              <Sparkles className="w-4 h-4 text-[#0C3346]" />
              <span>AI Copilot Usage (30d) &amp; Subscription Entitlements</span>
            </div>
            {aiUsage && (
              <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono text-[#475569]">
                <span>Requests: <strong className="text-[#0C3346]">{aiUsage.total_requests}</strong> ({aiUsage.successful_requests} ok)</span>
                <span>Tokens: <strong className="text-[#0C3346]">{aiUsage.total_tokens.toLocaleString()}</strong> (actual {aiUsage.actual_tokens.toLocaleString()} / est {aiUsage.estimated_tokens.toLocaleString()})</span>
                <span>Avg Latency: <strong className="text-[#0C3346]">{aiUsage.average_response_time_ms}ms</strong></span>
              </div>
            )}
          </div>

          {aiUsage && Object.keys(aiUsage.usage_by_feature || {}).length > 0 && (
            <div className="px-5 py-3 border-b border-[#DCE4EC] bg-[#F4F7FA] flex flex-wrap gap-3 text-[11px] font-mono">
              {Object.entries(aiUsage.usage_by_feature).map(([feat, stats]) => (
                <div
                  key={feat}
                  className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433]"
                >
                  <span className="text-[#0C3346]">{feat}</span>: {stats.requests} req ·{' '}
                  {stats.total_tokens.toLocaleString()} tok
                </div>
              ))}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F4F7FA] text-[#64748B] border-b border-[#DCE4EC]">
                <tr>
                  <th className="px-4 py-2.5">Subscription</th>
                  <th className="px-4 py-2.5">Enabled</th>
                  <th className="px-4 py-2.5">Monthly Token Limit</th>
                  <th className="px-4 py-2.5">Daily Request Limit</th>
                  <th className="px-4 py-2.5">Feature Flags</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#DCE4EC]">
                {entitlements.map((ent) => (
                  <tr key={ent.subscription_id} className="hover:bg-[#EDF2F7]">
                    <td className="px-4 py-3 font-mono text-[#0C3346]">
                      <div>{ent.subscription_id}</div>
                      <div className="text-[11px] text-[#64748B]">{ent.plan} · {ent.status}</div>
                    </td>
                    <td className="px-4 py-3">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ent.ai_enabled}
                          onChange={(e) =>
                            updateLocalEntitlement(ent.subscription_id, (cur) => ({
                              ...cur,
                              ai_enabled: e.target.checked,
                            }))
                          }
                        />
                        <span className={ent.ai_enabled ? 'text-emerald-700' : 'text-rose-700'}>
                          {ent.ai_enabled ? 'Enabled' : 'Disabled'}
                        </span>
                      </label>
                    </td>
                    <td className="px-4 py-3">
                      <input
                        type="number"
                        min={0}
                        step={50000}
                        value={ent.monthly_token_limit}
                        onChange={(e) =>
                          updateLocalEntitlement(ent.subscription_id, (cur) => ({
                            ...cur,
                            monthly_token_limit: Number(e.target.value) || 0,
                          }))
                        }
                        className="w-32 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F4F7FA] text-xs text-[#0C3346] font-mono"
                      />
                    </td>
                    <td className="px-4 py-3">
                      <input
                        type="number"
                        min={0}
                        step={50}
                        value={ent.daily_request_limit}
                        onChange={(e) =>
                          updateLocalEntitlement(ent.subscription_id, (cur) => ({
                            ...cur,
                            daily_request_limit: Number(e.target.value) || 0,
                          }))
                        }
                        className="w-24 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F4F7FA] text-xs text-[#0C3346] font-mono"
                      />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-2">
                        {AI_FEATURE_KEYS.map((fk) => {
                          const enabled = ent.features?.[fk] !== false;
                          return (
                            <label
                              key={fk}
                              className="inline-flex items-center gap-1 text-[11px] text-[#0F2433] cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={enabled}
                                onChange={(e) =>
                                  updateLocalEntitlement(ent.subscription_id, (cur) => ({
                                    ...cur,
                                    features: {
                                      ...(cur.features || {}),
                                      [fk]: e.target.checked,
                                    },
                                  }))
                                }
                              />
                              <span className="font-mono">{fk}</span>
                            </label>
                          );
                        })}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        disabled={savingSubId === ent.subscription_id}
                        onClick={() => void handleSaveEntitlement(ent)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50"
                      >
                        <Save className="w-3 h-3" />
                        <span>{savingSubId === ent.subscription_id ? 'Saving...' : 'Save'}</span>
                      </button>
                    </td>
                  </tr>
                ))}
                {entitlements.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-[#64748B]">
                      No AI subscription entitlements available.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {selectedLogs && (
          <section className="rounded-lg border border-[#CBD5E1] bg-white overflow-hidden">
            <div className="px-5 py-3 border-b border-[#DCE4EC] flex items-center justify-between text-xs">
              <span className="font-semibold text-[#0C3346]">
                Sanitized Ansible Logs ({selectedLogs.taskId})
              </span>
              <button
                type="button"
                onClick={() => setSelectedLogs(null)}
                className="text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                Close
              </button>
            </div>
            {selectedLogs.error && (
              <div className="px-4 py-2.5 bg-rose-50 text-xs text-rose-700 border-b border-rose-200">
                {selectedLogs.error}
              </div>
            )}
            <pre className="p-4 bg-[#082433] text-[11px] font-mono text-[#D8E6EE] max-h-72 overflow-auto whitespace-pre-wrap">
              {selectedLogs.logs || 'No logs recorded.'}
            </pre>
          </section>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#0C3346]">
              <Activity className="w-4 h-4 text-emerald-700" />
              <span>Dedicated Tool Connectivity ({toolHealth.length})</span>
            </div>
            <div className="divide-y divide-[#DCE4EC]">
              {toolHealth.map((t) => (
                <div key={t.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-medium text-[#0C3346]">
                      {t.instance_name} ({t.tool_type})
                    </div>
                    <div className="text-[11px] font-mono text-[#64748B]">{t.namespace}</div>
                  </div>
                  <span className={`font-mono ${t.reachable ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {t.reachable ? 'REACHABLE' : t.status}
                  </span>
                </div>
              ))}
              {toolHealth.length === 0 && (
                <p className="text-xs text-[#64748B] py-3">No provisioned tool instances yet.</p>
              )}
            </div>
          </section>

          <section className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#0C3346]">
              <AlertTriangle className="w-4 h-4 text-amber-700" />
              <span>Failed Pipeline Creations ({pipelineFailures.length})</span>
            </div>
            <div className="divide-y divide-[#DCE4EC]">
              {pipelineFailures.map((f) => (
                <div key={f.task_id} className="py-2.5 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#0C3346]">{f.pipeline_name || f.pipeline_id}</span>
                    <span className="font-mono text-amber-700">{f.status}</span>
                  </div>
                  <div className="text-[11px] text-[#64748B]">{f.error}</div>
                </div>
              ))}
              {pipelineFailures.length === 0 && (
                <p className="text-xs text-[#64748B] py-3">No failed pipeline creation tasks.</p>
              )}
            </div>
          </section>
        </div>

        <section className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-3">
          <h2 className="text-xs font-semibold text-[#0C3346]">Platform Audit Log ({auditLogs.length})</h2>
          <div className="divide-y divide-[#DCE4EC] max-h-64 overflow-y-auto">
            {auditLogs.map((a) => (
              <div key={a.id} className="py-2 flex items-center justify-between text-xs gap-4">
                <div className="min-w-0">
                  <span className="font-mono text-[#0C3346] mr-2">[{a.category}]</span>
                  <span className="text-[#0C3346]">{a.action}</span>
                  <span className="text-[#64748B] ml-2">({a.target})</span>
                </div>
                <div className="text-[11px] font-mono text-[#64748B] shrink-0">
                  {a.actor} · {a.outcome}
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
};
