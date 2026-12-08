import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  Container,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';
import { cdApi } from '../../services/gitops/cdApi';
import { CDContainerRegistry } from '../../types/gitops';
import { formatRelativeTime } from '../../utils/formatters';

export const GitOpsRegistriesPage: React.FC = () => {
  const navigate = useNavigate();
  const { addToast } = useApp();
  const { gitops, refreshGitOpsData } = useGitOps();

  const [registries, setRegistries] = useState<CDContainerRegistry[]>([]);
  const [loading, setLoading] = useState(true);

  // Add Registry Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [registryType, setRegistryType] = useState('harbor');
  const [registryUrl, setRegistryUrl] = useState('');
  const [projectId, setProjectId] = useState(gitops.projects[0]?.id || 'default');
  const [imagePullSecretName, setImagePullSecretName] = useState('regcred');
  const [authType, setAuthType] = useState('UsernamePassword');
  const [username, setUsername] = useState('');
  const [passwordOrToken, setPasswordOrToken] = useState('');
  const [tlsVerify, setTlsVerify] = useState(true);

  // Inspect Tags Modal
  const [inspectReg, setInspectReg] = useState<CDContainerRegistry | null>(null);
  const [inspectRepoPath, setInspectRepoPath] = useState('library/nginx');
  const [inspecting, setInspecting] = useState(false);
  const [inspectResult, setInspectResult] = useState<{
    registryUrl: string;
    repository: string;
    artifacts?: { digest: string; tags: string[]; pushTime?: string; scanOverview?: Record<string, unknown> }[];
    tags?: string[];
  } | null>(null);

  const loadRegistries = useCallback(async () => {
    setLoading(true);
    try {
      const list = await cdApi.listRegistries();
      setRegistries(list || []);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Failed to Load Registries',
        description: err?.message || 'Unable to load container registries.',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadRegistries();
  }, [loadRegistries]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const saved = await cdApi.upsertRegistry({
        name: name.trim(),
        registryType,
        registryUrl: registryUrl.trim(),
        projectId: projectId || 'default',
        imagePullSecretName: imagePullSecretName.trim() || 'regcred',
        authType,
        username: username.trim() || undefined,
        passwordOrToken: passwordOrToken.trim() || undefined,
        tlsVerify,
      });
      setRegistries((prev) => [saved, ...prev]);
      setModalOpen(false);
      setName('');
      setRegistryUrl('');
      setUsername('');
      setPasswordOrToken('');
      addToast({
        type: 'success',
        title: 'Container Registry Registered',
        description: `${saved.name} (${saved.registryUrl})`,
      });
      void refreshGitOpsData();
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Registration Failed',
        description: err?.message || 'Unable to register container registry.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (reg: CDContainerRegistry) => {
    try {
      await cdApi.deleteRegistry(reg.id);
      setRegistries((prev) => prev.filter((r) => r.id !== reg.id));
      addToast({ type: 'info', title: 'Registry Removed', description: reg.name });
      void refreshGitOpsData();
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Delete Failed',
        description: err?.message || 'Unable to remove container registry.',
      });
    }
  };

  const handleInspect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectReg || !inspectRepoPath.trim()) return;
    setInspecting(true);
    try {
      const res = await cdApi.inspectRegistryTags(inspectReg.id, inspectRepoPath.trim());
      setInspectResult(res);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Tag Inspection Failed',
        description: err?.message || 'Unable to inspect tags/digests from registry.',
      });
    } finally {
      setInspecting(false);
    }
  };

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'Container Registries' }]}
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
            onClick={() => void loadRegistries()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Registry</span>
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-4">
          <h1 className="text-base font-bold text-[#0C3346] flex items-center gap-2">
            <Container className="w-4 h-4 text-[#0C3346]" />
            <span>Container & OCI Registries</span>
          </h1>
          <p className="text-xs text-[#475569] mt-0.5">
            Automatically reuses provisioned platform Harbor and Nexus Docker registries alongside custom OCI credentials for image pull secrets, Helm OCI charts, and digest inspection.
          </p>
        </div>

        {loading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-[#64748B]">
            <Loader2 className="w-4 h-4 animate-spin text-[#0C3346]" />
            <span>Loading container registries...</span>
          </div>
        ) : registries.length === 0 ? (
          <div className="rounded-lg border border-[#CBD5E1] bg-white py-14 text-center space-y-2">
            <Layers className="w-7 h-7 text-[#0C3346] mx-auto" />
            <div className="text-sm font-semibold text-[#0C3346]">No container registries registered</div>
            <p className="text-xs text-[#64748B]">
              Add Harbor, Nexus, ECR, ACR, GCR, or DockerHub credentials to inspect image digests and wire pull secrets.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {registries.map((reg) => (
              <div
                key={reg.id}
                className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-[#0C3346]">{reg.name}</span>
                      {reg.reusedFromPlatform ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                          Platform {reg.registryType.toUpperCase()}
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-[#EBF2F7] text-[#0C3346] border border-[#CBD8E4] text-[10px] font-semibold">
                          {reg.registryType.toUpperCase()}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-mono text-[#0C3346] mt-1">{reg.registryUrl}</div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setInspectReg(reg);
                        setInspectResult(null);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
                    >
                      <Search className="w-3 h-3" />
                      <span>Inspect Tags</span>
                    </button>
                    {!reg.reusedFromPlatform && (
                      <button
                        type="button"
                        onClick={() => void handleDelete(reg)}
                        className="p-1.5 text-[#64748B] hover:text-rose-700 cursor-pointer"
                        title="Delete Registry"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#DCE4EC] text-[11px]">
                  <div>
                    <span className="text-[#64748B] block">Pull Secret</span>
                    <span className="font-mono text-[#0F2433]">{reg.imagePullSecretName}</span>
                  </div>
                  <div>
                    <span className="text-[#64748B] block">Auth Mode</span>
                    <span className="text-[#0F2433]">{reg.authType}</span>
                  </div>
                  <div>
                    <span className="text-[#64748B] block">Status</span>
                    <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                      <CheckCircle2 className="w-3 h-3" />
                      <span>{reg.status}</span>
                    </span>
                  </div>
                </div>
                {reg.lastVerifiedAt && (
                  <div className="text-[11px] text-[#64748B]">
                    Verified {formatRelativeTime(reg.lastVerifiedAt)}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Add Registry Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between">
              <h2 className="text-base font-bold text-[#0C3346]">Register Container / OCI Registry</h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSave(e)} className="p-6 space-y-3 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#0F2433] mb-1">Display Name *</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Corporate Harbor"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">Registry Type *</label>
                  <select
                    value={registryType}
                    onChange={(e) => setRegistryType(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    <option value="harbor">Harbor</option>
                    <option value="nexus">Nexus Docker</option>
                    <option value="ecr">AWS ECR</option>
                    <option value="acr">Azure ACR</option>
                    <option value="gcr">Google Artifact Registry / GCR</option>
                    <option value="ghcr">GitHub Container Registry (GHCR)</option>
                    <option value="dockerhub">Docker Hub</option>
                    <option value="oci">Generic OCI</option>
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[#0F2433] mb-1">Registry URL *</label>
                  <input
                    type="text"
                    required
                    value={registryUrl}
                    onChange={(e) => setRegistryUrl(e.target.value)}
                    placeholder="https://harbor.company.internal"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">AppProject Scope</label>
                  <select
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    {gitops.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                    <option value="default">default</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">ImagePullSecret Name</label>
                  <input
                    type="text"
                    value={imagePullSecretName}
                    onChange={(e) => setImagePullSecretName(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">Authentication Method</label>
                  <select
                    value={authType}
                    onChange={(e) => setAuthType(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    <option value="UsernamePassword">Username & Password</option>
                    <option value="Token">Robot / Access Token</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">Username / Robot ID</label>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[#0F2433] mb-1">Password / Token (Encrypted at rest)</label>
                  <input
                    type="password"
                    value={passwordOrToken}
                    onChange={(e) => setPasswordOrToken(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 text-[#0F2433] cursor-pointer">
                <input
                  type="checkbox"
                  checked={tlsVerify}
                  onChange={(e) => setTlsVerify(e.target.checked)}
                />
                <span>Verify Registry TLS Certificate</span>
              </label>

              <div className="pt-3 border-t border-[#CBD5E1] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-3.5 py-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded bg-[#0C3346] hover:bg-[#134760] font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save Registry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Inspect Repository Tags & Digests Modal */}
      {inspectReg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-3xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-[#0C3346]">Inspect Image Tags & Digests</h2>
                <p className="text-[11px] font-mono text-[#0C3346]">{inspectReg.registryUrl}</p>
              </div>
              <button
                type="button"
                onClick={() => setInspectReg(null)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs">
              <form onSubmit={(e) => void handleInspect(e)} className="flex gap-2">
                <input
                  type="text"
                  value={inspectRepoPath}
                  onChange={(e) => setInspectRepoPath(e.target.value)}
                  placeholder="project/image-name (e.g. apps/payments-api)"
                  className="flex-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                />
                <button
                  type="submit"
                  disabled={inspecting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#0C3346] hover:bg-[#134760] font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {inspecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                  <span>Fetch Tags</span>
                </button>
              </form>

              {inspectResult && (
                <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 space-y-2 max-h-96 overflow-y-auto">
                  {inspectResult.artifacts && inspectResult.artifacts.length > 0 ? (
                    inspectResult.artifacts.map((art, i) => (
                      <div
                        key={art.digest || i}
                        className="rounded border border-[#CBD5E1] bg-white p-3 space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap gap-1.5">
                            {(art.tags || []).map((tag) => (
                              <span
                                key={tag}
                                className="px-2 py-0.5 rounded bg-[#EBF2F7] text-[#0C3346] border border-[#CBD8E4] font-mono text-[11px]"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                          {art.pushTime && (
                            <span className="text-[11px] text-[#64748B]">{art.pushTime}</span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-[#475569] break-all">
                          {art.digest}
                        </div>
                        {art.scanOverview && Object.keys(art.scanOverview).length > 0 && (
                          <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 pt-1">
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span className="font-mono">{JSON.stringify(art.scanOverview)}</span>
                          </div>
                        )}
                      </div>
                    ))
                  ) : inspectResult.tags && inspectResult.tags.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {inspectResult.tags.map((t) => (
                        <span
                          key={t}
                          className="px-2 py-1 rounded bg-[#F8FAFC] border border-[#CBD5E1] font-mono text-[#0F2433]"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="py-6 text-center text-[#64748B]">
                      No tags returned for {inspectResult.repository}.
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
};
