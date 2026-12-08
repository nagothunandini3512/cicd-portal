import React, { useState } from 'react';
import { FolderGit2, GitBranch, GitCommit, Plus, Search, X } from 'lucide-react';
import { Layout } from '../components/Layout';
import { DataTable, DataTableColumn } from '../components/DataTable';
import { StatusBadge } from '../components/StatusBadge';
import { useApp } from '../context/AppContext';
import { RepositoryItem } from '../types/cicd';
import { createId, formatRelativeTime, shortCommit } from '../utils/formatters';

export const RepositoriesPage: React.FC = () => {
  const { state, activeProject, addRepository } = useApp();
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);

  const [fullName, setFullName] = useState('');
  const [provider, setProvider] = useState<RepositoryItem['provider']>('GitHub');
  const [url, setUrl] = useState('https://github.com/acme-cloud/');
  const [defaultBranch, setDefaultBranch] = useState('main');

  const filtered = state.repositories.filter((r) => {
    const q = search.trim().toLowerCase();
    return !q || r.fullName.toLowerCase().includes(q) || r.provider.toLowerCase().includes(q);
  });

  const handleConnect = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) return;
    addRepository({
      id: createId('repo'),
      name: fullName.split('/').pop() || fullName,
      fullName: fullName.trim(),
      provider,
      connectorId: state.connectors.find((c) => c.type === provider)?.id || 'conn_github_ent',
      url: url.trim(),
      defaultBranch: defaultBranch.trim() || 'main',
      branches: [defaultBranch.trim() || 'main', 'develop'],
      lastCommitId: Math.random().toString(16).slice(2, 18),
      lastCommitMessage: 'chore: initialize pipeline repository integration',
      lastCommitAuthor: 'Elena Rostova',
      lastUpdatedAt: new Date().toISOString(),
      webhookActive: true,
    });
    setModalOpen(false);
    setFullName('');
  };

  const columns: DataTableColumn<RepositoryItem>[] = [
    {
      key: 'name',
      header: 'Repository',
      render: (r) => (
        <div>
          <div className="font-semibold text-[#0C3346] flex items-center gap-1.5">
            <FolderGit2 className="w-3.5 h-3.5 text-[#0C3346]" />
            <span>{r.fullName}</span>
          </div>
          <div className="text-[11px] text-[#64748B] font-mono truncate max-w-xs">{r.url}</div>
        </div>
      ),
    },
    { key: 'provider', header: 'Provider', render: (r) => r.provider },
    {
      key: 'branch',
      header: 'Default Branch',
      render: (r) => (
        <span className="inline-flex items-center gap-1 font-mono text-xs text-[#0F2433]">
          <GitBranch className="w-3 h-3 text-[#0C3346]" />
          <span>{r.defaultBranch}</span>
          <span className="text-[#64748B]">({r.branches.length})</span>
        </span>
      ),
    },
    {
      key: 'commit',
      header: 'Latest Commit',
      render: (r) => (
        <div className="max-w-xs truncate">
          <span className="inline-flex items-center gap-1 font-mono text-xs text-[#0C3346] mr-1.5">
            <GitCommit className="w-3 h-3" />
            <span>{shortCommit(r.lastCommitId)}</span>
          </span>
          <span className="text-xs text-[#475569]">{r.lastCommitMessage}</span>
        </div>
      ),
    },
    {
      key: 'webhook',
      header: 'Webhook',
      render: (r) => <StatusBadge status={r.webhookActive ? 'Connected' : 'Disconnected'} />,
    },
    {
      key: 'updated',
      header: 'Last Activity',
      align: 'right',
      render: (r) => (
        <span className="text-xs text-[#64748B] tabular-nums">
          {formatRelativeTime(r.lastUpdatedAt)}
        </span>
      ),
    },
  ];

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Repositories' },
      ]}
      headerActions={
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Connect Repository</span>
        </button>
      }
    >
      <div className="space-y-5">
        <div>
          <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">Git Repositories</h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Connected source code and GitOps manifest repositories across GitHub, GitLab, and Bitbucket.
          </p>
        </div>

        <div className="relative w-72">
          <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search repositories..."
            className="w-full pl-8 pr-3 py-1.5 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0C3346]"
          />
        </div>

        <DataTable data={filtered} columns={columns} rowKey={(r) => r.id} />
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleConnect}
            className="w-full max-w-md rounded-xl border border-[#CBD5E1] bg-white overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0C3346]">Connect Git Repository</h2>
              <button type="button" onClick={() => setModalOpen(false)} className="text-[#64748B] hover:text-[#0C3346]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs text-[#0F2433] mb-1">Provider</label>
                <select
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as any)}
                  className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                >
                  <option value="GitHub">GitHub</option>
                  <option value="GitLab">GitLab</option>
                  <option value="Bitbucket">Bitbucket</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#0F2433] mb-1">Repository Full Name *</label>
                <input
                  type="text"
                  placeholder="acme-cloud/billing-service"
                  value={fullName}
                  onChange={(e) => {
                    setFullName(e.target.value);
                    setUrl(`https://github.com/${e.target.value}.git`);
                  }}
                  required
                  className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                />
              </div>
              <div>
                <label className="block text-xs text-[#0F2433] mb-1">Clone URL</label>
                <input
                  type="text"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                />
              </div>
              <div>
                <label className="block text-xs text-[#0F2433] mb-1">Default Branch</label>
                <input
                  type="text"
                  value={defaultBranch}
                  onChange={(e) => setDefaultBranch(e.target.value)}
                  className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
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
                Connect
              </button>
            </div>
          </form>
        </div>
      )}
    </Layout>
  );
};
