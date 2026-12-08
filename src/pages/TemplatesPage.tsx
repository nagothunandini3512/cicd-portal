import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Code2, LayoutTemplate, Plus, Rocket, X } from 'lucide-react';
import { Layout } from '../components/Layout';
import { useApp } from '../context/AppContext';
import { DEFAULT_PIPELINE_SETTINGS } from '../data/mockData';
import { Pipeline, PipelineTemplate } from '../types/cicd';
import { createId, slugifyIdentifier } from '../utils/formatters';
import { pipelineToYaml } from '../utils/yamlSync';

export const TemplatesPage: React.FC = () => {
  const { state, activeProject, createPipeline, setCreateWizardOpen } = useApp();
  const navigate = useNavigate();

  const [category, setCategory] = useState<'All' | PipelineTemplate['category']>('All');
  const [useTemplateTarget, setUseTemplateTarget] = useState<PipelineTemplate | null>(null);
  const [newName, setNewName] = useState('');
  const [previewTemplate, setPreviewTemplate] = useState<PipelineTemplate | null>(null);

  const filtered = state.templates.filter(
    (t) => category === 'All' || t.category === category
  );

  const handleInstantiate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!useTemplateTarget || !newName.trim()) return;
    const nowIso = new Date().toISOString();
    const pipeline: Pipeline = {
      id: createId('pipe'),
      name: newName.trim(),
      identifier: slugifyIdentifier(newName),
      description: useTemplateTarget.description,
      projectId: activeProject.id,
      orgId: activeProject.orgId,
      applicationType: 'WebApplication',
      store: 'Inline',
      pipelineType:
        useTemplateTarget.category === 'CD'
          ? 'CD'
          : useTemplateTarget.category === 'CI/CD'
          ? 'CI_CD'
          : 'CI',
      tags: [useTemplateTarget.category.toLowerCase(), 'from-template'],
      stages: JSON.parse(JSON.stringify(useTemplateTarget.stages)),
      variables: JSON.parse(JSON.stringify(useTemplateTarget.variables)),
      settings: JSON.parse(JSON.stringify(DEFAULT_PIPELINE_SETTINGS)),
      createdAt: nowIso,
      updatedAt: nowIso,
      lastSavedAt: nowIso,
      createdBy: 'Elena Rostova',
    };
    createPipeline(pipeline);
    setUseTemplateTarget(null);
    setNewName('');
    navigate(`/studio/${pipeline.id}`);
  };

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Templates' },
      ]}
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">Saved Pipeline Templates</h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              User-saved reusable pipeline blueprints. Pipelines start blank so teams compose custom stages and steps.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setCreateWizardOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Blank Pipeline</span>
          </button>
        </div>

        <div className="flex items-center rounded-md bg-white border border-[#CBD5E1] p-0.5 w-fit">
          {(['All', 'CI', 'CD', 'CI/CD', 'Container', 'Custom'] as const).map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCategory(c)}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                category === c ? 'bg-[#0C3346] text-white' : 'text-[#64748B] hover:text-[#0C3346]'
              }`}
            >
              {c}
            </button>
          ))}
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#CBD5E1] bg-white p-12 text-center">
            <LayoutTemplate className="w-8 h-8 text-[#0C3346] mx-auto mb-3 opacity-80" />
            <h2 className="text-sm font-semibold text-[#0C3346]">No saved templates yet</h2>
            <p className="text-xs text-[#64748B] mt-1 max-w-md mx-auto">
              Build a custom modular pipeline from scratch in Pipeline Studio, or save any existing pipeline as a template from its actions menu.
            </p>
            <button
              type="button"
              onClick={() => setCreateWizardOpen(true)}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create Pipeline</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map((tpl) => (
              <div
                key={tpl.id}
                className="rounded-lg border border-[#CBD5E1] bg-white p-5 flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="flex items-center justify-between gap-2 text-xs text-[#64748B] mb-1.5">
                    <span className="inline-flex items-center gap-1.5 text-[#0C3346] font-medium">
                      <LayoutTemplate className="w-3.5 h-3.5" />
                      <span>{tpl.category}</span>
                    </span>
                    <span className="font-mono">v{tpl.version}</span>
                  </div>
                  <h2 className="text-sm font-semibold text-[#0C3346]">{tpl.name}</h2>
                  <p className="text-xs text-[#64748B] mt-1.5 leading-relaxed">{tpl.description}</p>
                </div>

                <div className="pt-3 border-t border-[#DCE4EC] flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#64748B] tabular-nums">
                    {tpl.stages.length} stage(s) · {tpl.usageCount} uses
                  </span>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPreviewTemplate(tpl)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs text-[#0F2433] cursor-pointer"
                    >
                      <Code2 className="w-3.5 h-3.5" />
                      <span>YAML</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setUseTemplateTarget(tpl);
                        setNewName(`${tpl.identifier.replace('_tpl', '')}-pipeline`);
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
                    >
                      <Rocket className="w-3.5 h-3.5" />
                      <span>Use Template</span>
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Use Template Modal */}
      {useTemplateTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleInstantiate}
            className="w-full max-w-md rounded-xl border border-[#CBD5E1] bg-white p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0C3346]">
                Create Pipeline from {useTemplateTarget.name}
              </h3>
              <button
                type="button"
                onClick={() => setUseTemplateTarget(null)}
                className="text-[#64748B] hover:text-[#0C3346]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs text-[#0F2433] mb-1">New Pipeline Name *</label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                required
                autoFocus
                className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setUseTemplateTarget(null)}
                className="px-3.5 py-2 rounded-md border border-[#CBD5E1] text-xs text-[#0F2433]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
              >
                Create & Open Studio
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Preview Template YAML */}
      {previewTemplate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-2xl rounded-xl border border-[#CBD5E1] bg-white overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0C3346]">{previewTemplate.name} — YAML</h3>
              <button
                type="button"
                onClick={() => setPreviewTemplate(null)}
                className="text-[#64748B] hover:text-[#0C3346]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <pre className="p-5 overflow-auto text-xs font-mono text-[#D8E6EE] bg-[#082433]">
              {pipelineToYaml({
                id: previewTemplate.id,
                name: previewTemplate.name,
                identifier: previewTemplate.identifier,
                description: previewTemplate.description,
                projectId: activeProject.id,
                orgId: activeProject.orgId,
                applicationType: 'WebApplication',
                store: 'Inline',
                pipelineType: 'CI_CD',
                tags: [],
                stages: previewTemplate.stages,
                variables: previewTemplate.variables,
                settings: DEFAULT_PIPELINE_SETTINGS,
                createdAt: '',
                updatedAt: '',
                lastSavedAt: '',
                createdBy: '',
              })}
            </pre>
          </div>
        </div>
      )}
    </Layout>
  );
};
