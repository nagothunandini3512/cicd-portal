import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Copy,
  Eye,
  LayoutTemplate,
  Loader2,
  Plus,
  Rocket,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';
import { cdApi } from '../../services/gitops/cdApi';
import { CDDeploymentTemplate } from '../../types/gitops';
import { CreateApplicationWizard } from '../../components/cd/CreateApplicationWizard';
import { downloadTextFile } from '../../utils/formatters';

export const GitOpsTemplatesPage: React.FC = () => {
  const navigate = useNavigate();
  const { addToast } = useApp();
  const { gitops } = useGitOps();

  const [templates, setTemplates] = useState<CDDeploymentTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [workloadFilter, setWorkloadFilter] = useState('ALL');

  // Preview Render Modal
  const [previewTpl, setPreviewTpl] = useState<CDDeploymentTemplate | null>(null);
  const [renderAppName, setRenderAppName] = useState('sample-service');
  const [renderNamespace, setRenderNamespace] = useState('apps-dev');
  const [renderFormat, setRenderFormat] = useState<'k8s' | 'helm' | 'kustomize'>('k8s');
  const [rendering, setRendering] = useState(false);
  const [renderedFiles, setRenderedFiles] = useState<{ path: string; content: string }[]>([]);
  const [activeFileIdx, setActiveFileIdx] = useState(0);

  // Create / Edit Custom Template Modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [tplName, setTplName] = useState('');
  const [tplCategory, setTplCategory] = useState('microservice');
  const [tplWorkloadType, setTplWorkloadType] = useState('Deployment');
  const [tplVersion, setTplVersion] = useState('1.0.0');
  const [tplDescription, setTplDescription] = useState('');
  const [tplIsShared, setTplIsShared] = useState(true);
  const [tplSpecJson, setTplSpecJson] = useState('{}');
  const [savingTpl, setSavingTpl] = useState(false);

  // Wizard Launch
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardTemplateId, setWizardTemplateId] = useState<string | undefined>(undefined);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const list = await cdApi.listTemplates();
      setTemplates(list || []);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Failed to Load Templates',
        description: err?.message || 'Unable to load CD deployment templates.',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const categories = useMemo(
    () => ['ALL', ...Array.from(new Set(templates.map((t) => t.category).filter(Boolean)))],
    [templates]
  );
  const workloadTypes = useMemo(
    () => ['ALL', ...Array.from(new Set(templates.map((t) => t.workloadType).filter(Boolean)))],
    [templates]
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return templates.filter((t) => {
      if (categoryFilter !== 'ALL' && t.category !== categoryFilter) return false;
      if (workloadFilter !== 'ALL' && t.workloadType !== workloadFilter) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q) ||
        t.workloadType.toLowerCase().includes(q)
      );
    });
  }, [categoryFilter, searchQuery, templates, workloadFilter]);

  const runPreviewRender = async (
    tpl: CDDeploymentTemplate,
    appName = renderAppName,
    ns = renderNamespace,
    fmt = renderFormat
  ) => {
    setRendering(true);
    try {
      const res = await cdApi.renderTemplate(tpl.id, {
        appName: appName.trim() || 'sample-service',
        namespace: ns.trim() || 'default',
        outputFormat: fmt,
      });
      setRenderedFiles(res.files || []);
      setActiveFileIdx(0);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Template Render Failed',
        description: err?.message || 'Unable to render template bundle.',
      });
    } finally {
      setRendering(false);
    }
  };

  const openPreview = (tpl: CDDeploymentTemplate) => {
    setPreviewTpl(tpl);
    setRenderedFiles([]);
    void runPreviewRender(tpl, renderAppName, renderNamespace, renderFormat);
  };

  const handleClone = async (tpl: CDDeploymentTemplate) => {
    try {
      const cloned = await cdApi.cloneTemplate(tpl.id, `${tpl.name} (Custom)`);
      setTemplates((prev) => [cloned, ...prev]);
      addToast({
        type: 'success',
        title: 'Template Cloned',
        description: `Created editable custom template "${cloned.name}".`,
      });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Clone Failed',
        description: err?.message || 'Unable to clone template.',
      });
    }
  };

  const handleDelete = async (tpl: CDDeploymentTemplate) => {
    try {
      await cdApi.deleteTemplate(tpl.id);
      setTemplates((prev) => prev.filter((item) => item.id !== tpl.id));
      addToast({ type: 'info', title: 'Template Deleted', description: tpl.name });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Delete Failed',
        description: err?.message || 'Built-in templates cannot be deleted.',
      });
    }
  };

  const openCreateCustom = () => {
    setEditingId(undefined);
    setTplName('');
    setTplCategory('microservice');
    setTplWorkloadType('Deployment');
    setTplVersion('1.0.0');
    setTplDescription('');
    setTplIsShared(true);
    setTplSpecJson(
      JSON.stringify(
        {
          workloadType: 'Deployment',
          replicas: 2,
          containerPort: 8080,
          servicePort: 80,
          enableProbes: true,
        },
        null,
        2
      )
    );
    setEditorOpen(true);
  };

  const openEditCustom = (tpl: CDDeploymentTemplate) => {
    setEditingId(tpl.id);
    setTplName(tpl.name);
    setTplCategory(tpl.category);
    setTplWorkloadType(tpl.workloadType);
    setTplVersion(tpl.version);
    setTplDescription(tpl.description);
    setTplIsShared(tpl.isShared);
    setTplSpecJson(JSON.stringify(tpl.spec || {}, null, 2));
    setEditorOpen(true);
  };

  const handleSaveCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    let parsedSpec: Record<string, unknown> = {};
    try {
      parsedSpec = JSON.parse(tplSpecJson);
    } catch {
      addToast({
        type: 'error',
        title: 'Invalid Spec JSON',
        description: 'Template specification must be valid JSON.',
      });
      return;
    }
    setSavingTpl(true);
    try {
      const saved = await cdApi.upsertTemplate({
        id: editingId,
        name: tplName.trim(),
        category: tplCategory.trim() || 'custom',
        workloadType: tplWorkloadType.trim() || 'Deployment',
        description: tplDescription.trim(),
        version: tplVersion.trim() || '1.0.0',
        isShared: tplIsShared,
        allowedProjectIds: gitops.projects.map((p) => p.id),
        spec: parsedSpec,
      });
      setTemplates((prev) =>
        editingId ? prev.map((t) => (t.id === saved.id ? saved : t)) : [saved, ...prev]
      );
      setEditorOpen(false);
      addToast({
        type: 'success',
        title: editingId ? 'Template Updated' : 'Custom Template Created',
        description: saved.name,
      });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Save Failed',
        description: err?.message || 'Unable to save custom CD template.',
      });
    } finally {
      setSavingTpl(false);
    }
  };

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'CD Deployment Templates' }]}
      headerActions={
        <div className="flex items-center gap-2">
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
            onClick={openCreateCustom}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Custom Template</span>
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {/* Filters */}
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-bold text-[#0C3346] flex items-center gap-2">
              <LayoutTemplate className="w-4 h-4 text-[#0C3346]" />
              <span>CD Deployment Templates Library</span>
            </h1>
            <p className="text-xs text-[#475569] mt-0.5">
              Production-hardened Kubernetes, Helm, Kustomize, and Argo Rollouts blueprints. Preview rendered manifests or deploy directly to Argo CD.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search templates..."
                className="pl-8 pr-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F4F7FA] text-xs text-[#0C3346] w-52"
              />
            </div>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs text-[#0C3346]"
            >
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c === 'ALL' ? 'All Categories' : c}
                </option>
              ))}
            </select>
            <select
              value={workloadFilter}
              onChange={(e) => setWorkloadFilter(e.target.value)}
              className="rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs text-[#0C3346]"
            >
              {workloadTypes.map((w) => (
                <option key={w} value={w}>
                  {w === 'ALL' ? 'All Workloads' : w}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Grid */}
        {loading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-[#64748B]">
            <Loader2 className="w-4 h-4 animate-spin text-[#0C3346]" />
            <span>Loading CD templates...</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-lg border border-[#CBD5E1] bg-white py-12 text-center text-xs text-[#64748B]">
            No templates match the selected filters.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filtered.map((tpl) => (
              <div
                key={tpl.id}
                className="rounded-lg border border-[#CBD5E1] bg-white p-4 flex flex-col justify-between gap-4 hover:border-[#9EB5C9]"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-[#0C3346]">{tpl.name}</div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px]">
                        <span className="px-1.5 py-0.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346] font-mono">
                          {tpl.workloadType}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[#475569]">
                          {tpl.category}
                        </span>
                        <span className="text-[#64748B] font-mono">v{tpl.version}</span>
                      </div>
                    </div>
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                        tpl.isBuiltin
                          ? 'bg-[#EBF2F7] text-[#0C3346] border border-[#CBD8E4]'
                          : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      }`}
                    >
                      {tpl.isBuiltin ? 'Built-in' : 'Custom'}
                    </span>
                  </div>
                  <p className="text-xs text-[#475569] leading-relaxed">{tpl.description}</p>
                </div>

                <div className="pt-3 border-t border-[#DCE4EC] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openPreview(tpl)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
                    >
                      <Eye className="w-3 h-3" />
                      <span>Preview</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleClone(tpl)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>Clone</span>
                    </button>
                    {!tpl.isBuiltin && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditCustom(tpl)}
                          className="px-2 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(tpl)}
                          className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                          title="Delete Custom Template"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setWizardTemplateId(tpl.id);
                      setWizardOpen(true);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0C3346] hover:bg-[#134760] text-[11px] font-semibold text-white cursor-pointer"
                  >
                    <Rocket className="w-3 h-3" />
                    <span>Deploy</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Preview Modal */}
      {previewTpl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-4xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-[#0C3346]">Preview: {previewTpl.name}</h2>
                <p className="text-[11px] text-[#64748B]">
                  Render Kubernetes YAML, Helm Chart, or Kustomize bundle before creating an Application.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewTpl(null)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
                <div>
                  <label className="block text-[#64748B] mb-1">App Name</label>
                  <input
                    type="text"
                    value={renderAppName}
                    onChange={(e) => setRenderAppName(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#64748B] mb-1">Namespace</label>
                  <input
                    type="text"
                    value={renderNamespace}
                    onChange={(e) => setRenderNamespace(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#64748B] mb-1">Output Format</label>
                  <select
                    value={renderFormat}
                    onChange={(e) =>
                      setRenderFormat(e.target.value as 'k8s' | 'helm' | 'kustomize')
                    }
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-[#0C3346]"
                  >
                    <option value="k8s">Raw Kubernetes YAML</option>
                    <option value="helm">Helm Chart Bundle</option>
                    <option value="kustomize">Kustomize Base + Overlay</option>
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => void runPreviewRender(previewTpl)}
                  disabled={rendering}
                  className="px-3.5 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  {rendering ? 'Rendering...' : 'Re-Render'}
                </button>
              </div>

              {renderedFiles.length > 0 && (
                <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[#DCE4EC] bg-white">
                    <div className="flex flex-wrap gap-1.5">
                      {renderedFiles.map((f, idx) => (
                        <button
                          key={f.path}
                          type="button"
                          onClick={() => setActiveFileIdx(idx)}
                          className={`px-2.5 py-1 rounded font-mono text-[11px] cursor-pointer ${
                            activeFileIdx === idx
                              ? 'bg-[#0C3346] text-white'
                              : 'bg-[#F8FAFC] text-[#475569] hover:text-[#0C3346]'
                          }`}
                        >
                          {f.path}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const file = renderedFiles[activeFileIdx];
                        if (file) downloadTextFile(file.path.split('/').pop() || 'manifest.yaml', file.content, 'text/yaml');
                      }}
                      className="text-[11px] text-[#0C3346] hover:underline cursor-pointer"
                    >
                      Download File
                    </button>
                  </div>
                  <pre className="p-4 text-[11px] font-mono text-[#0F2433] overflow-auto max-h-96">
                    {renderedFiles[activeFileIdx]?.content || ''}
                  </pre>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPreviewTpl(null)}
                  className="px-3.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const id = previewTpl.id;
                    setPreviewTpl(null);
                    setWizardTemplateId(id);
                    setWizardOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] font-semibold text-white cursor-pointer"
                >
                  <Rocket className="w-3.5 h-3.5" />
                  <span>Deploy with Template</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Custom Template Modal */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between">
              <h2 className="text-base font-bold text-[#0C3346]">
                {editingId ? 'Edit Custom CD Template' : 'Create Custom CD Template'}
              </h2>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveCustom(e)} className="p-6 space-y-3 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#0F2433] mb-1">Template Name *</label>
                  <input
                    type="text"
                    required
                    value={tplName}
                    onChange={(e) => setTplName(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">Category *</label>
                  <input
                    type="text"
                    required
                    value={tplCategory}
                    onChange={(e) => setTplCategory(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">Workload Type</label>
                  <select
                    value={tplWorkloadType}
                    onChange={(e) => setTplWorkloadType(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    <option value="Deployment">Deployment</option>
                    <option value="StatefulSet">StatefulSet</option>
                    <option value="DaemonSet">DaemonSet</option>
                    <option value="Job">Job</option>
                    <option value="CronJob">CronJob</option>
                    <option value="Rollout">Argo Rollout</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">Version</label>
                  <input
                    type="text"
                    value={tplVersion}
                    onChange={(e) => setTplVersion(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[#0F2433] mb-1">Description</label>
                  <input
                    type="text"
                    value={tplDescription}
                    onChange={(e) => setTplDescription(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[#0F2433] mb-1">Default Generator Spec (JSON)</label>
                  <textarea
                    rows={8}
                    value={tplSpecJson}
                    onChange={(e) => setTplSpecJson(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 font-mono text-[11px] text-[#0C3346]"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-[#0F2433] cursor-pointer">
                <input
                  type="checkbox"
                  checked={tplIsShared}
                  onChange={(e) => setTplIsShared(e.target.checked)}
                />
                <span>Share across all AppProjects in this tenant</span>
              </label>

              <div className="pt-3 border-t border-[#CBD5E1] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="px-3.5 py-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingTpl}
                  className="px-4 py-2 rounded bg-[#0C3346] hover:bg-[#134760] font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {savingTpl ? 'Saving...' : 'Save Template'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {wizardOpen && (
        <CreateApplicationWizard
          open={wizardOpen}
          onClose={() => setWizardOpen(false)}
          initialEntryMethod="template"
          initialTemplateId={wizardTemplateId}
        />
      )}
    </Layout>
  );
};
