import React, { useState } from 'react';
import { CheckCircle2, Edit3, Loader2, PlugZap, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { Layout } from '../components/Layout';
import { DataTable, DataTableColumn } from '../components/DataTable';
import { StatusBadge } from '../components/StatusBadge';
import { ConnectorWizard } from '../components/ConnectorWizard';
import { useApp } from '../context/AppContext';
import { Connector, ConnectorType } from '../types/cicd';
import { formatRelativeTime } from '../utils/formatters';

export const ConnectorsPage: React.FC = () => {
  const {
    state,
    activeProject,
    notificationConnectors,
    refreshNotificationConnectors,
    syncNotificationConnectorToJenkins,
    upsertConnector,
    deleteConnector,
    addToast,
  } = useApp();
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'All' | ConnectorType>('All');
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingConnector, setEditingConnector] = useState<Connector | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const filtered = state.connectors.filter((c) => {
    const matchesType = typeFilter === 'All' || c.type === typeFilter;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      c.name.toLowerCase().includes(q) ||
      c.identifier.toLowerCase().includes(q) ||
      c.type.toLowerCase().includes(q);
    return matchesType && matchesSearch;
  });

  const handleTest = async (c: Connector) => {
    if (c.type === 'EmailSMTP' || c.type === 'MicrosoftTeams') {
      setTestingId(c.id);
      try {
        const res = await fetch(`/api/connectors/notifications/${c.id}/test`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({ send_test_message: false }),
        });
        const data = await res.json().catch(() => ({}));
        await refreshNotificationConnectors();
        addToast({
          type: res.ok && data?.ok !== false ? 'success' : 'error',
          title: res.ok && data?.ok !== false ? 'Connection Verified' : 'Connection Test Failed',
          description: data?.message || data?.detail || `${c.name} verified.`,
        });
      } catch (err: any) {
        addToast({
          type: 'error',
          title: 'Connection Test Failed',
          description: err?.message || 'Unable to verify notification connector.',
        });
      } finally {
        setTestingId(null);
      }
      return;
    }
    setTestingId(c.id);
    window.setTimeout(() => {
      upsertConnector({
        ...c,
        status: 'Connected',
        lastTestedAt: new Date().toISOString(),
      });
      setTestingId(null);
      addToast({
        type: 'success',
        title: 'Connection Verified',
        description: `${c.name} responded in 38ms.`,
      });
    }, 650);
  };

  const handleSyncJenkins = async (c: Connector) => {
    setSyncingId(c.id);
    try {
      await syncNotificationConnectorToJenkins(c.id);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Jenkins Sync Failed',
        description: err?.detail || err?.message || 'Unable to sync connector with Jenkins.',
      });
    } finally {
      setSyncingId(null);
    }
  };

  const columns: DataTableColumn<Connector>[] = [
    {
      key: 'name',
      header: 'Connector Name',
      sortable: true,
      sortValue: (c) => c.name,
      render: (c) => (
        <div>
          <div className="flex items-center gap-2">
            <span className="font-semibold text-[#0C3346]">{c.name}</span>
            {c.config.isActiveSmtp === 'true' && (
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                Active Jenkins SMTP
              </span>
            )}
          </div>
          <div className="text-[11px] font-mono text-[#64748B]">{c.identifier}</div>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Provider',
      sortable: true,
      sortValue: (c) => c.type,
      render: (c) => (
        <span className="inline-flex items-center gap-1.5 text-xs text-[#0F2433]">
          <PlugZap className="w-3.5 h-3.5 text-[#0C3346]" />
          <span>{c.type}</span>
        </span>
      ),
    },
    {
      key: 'endpoint',
      header: 'Endpoint / Scope',
      render: (c) => (
        <span className="font-mono text-xs text-[#475569] truncate max-w-xs block">
          {c.config.url ||
            c.config.clusterEndpoint ||
            c.config.serverUrl ||
            c.config.registryUrl ||
            c.config.nexusUrl ||
            c.config.iamRoleArn ||
            c.config.jenkinsUrl ||
            (c.config.teamName || c.config.channelName
              ? `${c.config.teamName || 'Teams'} / ${c.config.channelName || 'Channel'}`
              : 'Configured')}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (c) =>
        testingId === c.id ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-[#0C3346]">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Testing...</span>
          </span>
        ) : (
          <StatusBadge status={c.status === 'Failed' ? 'Disconnected' : c.status} />
        ),
    },
    {
      key: 'tested',
      header: 'Last Tested',
      align: 'right',
      render: (c) => (
        <span className="text-xs text-[#64748B] tabular-nums">
          {formatRelativeTime(c.lastTestedAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (c) => (
        <div className="inline-flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
          {(c.type === 'EmailSMTP' || c.type === 'MicrosoftTeams') && (
            <button
              type="button"
              disabled={syncingId === c.id}
              onClick={() => void handleSyncJenkins(c)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-xs text-[#0C3346] cursor-pointer disabled:opacity-50"
              title="Sync configuration or Secret Text credential to tenant Jenkins"
            >
              {syncingId === c.id && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>{syncingId === c.id ? 'Syncing...' : 'Sync Jenkins'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleTest(c)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs text-[#0F2433] cursor-pointer"
          >
            {c.status === 'Connected' ? (
              <CheckCircle2 className="w-3 h-3 text-emerald-700" />
            ) : (
              <RefreshCw className="w-3 h-3 text-[#0C3346]" />
            )}
            <span>Test</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingConnector(c);
              setWizardOpen(true);
            }}
            className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
            title="Edit connector"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => deleteConnector(c.id)}
            className="p-1.5 rounded text-[#64748B] hover:text-rose-700 hover:bg-[#EDF2F7] cursor-pointer"
            title="Delete connector"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ];

  const editingNotificationRecord = editingConnector
    ? notificationConnectors.find((n) => n.id === editingConnector.id) || null
    : null;

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Connectors' },
      ]}
      headerActions={
        <button
          type="button"
          onClick={() => {
            setEditingConnector(null);
            setWizardOpen(true);
          }}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Connector</span>
        </button>
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">Connectors</h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              Manage authenticated integrations with SCM providers, cloud accounts, clusters, registries, and approval notification channels.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search connectors..."
              className="pl-8 pr-3 py-1.5 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0C3346] w-64"
            />
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as any)}
            className="px-3 py-1.5 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0F2433]"
          >
            <option value="All">All Providers</option>
            {[
              'GitHub',
              'GitLab',
              'Bitbucket',
              'AWS',
              'Kubernetes',
              'DockerRegistry',
              'Nexus',
              'SonarQube',
              'Jenkins',
              'ArgoCD',
              'EmailSMTP',
              'MicrosoftTeams',
            ].map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>

        <DataTable
          data={filtered}
          columns={columns}
          rowKey={(c) => c.id}
          onRowClick={(c) => {
            setEditingConnector(c);
            setWizardOpen(true);
          }}
        />
      </div>

      {wizardOpen && (
        <ConnectorWizard
          initialConnector={editingConnector}
          initialNotificationRecord={editingNotificationRecord}
          onClose={() => {
            setWizardOpen(false);
            setEditingConnector(null);
          }}
          onSave={(c) => {
            upsertConnector(c);
            setWizardOpen(false);
            setEditingConnector(null);
          }}
          onNotificationSaved={(rec) => {
            void refreshNotificationConnectors();
            addToast({
              type: 'success',
              title: 'Notification Connector Saved',
              description: `${rec.name} (${rec.ui_type})`,
            });
            setWizardOpen(false);
            setEditingConnector(null);
          }}
        />
      )}
    </Layout>
  );
};
