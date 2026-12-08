import React, { useState } from 'react';
import { Edit3, KeyRound, Lock, Plus, Search, Shield, Trash2, X } from 'lucide-react';
import { Layout } from '../components/Layout';
import { DataTable, DataTableColumn } from '../components/DataTable';
import { useApp } from '../context/AppContext';
import { SecretItem } from '../types/cicd';
import { createId, formatRelativeTime, slugifyIdentifier } from '../utils/formatters';

export const SecretsPage: React.FC = () => {
  const { state, activeProject, upsertSecret, deleteSecret } = useApp();
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'All' | SecretItem['type']>('All');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<SecretItem | null>(null);

  const [name, setName] = useState('');
  const [type, setType] = useState<SecretItem['type']>('Text');
  const [scope, setScope] = useState<SecretItem['scope']>('Project');
  const [description, setDescription] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [allowedPipelines, setAllowedPipelines] = useState('All Pipelines');

  const openCreate = () => {
    setEditing(null);
    setName('');
    setType('Text');
    setScope('Project');
    setDescription('');
    setSecretValue('');
    setAllowedPipelines('All Pipelines');
    setModalOpen(true);
  };

  const openEdit = (sec: SecretItem) => {
    setEditing(sec);
    setName(sec.name);
    setType(sec.type);
    setScope(sec.scope);
    setDescription(sec.description);
    setSecretValue('');
    setAllowedPipelines(sec.allowedPipelines.join(', '));
    setModalOpen(true);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const masked =
      type === 'File'
        ? `${slugifyIdentifier(name)}.enc (encrypted)`
        : type === 'Reference'
        ? secretValue || 'aws-sm://prod/external-secret'
        : '••••••••••••••••••••';

    upsertSecret({
      id: editing?.id || createId('sec'),
      name: name.trim(),
      identifier: editing?.identifier || slugifyIdentifier(name),
      type,
      description: description.trim() || `${type} secret`,
      scope,
      maskedPreview: editing ? editing.maskedPreview : masked,
      referencedByCount: editing?.referencedByCount ?? 0,
      allowedPipelines: allowedPipelines.split(',').map((s) => s.trim()).filter(Boolean),
      createdAt: editing?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdBy: editing?.createdBy || 'Elena Rostova',
    });
    setModalOpen(false);
  };

  const filtered = state.secrets.filter((s) => {
    const matchesType = typeFilter === 'All' || s.type === typeFilter;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q || s.name.toLowerCase().includes(q) || s.identifier.toLowerCase().includes(q);
    return matchesType && matchesSearch;
  });

  const columns: DataTableColumn<SecretItem>[] = [
    {
      key: 'name',
      header: 'Secret Name',
      render: (s) => (
        <div>
          <div className="font-semibold text-[#0C3346] flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5 text-amber-700" />
            <span>{s.name}</span>
          </div>
          <div className="text-[11px] font-mono text-[#64748B]">{`<+secrets.getValue("${s.identifier}")>`}</div>
        </div>
      ),
    },
    { key: 'type', header: 'Type', render: (s) => <span className="text-xs text-[#0F2433]">{s.type}</span> },
    {
      key: 'value',
      header: 'Masked Value',
      render: (s) => (
        <span className="font-mono text-xs text-[#64748B] inline-flex items-center gap-1.5">
          <Lock className="w-3 h-3 text-[#64748B]" />
          <span>{s.maskedPreview}</span>
        </span>
      ),
    },
    {
      key: 'scope',
      header: 'Scope & Access',
      render: (s) => (
        <div className="text-xs">
          <span className="text-[#0C3346]">{s.scope}</span>
          <span className="text-[#64748B]"> · {s.allowedPipelines.join(', ')}</span>
        </div>
      ),
    },
    {
      key: 'refs',
      header: 'References',
      align: 'right',
      render: (s) => <span className="font-mono tabular-nums">{s.referencedByCount}</span>,
    },
    {
      key: 'updated',
      header: 'Updated',
      align: 'right',
      render: (s) => (
        <span className="text-[#64748B] tabular-nums">{formatRelativeTime(s.updatedAt)}</span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (s) => (
        <div className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={() => openEdit(s)}
            className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7]"
            title="Edit metadata"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => deleteSecret(s.id)}
            className="p-1.5 rounded text-[#64748B] hover:text-rose-700 hover:bg-[#EDF2F7]"
            title="Delete secret"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ];

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Secrets' },
      ]}
      headerActions={
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Secret</span>
        </button>
      }
    >
      <div className="space-y-5">
        <div>
          <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">Secrets Manager</h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Encrypted text credentials, certificate files, and external KMS/Vault secret references.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search secrets..."
              className="pl-8 pr-3 py-1.5 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0C3346] w-64"
            />
          </div>
          <div className="flex items-center rounded-md bg-white border border-[#CBD5E1] p-0.5">
            {(['All', 'Text', 'File', 'Reference'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTypeFilter(t)}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                  typeFilter === t ? 'bg-[#0C3346] text-white' : 'text-[#64748B] hover:text-[#0C3346]'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        <DataTable data={filtered} columns={columns} rowKey={(s) => s.id} onRowClick={openEdit} />
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleSave}
            className="w-full max-w-lg rounded-xl border border-[#CBD5E1] bg-white overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-amber-700" />
                <h2 className="text-sm font-semibold text-[#0C3346]">
                  {editing ? 'Edit Secret Metadata' : 'Create Encrypted Secret'}
                </h2>
              </div>
              <button type="button" onClick={() => setModalOpen(false)} className="text-[#64748B] hover:text-[#0C3346]">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Secret Name *</label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Secret Type</label>
                  <select
                    value={type}
                    disabled={Boolean(editing)}
                    onChange={(e) => setType(e.target.value as any)}
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  >
                    <option value="Text">Text Secret</option>
                    <option value="File">File Secret</option>
                    <option value="Reference">Secret Reference</option>
                  </select>
                </div>
              </div>

              {!editing && (
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">
                    {type === 'Reference'
                      ? 'External Vault / AWS SM Path'
                      : type === 'File'
                      ? 'Encrypted File Path / Contents'
                      : 'Secret Value (Masked)'}
                  </label>
                  <input
                    type={type === 'Text' ? 'password' : 'text'}
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder={type === 'Reference' ? 'aws-sm://prod/secret-key' : '••••••••••••'}
                    required
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Access Scope</label>
                  <select
                    value={scope}
                    onChange={(e) => setScope(e.target.value as any)}
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  >
                    <option value="Project">Project</option>
                    <option value="Organization">Organization</option>
                    <option value="Account">Account</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Allowed Pipelines</label>
                  <input
                    type="text"
                    value={allowedPipelines}
                    onChange={(e) => setAllowedPipelines(e.target.value)}
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  />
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
                Save Secret
              </button>
            </div>
          </form>
        </div>
      )}
    </Layout>
  );
};
