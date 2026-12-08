import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Clock, Loader2, RefreshCw, Search, X } from 'lucide-react';
import { Layout } from '../../components/Layout';
import { DataTable, DataTableColumn } from '../../components/DataTable';
import { DeploymentOutcomeIndicator } from '../../components/cd/GitOpsStatusBadge';
import { useGitOps } from '../../context/GitOpsContext';
import { cdApi } from '../../services/gitops/cdApi';
import { CDDeploymentEventItem, GitOpsDeploymentRecord } from '../../types/gitops';
import { formatDuration, formatTimestamp } from '../../utils/formatters';

type HistoryItem = GitOpsDeploymentRecord & {
  isExternalDrift?: boolean;
  failureSummary?: string;
  operationId?: string;
  previousRevision?: string;
};

export const GitOpsDeploymentHistoryPage: React.FC = () => {
  const navigate = useNavigate();
  const { gitops } = useGitOps();

  const [records, setRecords] = useState<HistoryItem[]>(gitops.deployments);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [envFilter, setEnvFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [triggerFilter, setTriggerFilter] = useState('all');

  // Event Timeline Drawer
  const [selectedRecord, setSelectedRecord] = useState<HistoryItem | null>(null);
  const [timelineEvents, setTimelineEvents] = useState<CDDeploymentEventItem[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(false);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    try {
      const res = await cdApi.listHistory({
        environmentId: envFilter !== 'all' ? envFilter : undefined,
        status: statusFilter !== 'all' ? statusFilter : undefined,
      });
      setRecords(res);
    } catch {
      setRecords(gitops.deployments);
    } finally {
      setLoading(false);
    }
  }, [envFilter, gitops.deployments, statusFilter]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const openTimeline = async (rec: HistoryItem) => {
    setSelectedRecord(rec);
    setTimelineEvents([]);
    setLoadingEvents(true);
    try {
      const events = await cdApi.listHistoryEvents(rec.id);
      setTimelineEvents(events);
    } catch {
      setTimelineEvents([]);
    } finally {
      setLoadingEvents(false);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records.filter((d) => {
      if (envFilter !== 'all' && d.environmentId !== envFilter) return false;
      if (statusFilter !== 'all' && d.status !== statusFilter) return false;
      if (triggerFilter !== 'all' && d.triggerSource !== triggerFilter) return false;
      if (!q) return true;
      return (
        d.applicationName.toLowerCase().includes(q) ||
        (d.clusterName || '').toLowerCase().includes(q) ||
        (d.revision || '').toLowerCase().includes(q) ||
        (d.actor || '').toLowerCase().includes(q)
      );
    });
  }, [envFilter, records, search, statusFilter, triggerFilter]);

  const columns: DataTableColumn<HistoryItem>[] = [
    {
      key: 'app',
      header: 'Application',
      sortable: true,
      sortValue: (d) => d.applicationName,
      render: (d) => (
        <div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                navigate(`/cd/applications/${d.applicationId}`);
              }}
              className="font-semibold text-[#0C3346] hover:text-[#0C3346] cursor-pointer"
            >
              {d.applicationName}
            </button>
            {d.isExternalDrift && (
              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 text-[10px] font-medium">
                External Drift
              </span>
            )}
          </div>
          <div className="text-[11px] font-mono text-[#64748B]">
            {d.clusterName} / {d.namespace}
          </div>
          {d.failureSummary && (
            <div className="text-[11px] text-rose-700 mt-0.5 max-w-xs truncate">
              {d.failureSummary}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'env',
      header: 'Environment',
      render: (d) => <span className="text-xs text-[#0F2433]">{d.environmentName || '—'}</span>,
    },
    {
      key: 'rev',
      header: 'Revision / Tag',
      render: (d) => (
        <div className="font-mono text-xs">
          <span className="text-[#0C3346] tabular-nums">{d.revision}</span>
          {d.imageTag && <span className="text-[#64748B] ml-1.5">({d.imageTag})</span>}
        </div>
      ),
    },
    {
      key: 'trigger',
      header: 'Trigger Source',
      render: (d) => (
        <div>
          <div className="text-xs text-[#0F2433]">{d.triggerSource}</div>
          <div className="text-[11px] text-[#64748B]">{d.actor}</div>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (d) => <DeploymentOutcomeIndicator status={d.status} />,
    },
    {
      key: 'duration',
      header: 'Duration',
      align: 'right',
      render: (d) => (
        <span className="font-mono text-xs text-[#0F2433] tabular-nums">
          {formatDuration(d.durationMs || 0)}
        </span>
      ),
    },
    {
      key: 'started',
      header: 'Timestamp',
      align: 'right',
      render: (d) => (
        <span className="font-mono text-[11px] text-[#64748B] tabular-nums">
          {formatTimestamp(d.startedAt)}
        </span>
      ),
    },
  ];

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'Deployment History' }]}
      headerActions={
        <button
          type="button"
          onClick={() => void loadHistory()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
        >
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          <span>Refresh</span>
        </button>
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search app, cluster, revision, actor..."
              className="pl-9 pr-3 py-2 w-72 rounded-md border border-[#CBD5E1] bg-white text-xs text-[#0C3346] placeholder-[#94A3B8]"
            />
          </div>

          <select
            value={envFilter}
            onChange={(e) => setEnvFilter(e.target.value)}
            className="rounded-md border border-[#CBD5E1] bg-white px-3 py-2 text-xs text-[#0C3346]"
          >
            <option value="all">All Environments</option>
            {gitops.environments.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-md border border-[#CBD5E1] bg-white px-3 py-2 text-xs text-[#0C3346]"
          >
            <option value="all">All Statuses</option>
            <option value="Succeeded">Succeeded</option>
            <option value="InProgress">InProgress</option>
            <option value="Failed">Failed</option>
          </select>

          <select
            value={triggerFilter}
            onChange={(e) => setTriggerFilter(e.target.value)}
            className="rounded-md border border-[#CBD5E1] bg-white px-3 py-2 text-xs text-[#0C3346]"
          >
            <option value="all">All Triggers</option>
            <option value="Manual Sync">Manual Sync</option>
            <option value="Auto Sync">Auto Sync</option>
            <option value="CI-to-CD Trigger">CI-to-CD Trigger</option>
            <option value="Rollback">Rollback</option>
            <option value="ApplicationSet">ApplicationSet</option>
          </select>
        </div>

        <DataTable
          data={filtered}
          columns={columns}
          rowKey={(d) => d.id}
          onRowClick={(d) => void openTimeline(d)}
          emptyTitle="No deployments yet"
          emptyDescription="Deployment history and phase timelines will appear after your applications are synchronized."
        />
      </div>

      {/* Phase Timeline Drawer */}
      {selectedRecord && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/70">
          <div className="w-full max-w-xl bg-[#F4F7FA] border-l border-[#CBD5E1] h-full flex flex-col shadow-2xl">
            <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[#0C3346]">
                  Deployment Timeline · {selectedRecord.applicationName}
                </h3>
                <p className="text-[11px] font-mono text-[#64748B] mt-0.5">
                  rev: {selectedRecord.revision} · {selectedRecord.triggerSource}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRecord(null)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              <div className="rounded border border-[#CBD5E1] bg-white p-4 text-xs space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Outcome:</span>
                  <DeploymentOutcomeIndicator status={selectedRecord.status} />
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Actor:</span>
                  <span className="text-[#0C3346]">{selectedRecord.actor}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Cluster / Namespace:</span>
                  <span className="font-mono text-[#0F2433]">
                    {selectedRecord.clusterName} / {selectedRecord.namespace}
                  </span>
                </div>
                {selectedRecord.message && (
                  <div className="pt-2 border-t border-[#DCE4EC] text-[#0F2433]">
                    {selectedRecord.message}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#0C3346] flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#0C3346]" />
                  <span>Phase Execution Events</span>
                </div>
                {loadingEvents ? (
                  <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#64748B]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#0C3346]" /> Loading phase events...
                  </div>
                ) : timelineEvents.length === 0 ? (
                  <div className="rounded border border-[#CBD5E1] bg-white p-4 text-xs text-[#64748B]">
                    No granular phase events recorded for this deployment.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {timelineEvents.map((ev) => (
                      <div
                        key={ev.id}
                        className="rounded border border-[#CBD5E1] bg-white p-3 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-[#0C3346]">
                            {ev.phase} · {ev.status}
                          </span>
                          <span className="text-[11px] font-mono text-[#64748B]">
                            {formatTimestamp(ev.createdAt)}
                          </span>
                        </div>
                        <p className="text-[#0F2433]">{ev.message}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  const id = selectedRecord.applicationId;
                  setSelectedRecord(null);
                  navigate(`/cd/applications/${id}`);
                }}
                className="w-full py-2 rounded bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
              >
                Open Application Details
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
};
