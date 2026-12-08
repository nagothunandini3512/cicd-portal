import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  Edit3,
  FolderGit2,
  FolderSearch,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { DataTable, DataTableColumn } from '../../components/DataTable';
import { ClusterConnectionIndicator } from '../../components/cd/GitOpsStatusBadge';
import { RepoDiscoveryDrawer } from '../../components/cd/RepoDiscoveryDrawer';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';
import { cdApi } from '../../services/gitops/cdApi';
import {
  GitOpsRepoAuthMethod,
  GitOpsRepoType,
  GitOpsRepository,
} from '../../types/gitops';
import { createId, formatRelativeTime } from '../../utils/formatters';

const AUTH_METHODS_BY_TYPE: Record<GitOpsRepoType, { id: GitOpsRepoAuthMethod; label: string }[]> = {
  Git: [
    { id: 'Public', label: 'Public / Anonymous' },
    { id: 'UsernamePassword', label: 'Username & Password' },
    { id: 'PersonalAccessToken', label: 'Personal Access Token (PAT)' },
    { id: 'SSHKey', label: 'SSH Private Key' },
    { id: 'GitHubApp', label: 'GitHub App Authentication' },
    { id: 'ExistingCredential', label: 'Existing Stored CI Credential' },
  ],
  Helm: [
    { id: 'Public', label: 'Public / Anonymous' },
    { id: 'UsernamePassword', label: 'Username & Password' },
    { id: 'PersonalAccessToken', label: 'Personal Access Token' },
    { id: 'ExistingCredential', label: 'Existing Stored CI Credential' },
  ],
  OCI: [
    { id: 'Public', label: 'Public / Anonymous' },
    { id: 'UsernamePassword', label: 'Username & Password' },
    { id: 'PersonalAccessToken', label: 'Registry Token / PAT' },
    { id: 'ExistingCredential', label: 'Existing Stored CI Credential' },
  ],
};

