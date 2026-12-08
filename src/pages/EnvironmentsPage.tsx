import React, { useState } from 'react';
import { Edit3, Layers, Plus, Trash2, X } from 'lucide-react';
import { Layout } from '../components/Layout';
import { useApp } from '../context/AppContext';
import { EnvironmentItem, KeyValuePair } from '../types/cicd';
import { createId, formatRelativeTime, slugifyIdentifier } from '../utils/formatters';

export const EnvironmentsPage: React.FC = () => {
  const { state, activeProject, upsertEnvironment } = useApp();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<EnvironmentItem | null>(null);

  const [name, setName] = useState('');
  const [type, setType] = useState<'Production' | 'Non-Production'>('Non-Production');
  const [description, setDescription] = useState('');
  const [variables, setVariables] = useState<KeyValuePair[]>([]);

  const openModal = (env?: EnvironmentItem) => {
    if (env) {
      setEditing(env);
      setName(env.name);
      setType(env.type);
      setDescription(env.description);
      setVariables(env.variables.map((v) => ({ ...v })));
    } else {
      setEditing(null);
      setName('');
      setType('Non-Production');
      setDescription('');
      setVariables([{ key: 'LOG_LEVEL', value: 'INFO' }]);
    }
    setModalOpen(true);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    upsertEnvironment({
      id: editing?.id || createId('env'),
      name: name.trim(),
      identifier: editing?.identifier || slugifyIdentifier(name),
      type,
      description: description.trim(),
      variables: variables.filter((v) => v.key.trim() !== ''),
      infrastructureIds: editing?.infrastructureIds || [],
      activeDeployments: editing?.activeDeployments ?? 0,
      updatedAt: new Date().toISOString(),
    });
    setModalOpen(false);
  };

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Environments' },
      ]}
      headerActions={
        <button
          type="button"
          onClick={() => openModal()}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Environment</span>
        </button>
      }
    >
      <div className="space-y-5">
        <div>
          <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">Environments</h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Define deployment tiers, environment-scoped configuration overrides, and attached infrastructure.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {state.environments.map((env) => {
            const linkedInfras = state.infrastructures.filter((i) => i.environmentId === env.id);
            return (
              <div
                key={env.id}
                className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-[#0C3346]" />
                      <h2 className="text-sm font-semibold text-[#0C3346]">{env.name}</h2>
                      <span
                        className={`text-[11px] font-medium ${
                          env.type === 'Production' ? 'text-amber-700' : 'text-[#64748B]'
                        }`}
                      >
                        · {env.type}
                      </span>
                    </div>
                    <p className="text-xs text-[#64748B] mt-1">{env.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openModal(env)}
                    className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-3 pt-2 border-t border-[#DCE4EC] text-xs">
                  <div>
                    <div className="text-[#64748B]">Infrastructures</div>
                    <div className="text-[#0C3346] font-mono tabular-nums mt-0.5">
                      {linkedInfras.length}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#64748B]">Active Services</div>
                    <div className="text-[#0C3346] font-mono tabular-nums mt-0.5">
                      {env.activeDeployments}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#64748B]">Updated</div>
                    <div className="text-[#475569] tabular-nums mt-0.5">
                      {formatRelativeTime(env.updatedAt)}
                    </div>
                  </div>
                </div>

                {env.variables.length > 0 && (
                  <div className="pt-2 border-t border-[#DCE4EC] space-y-1">
                    <div className="text-[11px] font-medium text-[#64748B]">Environment Variables</div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-[#0F2433]">
                      {env.variables.map((v, i) => (
                        <span key={i}>
                          <span className="text-[#0C3346]">{v.key}</span>={v.value}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleSave}
            className="w-full max-w-lg rounded-xl border border-[#CBD5E1] bg-white overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0C3346]">
                {editing ? 'Edit Environment' : 'Create Environment'}
              </h2>
              <button type="button" onClick={() => setModalOpen(false)} className="text-[#64748B] hover:text-[#0C3346]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Environment Name *</label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Environment Type</label>
                  <select
                    value={type}
                    onChange={(e) => setType(e.target.value as any)}
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  >
                    <option value="Non-Production">Non-Production</option>
                    <option value="Production">Production</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs text-[#0F2433] mb-1">Description</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs text-[#0F2433]">Variables</label>
                  <button
                    type="button"
                    onClick={() => setVariables((p) => [...p, { key: '', value: '' }])}
                    className="text-xs text-[#0C3346] hover:underline"
                  >
                    + Add Variable
                  </button>
                </div>
                <div className="space-y-2">
                  {variables.map((v, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <input
                        placeholder="KEY"
                        value={v.key}
                        onChange={(e) => {
                          const next = [...variables];
                          next[i] = { ...next[i], key: e.target.value };
                          setVariables(next);
                        }}
                        className="flex-1 px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                      />
                      <input
                        placeholder="VALUE"
                        value={v.value}
                        onChange={(e) => {
                          const next = [...variables];
                          next[i] = { ...next[i], value: e.target.value };
                          setVariables(next);
                        }}
                        className="flex-1 px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                      />
                      <button
                        type="button"
                        onClick={() => setVariables((p) => p.filter((_, idx) => idx !== i))}
                        className="p-1 text-[#64748B] hover:text-rose-700"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-3.5 py-2 rounded-md border border-[#CBD5E1] text-xs text-[#0F2433]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
              >
                Save Environment
              </button>
            </div>
          </form>
        </div>
      )}
    </Layout>
  );
};
