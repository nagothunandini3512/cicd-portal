import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Eye, Layers, Loader2, Plus, Trash2, X } from 'lucide-react';
import { Layout } from '../../components/Layout';
import {
  HealthStatusIndicator,
  SyncStatusIndicator,
} from '../../components/cd/GitOpsStatusBadge';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';
import { cdApi } from '../../services/gitops/cdApi';
import {
  ApplicationSetGeneratorType,
  GitOpsApplicationSet,
} from '../../types/gitops';
import {
  DEFAULT_AUTO_SYNC_POLICY,
  DEFAULT_MANUAL_SYNC_POLICY,
} from '../../services/gitops/gitopsSeedData';
import { generateArgoApplicationSetYaml } from '../../services/gitops/argoYamlGenerator';
import { createId } from '../../utils/formatters';

export const GitOpsApplicationSetsPage: React.FC = () => {
  const navigate = useNavigate();
  const { addToast } = useApp();
  const { gitops, upsertApplicationSet, deleteApplicationSet, refreshGitOpsData } = useGitOps();

  const [selectedId, setSelectedId] = useState(gitops.applicationSets[0]?.id || '');
  const [modalOpen, setModalOpen] = useState(false);

  // Create Form State
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState(gitops.projects[0]?.id || 'default');
  const [generatorType, setGeneratorType] = useState<ApplicationSetGeneratorType>('List');
  const [templateSourceType, setTemplateSourceType] =
    useState<GitOpsApplicationSet['templateSourceType']>('HelmGit');
  const [templateRepoId, setTemplateRepoId] = useState(gitops.repositories[0]?.id || '');
  const [templateRevision, setTemplateRevision] = useState('main');
  const [templatePathOrChart, setTemplatePathOrChart] = useState('');
  const [syncMode, setSyncMode] = useState<'Manual' | 'Automatic'>('Automatic');
  const [listRows, setListRows] = useState<
    { envName: string; environmentId: string; clusterId: string; namespace: string; valuesFile: string }[]
  >([]);
  const [clusterLabelKey, setClusterLabelKey] = useState('tier');
  const [clusterLabelValue, setClusterLabelValue] = useState('customer');
  const [gitDirPaths, setGitDirPaths] = useState('apps/*');

  // Live Go-template preview
  const [previewApps, setPreviewApps] = useState<
    { appName: string; cluster: string; namespace: string; parameters: Record<string, unknown> }[] | null
  >(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Cascade vs Orphan Delete Modal
  const [deleteTarget, setDeleteTarget] = useState<GitOpsApplicationSet | null>(null);
  const [deleteCascade, setDeleteCascade] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const openCreateModal = () => {
    setName('');
    setDescription('');
    setProjectId(gitops.projects[0]?.id || 'default');
    setGeneratorType('List');
    setTemplateSourceType('HelmGit');
    setTemplateRepoId(gitops.repositories[0]?.id || '');
    setTemplateRevision('main');
    setTemplatePathOrChart('');
    setSyncMode('Automatic');
    setPreviewApps(null);
    setListRows(
      gitops.environments.length > 0 && gitops.clusters.length > 0
        ? [
            {
              envName: gitops.environments[0].name.toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
              environmentId: gitops.environments[0].id,
              clusterId:
                gitops.environments[0].clusterBindings[0]?.clusterId || gitops.clusters[0].id,
              namespace:
                gitops.environments[0].clusterBindings[0]?.namespace ||
                gitops.environments[0].defaultNamespace ||
                'default',
              valuesFile: 'values.yaml',
            },
          ]
        : []
    );
    setModalOpen(true);
  };

  const activeSet =
    gitops.applicationSets.find((s) => s.id === selectedId) || gitops.applicationSets[0];

  const draftSet: GitOpsApplicationSet = useMemo(
    () => ({
      id: 'draft',
      name: name.trim() || 'my-appset',
      description,
      projectId: projectId || 'default',
      generatorType,
      listElements: listRows,
      clusterSelectorLabels: [{ key: clusterLabelKey, value: clusterLabelValue }],
      gitGeneratorConfig: {
        repoId: templateRepoId,
        revision: templateRevision,
        directoryPaths: gitDirPaths.split(',').map((s) => s.trim()).filter(Boolean),
      },
      matrixConfig: {
        gitRepoId: templateRepoId,
        gitRevision: templateRevision,
        directoryPaths: gitDirPaths.split(',').map((s) => s.trim()).filter(Boolean),
        clusterLabelKey,
        clusterLabelValue,
      },
      templateSourceType,
      templateRepoId,
      templateRevision,
      templatePathOrChart,
      syncPolicy: syncMode === 'Automatic' ? DEFAULT_AUTO_SYNC_POLICY : DEFAULT_MANUAL_SYNC_POLICY,
      generatedApplicationIds: [],
      status: 'Active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    [
      clusterLabelKey,
      clusterLabelValue,
      description,
      generatorType,
      gitDirPaths,
      listRows,
      name,
      projectId,
      syncMode,
      templatePathOrChart,
      templateRepoId,
      templateRevision,
      templateSourceType,
    ]
  );

  const activeYaml = useMemo(() => {
    if (!activeSet) return '';
    const proj = gitops.projects.find((p) => p.id === activeSet.projectId);
    return generateArgoApplicationSetYaml(
      activeSet,
      proj?.name || 'default',
      gitops.repositories,
      gitops.clusters
    );
  }, [activeSet, gitops.clusters, gitops.projects, gitops.repositories]);

  const draftYaml = useMemo(() => {
    const proj = gitops.projects.find((p) => p.id === projectId);
    return generateArgoApplicationSetYaml(
      draftSet,
      proj?.name || 'default',
      gitops.repositories,
      gitops.clusters
    );
  }, [draftSet, gitops.clusters, gitops.projects, gitops.repositories, projectId]);

  const handleRunPreview = async () => {
    setPreviewLoading(true);
    try {
      const res = await cdApi.previewApplicationSet({
        name: name.trim() || 'my-appset',
        projectId: projectId || 'default',
        generatorType,
        listElements: listRows,
        clusterSelectorLabels: [{ key: clusterLabelKey, value: clusterLabelValue }],
        gitGeneratorConfig: draftSet.gitGeneratorConfig,
        matrixConfig: draftSet.matrixConfig,
        templateRepoId,
        templateRevision,
        templatePathOrChart,
      });
      setPreviewApps(res.generatedApplications || []);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Preview Failed',
        description: err?.message || 'Unable to preview ApplicationSet matrix.',
      });
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const id = createId('appset');
    const created: GitOpsApplicationSet = {
      ...draftSet,
      id,
      name: name.trim(),
    };
    upsertApplicationSet(created, true);
    setSelectedId(id);
    setModalOpen(false);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await cdApi.deleteApplicationSet(deleteTarget.id, deleteCascade);
      await refreshGitOpsData();
      addToast({
        type: 'info',
        title: 'ApplicationSet Deleted',
        description: deleteCascade
          ? `Removed ${deleteTarget.name} and cascaded generated applications.`
          : `Removed ${deleteTarget.name} (generated applications retained).`,
      });
      setDeleteTarget(null);
    } catch {
      deleteApplicationSet(deleteTarget.id, deleteCascade);
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const generatedChildApps = activeSet
    ? gitops.applications.filter((a) => a.managedByApplicationSetId === activeSet.id)
    : [];

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'Application Sets' }]}
      headerActions={
        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Create ApplicationSet</span>
        </button>
      }
    >
      {gitops.applicationSets.length === 0 ? (
        <div className="rounded-lg border border-[#CBD5E1] bg-white px-6 py-14 text-center space-y-3">
          <div className="w-11 h-11 rounded-full bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center mx-auto">
            <Layers className="w-5 h-5 text-[#0C3346]" />
          </div>
          <h2 className="text-base font-semibold text-[#0C3346]">No ApplicationSets created</h2>
          <p className="text-xs text-[#475569] max-w-md mx-auto">
            Create an ApplicationSet with List, Cluster, Git, or Matrix generators and preview generated applications before deploying.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={openCreateModal}
              className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
            >
              Create ApplicationSet
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-4 space-y-2.5">
            {gitops.applicationSets.map((set) => {
              const childCount = gitops.applications.filter(
                (a) => a.managedByApplicationSetId === set.id
              ).length;
              return (
                <div
                  key={set.id}
                  onClick={() => setSelectedId(set.id)}
                  className={`rounded-lg border p-4 cursor-pointer transition-colors ${
                    activeSet?.id === set.id
                      ? 'border-[#0C3346] bg-white'
                      : 'border-[#CBD5E1] bg-white hover:border-[#9EB5C9]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Layers className="w-4 h-4 text-[#0C3346] shrink-0" />
                      <span className="text-sm font-semibold text-[#0C3346] truncate">{set.name}</span>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteTarget(set);
                        setDeleteCascade(false);
                      }}
                      className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                      title="Delete ApplicationSet"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="text-[11px] font-mono text-[#0C3346] mt-1">
                    Generator: {set.generatorType} · {set.templateSourceType}
                  </div>
                  {set.description && (
                    <p className="text-xs text-[#64748B] mt-1.5 line-clamp-2">{set.description}</p>
                  )}
                  <div className="mt-3 pt-2 border-t border-[#DCE4EC] flex items-center justify-between text-[11px] text-[#475569] tabular-nums">
                    <span>{childCount} generated app(s)</span>
                    <span className="text-emerald-700">{set.status}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {activeSet && (
            <div className="lg:col-span-8 space-y-5">
              <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-bold text-[#0C3346]">{activeSet.name}</h2>
                    {activeSet.description && (
                      <p className="text-xs text-[#64748B] mt-0.5">{activeSet.description}</p>
                    )}
                  </div>
                  <span className="text-xs font-mono text-[#0C3346]">
                    {activeSet.generatorType} Generator
                  </span>
                </div>

                <div>
                  <div className="text-xs font-semibold text-[#0C3346] mb-2">
                    Generated Child Applications ({generatedChildApps.length})
                  </div>
                  <div className="divide-y divide-[#DCE4EC] rounded border border-[#CBD5E1] bg-[#F4F7FA]">
                    {generatedChildApps.map((child) => {
                      const cl = gitops.clusters.find((c) => c.id === child.clusterId);
                      return (
                        <div
                          key={child.id}
                          onClick={() => navigate(`/cd/applications/${child.id}`)}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-[#EDF2F7] cursor-pointer text-xs"
                        >
                          <div>
                            <div className="font-semibold text-[#0C3346]">{child.name}</div>
                            <div className="text-[11px] font-mono text-[#64748B]">
                              {cl?.name || '—'} / {child.namespace}
                            </div>
                          </div>
                          <div className="flex items-center gap-4">
                            <HealthStatusIndicator status={child.healthStatus} />
                            <SyncStatusIndicator status={child.syncStatus} />
                          </div>
                        </div>
                      );
                    })}
                    {generatedChildApps.length === 0 && (
                      <div className="p-4 text-xs text-[#64748B] text-center">
                        No matching cluster/git targets currently active for this generator.
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[#CBD5E1] bg-[#F8FAFC] text-xs font-mono text-[#0F2433]">
                  ApplicationSet Manifest (argoproj.io/v1alpha1)
                </div>
                <pre className="p-4 text-xs font-mono text-[#0F2433] overflow-x-auto max-h-96 leading-5">
                  {activeYaml}
                </pre>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Create ApplicationSet Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-4xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
            <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between shrink-0">
              <h2 className="text-base font-bold text-[#0C3346]">Create Argo CD ApplicationSet</h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="flex-1 overflow-y-auto p-6 space-y-4">
              {(gitops.repositories.length === 0 || gitops.clusters.length === 0) && (
                <div className="rounded border border-amber-200 bg-amber-50 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs text-amber-700">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                    <span>Connect a repository and register a cluster to preview & generate applications.</span>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Name *</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. web-service-set"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">AppProject</label>
                  <select
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  >
                    {gitops.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                    <option value="default">default (Argo CD system project)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Generator Type</label>
                  <select
                    value={generatorType}
                    onChange={(e) => {
                      setGeneratorType(e.target.value as ApplicationSetGeneratorType);
                      setPreviewApps(null);
                    }}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  >
                    <option value="List">List Generator (Multi-Environment)</option>
                    <option value="Cluster">Cluster Generator</option>
                    <option value="Git">Git Directory Generator</option>
                    <option value="Matrix">Matrix Generator (Git × Cluster)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Template Source</label>
                  <select
                    value={templateSourceType}
                    onChange={(e) =>
                      setTemplateSourceType(e.target.value as GitOpsApplicationSet['templateSourceType'])
                    }
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  >
                    <option value="HelmGit">Helm from Git</option>
                    <option value="KubernetesYAML">Kubernetes YAML</option>
                    <option value="Kustomize">Kustomize</option>
                    <option value="HelmRepo">Helm Repository</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Repository</label>
                  <select
                    value={templateRepoId}
                    onChange={(e) => setTemplateRepoId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  >
                    {gitops.repositories.length === 0 ? (
                      <option value="">No repositories connected</option>
                    ) : (
                      gitops.repositories.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Path / Chart</label>
                  <input
                    type="text"
                    value={templatePathOrChart}
                    onChange={(e) => setTemplatePathOrChart(e.target.value)}
                    placeholder="e.g. charts/my-service"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346]"
                  />
                </div>
              </div>

              {(generatorType === 'Cluster' || generatorType === 'Matrix') && (
                <div className="grid grid-cols-2 gap-3 rounded border border-[#CBD5E1] bg-white p-3 text-xs">
                  <div>
                    <label className="block text-[#64748B] mb-1">Cluster Label Selector Key</label>
                    <input
                      type="text"
                      value={clusterLabelKey}
                      onChange={(e) => setClusterLabelKey(e.target.value)}
                      className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 font-mono text-[#0C3346]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#64748B] mb-1">Cluster Label Selector Value</label>
                    <input
                      type="text"
                      value={clusterLabelValue}
                      onChange={(e) => setClusterLabelValue(e.target.value)}
                      className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 font-mono text-[#0C3346]"
                    />
                  </div>
                </div>
              )}

              {(generatorType === 'Git' || generatorType === 'Matrix') && (
                <div className="rounded border border-[#CBD5E1] bg-white p-3 text-xs">
                  <label className="block text-[#64748B] mb-1">
                    Git Directory Patterns (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={gitDirPaths}
                    onChange={(e) => setGitDirPaths(e.target.value)}
                    placeholder="apps/payments, apps/orders"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 font-mono text-[#0C3346]"
                  />
                </div>
              )}

              {generatorType === 'List' && (
                <div className="rounded-lg border border-[#CBD5E1] bg-white p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#0C3346]">List Generator Elements</span>
                    <button
                      type="button"
                      disabled={gitops.clusters.length === 0}
                      onClick={() =>
                        setListRows((prev) => [
                          ...prev,
                          {
                            envName: 'env',
                            environmentId: gitops.environments[0]?.id || '',
                            clusterId: gitops.clusters[0]?.id || '',
                            namespace: 'default',
                            valuesFile: 'values.yaml',
                          },
                        ])
                      }
                      className="text-xs text-[#0C3346] hover:underline disabled:opacity-40 cursor-pointer"
                    >
                      + Add Element
                    </button>
                  </div>
                  {listRows.map((row, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-center text-xs">
                      <input
                        type="text"
                        value={row.envName}
                        onChange={(e) =>
                          setListRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, envName: e.target.value } : r))
                          )
                        }
                        placeholder="env"
                        className="col-span-2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2 py-1.5 font-mono text-[#0C3346]"
                      />
                      <select
                        value={row.clusterId}
                        onChange={(e) =>
                          setListRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, clusterId: e.target.value } : r))
                          )
                        }
                        className="col-span-4 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2 py-1.5 text-[#0C3346]"
                      >
                        {gitops.clusters.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={row.namespace}
                        onChange={(e) =>
                          setListRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, namespace: e.target.value } : r))
                          )
                        }
                        placeholder="namespace"
                        className="col-span-3 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2 py-1.5 font-mono text-[#0C3346]"
                      />
                      <input
                        type="text"
                        value={row.valuesFile}
                        onChange={(e) =>
                          setListRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, valuesFile: e.target.value } : r))
                          )
                        }
                        placeholder="valuesFile"
                        className="col-span-2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2 py-1.5 font-mono text-[#0C3346]"
                      />
                      <button
                        type="button"
                        onClick={() => setListRows((prev) => prev.filter((_, i) => i !== idx))}
                        className="col-span-1 p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Live Go-Template Preview */}
              <div className="rounded-lg border border-[#CBD5E1] bg-white p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#0C3346]">
                    Generator Output Preview (Tenant Clusters & Git Paths)
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleRunPreview()}
                    disabled={previewLoading}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0C3346] cursor-pointer disabled:opacity-50"
                  >
                    {previewLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Eye className="w-3 h-3" />}
                    <span>Preview Matrix</span>
                  </button>
                </div>
                {previewApps && (
                  <div className="divide-y divide-[#DCE4EC] rounded border border-[#CBD5E1] bg-[#F4F7FA] max-h-40 overflow-y-auto">
                    {previewApps.map((pa, idx) => (
                      <div key={idx} className="px-3 py-1.5 flex items-center justify-between text-[11px] font-mono">
                        <span className="text-[#0C3346]">{pa.appName}</span>
                        <span className="text-[#64748B]">
                          {pa.cluster} / ns:{pa.namespace}
                        </span>
                      </div>
                    ))}
                    {previewApps.length === 0 && (
                      <div className="p-3 text-xs text-[#64748B]">
                        No generated applications matched your selector.
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] overflow-hidden">
                <div className="px-4 py-2 border-b border-[#CBD5E1] bg-[#F8FAFC] text-xs font-mono text-[#0C3346]">
                  Live ApplicationSet YAML Preview
                </div>
                <pre className="p-3.5 text-[11px] font-mono text-[#0F2433] overflow-x-auto max-h-48 leading-5">
                  {draftYaml}
                </pre>
              </div>

              <div className="pt-3 border-t border-[#CBD5E1] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-3.5 py-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!templateRepoId}
                  className="px-4 py-2 rounded bg-[#0C3346] hover:bg-[#134760] disabled:opacity-45 text-xs font-semibold text-white cursor-pointer"
                >
                  Create ApplicationSet
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Cascade vs Orphan Delete Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <h3 className="text-sm font-bold text-[#0C3346]">Delete ApplicationSet · {deleteTarget.name}</h3>
            <div className="space-y-2 text-xs">
              <label className="flex items-start gap-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] p-3 cursor-pointer">
                <input
                  type="radio"
                  name="appsetDel"
                  checked={!deleteCascade}
                  onChange={() => setDeleteCascade(false)}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-semibold text-[#0C3346]">Orphan Generated Applications</div>
                  <div className="text-[11px] text-[#64748B]">
                    Deletes only the ApplicationSet; existing generated Applications continue running.
                  </div>
                </div>
              </label>
              <label className="flex items-start gap-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] p-3 cursor-pointer">
                <input
                  type="radio"
                  name="appsetDel"
                  checked={deleteCascade}
                  onChange={() => setDeleteCascade(true)}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-semibold text-[#0C3346]">Cascade Delete All Generated Apps</div>
                  <div className="text-[11px] text-[#64748B]">
                    Deletes the ApplicationSet AND every child Application generated by it.
                  </div>
                </div>
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="px-3.5 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
};