export const GitOpsRepositoriesPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { state: ciState, addToast } = useApp();
  const {
    gitops,
    refreshGitOpsData,
    upsertRepository,
    testRepositoryConnection,
    refreshRepository,
  } = useGitOps();

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | GitOpsRepoType>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRepoId, setEditingRepoId] = useState<string | null>(null);

  // Discovery Drawer & Secret Rotation Modal
  const [discoverRepo, setDiscoverRepo] = useState<GitOpsRepository | null>(null);
  const [rotateRepo, setRotateRepo] = useState<GitOpsRepository | null>(null);
  const [rotateAuthMethod, setRotateAuthMethod] = useState<GitOpsRepoAuthMethod>('PersonalAccessToken');
  const [rotateUsername, setRotateUsername] = useState('');
  const [rotateSecret, setRotateSecret] = useState('');
  const [rotating, setRotating] = useState(false);

  // Delete State with 409 force-detach handling
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [forceDelete, setForceDelete] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Form state
  const [name, setName] = useState('');
  const [repoType, setRepoType] = useState<GitOpsRepoType>('Git');
  const [provider, setProvider] = useState('github');
  const [url, setUrl] = useState('');
  const [authMethod, setAuthMethod] = useState<GitOpsRepoAuthMethod>('PersonalAccessToken');
  const [projectId, setProjectId] = useState(gitops.projects[0]?.id || 'default');
  const [username, setUsername] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [githubAppId, setGithubAppId] = useState('');
  const [githubInstallationId, setGithubInstallationId] = useState('');
  const [reusedCredId, setReusedCredId] = useState('');
  const [showAdvancedTls, setShowAdvancedTls] = useState(false);
  const [customCaPem, setCustomCaPem] = useState('');
  const [sshKnownHosts, setSshKnownHosts] = useState('');
  const [proxyUrl, setProxyUrl] = useState('');
  const [tlsSkipVerify, setTlsSkipVerify] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const compatibleCiCredentials = useMemo(() => {
    const connItems = ciState.connectors
      .filter((c) => ['GitHub', 'GitLab', 'Bitbucket', 'Nexus', 'DockerRegistry'].includes(c.type))
      .map((c) => ({ id: c.id, label: `Connector: ${c.name} (${c.type})` }));
    const secItems = ciState.secrets.map((s) => ({
      id: s.id,
      label: `Secret: ${s.name} (${s.maskedPreview})`,
    }));
    return [...connItems, ...secItems];
  }, [ciState.connectors, ciState.secrets]);

  const openAddModal = () => {
    setEditingRepoId(null);
    setName('');
    setRepoType('Git');
    setProvider('github');
    setUrl('');
    setAuthMethod('PersonalAccessToken');
    setProjectId(gitops.projects[0]?.id || 'default');
    setUsername('');
    setSecretValue('');
    setGithubAppId('');
    setGithubInstallationId('');
    setReusedCredId(compatibleCiCredentials[0]?.id || '');
    setCustomCaPem('');
    setSshKnownHosts('');
    setProxyUrl('');
    setTlsSkipVerify(false);
    setShowAdvancedTls(false);
    setTestResult(null);
    setModalOpen(true);
  };

  useEffect(() => {
    if (searchParams.get('action') === 'create') {
      openAddModal();
      setSearchParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const openEditModal = (repo: GitOpsRepository) => {
    setEditingRepoId(repo.id);
    setName(repo.name);
    setRepoType(repo.type);
    setProvider('github');
    setUrl(repo.url);
    setAuthMethod(repo.authMethod);
    setProjectId(repo.associatedProjectId || gitops.projects[0]?.id || 'default');
    setUsername('');
    setSecretValue('');
    setGithubAppId(repo.githubAppMeta?.appId || '');
    setGithubInstallationId(repo.githubAppMeta?.installationId || '');
    setReusedCredId(repo.credentialRefId || compatibleCiCredentials[0]?.id || '');
    setCustomCaPem('');
    setSshKnownHosts('');
    setProxyUrl('');
    setTlsSkipVerify(Boolean(repo.tlsSkipVerify));
    setShowAdvancedTls(Boolean(repo.tlsSkipVerify));
    setTestResult(null);
    setModalOpen(true);
  };

  const handleTest = async () => {
    setTestResult({ ok: true, message: 'Testing connection against tenant Argo CD...' });
    if (editingRepoId) {
      try {
        const res = await cdApi.testRepository(editingRepoId);
        setTestResult({
          ok: res.ok,
          message: String((res.details as any)?.message || (res.ok ? 'Connected to tenant Argo CD' : 'Connection test failed')),
        });
        void refreshGitOpsData();
        return;
      } catch {
        // Fall through to form-based test
      }
    }
    const res = await testRepositoryConnection({
      url,
      type: repoType,
      authMethod,
      credentialInput: secretValue || undefined,
      username: username || undefined,
      githubAppId,
      githubInstallationId,
      reusedCredentialId: reusedCredId,
    });
    setTestResult(res);
  };

  const handleRefreshRow = async (repo: GitOpsRepository) => {
    try {
      const res = await cdApi.testRepository(repo.id);
      addToast({
        type: res.ok ? 'success' : 'error',
        title: res.ok ? 'Repository Verified' : 'Verification Failed',
        description: String((res.details as any)?.message || repo.url),
      });
      await refreshGitOpsData();
    } catch {
      refreshRepository(repo.id);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (authMethod !== 'ExistingCredential' && authMethod !== 'GitHubApp') {
        await cdApi.upsertRepository({
          id: editingRepoId || undefined,
          name: name.trim(),
          type: repoType,
          provider,
          url: url.trim(),
          authMethod,
          associatedProjectId: projectId || 'default',
          username: username.trim() || undefined,
          rawSecretInput: secretValue || undefined,
          customCaPem: customCaPem.trim() || undefined,
          sshKnownHosts: sshKnownHosts.trim() || undefined,
          proxyUrl: proxyUrl.trim() || undefined,
          tlsSkipVerify,
        });
        await refreshGitOpsData();
        addToast({ type: 'success', title: 'Repository Saved', description: name.trim() });
        setModalOpen(false);
        return;
      }

      const reusedObj = compatibleCiCredentials.find((c) => c.id === reusedCredId);
      upsertRepository({
        id: editingRepoId || createId('grepo'),
        name: name.trim(),
        type: repoType,
        url: url.trim(),
        authMethod,
        associatedProjectId: projectId || 'default',
        connectionStatus: testResult?.ok ? 'Connected' : editingRepoId ? 'Connected' : 'Unverified',
        lastCheckedAt: new Date().toISOString(),
        lastCheckMessage: testResult?.message || 'Submitting to tenant Argo CD repository store',
        credentialRefId: authMethod === 'ExistingCredential' ? reusedCredId : undefined,
        credentialLabel: authMethod === 'ExistingCredential' ? reusedObj?.label : undefined,
        githubAppMeta:
          authMethod === 'GitHubApp'
            ? {
                appId: githubAppId.trim(),
                installationId: githubInstallationId.trim(),
                hasPrivateKey: Boolean(secretValue.trim() || editingRepoId),
              }
            : undefined,
        username: username.trim() || undefined,
        rawSecretInput: secretValue,
        tlsSkipVerify,
      });
      setModalOpen(false);
    } catch (err: any) {
      setTestResult({ ok: false, message: err?.message || 'Failed to save repository.' });
    } finally {
      setSaving(false);
    }
  };

  const handleRotateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rotateRepo || !rotateSecret.trim()) return;
    setRotating(true);
    try {
      await cdApi.rotateRepositorySecret(rotateRepo.id, {
        authMethod: rotateAuthMethod,
        username: rotateUsername.trim() || undefined,
        rawSecretInput: rotateSecret,
      });
      addToast({
        type: 'success',
        title: 'Credentials Rotated',
        description: `Updated encrypted credentials for ${rotateRepo.name}.`,
      });
      setRotateRepo(null);
      setRotateSecret('');
      setRotateUsername('');
      await refreshGitOpsData();
    } catch (err: any) {
      addToast({ type: 'error', title: 'Rotation Failed', description: err?.message || 'Error' });
    } finally {
      setRotating(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteId) return;
    setDeleteError('');
    try {
      await cdApi.deleteRepository(confirmDeleteId, forceDelete);
      addToast({ type: 'info', title: 'Repository Removed', description: 'Detached from tenant Argo CD.' });
      setConfirmDeleteId(null);
      setForceDelete(false);
      await refreshGitOpsData();
    } catch (err: any) {
      setDeleteError(err?.message || 'Cannot delete repository while referenced by applications.');
    }
  };

  const filteredRepos = useMemo(() => {
    const q = search.trim().toLowerCase();
    return gitops.repositories.filter((r) => {
      if (typeFilter !== 'all' && r.type !== typeFilter) return false;
      if (!q) return true;
      return r.name.toLowerCase().includes(q) || r.url.toLowerCase().includes(q);
    });
  }, [gitops.repositories, search, typeFilter]);

  const columns: DataTableColumn<GitOpsRepository>[] = [
    {
      key: 'name',
      header: 'Repository',
      sortable: true,
      sortValue: (r) => r.name,
      render: (r) => (
        <div>
          <div className="font-semibold text-[#0C3346] flex items-center gap-2">
            <FolderGit2 className="w-3.5 h-3.5 text-[#0C3346]" />
            <span>{r.name}</span>
          </div>
          <div className="text-[11px] font-mono text-[#64748B] truncate max-w-xs mt-0.5">{r.url}</div>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Type',
      render: (r) => (
        <span className="text-xs text-[#0F2433]">
          {r.type === 'Git' ? 'Git Repository' : r.type === 'Helm' ? 'Helm Repository' : 'OCI Helm Registry'}
        </span>
      ),
    },
    {
      key: 'auth',
      header: 'Authentication',
      render: (r) => (
        <div>
          <div className="text-xs text-[#0F2433]">{r.authMethod}</div>
          {r.maskedSecretPreview && (
            <div className="text-[11px] font-mono text-[#64748B] flex items-center gap-1 mt-0.5">
              <Lock className="w-3 h-3" />
              <span>{r.maskedSecretPreview}</span>
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'project',
      header: 'Project',
      render: (r) => {
        const p = gitops.projects.find((pr) => pr.id === r.associatedProjectId);
        return (
          <span className="text-xs text-[#0F2433]">
            {p?.name || (r.associatedProjectId === 'default' ? 'default' : '—')}
          </span>
        );
      },
    },
    {
      key: 'apps',
      header: 'Apps Using',
      align: 'right',
      render: (r) => {
        const count = gitops.applications.filter((a) =>
          a.sources.some((s) => s.repoId === r.id)
        ).length;
        return <span className="font-mono tabular-nums text-[#0C3346]">{count}</span>;
      },
    },
    {
      key: 'status',
      header: 'Connection Status',
      render: (r) => (
        <div>
          <ClusterConnectionIndicator status={r.connectionStatus} />
          <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
            {formatRelativeTime(r.lastCheckedAt)}
          </div>
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (r) => (
        <div className="inline-flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setDiscoverRepo(r)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346] text-[11px] text-[#0C3346] cursor-pointer"
            title="Discover branches, Helm charts, Kustomize overlays & files"
          >
            <FolderSearch className="w-3.5 h-3.5" />
            <span>Discover</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setRotateRepo(r);
              setRotateAuthMethod(r.authMethod);
              setRotateUsername('');
              setRotateSecret('');
            }}
            className="p-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:text-amber-700 text-[#475569] cursor-pointer"
            title="Rotate Credentials"
          >
            <KeyRound className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleRefreshRow(r)}
            className="p-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:text-[#0C3346] text-[#475569] cursor-pointer"
            title="Test & Refresh Connection"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => openEditModal(r)}
            className="p-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:text-[#0C3346] text-[#475569] cursor-pointer"
            title="Edit Repository"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setConfirmDeleteId(r.id);
              setForceDelete(false);
              setDeleteError('');
            }}
            className="p-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:text-rose-700 text-[#475569] cursor-pointer"
            title="Delete Repository"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ];

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'Repositories' }]}
      headerActions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/cd')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Overview</span>
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Connect Repository</span>
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {gitops.repositories.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search Git, Helm, or OCI repositories..."
                  className="pl-9 pr-3 py-2 w-72 rounded-md border border-[#CBD5E1] bg-white text-xs text-[#0C3346] placeholder-[#94A3B8]"
                />
              </div>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as 'all' | GitOpsRepoType)}
                className="rounded-md border border-[#CBD5E1] bg-white px-3 py-2 text-xs text-[#0C3346]"
              >
                <option value="all">All Repository Types</option>
                <option value="Git">Git Repository</option>
                <option value="Helm">Traditional Helm Repository</option>
                <option value="OCI">OCI Helm Registry</option>
              </select>
            </div>
            <div className="text-xs text-[#64748B] flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-emerald-700" />
              <span>Write-only encrypted vault; inspect branches, charts & YAML via Discover.</span>
            </div>
          </div>
        )}

        <DataTable
          data={filteredRepos}
          columns={columns}
          rowKey={(r) => r.id}
          emptyTitle="No repositories connected"
          emptyDescription="Connect a Git repository, Helm repository or OCI registry to configure your deployment source."
          emptyAction={
            <button
              type="button"
              onClick={openAddModal}
              className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
            >
              Connect Repository
            </button>
          }
        />
      </div>

      {/* Add / Edit Repository Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
            <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between shrink-0">
              <h2 className="text-base font-bold text-[#0C3346]">
                {editingRepoId ? 'Edit GitOps Repository' : 'Add GitOps Repository'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSave(e)} className="flex-1 overflow-y-auto p-6 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Repository Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. gitops-manifests"
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Repository Type *
                  </label>
                  <select
                    value={repoType}
                    onChange={(e) => {
                      const next = e.target.value as GitOpsRepoType;
                      setRepoType(next);
                      const validMethods = AUTH_METHODS_BY_TYPE[next].map((m) => m.id);
                      if (!validMethods.includes(authMethod)) {
                        setAuthMethod(validMethods[0]);
                      }
                    }}
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  >
                    <option value="Git">Git Repository</option>
                    <option value="Helm">Traditional Helm Repository</option>
                    <option value="OCI">OCI Helm Registry</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Provider
                  </label>
                  <select
                    value={provider}
                    onChange={(e) => setProvider(e.target.value)}
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  >
                    <option value="github">GitHub</option>
                    <option value="gitlab">GitLab</option>
                    <option value="bitbucket">Bitbucket</option>
                    <option value="gitea">Gitea / Self-Hosted</option>
                    <option value="helm">Helm / ChartMuseum</option>
                    <option value="oci">OCI Registry</option>
                  </select>
                </div>

                <div className="md:col-span-3">
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Repository URL *
                  </label>
                  <input
                    type="text"
                    required
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder={
                      repoType === 'OCI'
                        ? 'oci://ghcr.io/org/charts'
                        : repoType === 'Helm'
                        ? 'https://charts.example.com/helm/'
                        : 'https://github.com/org/gitops-manifests.git'
                    }
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346]"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Authentication Method *
                  </label>
                  <select
                    value={authMethod}
                    onChange={(e) => {
                      setAuthMethod(e.target.value as GitOpsRepoAuthMethod);
                      setTestResult(null);
                    }}
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  >
                    {AUTH_METHODS_BY_TYPE[repoType].map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Associated AppProject *
                  </label>
                  <select
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  >
                    {gitops.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                    <option value="default">default (Argo CD system project)</option>
                  </select>
                </div>
              </div>

              {authMethod === 'UsernamePassword' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 rounded-lg border border-[#CBD5E1] bg-white p-4">
                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">Username</label>
                    <input
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs text-[#0C3346]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">
                      Password (Write-Only)
                    </label>
                    <input
                      type="password"
                      value={secretValue}
                      onChange={(e) => setSecretValue(e.target.value)}
                      placeholder={editingRepoId ? 'Leave blank to keep existing secret' : '••••••••'}
                      className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs text-[#0C3346]"
                    />
                  </div>
                </div>
              )}

              {authMethod === 'PersonalAccessToken' && (
                <div className="rounded-lg border border-[#CBD5E1] bg-white p-4">
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Personal Access Token (Write-Only)
                  </label>
                  <input
                    type="password"
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder={editingRepoId ? 'Leave blank to retain stored PAT' : 'ghp_... / glpat-...'}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                  />
                </div>
              )}

              {authMethod === 'SSHKey' && (
                <div className="rounded-lg border border-[#CBD5E1] bg-white p-4">
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    SSH Private Key (Write-Only)
                  </label>
                  <textarea
                    rows={4}
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder={
                      editingRepoId
                        ? 'Leave blank to retain stored SSH private key'
                        : '-----BEGIN OPENSSH PRIVATE KEY-----'
                    }
                    className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                  />
                </div>
              )}

              {authMethod === 'GitHubApp' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 rounded-lg border border-[#CBD5E1] bg-white p-4">
                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">GitHub App ID *</label>
                    <input
                      type="text"
                      value={githubAppId}
                      onChange={(e) => setGithubAppId(e.target.value)}
                      placeholder="e.g. 849201"
                      className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">Installation ID *</label>
                    <input
                      type="text"
                      value={githubInstallationId}
                      onChange={(e) => setGithubInstallationId(e.target.value)}
                      placeholder="e.g. 4821940"
                      className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">
                      GitHub App Private Key PEM (Write-Only)
                    </label>
                    <textarea
                      rows={3}
                      value={secretValue}
                      onChange={(e) => setSecretValue(e.target.value)}
                      placeholder="-----BEGIN RSA PRIVATE KEY-----"
                      className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                    />
                  </div>
                </div>
              )}

              {authMethod === 'ExistingCredential' && (
                <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-2">
                  <label className="block text-xs font-medium text-[#0F2433]">
                    Reuse Existing Compatible CI Credential (Read-Only Reference)
                  </label>
                  <select
                    value={reusedCredId}
                    onChange={(e) => setReusedCredId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs text-[#0C3346]"
                  >
                    {compatibleCiCredentials.length === 0 ? (
                      <option value="">No CI connectors or secrets available</option>
                    ) : (
                      compatibleCiCredentials.map((cred) => (
                        <option key={cred.id} value={cred.id}>
                          {cred.label}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              )}

              {/* Advanced TLS & Network Controls */}
              <div className="rounded-lg border border-[#CBD5E1] bg-white p-3">
                <button
                  type="button"
                  onClick={() => setShowAdvancedTls((v) => !v)}
                  className="text-xs font-medium text-[#0C3346] hover:underline cursor-pointer"
                >
                  {showAdvancedTls ? 'Hide Advanced TLS & Network Settings' : 'Show Advanced TLS & Network Settings (Custom CA, SSH Known Hosts, Proxy)'}
                </button>
                {showAdvancedTls && (
                  <div className="mt-3 space-y-3 pt-3 border-t border-[#CBD5E1]">
                    <div>
                      <label className="block text-[11px] font-medium text-[#0F2433] mb-1">
                        Custom CA Certificate (PEM)
                      </label>
                      <textarea
                        rows={3}
                        value={customCaPem}
                        onChange={(e) => setCustomCaPem(e.target.value)}
                        placeholder="-----BEGIN CERTIFICATE-----"
                        className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[#0F2433] mb-1">
                        SSH Known Hosts Entries
                      </label>
                      <textarea
                        rows={2}
                        value={sshKnownHosts}
                        onChange={(e) => setSshKnownHosts(e.target.value)}
                        placeholder="github.com ssh-ed25519 AAAA..."
                        className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[#0F2433] mb-1">
                        Outbound HTTPS Proxy URL
                      </label>
                      <input
                        type="text"
                        value={proxyUrl}
                        onChange={(e) => setProxyUrl(e.target.value)}
                        placeholder="http://proxy.internal:8080"
                        className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-amber-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={tlsSkipVerify}
                        onChange={(e) => setTlsSkipVerify(e.target.checked)}
                      />
                      <span>Skip TLS Certificate Verification (Insecure — non-production only)</span>
                    </label>
                  </div>
                )}
              </div>

              {testResult && (
                <div
                  className={`rounded-md border px-3.5 py-2.5 flex items-start gap-2 text-xs ${
                    testResult.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-rose-200 bg-rose-50 text-rose-700'
                  }`}
                >
                  {testResult.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                  )}
                  <span>{testResult.message}</span>
                </div>
              )}

              <div className="pt-3 border-t border-[#CBD5E1] flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => void handleTest()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0C3346] cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Test Connection</span>
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                  >
                    {saving ? 'Saving...' : editingRepoId ? 'Save Changes' : 'Connect Repository'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Secret Rotation Modal */}
      {rotateRepo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0C3346]">
                Rotate Repository Secret · {rotateRepo.name}
              </h3>
              <button
                type="button"
                onClick={() => setRotateRepo(null)}
                className="text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleRotateSubmit(e)} className="space-y-3">
              <div>
                <label className="block text-xs text-[#0F2433] mb-1">Auth Method</label>
                <select
                  value={rotateAuthMethod}
                  onChange={(e) => setRotateAuthMethod(e.target.value as GitOpsRepoAuthMethod)}
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                >
                  {AUTH_METHODS_BY_TYPE[rotateRepo.type]
                    .filter((m) => m.id !== 'Public' && m.id !== 'ExistingCredential')
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                </select>
              </div>
              {rotateAuthMethod === 'UsernamePassword' && (
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Username</label>
                  <input
                    type="text"
                    value={rotateUsername}
                    onChange={(e) => setRotateUsername(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs text-[#0F2433] mb-1">New Token / Key / Password *</label>
                <textarea
                  rows={rotateAuthMethod === 'SSHKey' ? 4 : 2}
                  required
                  value={rotateSecret}
                  onChange={(e) => setRotateSecret(e.target.value)}
                  placeholder="Enter new credential (write-only)..."
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRotateRepo(null)}
                  className="px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={rotating}
                  className="px-3.5 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {rotating ? 'Rotating...' : 'Rotate Secret'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation with 409 Conflict Force Option */}
      {confirmDeleteId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <h3 className="text-sm font-bold text-[#0C3346]">Remove GitOps Repository?</h3>
            <p className="text-xs text-[#475569]">
              Detaches the repository from your tenant Argo CD instance. Existing CI connectors and Git commits are unaffected.
            </p>
            {deleteError && (
              <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 space-y-2">
                <div>{deleteError}</div>
                <label className="flex items-center gap-2 text-amber-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={forceDelete}
                    onChange={(e) => setForceDelete(e.target.checked)}
                  />
                  <span>Force remove repository despite linked applications</span>
                </label>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="px-3.5 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
              >
                {forceDelete ? 'Force Remove' : 'Remove Repository'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Repository Auto-Discovery Drawer */}
      <RepoDiscoveryDrawer
        open={Boolean(discoverRepo)}
        repository={discoverRepo}
        onClose={() => setDiscoverRepo(null)}
        onSelectPath={(sel) => {
          setDiscoverRepo(null);
          navigate(
            `/cd/applications?action=create&repoId=${encodeURIComponent(sel.repoId)}&ref=${encodeURIComponent(
              sel.ref
            )}&path=${encodeURIComponent(sel.path)}&sourceKind=${encodeURIComponent(sel.sourceKind)}`
          );
        }}
      />
    </Layout>
  );
};
