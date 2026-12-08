import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BookTemplate,
  ChevronDown,
  Columns3,
  Copy,
  Edit3,
  Filter,
  FolderInput,
  GitBranch,
  MoreVertical,
  Play,
  Plus,
  Search,
  Server,
  Trash2,
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { DataTable, DataTableColumn } from '../components/DataTable';
import { StatusBadge } from '../components/StatusBadge';
import { useApp } from '../context/AppContext';
import { APPLICATION_TYPE_METADATA } from '../data/stepCatalog';
import { ApplicationType, ExecutionStatus, Pipeline, PipelineExecution } from '../types/cicd';
import { formatDuration, formatRelativeTime, shortCommit } from '../utils/formatters';
import { pipelineToYaml } from '../utils/yamlSync';

const ALL_COLUMNS = [
  { key: 'name', label: 'Pipeline Name' },
  { key: 'description', label: 'Description' },
  { key: 'store', label: 'Store' },
  { key: 'status', label: 'Execution Status' },
  { key: 'recent', label: 'Recent Executions' },
  { key: 'created', label: 'Created' },
  { key: 'updated', label: 'Last Updated' },
  { key: 'actions', label: 'Actions' },
];

export const PipelinesPage: React.FC = () => {
  const {
    state,
    activeProject,
    setCreateWizardOpen,
    openRunModal,
    deletePipeline,
    clonePipeline,
    updatePipeline,
    addToast,
  } = useApp();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<'pipelines' | 'executions'>('pipelines');
  const [search, setSearch] = useState('');
  const [storeFilter, setStoreFilter] = useState<'All' | 'Inline' | 'Git'>('All');
  const [workloadFilter, setWorkloadFilter] = useState<'All' | ApplicationType>('All');
  const [statusFilter, setStatusFilter] = useState<'All' | ExecutionStatus>('All');
  const [sortBy, setSortBy] = useState<'lastExecuted' | 'name' | 'updated'>('lastExecuted');
  const [filterOpen, setFilterOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [moveTargetPipeline, setMoveTargetPipeline] = useState<Pipeline | null>(null);
  const [moveProjectId, setMoveProjectId] = useState('');
  const [visibleCols, setVisibleCols] = useState<string[]>(ALL_COLUMNS.map((c) => c.key));

  const projectPipelines = useMemo(
    () => state.pipelines.filter((p) => p.projectId === activeProject.id),
    [activeProject.id, state.pipelines]
  );

  const getPipelineExecutions = (pipelineId: string) =>
    state.executions
      .filter((e) => e.pipelineId === pipelineId)
      .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());

  const filteredPipelines = useMemo(() => {
    return projectPipelines
      .filter((p) => {
        const q = search.trim().toLowerCase();
        const matchesSearch =
          !q ||
          p.name.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q));
        const matchesStore = storeFilter === 'All' || p.store === storeFilter;
        const matchesWorkload =
          workloadFilter === 'All' || (p.applicationType || 'WebApplication') === workloadFilter;
        const latestExec = getPipelineExecutions(p.id)[0];
        const matchesStatus =
          statusFilter === 'All' || (latestExec && latestExec.status === statusFilter);
        return matchesSearch && matchesStore && matchesWorkload && matchesStatus;
      })
      .sort((a, b) => {
        if (sortBy === 'name') return a.name.localeCompare(b.name);
        if (sortBy === 'updated')
          return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
        const ea = getPipelineExecutions(a.id)[0];
        const eb = getPipelineExecutions(b.id)[0];
        const ta = ea ? new Date(ea.startedAt).getTime() : 0;
        const tb = eb ? new Date(eb.startedAt).getTime() : 0;
        return tb - ta;
      });
  }, [projectPipelines, search, sortBy, statusFilter, storeFilter, workloadFilter, state.executions]);

  const projectExecutions = useMemo(
    () =>
      state.executions
        .filter((e) => e.projectId === activeProject.id)
        .filter((e) => {
          const q = search.trim().toLowerCase();
          return (
            !q ||
            e.pipelineName.toLowerCase().includes(q) ||
            e.branch.toLowerCase().includes(q) ||
            String(e.executionNumber).includes(q)
          );
        }),
    [activeProject.id, search, state.executions]
  );

  const toggleColumn = (key: string) => {
    if (key === 'name' || key === 'actions') return;
    setVisibleCols((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const columns: DataTableColumn<Pipeline>[] = [
    {
      key: 'name',
      header: 'Pipeline Name',
      sortable: true,
      sortValue: (p) => p.name,
      render: (p) => {
        const workloadLabel =
          APPLICATION_TYPE_METADATA[p.applicationType || 'WebApplication'].shortLabel;
        return (
          <div className="min-w-[180px]">
            <div className="font-semibold text-[#0F2433] hover:text-[#0C3346] transition-colors">
              {p.name}
            </div>
            <div className="text-[11px] text-[#64748B] mt-0.5 truncate">
              <span className="text-[#0C3346]">{workloadLabel}</span>
              {p.multibranchConfig ? (
                <span>
                  {' '}
                  · Multibranch ({p.multibranchConfig.selectedBranches.length} branches)
                </span>
              ) : p.singleBranch ? (
                <span> · Single Branch ({p.singleBranch})</span>
              ) : null}
              {p.tags.length > 0 && <span> · {p.tags.join(' · ')}</span>}
            </div>
          </div>
        );
      },
    },
    {
      key: 'description',
      header: 'Description',
      render: (p) => (
        <div className="max-w-xs truncate text-[#475569]" title={p.description}>
          {p.description}
        </div>
      ),
    },
    {
      key: 'store',
      header: 'Store',
      sortable: true,
      sortValue: (p) => p.store,
      render: (p) => (
        <span className="inline-flex items-center gap-1.5 text-xs text-[#0F2433] whitespace-nowrap">
          {p.store === 'Git' ? (
            <GitBranch className="w-3.5 h-3.5 text-[#0C3346]" />
          ) : (
            <Server className="w-3.5 h-3.5 text-[#64748B]" />
          )}
          <span>{p.store}</span>
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Execution Status',
      render: (p) => {
        const latest = getPipelineExecutions(p.id)[0];
        return latest ? (
          <StatusBadge status={latest.status} />
        ) : (
          <span className="text-xs text-[#64748B]">Never executed</span>
        );
      },
    },
    {
      key: 'recent',
      header: 'Recent Executions',
      render: (p) => {
        const recent = getPipelineExecutions(p.id).slice(0, 5).reverse();
        if (recent.length === 0) {
          return <span className="text-xs text-[#64748B]">—</span>;
        }
        return (
          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
            {recent.map((ex) => {
              const color =
                ex.status === 'Success'
                  ? 'bg-emerald-500'
                  : ex.status === 'Failed'
                  ? 'bg-rose-500'
                  : ex.status === 'Running'
                  ? 'bg-[#0C3346]'
                  : ex.status === 'WaitingApproval'
                  ? 'bg-amber-400'
                  : 'bg-slate-500';
              return (
                <button
                  key={ex.id}
                  type="button"
                  title={`#${ex.executionNumber} · ${ex.status} · ${ex.branch}`}
                  onClick={() => navigate(`/executions/${ex.id}`)}
                  className={`w-2.5 h-5 rounded-sm ${color} hover:opacity-80 transition-opacity cursor-pointer`}
                />
              );
            })}
          </div>
        );
      },
    },
    {
      key: 'created',
      header: 'Created',
      sortable: true,
      sortValue: (p) => new Date(p.createdAt).getTime(),
      render: (p) => (
        <span className="text-xs text-[#64748B] whitespace-nowrap tabular-nums">
          {formatRelativeTime(p.createdAt)}
        </span>
      ),
    },
    {
      key: 'updated',
      header: 'Last Updated',
      sortable: true,
      sortValue: (p) => new Date(p.updatedAt).getTime(),
      render: (p) => (
        <span className="text-xs text-[#64748B] whitespace-nowrap tabular-nums">
          {formatRelativeTime(p.updatedAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (p) => (
        <div
          className="inline-flex items-center justify-end gap-1 relative"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => openRunModal(p)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#0C3346] hover:border-[#0C3346] text-[#0C3346] hover:text-white text-xs font-medium transition-colors cursor-pointer"
            title="Run Pipeline"
          >
            <Play className="w-3 h-3" />
            <span>Run</span>
          </button>

          <button
            type="button"
            onClick={() => setOpenMenuId(openMenuId === p.id ? null : p.id)}
            className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
            aria-label="Pipeline actions"
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          {openMenuId === p.id && (
            <div className="absolute right-0 top-9 z-40 w-44 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] shadow-xl py-1 text-left">
              <button
                type="button"
                onClick={() => {
                  setOpenMenuId(null);
                  navigate(`/studio/${p.id}`);
                }}
                className="w-full px-3 py-2 text-xs text-[#0F2433] hover:bg-[#EDF2F7] flex items-center gap-2"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Edit in Studio</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpenMenuId(null);
                  openRunModal(p);
                }}
                className="w-full px-3 py-2 text-xs text-[#0F2433] hover:bg-[#EDF2F7] flex items-center gap-2"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Run</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpenMenuId(null);
                  clonePipeline(p.id);
                }}
                className="w-full px-3 py-2 text-xs text-[#0F2433] hover:bg-[#EDF2F7] flex items-center gap-2"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Clone</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(pipelineToYaml(p));
                  setOpenMenuId(null);
                  addToast({ type: 'success', title: 'YAML Copied', description: `${p.name} YAML copied to clipboard.` });
                }}
                className="w-full px-3 py-2 text-xs text-[#0F2433] hover:bg-[#EDF2F7] flex items-center gap-2"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copy YAML</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpenMenuId(null);
                  setMoveTargetPipeline(p);
                  setMoveProjectId(
                    state.projects.find((pr) => pr.id !== p.projectId)?.id || p.projectId
                  );
                }}
                className="w-full px-3 py-2 text-xs text-[#0F2433] hover:bg-[#EDF2F7] flex items-center gap-2"
              >
                <FolderInput className="w-3.5 h-3.5" />
                <span>Move to Project</span>
              </button>
              <div className="my-1 border-t border-[#CBD5E1]" />
              <button
                type="button"
                onClick={() => {
                  setOpenMenuId(null);
                  deletePipeline(p.id);
                }}
                className="w-full px-3 py-2 text-xs text-rose-700 hover:bg-rose-50 flex items-center gap-2"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            </div>
          )}
        </div>
      ),
    },
  ];

  const execColumns: DataTableColumn<PipelineExecution>[] = [
    {
      key: 'id',
      header: 'Execution',
      render: (e) => (
        <span className="font-mono font-semibold text-[#0C3346] tabular-nums">
          #{e.executionNumber}
        </span>
      ),
    },
    {
      key: 'pipeline',
      header: 'Pipeline',
      render: (e) => <span className="font-medium text-[#0C3346]">{e.pipelineName}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (e) => <StatusBadge status={e.status} />,
    },
    {
      key: 'branch',
      header: 'Branch & Commit',
      render: (e) => (
        <div className="font-mono text-xs text-[#0F2433]">
          <span>{e.branch}</span>
          <span className="text-[#64748B]"> · {shortCommit(e.commitId)}</span>
        </div>
      ),
    },
    {
      key: 'triggered',
      header: 'Triggered By',
      render: (e) => (
        <div className="text-xs">
          <span className="text-[#0F2433]">{e.triggeredBy}</span>
          <span className="text-[#64748B]"> · {e.triggerType}</span>
        </div>
      ),
    },
    {
      key: 'duration',
      header: 'Duration',
      align: 'right',
      render: (e) => (
        <span className="font-mono tabular-nums text-[#475569]">
          {formatDuration(e.durationMs)}
        </span>
      ),
    },
    {
      key: 'started',
      header: 'Started',
      align: 'right',
      render: (e) => (
        <span className="text-xs text-[#64748B] tabular-nums">
          {formatRelativeTime(e.startedAt)}
        </span>
      ),
    },
  ];

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Pipelines' },
      ]}
    >
      <div className="space-y-5">
        {/* Page Header + Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">Pipelines</h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              Author, govern, and execute CI/CD pipelines across {activeProject.name}.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => navigate('/stage-templates')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] transition-colors cursor-pointer"
            >
              <BookTemplate className="w-3.5 h-3.5 text-[#0C3346]" />
              <span>Stage Template Library</span>
            </button>

            <button
              type="button"
              onClick={() => setCreateWizardOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create Pipeline</span>
            </button>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="border-b border-[#DCE4EC] flex items-center gap-6">
          <button
            type="button"
            onClick={() => setActiveTab('pipelines')}
            className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === 'pipelines'
                ? 'border-[#0C3346] text-[#0C3346]'
                : 'border-transparent text-[#64748B] hover:text-[#0C3346]'
            }`}
          >
            Pipelines ({projectPipelines.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('executions')}
            className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === 'executions'
                ? 'border-[#0C3346] text-[#0C3346]'
                : 'border-transparent text-[#64748B] hover:text-[#0C3346]'
            }`}
          >
            Executions ({projectExecutions.length})
          </button>
        </div>

        {/* Filter & Search Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={
                  activeTab === 'pipelines'
                    ? 'Search pipelines, tags, descriptions...'
                    : 'Search executions, branches, IDs...'
                }
                className="pl-8 pr-3 py-1.5 rounded-md bg-white border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] w-72"
              />
            </div>

            {activeTab === 'pipelines' && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setFilterOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
                >
                  <Filter className="w-3.5 h-3.5 text-[#64748B]" />
                  <span>Add Filter</span>
                  {(storeFilter !== 'All' || workloadFilter !== 'All' || statusFilter !== 'All') && (
                    <span className="text-[#0C3346]">· Active</span>
                  )}
                  <ChevronDown className="w-3.5 h-3.5 text-[#64748B]" />
                </button>

                {filterOpen && (
                  <div className="absolute left-0 top-9 z-30 w-64 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] shadow-xl p-3 space-y-3">
                    <div>
                      <label className="block text-[11px] font-medium text-[#64748B] mb-1">
                        Workload Type
                      </label>
                      <select
                        value={workloadFilter}
                        onChange={(e) => setWorkloadFilter(e.target.value as any)}
                        className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                      >
                        <option value="All">All Workloads</option>
                        <option value="WebApplication">Web Application</option>
                        <option value="LLMApplication">LLM Application</option>
                        <option value="MLApplication">ML Application</option>
                        <option value="Infrastructure">Infrastructure</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[#64748B] mb-1">
                        Store Type
                      </label>
                      <select
                        value={storeFilter}
                        onChange={(e) => setStoreFilter(e.target.value as any)}
                        className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                      >
                        <option value="All">All Stores</option>
                        <option value="Inline">Inline</option>
                        <option value="Git">Git Repository</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[#64748B] mb-1">
                        Last Execution Status
                      </label>
                      <select
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value as any)}
                        className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                      >
                        <option value="All">All Statuses</option>
                        <option value="Success">Success</option>
                        <option value="Failed">Failed</option>
                        <option value="Running">Running</option>
                        <option value="Aborted">Aborted</option>
                      </select>
                    </div>
                    <div className="flex justify-between pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setWorkloadFilter('All');
                          setStoreFilter('All');
                          setStatusFilter('All');
                        }}
                        className="text-xs text-[#64748B] hover:text-[#0C3346]"
                      >
                        Reset
                      </button>
                      <button
                        type="button"
                        onClick={() => setFilterOpen(false)}
                        className="text-xs font-semibold text-[#0C3346]"
                      >
                        Done
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {activeTab === 'pipelines' && (
            <div className="flex items-center gap-2.5">
              <div className="flex items-center gap-1.5 text-xs text-[#64748B]">
                <span>Sort:</span>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as any)}
                  className="px-2.5 py-1.5 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0F2433]"
                >
                  <option value="lastExecuted">Last Executed</option>
                  <option value="updated">Last Updated</option>
                  <option value="name">Pipeline Name</option>
                </select>
              </div>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setColumnsOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
                >
                  <Columns3 className="w-3.5 h-3.5 text-[#64748B]" />
                  <span>Columns</span>
                </button>

                {columnsOpen && (
                  <div className="absolute right-0 top-9 z-30 w-52 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] shadow-xl p-2.5 space-y-1">
                    {ALL_COLUMNS.map((c) => (
                      <label
                        key={c.key}
                        className="flex items-center gap-2 px-2 py-1 rounded hover:bg-[#EDF2F7] text-xs text-[#0F2433] cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={visibleCols.includes(c.key)}
                          disabled={c.key === 'name' || c.key === 'actions'}
                          onChange={() => toggleColumn(c.key)}
                        />
                        <span>{c.label}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Table */}
        {activeTab === 'pipelines' ? (
          <DataTable
            data={filteredPipelines}
            columns={columns}
            visibleColumnKeys={visibleCols}
            rowKey={(p) => p.id}
            onRowClick={(p) => navigate(`/studio/${p.id}`)}
            emptyTitle="No pipelines in this project yet"
            emptyDescription="Create your first CI/CD pipeline using our templates or blank visual canvas."
            emptyAction={
              <button
                type="button"
                onClick={() => setCreateWizardOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Create Pipeline</span>
              </button>
            }
          />
        ) : (
          <DataTable
            data={projectExecutions}
            columns={execColumns}
            rowKey={(e) => e.id}
            onRowClick={(e) => navigate(`/executions/${e.id}`)}
            emptyTitle="No pipeline executions found"
            emptyDescription="Run any pipeline to inspect live step timelines and console logs."
          />
        )}
      </div>

      {/* Move Pipeline Modal */}
      {moveTargetPipeline && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#CBD5E1] bg-white p-6 space-y-4">
            <h3 className="text-sm font-semibold text-[#0C3346]">
              Move "{moveTargetPipeline.name}" to Project
            </h3>
            <select
              value={moveProjectId}
              onChange={(e) => setMoveProjectId(e.target.value)}
              className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
            >
              {state.projects.map((proj) => (
                <option key={proj.id} value={proj.id}>
                  {proj.name}
                </option>
              ))}
            </select>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMoveTargetPipeline(null)}
                className="px-3.5 py-2 rounded-md border border-[#CBD5E1] text-xs text-[#0F2433]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  updatePipeline({ ...moveTargetPipeline, projectId: moveProjectId });
                  addToast({ type: 'success', title: 'Pipeline Moved' });
                  setMoveTargetPipeline(null);
                }}
                className="px-4 py-2 rounded-md bg-[#0C3346] text-xs font-semibold text-white"
              >
                Move Pipeline
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
};
