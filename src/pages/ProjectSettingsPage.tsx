import React, { useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, Save, Server, ShieldCheck } from 'lucide-react';
import { Layout } from '../components/Layout';
import { useApp } from '../context/AppContext';
import { ToolAvailabilityItem, useAuth } from '../context/AuthContext';
import { apiRequest } from '../services/apiClient';

export const ProjectSettingsPage: React.FC = () => {
  const { activeProject, updateProjectSettings } = useApp();
  const { subscription, refreshSession } = useAuth();

  const [name, setName] = useState(activeProject.name);
  const [description, setDescription] = useState(activeProject.description);
  const [defaultBranch, setDefaultBranch] = useState(activeProject.defaultBranch);
  const [gitSyncEnabled, setGitSyncEnabled] = useState(activeProject.gitSyncEnabled);
  const [gitSyncRepo, setGitSyncRepo] = useState(activeProject.gitSyncRepo || '');
  const [tools, setTools] = useState<ToolAvailabilityItem[]>([]);
  const [toolsError, setToolsError] = useState('');
  const [loadingTools, setLoadingTools] = useState(false);

  useEffect(() => {
    setName(activeProject.name);
    setDescription(activeProject.description);
    setDefaultBranch(activeProject.defaultBranch);
    setGitSyncEnabled(activeProject.gitSyncEnabled);
    setGitSyncRepo(activeProject.gitSyncRepo || '');
  }, [activeProject]);

  const loadProvisionedTools = async () => {
    setLoadingTools(true);
    setToolsError('');
    try {
      const list = await apiRequest<ToolAvailabilityItem[]>('/api/subscriptions/current/tools');
      setTools(list);
    } catch (err: any) {
      setToolsError(err?.message || 'Unable to load provisioned tool statuses.');
    } finally {
      setLoadingTools(false);
    }
  };

  useEffect(() => {
    loadProvisionedTools();
  }, []);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    updateProjectSettings(activeProject.id, {
      name,
      description,
      defaultBranch,
      gitSyncEnabled,
      gitSyncRepo,
    });
  };

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Project Settings' },
      ]}
    >
      <div className="max-w-4xl space-y-6">
        <div>
          <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">Project Settings</h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Configure project metadata, Git Experience synchronization, RBAC members, and subscription stack status.
          </p>
        </div>

        {/* Subscription & Provisioned Tools */}
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#0C3346]" />
              <h2 className="text-sm font-semibold text-[#0C3346]">Subscription &amp; Provisioned Tools</h2>
            </div>
            <button
              type="button"
              onClick={() => {
                refreshSession();
                loadProvisionedTools();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingTools ? 'animate-spin' : ''}`} />
              <span>Refresh Stack Status</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-md border border-[#DCE4EC] bg-[#F4F7FA]">
              <div className="text-[#64748B]">Plan</div>
              <div className="text-[#0C3346] font-semibold mt-1">{subscription?.plan || 'Dedicated DevSecOps'}</div>
            </div>
            <div className="p-3 rounded-md border border-[#DCE4EC] bg-[#F4F7FA]">
              <div className="text-[#64748B]">Status</div>
              <div className="text-emerald-700 font-semibold mt-1">{subscription?.status || 'Unknown'}</div>
            </div>
            <div className="p-3 rounded-md border border-[#DCE4EC] bg-[#F4F7FA]">
              <div className="text-[#64748B]">Kubernetes Namespace</div>
              <div className="text-[#0C3346] font-mono mt-1">{subscription?.namespace || '-'}</div>
            </div>
            <div className="p-3 rounded-md border border-[#DCE4EC] bg-[#F4F7FA]">
              <div className="text-[#64748B]">Activated At</div>
              <div className="text-[#0C3346] font-mono tabular-nums mt-1">
                {subscription?.activated_at ? new Date(subscription.activated_at).toLocaleDateString() : '-'}
              </div>
            </div>
          </div>

          {toolsError ? (
            <div className="px-3.5 py-2.5 rounded-md border border-rose-200 bg-rose-50 text-xs text-rose-700">
              {toolsError}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {tools.map((t) => (
                <div key={t.tool_type} className="p-3 rounded-md border border-[#DCE4EC] bg-[#F4F7FA] space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0C3346] uppercase">
                      <Server className="w-3.5 h-3.5 text-[#0C3346]" />
                      <span>{t.tool_type}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                      <CheckCircle2 className="w-3 h-3" />
                      <span>{t.status}</span>
                    </span>
                  </div>
                  <div className="text-[11px] text-[#64748B] font-mono truncate">{t.instance_name}</div>
                </div>
              ))}
              {tools.length === 0 && !loadingTools && (
                <div className="col-span-full text-xs text-[#64748B]">
                  No dedicated tool instances registered for this workspace yet.
                </div>
              )}
            </div>
          )}
        </div>

        <form
          onSubmit={handleSave}
          className="rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4"
        >
          <h2 className="text-sm font-semibold text-[#0C3346]">General &amp; Git Experience</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-[#0F2433] mb-1">Project Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#0F2433] mb-1">Default Git Branch</label>
              <input
                type="text"
                value={defaultBranch}
                onChange={(e) => setDefaultBranch(e.target.value)}
                className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-[#0F2433] mb-1">Description</label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
            />
          </div>

          <div className="pt-2 space-y-3">
            <label className="flex items-center gap-2 text-xs text-[#0F2433]">
              <input
                type="checkbox"
                checked={gitSyncEnabled}
                onChange={(e) => setGitSyncEnabled(e.target.checked)}
              />
              <span>Enable Bi-Directional Git Experience Sync</span>
            </label>
            {gitSyncEnabled && (
              <div>
                <label className="block text-xs text-[#0F2433] mb-1">Default Sync Repository URL</label>
                <input
                  type="text"
                  value={gitSyncRepo}
                  onChange={(e) => setGitSyncRepo(e.target.value)}
                  className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                />
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-[#DCE4EC] flex justify-end">
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer whitespace-nowrap shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Save Settings</span>
            </button>
          </div>
        </form>

        {/* Project Members */}
        <div className="rounded-lg border border-[#CBD5E1] bg-white overflow-hidden">
          <div className="px-6 py-4 border-b border-[#DCE4EC]">
            <h2 className="text-sm font-semibold text-[#0C3346]">Access Control &amp; Members</h2>
          </div>
          <div className="divide-y divide-[#DCE4EC]">
            {activeProject.members.length === 0 ? (
              <div className="px-6 py-4 text-xs text-[#64748B]">
                Managed via tenant RBAC session.
              </div>
            ) : (
              activeProject.members.map((m) => (
                <div key={m.email} className="px-6 py-3 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-semibold text-[#0C3346]">{m.name}</div>
                    <div className="text-[#64748B] font-mono">{m.email}</div>
                  </div>
                  <span className="text-[#0C3346] font-medium">{m.role}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </Layout>
  );
};
