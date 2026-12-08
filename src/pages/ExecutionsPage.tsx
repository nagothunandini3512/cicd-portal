import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import { Layout } from '../components/Layout';
import { DataTable, DataTableColumn } from '../components/DataTable';
import { StatusBadge } from '../components/StatusBadge';
import { useApp } from '../context/AppContext';
import { ExecutionStatus, PipelineExecution } from '../types/cicd';
import { formatDuration, formatRelativeTime, shortCommit } from '../utils/formatters';

export const ExecutionsPage: React.FC = () => {
  const { state, activeProject } = useApp();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | ExecutionStatus>('All');
  const [pipelineFilter, setPipelineFilter] = useState('All');
  const [triggerFilter, setTriggerFilter] = useState('All');
  const [dateRange, setDateRange] = useState<'all' | '24h' | '7d' | '30d'>('all');

  useEffect(() => {
    const qPipeline = searchParams.get('pipeline');
    const qBuild = Number(searchParams.get('build') || '0');
    const qBranch = searchParams.get('branch');
    if (qPipeline) {
      setPipelineFilter(qPipeline);
    }
    if (qPipeline && qBuild > 0) {
      const target = state.executions.find(
        (e) =>
          e.pipelineId === qPipeline &&
          e.executionNumber === qBuild &&
          (!qBranch || e.branch === qBranch)
      );
      if (target) {
        navigate(`/executions/${target.id}`, { replace: true });
      }
    }
  }, [navigate, searchParams, state.executions]);

  const projectExecutions = useMemo(() => {
    const cutoff =
      dateRange === '24h'
        ? Date.now() - 86_400_000
        : dateRange === '7d'
        ? Date.now() - 7 * 86_400_000
        : dateRange === '30d'
        ? Date.now() - 30 * 86_400_000
        : 0;

    return state.executions.filter((e) => {
      if (e.projectId !== activeProject.id) return false;
      if (statusFilter !== 'All' && e.status !== statusFilter) return false;
      if (pipelineFilter !== 'All' && e.pipelineId !== pipelineFilter) return false;
      if (triggerFilter !== 'All' && e.triggerType !== triggerFilter) return false;
      if (cutoff && new Date(e.startedAt).getTime() < cutoff) return false;
      const q = search.trim().toLowerCase();
      if (
        q &&
        !e.pipelineName.toLowerCase().includes(q) &&
        !e.branch.toLowerCase().includes(q) &&
        !e.commitId.toLowerCase().includes(q) &&
        !String(e.executionNumber).includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [activeProject.id, dateRange, pipelineFilter, search, state.executions, statusFilter, triggerFilter]);

  const columns: DataTableColumn<PipelineExecution>[] = [
    {
      key: 'id',
      header: 'Execution ID',
      sortable: true,
      sortValue: (e) => e.executionNumber,
      render: (e) => (
        <span className="font-mono font-semibold text-[#0C3346] tabular-nums">
          #{e.executionNumber}
        </span>
      ),
    },
    {
      key: 'pipeline',
      header: 'Pipeline',
      sortable: true,
      sortValue: (e) => e.pipelineName,
      render: (e) => <span className="font-medium text-[#0C3346]">{e.pipelineName}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      sortable: true,
      sortValue: (e) => e.status,
      render: (e) => <StatusBadge status={e.status} />,
    },
    {
      key: 'triggeredBy',
      header: 'Triggered By',
      render: (e) => (
        <div>
          <span className="text-[#0F2433]">{e.triggeredBy}</span>
          <span className="text-[#64748B]"> · {e.triggerType}</span>
        </div>
      ),
    },
    {
      key: 'branch',
      header: 'Branch',
      render: (e) => <span className="font-mono text-[#0F2433]">{e.branch}</span>,
    },
    {
      key: 'commit',
      header: 'Commit ID',
      render: (e) => <span className="font-mono text-[#64748B]">{shortCommit(e.commitId)}</span>,
    },
    {
      key: 'started',
      header: 'Start Time',
      sortable: true,
      sortValue: (e) => new Date(e.startedAt).getTime(),
      align: 'right',
      render: (e) => (
        <span className="text-[#64748B] tabular-nums">{formatRelativeTime(e.startedAt)}</span>
      ),
    },
    {
      key: 'duration',
      header: 'Duration',
      sortable: true,
      sortValue: (e) => e.durationMs,
      align: 'right',
      render: (e) => (
        <span className="font-mono text-[#0F2433] tabular-nums">
          {formatDuration(e.durationMs)}
        </span>
      ),
    },
  ];

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Executions' },
      ]}
    >
      <div className="space-y-5">
        <div>
          <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">Execution History</h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Inspect pipeline run timelines, audit logs, and step outputs.
          </p>
        </div>

        {/* Status Segmented Filter + Dropdowns */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center rounded-md bg-white border border-[#CBD5E1] p-0.5 overflow-x-auto">
            {(['All', 'Success', 'Failed', 'Running', 'WaitingApproval', 'Aborted'] as const).map(
              (st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    statusFilter === st
                      ? 'bg-[#0C3346] text-white'
                      : 'text-[#64748B] hover:text-[#0C3346]'
                  }`}
                >
                  {st === 'WaitingApproval' ? 'Approval' : st}
                </button>
              )
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ID, branch, commit..."
                className="pl-8 pr-3 py-1.5 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0C3346] w-56"
              />
            </div>

            <select
              value={pipelineFilter}
              onChange={(e) => setPipelineFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0F2433]"
            >
              <option value="All">All Pipelines</option>
              {state.pipelines
                .filter((p) => p.projectId === activeProject.id)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>

            <select
              value={triggerFilter}
              onChange={(e) => setTriggerFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0F2433]"
            >
              <option value="All">All Triggers</option>
              <option value="Manual">Manual</option>
              <option value="GitHub Webhook">GitHub Webhook</option>
              <option value="GitLab Webhook">GitLab Webhook</option>
              <option value="Scheduled">Scheduled</option>
            </select>

            <select
              value={dateRange}
              onChange={(e) => setDateRange(e.target.value as any)}
              className="px-2.5 py-1.5 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0F2433]"
            >
              <option value="all">All Time</option>
              <option value="24h">Last 24 Hours</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
            </select>
          </div>
        </div>

        <DataTable
          data={projectExecutions}
          columns={columns}
          rowKey={(e) => e.id}
          onRowClick={(e) => navigate(`/executions/${e.id}`)}
          emptyTitle="No matching executions"
          emptyDescription="Adjust status, pipeline, or date filters to inspect historical executions."
        />
      </div>
    </Layout>
  );
};
