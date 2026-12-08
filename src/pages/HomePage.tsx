import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowUpRight, Play } from 'lucide-react';
import { Layout } from '../components/Layout';
import { StatusBadge } from '../components/StatusBadge';
import { useApp } from '../context/AppContext';
import { formatDuration, formatRelativeTime, shortCommit } from '../utils/formatters';

export const HomePage: React.FC = () => {
  const { state, activeProject, setActiveProjectId, openRunModal } = useApp();
  const navigate = useNavigate();

  const [dateRange, setDateRange] = useState<'7d' | '14d' | '30d'>('14d');
  const [projectScope, setProjectScope] = useState<string>(activeProject.id);

  const scopedPipelines = useMemo(
    () =>
      projectScope === 'ALL'
        ? state.pipelines
        : state.pipelines.filter((p) => p.projectId === projectScope),
    [projectScope, state.pipelines]
  );

  const scopedExecutions = useMemo(() => {
    const days = dateRange === '7d' ? 7 : dateRange === '14d' ? 14 : 30;
    const cutoff = Date.now() - days * 86_400_000;
    return state.executions.filter((e) => {
      const matchesProj = projectScope === 'ALL' || e.projectId === projectScope;
      const matchesDate = new Date(e.startedAt).getTime() >= cutoff;
      return matchesProj && matchesDate;
    });
  }, [dateRange, projectScope, state.executions]);

  const successCount = scopedExecutions.filter((e) => e.status === 'Success').length;
  const failedCount = scopedExecutions.filter((e) => e.status === 'Failed').length;
  const runningCount = scopedExecutions.filter(
    (e) => e.status === 'Running' || e.status === 'WaitingApproval'
  ).length;
  const completedCount = successCount + failedCount;
  const successRate =
    completedCount > 0 ? ((successCount / completedCount) * 100).toFixed(1) : '100.0';

  // Execution trend chart data
  const chartData = useMemo(() => {
    const days = dateRange === '7d' ? 7 : dateRange === '14d' ? 14 : 30;
    const result: Array<{ day: string; success: number; failed: number }> = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86_400_000);
      const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      const dayKey = d.toISOString().slice(0, 10);
      const dayRuns = scopedExecutions.filter((e) => e.startedAt.slice(0, 10) === dayKey);
      result.push({
        day: label,
        success: dayRuns.filter((r) => r.status === 'Success').length,
        failed: dayRuns.filter((r) => r.status === 'Failed').length,
      });
    }
    return result;
  }, [dateRange, scopedExecutions]);

  const frequentPipelines = scopedPipelines.slice(0, 4);

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject.orgName },
        { label: activeProject.name },
        { label: 'Home' },
      ]}
    >
      <div className="space-y-6">
        {/* Top Title + Filters */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">Project Overview</h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              CI/CD pipeline velocity, deployment reliability, and recent execution activity.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={projectScope}
              onChange={(e) => {
                const val = e.target.value;
                setProjectScope(val);
                if (val !== 'ALL') setActiveProjectId(val);
              }}
              className="px-3 py-1.5 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0F2433]"
            >
              {state.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  Project: {p.name}
                </option>
              ))}
              <option value="ALL">All Organization Projects</option>
            </select>

            <div className="flex items-center rounded-md bg-white border border-[#CBD5E1] p-0.5">
              {(['7d', '14d', '30d'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setDateRange(r)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                    dateRange === r
                      ? 'bg-[#0C3346] text-white'
                      : 'text-[#64748B] hover:text-[#0C3346]'
                  }`}
                >
                  Last {r.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 5 KPI Summary Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          {[
            { label: 'Total Pipelines', value: scopedPipelines.length, accent: 'text-[#0C3346]' },
            { label: 'Successful Executions', value: successCount, accent: 'text-emerald-700' },
            { label: 'Failed Executions', value: failedCount, accent: 'text-rose-700' },
            { label: 'Running Executions', value: runningCount, accent: 'text-[#0C3346]' },
            { label: 'Success Rate', value: `${successRate}%`, accent: 'text-[#0C3346]' },
          ].map((kpi) => (
            <div
              key={kpi.label}
              className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-3.5"
            >
              <div className="text-xs text-[#64748B]">{kpi.label}</div>
              <div className={`text-2xl font-bold mt-1.5 tabular-nums font-mono ${kpi.accent}`}>
                {kpi.value}
              </div>
            </div>
          ))}
        </div>

        {/* Trends Chart + Recent Activities */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2 rounded-lg border border-[#CBD5E1] bg-white p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-sm font-semibold text-[#0C3346]">Execution Trends</h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Daily successful vs. failed pipeline runs
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs text-[#475569]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-[#0C3346]" />
                  <span>Success</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" />
                  <span>Failed</span>
                </span>
              </div>
            </div>

            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gradSuccess" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#64A70B" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#64A70B" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="gradFail" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#F43F5E" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#F43F5E" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="day" stroke="#64748B" fontSize={11} tickLine={false} />
                  <YAxis stroke="#64748B" fontSize={11} tickLine={false} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      border: '1px solid #CBD5E1',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#0F2433',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="success"
                    name="Success"
                    stroke="#64A70B"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#gradSuccess)"
                  />
                  <Area
                    type="monotone"
                    dataKey="failed"
                    name="Failed"
                    stroke="#F43F5E"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#gradFail)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Recent Activities */}
          <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 flex flex-col">
            <h2 className="text-sm font-semibold text-[#0C3346] mb-3">Recent Activities</h2>
            <div className="divide-y divide-[#DCE4EC] flex-1 overflow-y-auto">
              {state.activities.slice(0, 6).map((act) => (
                <div key={act.id} className="py-2.5 first:pt-0 last:pb-0">
                  <p className="text-xs text-[#0F2433] leading-relaxed">
                    <span className="font-semibold text-[#0C3346]">{act.actor}</span>{' '}
                    <span className="text-[#64748B]">{act.action}</span>{' '}
                    <span className="font-medium text-[#0C3346]">{act.target}</span>
                  </p>
                  <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                    {act.targetType} · {formatRelativeTime(act.timestamp)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Frequently Used Pipelines + Recent Executions */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Frequently Used Pipelines */}
          <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0C3346]">Frequently Used Pipelines</h2>
              <button
                type="button"
                onClick={() => navigate('/pipelines')}
                className="text-xs text-[#0C3346] hover:underline inline-flex items-center gap-0.5"
              >
                <span>View all</span>
                <ArrowUpRight className="w-3 h-3" />
              </button>
            </div>
            <div className="space-y-2.5">
              {frequentPipelines.map((p) => (
                <div
                  key={p.id}
                  className="p-3 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] hover:border-[#9EB5C9] transition-colors flex items-center justify-between gap-3"
                >
                  <button
                    type="button"
                    onClick={() => navigate(`/studio/${p.id}`)}
                    className="min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <div className="text-xs font-semibold text-[#0C3346] truncate hover:text-[#0C3346]">
                      {p.name}
                    </div>
                    <div className="text-[11px] text-[#64748B] truncate mt-0.5">
                      {p.stages.length} stages · {p.store}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => openRunModal(p)}
                    className="p-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#0C3346] hover:border-[#0C3346] text-[#0C3346] hover:text-white transition-colors shrink-0 cursor-pointer"
                    title="Run Pipeline"
                  >
                    <Play className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Recent Pipeline Executions */}
          <div className="lg:col-span-2 rounded-lg border border-[#CBD5E1] bg-white p-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold text-[#0C3346]">Recent Pipeline Executions</h2>
              <button
                type="button"
                onClick={() => navigate('/executions')}
                className="text-xs text-[#0C3346] hover:underline inline-flex items-center gap-0.5"
              >
                <span>Execution history</span>
                <ArrowUpRight className="w-3 h-3" />
              </button>
            </div>

            <div className="divide-y divide-[#DCE4EC]">
              {scopedExecutions.slice(0, 6).map((exec) => (
                <div
                  key={exec.id}
                  onClick={() => navigate(`/executions/${exec.id}`)}
                  className="py-2.5 px-2 -mx-2 rounded hover:bg-[#EDF2F7] transition-colors flex items-center justify-between gap-4 cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[#0C3346] tabular-nums">
                        #{exec.executionNumber}
                      </span>
                      <span className="text-xs font-medium text-[#0C3346] truncate">
                        {exec.pipelineName}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#64748B] mt-0.5 font-mono truncate">
                      {exec.branch} · {shortCommit(exec.commitId)} · {exec.triggeredBy}
                    </div>
                  </div>
                  <div className="flex items-center gap-4 shrink-0">
                    <StatusBadge status={exec.status} />
                    <span className="text-xs font-mono text-[#64748B] tabular-nums w-14 text-right">
                      {formatDuration(exec.durationMs)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </Layout>
  );
};
