import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  LayoutGrid,
  LayoutTemplate,
  Layers,
  Link2,
  List,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { DataTable, DataTableColumn } from '../../components/DataTable';
import {
  HealthStatusIndicator,
  SyncStatusIndicator,
} from '../../components/cd/GitOpsStatusBadge';
import {
  CreateApplicationWizard,
  WizardEntryMethod,
} from '../../components/cd/CreateApplicationWizard';
import { CiToCdIntegrationModal } from '../../components/cd/CiToCdIntegrationModal';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';
import { cdApi } from '../../services/gitops/cdApi';
import { GitOpsApplication } from '../../types/gitops';
import { formatRelativeTime } from '../../utils/formatters';

export const GitOpsApplicationsPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { addToast } = useApp();
  const { gitops, syncApplication, refreshApplication, refreshGitOpsData } = useGitOps();

  const [viewMode, setViewMode] = useState<'cards' | 'table' | 'grouped'>('cards');
  const [search, setSearch] = useState('');
  const [projectFilter, setProjectFilter] = useState('all');
  const [envFilter, setEnvFilter] = useState('all');
  const [healthFilter, setHealthFilter] = useState('all');
  const [syncFilter, setSyncFilter] = useState('all');

  const [createOpen, setCreateOpen] = useState(false);
  const [wizardMethod, setWizardMethod] = useState<WizardEntryMethod>('repo');
  const [prereqModalOpen, setPrereqModalOpen] = useState(false);
  const [ciToCdOpen, setCiToCdOpen] = useState(false);

  // Multi-select & Bulk Actions
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Safe Cascade vs Non-Cascade Delete Modal
  const [deleteTarget, setDeleteTarget] = useState<GitOpsApplication | null>(null);
  const [deletePreview, setDeletePreview] = useState<{
    managedByApplicationSet: boolean;
    resourceCount: number;
    resources: { kind: string; name: string; namespace: string }[];
  } | null>(null);
  const [deleteCascade, setDeleteCascade] = useState(true);
  const [propagationPolicy, setPropagationPolicy] = useState<'foreground' | 'background' | 'orphan'>('foreground');
  const [deleting, setDeleting] = useState(false);

  const hasRepo = gitops.repositories.length > 0;
  const hasCluster = gitops.clusters.length > 0;
  const hasEnv = gitops.environments.length > 0;
  const prerequisitesMet = hasRepo && hasCluster && hasEnv;

  const handleAttemptCreate = (method: WizardEntryMethod = 'repo') => {
    setWizardMethod(method);
    if (!prerequisitesMet) {
      setPrereqModalOpen(true);
      return;
    }
    setCreateOpen(true);
  };

  useEffect(() => {
    const action = searchParams.get('action');
    if (action === 'create') {
      const methodParam = (searchParams.get('method') as WizardEntryMethod) || 'repo';
      setWizardMethod(methodParam);
      if (prerequisitesMet) {
        setCreateOpen(true);
      } else {
        setPrereqModalOpen(true);
      }
      setSearchParams({}, { replace: true });
    }
  }, [prerequisitesMet, searchParams, setSearchParams]);

  const filteredApps = useMemo(() => {
    const q = search.trim().toLowerCase();
    return gitops.applications.filter((app) => {
      if (projectFilter !== 'all' && app.projectId !== projectFilter) return false;
      if (envFilter !== 'all' && app.environmentId !== envFilter) return false;
      if (healthFilter !== 'all' && app.healthStatus !== healthFilter) return false;
      if (syncFilter !== 'all' && app.syncStatus !== syncFilter) return false;
      if (!q) return true;
      return (
        app.name.toLowerCase().includes(q) ||
        app.microserviceGroup.toLowerCase().includes(q) ||
        app.namespace.toLowerCase().includes(q)
      );
    });
  }, [envFilter, gitops.applications, healthFilter, projectFilter, search, syncFilter]);

  const groupedByMicroservice = useMemo(() => {
    const map = new Map<string, GitOpsApplication[]>();
    for (const app of filteredApps) {
      const key = app.microserviceGroup || app.name;
      const list = map.get(key) || [];
      list.push(app);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [filteredApps]);

  const toggleSelect = (appId: string) => {
    setSelectedIds((prev) =>
      prev.includes(appId) ? prev.filter((id) => id !== appId) : [...prev, appId]
    );
  };

  const handleBulkAction = async (action: 'sync' | 'refresh' | 'delete', cascade = true) => {
    if (selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await cdApi.bulkApplicationAction({
        applicationIds: selectedIds,
        action,
        cascade,
      });
      const succeeded = res.results.filter((r) => r.status !== 'error').length;
      const failed = res.results.length - succeeded;
      addToast({
        type: failed > 0 ? 'error' : 'success',
        title: `Bulk ${action} completed`,
        description: `${succeeded} succeeded${failed > 0 ? `, ${failed} blocked/failed` : ''}.`,
      });
      setSelectedIds([]);
      await refreshGitOpsData();
    } catch (err: any) {
      addToast({
        type: 'error',
        title: `Bulk ${action} failed`,
        description: err?.message || 'Operation failed.',
      });
    } finally {
      setBulkBusy(false);
    }
  };

  const openDeleteModal = async (app: GitOpsApplication) => {
    setDeleteTarget(app);
    setDeleteCascade(true);
    setPropagationPolicy('foreground');
    setDeletePreview(null);
    try {
      const preview = await cdApi.getDeletePreview(app.id);
      setDeletePreview(preview);
    } catch {
      setDeletePreview({
        managedByApplicationSet: Boolean(app.managedByApplicationSetId),
        resourceCount: app.resources?.length || 0,
        resources: (app.resources || []).map((r) => ({
          kind: r.kind,
          name: r.name,
          namespace: r.namespace,
        })),
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await cdApi.deleteApplication(deleteTarget.id, deleteCascade, propagationPolicy);
      addToast({
        type: 'info',
        title: 'Application Deleted',
        description: deleteCascade
          ? `${deleteTarget.name} and child Kubernetes resources deleted (${propagationPolicy}).`
          : `${deleteTarget.name} deleted non-cascading (Kubernetes workloads retained).`,
      });
      setDeleteTarget(null);
      await refreshGitOpsData();
    } catch (err: any) {
      addToast({ type: 'error', title: 'Delete Failed', description: err?.message || 'Error' });
    } finally {
      setDeleting(false);
    }
  };

  const columns: DataTableColumn<GitOpsApplication>[] = [
    {
      key: 'select',
      header: '',
      render: (a) => (
        <input
          type="checkbox"
          checked={selectedIds.includes(a.id)}
          onClick={(e) => e.stopPropagation()}
          onChange={() => toggleSelect(a.id)}
        />
      ),
    },
    {
      key: 'name',
      header: 'Application',
      sortable: true,
      sortValue: (a) => a.name,
      render: (a) => (
        <div>
          <div className="font-semibold text-[#0C3346]">{a.name}</div>
          <div className="text-[11px] text-[#64748B] mt-0.5">
            {a.sourceType}
            {a.managedByApplicationSetName ? ` · AppSet: ${a.managedByApplicationSetName}` : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'env',
      header: 'Environment & Cluster',
      render: (a) => {
        const env = gitops.environments.find((e) => e.id === a.environmentId);
        const cl = gitops.clusters.find((c) => c.id === a.clusterId);
        return (
          <div>
            <div className="text-xs text-[#0F2433]">{env?.name || '—'}</div>
            <div className="text-[11px] font-mono text-[#64748B]">
              {cl?.name || '—'} / {a.namespace}
            </div>
          </div>
        );
      },
    },
    {
      key: 'health',
      header: 'Health',
      render: (a) => <HealthStatusIndicator status={a.healthStatus} />,
    },
    {
      key: 'sync',
      header: 'Sync',
      render: (a) => <SyncStatusIndicator status={a.syncStatus} />,
    },
    {
      key: 'rev',
      header: 'Revision',
      render: (a) => (
        <span className="font-mono text-xs text-[#0F2433] tabular-nums">{a.currentRevision}</span>
      ),
    },
    {
      key: 'synced',
      header: 'Last Synced',
      render: (a) => (
        <span className="text-xs text-[#64748B] tabular-nums">
          {formatRelativeTime(a.lastSyncedAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (a) => (
        <div className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={() => syncApplication(a.id)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] font-medium text-[#0C3346] cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Sync</span>
          </button>
          <button
            type="button"
            onClick={() => void openDeleteModal(a)}
            className="p-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:text-rose-700 text-[#64748B] cursor-pointer"
            title="Delete Application"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ];

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'Applications' }]}
      headerActions={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/cd')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Overview</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/cd/templates')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            <LayoutTemplate className="w-3.5 h-3.5 text-[#0C3346]" />
            <span>Templates</span>
          </button>
          <button
            type="button"
            onClick={() => handleAttemptCreate('builder')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0C3346] cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Visual Builder</span>
          </button>
          {gitops.applications.length > 0 && (
            <button
              type="button"
              onClick={() => setCiToCdOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
            >
              <Link2 className="w-3.5 h-3.5 text-[#0C3346]" />
              <span>CI-to-CD Linking</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => handleAttemptCreate('repo')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Application</span>
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {gitops.applications.length === 0 ? (
          <div className="rounded-lg border border-[#CBD5E1] bg-white px-6 py-14 text-center space-y-3">
            <div className="w-11 h-11 rounded-full bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center mx-auto">
              <Layers className="w-5 h-5 text-[#0C3346]" />
            </div>
            <h2 className="text-base font-semibold text-[#0C3346]">No GitOps applications yet</h2>
            <p className="text-xs text-[#475569] max-w-md mx-auto">
              Create your first GitOps application from a Git/Helm repository, a CD deployment template, the visual manifest builder, or Argo YAML.
            </p>
            <div className="pt-2 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => handleAttemptCreate('repo')}
                className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
              >
                Create Application
              </button>
              <button
                type="button"
                onClick={() => navigate('/cd/templates')}
                className="px-4 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] text-xs font-medium text-[#0F2433] cursor-pointer"
              >
                Browse 14 CD Templates
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Bulk Actions Bar */}
            {selectedIds.length > 0 && (
              <div className="rounded-lg border border-[#0C3346]/40 bg-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-3">
                  <span className="font-semibold text-[#0C3346]">
                    {selectedIds.length} application(s) selected
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className="text-[#64748B] hover:text-[#0C3346] cursor-pointer"
                  >
                    Clear selection
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleBulkAction('refresh')}
                    className="px-3 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] hover:text-[#0C3346] cursor-pointer disabled:opacity-50"
                  >
                    Bulk Refresh
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleBulkAction('sync')}
                    className="px-3 py-1 rounded bg-[#0C3346] hover:bg-[#134760] text-white font-semibold cursor-pointer disabled:opacity-50"
                  >
                    Bulk Sync
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleBulkAction('delete', false)}
                    className="px-3 py-1 rounded border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-50 cursor-pointer disabled:opacity-50"
                  >
                    Bulk Delete (Non-Cascade)
                  </button>
                </div>
              </div>
            )}

            {/* Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search applications or namespaces..."
                    className="pl-9 pr-3 py-2 w-64 rounded-md border border-[#CBD5E1] bg-white text-xs text-[#0C3346] placeholder-[#94A3B8]"
                  />
                </div>

                <select
                  value={projectFilter}
                  onChange={(e) => setProjectFilter(e.target.value)}
                  className="rounded-md border border-[#CBD5E1] bg-white px-2.5 py-2 text-xs text-[#0C3346]"
                >
                  <option value="all">All Projects</option>
                  {gitops.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  {gitops.applications.some((a) => a.projectId === 'default') && (
                    <option value="default">default</option>
                  )}
                </select>

                <select
                  value={envFilter}
                  onChange={(e) => setEnvFilter(e.target.value)}
                  className="rounded-md border border-[#CBD5E1] bg-white px-2.5 py-2 text-xs text-[#0C3346]"
                >
                  <option value="all">All Environments</option>
                  {gitops.environments.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>

                <select
                  value={healthFilter}
                  onChange={(e) => setHealthFilter(e.target.value)}
                  className="rounded-md border border-[#CBD5E1] bg-white px-2.5 py-2 text-xs text-[#0C3346]"
                >
                  <option value="all">All Health</option>
                  <option value="Healthy">Healthy</option>
                  <option value="Progressing">Progressing</option>
                  <option value="Degraded">Degraded</option>
                </select>

                <select
                  value={syncFilter}
                  onChange={(e) => setSyncFilter(e.target.value)}
                  className="rounded-md border border-[#CBD5E1] bg-white px-2.5 py-2 text-xs text-[#0C3346]"
                >
                  <option value="all">All Sync</option>
                  <option value="Synced">Synced</option>
                  <option value="OutOfSync">OutOfSync</option>
                </select>
              </div>

              <div className="flex items-center rounded-md border border-[#CBD5E1] bg-white p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode('cards')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded cursor-pointer ${
                    viewMode === 'cards' ? 'bg-[#F8FAFC] text-[#0C3346] font-medium' : 'text-[#64748B]'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span>Cards</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded cursor-pointer ${
                    viewMode === 'table' ? 'bg-[#F8FAFC] text-[#0C3346] font-medium' : 'text-[#64748B]'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  <span>Table</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('grouped')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded cursor-pointer ${
                    viewMode === 'grouped'
                      ? 'bg-[#F8FAFC] text-[#0C3346] font-medium'
                      : 'text-[#64748B]'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Grouped</span>
                </button>
              </div>
            </div>

            {filteredApps.length === 0 ? (
              <div className="rounded-lg border border-[#CBD5E1] bg-white px-6 py-12 text-center space-y-3">
                <div className="text-sm font-semibold text-[#0C3346]">No applications match the active filters</div>
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setProjectFilter('all');
                    setEnvFilter('all');
                    setHealthFilter('all');
                    setSyncFilter('all');
                  }}
                  className="px-3.5 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
                >
                  Clear Filters
                </button>
              </div>
            ) : (
              <>
                {viewMode === 'cards' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {filteredApps.map((app) => {
                      const env = gitops.environments.find((e) => e.id === app.environmentId);
                      const cl = gitops.clusters.find((c) => c.id === app.clusterId);
                      const isChecked = selectedIds.includes(app.id);
                      return (
                        <div
                          key={app.id}
                          onClick={() => navigate(`/cd/applications/${app.id}`)}
                          className={`rounded-lg border p-4 space-y-3 cursor-pointer transition-colors ${
                            isChecked
                              ? 'border-[#0C3346] bg-white'
                              : 'border-[#CBD5E1] bg-white hover:border-[#9EB5C9]'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-start gap-2.5 min-w-0">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onClick={(e) => e.stopPropagation()}
                                onChange={() => toggleSelect(app.id)}
                                className="mt-1 cursor-pointer"
                              />
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-[#0C3346] truncate">{app.name}</div>
                                <div className="text-[11px] text-[#64748B] mt-0.5 truncate">
                                  {env?.name || '—'} · {cl?.name || '—'}
                                </div>
                              </div>
                            </div>
                            <span className="text-[11px] font-mono text-[#0C3346] shrink-0">
                              {app.sourceType}
                            </span>
                          </div>

                          <p className="text-xs text-[#475569] line-clamp-2">
                            {app.description || 'GitOps application managed by tenant Argo CD.'}
                          </p>

                          <div className="flex items-center justify-between pt-2 border-t border-[#DCE4EC]">
                            <HealthStatusIndicator status={app.healthStatus} />
                            <SyncStatusIndicator status={app.syncStatus} />
                          </div>

                          <div className="flex items-center justify-between text-[11px] text-[#64748B] pt-1">
                            <span className="font-mono truncate">
                              ns: {app.namespace} · rev: {app.currentRevision}
                            </span>
                            <div
                              className="flex items-center gap-1.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => refreshApplication(app.id)}
                                className="px-2 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:text-[#0C3346] text-[#475569] cursor-pointer"
                              >
                                Refresh
                              </button>
                              <button
                                type="button"
                                onClick={() => syncApplication(app.id)}
                                className="px-2.5 py-1 rounded bg-[#EBF2F7] border border-[#0C3346]/40 hover:bg-[#EBF2F7] text-[#0C3346] font-medium cursor-pointer"
                              >
                                Sync
                              </button>
                              <button
                                type="button"
                                onClick={() => void openDeleteModal(app)}
                                className="p-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:text-rose-700 text-[#64748B] cursor-pointer"
                                title="Delete"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {viewMode === 'table' && (
                  <DataTable
                    data={filteredApps}
                    columns={columns}
                    rowKey={(a) => a.id}
                    onRowClick={(a) => navigate(`/cd/applications/${a.id}`)}
                    emptyTitle="No GitOps applications yet"
                    emptyDescription="Create your first GitOps application."
                  />
                )}

                {viewMode === 'grouped' && (
                  <div className="space-y-4">
                    {groupedByMicroservice.map(([group, apps]) => (
                      <div
                        key={group}
                        className="rounded-lg border border-[#CBD5E1] bg-white overflow-hidden"
                      >
                        <div className="px-4 py-3 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
                          <div className="text-xs font-bold text-[#0C3346]">
                            Microservice: <span className="text-[#0C3346] font-mono">{group}</span>
                          </div>
                          <span className="text-[11px] text-[#64748B] tabular-nums">
                            {apps.length} environment deployment{apps.length === 1 ? '' : 's'}
                          </span>
                        </div>
                        <div className="divide-y divide-[#DCE4EC]">
                          {apps.map((app) => {
                            const env = gitops.environments.find((e) => e.id === app.environmentId);
                            const cl = gitops.clusters.find((c) => c.id === app.clusterId);
                            return (
                              <div
                                key={app.id}
                                onClick={() => navigate(`/cd/applications/${app.id}`)}
                                className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-[#EDF2F7] cursor-pointer"
                              >
                                <div className="flex items-center gap-2.5">
                                  <input
                                    type="checkbox"
                                    checked={selectedIds.includes(app.id)}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={() => toggleSelect(app.id)}
                                  />
                                  <div>
                                    <div className="text-xs font-semibold text-[#0C3346]">
                                      {env?.name || 'Env'} · <span className="text-[#0C3346]">{app.name}</span>
                                    </div>
                                    <div className="text-[11px] font-mono text-[#64748B] mt-0.5">
                                      {cl?.name || '—'} / {app.namespace} · rev {app.currentRevision}
                                    </div>
                                  </div>
                                </div>
                                <div className="flex items-center gap-3">
                                  <HealthStatusIndicator status={app.healthStatus} />
                                  <SyncStatusIndicator status={app.syncStatus} />
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      syncApplication(app.id);
                                    }}
                                    className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[11px] text-[#0C3346] cursor-pointer"
                                  >
                                    Sync
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>

      {/* Prerequisites Required Modal */}
      {prereqModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-lg rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0" />
                <div>
                  <h3 className="text-sm font-bold text-[#0C3346]">
                    Complete Prerequisites Before Creating an Application
                  </h3>
                  <p className="text-xs text-[#475569] mt-0.5">
                    A GitOps application requires a repository, a Kubernetes cluster, and an environment.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPrereqModalOpen(false)}
                className="p-1 text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs">
              {[
                {
                  done: hasRepo,
                  label: '1. Connect a Repository',
                  to: '/cd/repositories?action=create',
                  cta: 'Connect Repository',
                },
                {
                  done: hasCluster,
                  label: '2. Register a Kubernetes Cluster',
                  to: '/cd/clusters?action=create',
                  cta: 'Register Cluster',
                },
                {
                  done: hasEnv,
                  label: '3. Create an Environment',
                  to: '/cd/environments?action=create',
                  cta: 'Create Environment',
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3.5 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2">
                    <CheckCircle2
                      className={`w-4 h-4 shrink-0 ${
                        item.done ? 'text-emerald-700' : 'text-[#64748B]'
                      }`}
                    />
                    <span className={item.done ? 'text-[#475569]' : 'text-[#0C3346] font-medium'}>
                      {item.label}
                    </span>
                  </div>
                  {item.done ? (
                    <span className="text-[11px] text-emerald-700">Completed</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setPrereqModalOpen(false);
                        navigate(item.to);
                      }}
                      className="px-2.5 py-1 rounded bg-[#0C3346] hover:bg-[#134760] text-white text-[11px] font-semibold cursor-pointer"
                    >
                      {item.cta}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Safe Cascade vs Non-Cascade Delete Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-lg rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0C3346]">
                Delete Application · {deleteTarget.name}
              </h3>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {deletePreview?.managedByApplicationSet && (
              <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
                <strong>ApplicationSet Warning:</strong> This application is managed by an ApplicationSet and may be recreated automatically unless detached from the generator.
              </div>
            )}

            <div className="space-y-2.5 text-xs">
              <label className="flex items-start gap-2.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] p-3 cursor-pointer">
                <input
                  type="radio"
                  name="cascadeMode"
                  checked={deleteCascade}
                  onChange={() => setDeleteCascade(true)}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-semibold text-[#0C3346]">
                    Cascade Delete (Delete Argo CD App + {deletePreview?.resourceCount ?? '...'} K8s Resources)
                  </div>
                  <div className="text-[11px] text-[#64748B]">
                    Removes the Application and deletes managed Kubernetes Deployments, Services, Pods, and Ingresses.
                  </div>
                </div>
              </label>
              <label className="flex items-start gap-2.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] p-3 cursor-pointer">
                <input
                  type="radio"
                  name="cascadeMode"
                  checked={!deleteCascade}
                  onChange={() => setDeleteCascade(false)}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-semibold text-[#0C3346]">Non-Cascade Delete (Orphan Workloads)</div>
                  <div className="text-[11px] text-[#64748B]">
                    Removes only the Argo CD Application definition; running cluster workloads remain untouched.
                  </div>
                </div>
              </label>

              {deleteCascade && (
                <div>
                  <label className="block text-[11px] text-[#64748B] mb-1">Propagation Policy</label>
                  <select
                    value={propagationPolicy}
                    onChange={(e) => setPropagationPolicy(e.target.value as any)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#0C3346]"
                  >
                    <option value="foreground">foreground (wait for child resources first)</option>
                    <option value="background">background (async garbage collection)</option>
                    <option value="orphan">orphan</option>
                  </select>
                </div>
              )}
            </div>

            {deletePreview && deletePreview.resources.length > 0 && (
              <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-2.5 max-h-32 overflow-y-auto space-y-1 text-[11px] font-mono text-[#0F2433]">
                {deletePreview.resources.slice(0, 15).map((r, i) => (
                  <div key={i}>
                    {r.kind}/{r.name} ({r.namespace || deleteTarget.namespace})
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-3.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Delete Application</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <CreateApplicationWizard
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        initialEntryMethod={wizardMethod}
      />
      <CiToCdIntegrationModal open={ciToCdOpen} onClose={() => setCiToCdOpen(false)} />
    </Layout>
  );
};
