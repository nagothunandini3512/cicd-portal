import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Loader2, RefreshCw, Search, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Layout } from '../../components/Layout';
import { DataTable, DataTableColumn } from '../../components/DataTable';
import { useGitOps } from '../../context/GitOpsContext';
import { cdApi } from '../../services/gitops/cdApi';
import { GitOpsAuditCategory, GitOpsAuditLog } from '../../types/gitops';
import { downloadTextFile, formatTimestamp } from '../../utils/formatters';

const CATEGORIES: (GitOpsAuditCategory | 'Release' | 'Approval' | 'Policy' | 'RBAC' | 'Template' | 'Notification' | 'Window')[] = [
  'Application',
  'ApplicationSet',
  'Environment',
  'Cluster',
  'Repository',
  'Project',
  'Registry',
  'CI-to-CD',
  'Security',
  'Release',
  'Approval',
  'Policy',
  'RBAC',
  'Template',
  'Notification',
  'Window',
];

export const GitOpsAuditLogsPage: React.FC = () => {
  const { gitops } = useGitOps();
  const [logs, setLogs] = useState<GitOpsAuditLog[]>(gitops.auditLogs);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [outcomeFilter, setOutcomeFilter] = useState<string>('all');

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await cdApi.listAuditLogs({
        category: categoryFilter !== 'all' ? categoryFilter : undefined,
        outcome: outcomeFilter !== 'all' ? outcomeFilter : undefined,
        actor: actorFilter.trim() || undefined,
      });
      setLogs(res);
    } catch {
      setLogs(gitops.auditLogs);
    } finally {
      setLoading(false);
    }
  }, [actorFilter, categoryFilter, gitops.auditLogs, outcomeFilter]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((log) => {
      if (categoryFilter !== 'all' && log.category !== categoryFilter) return false;
      if (outcomeFilter !== 'all' && log.outcome !== outcomeFilter) return false;
      if (actorFilter.trim() && !log.actor.toLowerCase().includes(actorFilter.trim().toLowerCase())) {
        return false;
      }
      if (!q) return true;
      return (
        log.actor.toLowerCase().includes(q) ||
        log.action.toLowerCase().includes(q) ||
        log.target.toLowerCase().includes(q) ||
        log.details.toLowerCase().includes(q)
      );
    });
  }, [actorFilter, categoryFilter, logs, outcomeFilter, search]);

  const handleExport = async (format: 'json' | 'csv') => {
    try {
      await cdApi.exportAuditLogs(format);
    } catch {
      if (format === 'json') {
        downloadTextFile('cd-audit-logs.json', JSON.stringify(filtered, null, 2), 'application/json');
      } else {
        const csvLines = [
          'timestamp,actor,category,action,target,outcome,details',
          ...filtered.map((l) =>
            [l.timestamp, l.actor, l.category, l.action, l.target, l.outcome, JSON.stringify(l.details || '')].join(',')
          ),
        ];
        downloadTextFile('cd-audit-logs.csv', csvLines.join('\n'), 'text/csv');
      }
    }
  };

  const columns: DataTableColumn<GitOpsAuditLog>[] = [
    {
      key: 'timestamp',
      header: 'Timestamp',
      sortable: true,
      sortValue: (l) => l.timestamp,
      render: (l) => (
        <span className="font-mono text-[11px] text-[#64748B] tabular-nums whitespace-nowrap">
          {formatTimestamp(l.timestamp)}
        </span>
      ),
    },
    {
      key: 'actor',
      header: 'Actor',
      render: (l) => <span className="font-semibold text-[#0C3346] whitespace-nowrap">{l.actor}</span>,
    },
    {
      key: 'category',
      header: 'Category',
      render: (l) => <span className="font-mono text-xs text-[#0C3346]">{l.category}</span>,
    },
    {
      key: 'action',
      header: 'Action & Target',
      render: (l) => (
        <div>
          <div className="text-xs text-[#0C3346]">
            {l.action} · <span className="font-mono text-[#0C3346]">{l.target}</span>
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5">{l.details}</div>
        </div>
      ),
    },
    {
      key: 'outcome',
      header: 'Outcome',
      align: 'right',
      render: (l) =>
        l.outcome === 'Allowed' ? (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 whitespace-nowrap">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Allowed</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-700 whitespace-nowrap">
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>{l.outcome}</span>
          </span>
        ),
    },
  ];

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'Audit Logs' }]}
      headerActions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadLogs()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExport('csv')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExport('json')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0C3346] cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export JSON</span>
          </button>
        </div>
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
              placeholder="Search action, target, policy details..."
              className="pl-9 pr-3 py-2 w-72 rounded-md border border-[#CBD5E1] bg-white text-xs text-[#0C3346] placeholder-[#94A3B8]"
            />
          </div>

          <input
            type="text"
            value={actorFilter}
            onChange={(e) => setActorFilter(e.target.value)}
            placeholder="Filter actor..."
            className="px-3 py-2 w-40 rounded-md border border-[#CBD5E1] bg-white text-xs text-[#0C3346] placeholder-[#94A3B8]"
          />

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-md border border-[#CBD5E1] bg-white px-3 py-2 text-xs text-[#0C3346]"
          >
            <option value="all">All Categories</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <select
            value={outcomeFilter}
            onChange={(e) => setOutcomeFilter(e.target.value)}
            className="rounded-md border border-[#CBD5E1] bg-white px-3 py-2 text-xs text-[#0C3346]"
          >
            <option value="all">All Outcomes</option>
            <option value="Allowed">Allowed</option>
            <option value="Blocked">Blocked (Policy / RBAC)</option>
            <option value="Failed">Failed</option>
          </select>
        </div>

        <DataTable
          data={filtered}
          columns={columns}
          rowKey={(l) => l.id}
          emptyTitle="No activity recorded"
          emptyDescription="Immutable CD audit events will appear here as actions and policy checks occur."
        />
      </div>
    </Layout>
  );
};
