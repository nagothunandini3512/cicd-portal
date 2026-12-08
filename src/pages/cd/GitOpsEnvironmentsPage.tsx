import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Edit3,
  Globe2,
  Loader2,
  Plus,
  Rocket,
  Save,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';
import { cdApi } from '../../services/gitops/cdApi';
import {
  CDEnvironmentPolicy,
  EnvironmentClusterBinding,
  GitOpsEnvironment,
  LogicalEnvironmentType,
} from '../../types/gitops';
import {
  DEFAULT_AUTO_SYNC_POLICY,
  DEFAULT_MANUAL_SYNC_POLICY,
} from '../../services/gitops/gitopsSeedData';
import {
  DeploymentOutcomeIndicator,
  HealthStatusIndicator,
  SyncStatusIndicator,
} from '../../components/cd/GitOpsStatusBadge';
import { createId, formatRelativeTime } from '../../utils/formatters';

const ENV_TYPES: LogicalEnvironmentType[] = [
  'Development',
  'QA',
  'Testing',
  'Staging',
  'Pre-Production',
  'Production',
  'Custom',
];

const DEFAULT_POLICY: CDEnvironmentPolicy = {
  syncMode: 'Manual',
  requireManualApproval: false,
  minApprovals: 1,
  authorizedApproverRoles: ['PlatformAdmin', 'CDProjectAdmin', 'CDReleaseManager'],
  authorizedApproverUserIds: [],
  preventSelfApproval: true,
  allowedCiBranches: [],
  allowedVersionPatterns: [],
  requireSonarQubeQG: false,
  trivyMaxCritical: null,
  trivyMaxHigh: null,
  blockOnTrivySecrets: false,
  allowedRegistries: [],
  requireImmutableDigests: false,
  autoPrune: false,
  selfHeal: false,
  enforceDeploymentWindows: true,
  rollbackPolicy: {},
};

export const GitOpsEnvironmentsPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { addToast } = useApp();
  const { gitops, upsertEnvironment, deleteEnvironment, refreshGitOpsData } = useGitOps();

  const [selectedEnvId, setSelectedEnvId] = useState<string>(gitops.environments[0]?.id || '');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingEnvId, setEditingEnvId] = useState<string | null>(null);
  const [confirmDeleteEnv, setConfirmDeleteEnv] = useState<GitOpsEnvironment | null>(null);

  // Environment Policy Editor State
  const [policy, setPolicy] = useState<CDEnvironmentPolicy>(DEFAULT_POLICY);
  const [loadingPolicy, setLoadingPolicy] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [allowedBranchesInput, setAllowedBranchesInput] = useState('');
  const [allowedRegistriesInput, setAllowedRegistriesInput] = useState('');
  const [approverRolesInput, setApproverRolesInput] = useState('');

  // Form state
  const [name, setName] = useState('');
  const [envType, setEnvType] = useState<LogicalEnvironmentType>('Development');
  const [customTypeName, setCustomTypeName] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState(gitops.projects[0]?.id || 'default');
  const [defaultNamespace, setDefaultNamespace] = useState('');
  const [defaultSyncMode, setDefaultSyncMode] = useState<'Manual' | 'Automatic'>('Manual');
  const [bindings, setBindings] = useState<EnvironmentClusterBinding[]>([]);

  const activeEnv =
    gitops.environments.find((e) => e.id === selectedEnvId) || gitops.environments[0];

  useEffect(() => {
    if (!activeEnv) return;
    let cancelled = false;
    setLoadingPolicy(true);
    cdApi
      .getEnvironmentPolicy(activeEnv.id)
      .then((res) => {
        if (cancelled) return;
        setPolicy(res);
        setAllowedBranchesInput((res.allowedCiBranches || []).join(', '));
        setAllowedRegistriesInput((res.allowedRegistries || []).join(', '));
        setApproverRolesInput((res.authorizedApproverRoles || []).join(', '));
      })
      .catch(() => {
        if (!cancelled) {
          setPolicy({
            ...DEFAULT_POLICY,
            syncMode: activeEnv.defaultSyncPolicy?.mode || 'Manual',
          });
          setAllowedBranchesInput('');
          setAllowedRegistriesInput('');
          setApproverRolesInput(DEFAULT_POLICY.authorizedApproverRoles.join(', '));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPolicy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeEnv?.id]);

  const openCreateModal = () => {
    setEditingEnvId(null);
    setName('');
    setEnvType('Development');
    setCustomTypeName('');
    setDescription('');
    setProjectId(gitops.projects[0]?.id || 'default');
    setDefaultNamespace('');
    setDefaultSyncMode('Manual');
    const firstCluster = gitops.clusters[0];
    setBindings(
      firstCluster
        ? [
            {
              clusterId: firstCluster.id,
              namespace: firstCluster.allowedNamespaces[0] || '',
            },
          ]
        : []
    );
    setModalOpen(true);
  };

  useEffect(() => {
    if (searchParams.get('action') === 'create') {
      openCreateModal();
      setSearchParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const openEditModal = (env: GitOpsEnvironment) => {
    setEditingEnvId(env.id);
    setName(env.name);
    setEnvType(env.type);
    setCustomTypeName(env.customTypeName || '');
    setDescription(env.description);
    setProjectId(env.projectId || gitops.projects[0]?.id || 'default');
    setDefaultNamespace(env.defaultNamespace || '');
    setDefaultSyncMode(env.defaultSyncPolicy?.mode || 'Manual');
    setBindings(env.clusterBindings.length > 0 ? [...env.clusterBindings] : []);
    setModalOpen(true);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const saved = upsertEnvironment({
      id: editingEnvId || createId('genv'),
      name: name.trim(),
      type: envType,
      customTypeName: envType === 'Custom' ? customTypeName.trim() : undefined,
      description: description.trim(),
      projectId: projectId || 'default',
      clusterBindings: bindings.filter((b) => b.clusterId && b.namespace.trim()),
      defaultNamespace: defaultNamespace.trim() || undefined,
      defaultSyncPolicy:
        defaultSyncMode === 'Automatic' ? DEFAULT_AUTO_SYNC_POLICY : DEFAULT_MANUAL_SYNC_POLICY,
    });
    setSelectedEnvId(saved.id);
    setModalOpen(false);
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeEnv) return;
    setSavingPolicy(true);
    try {
      const updated = await cdApi.updateEnvironmentPolicy(activeEnv.id, {
        ...policy,
        allowedCiBranches: allowedBranchesInput
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        allowedRegistries: allowedRegistriesInput
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        authorizedApproverRoles: approverRolesInput
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setPolicy(updated);
      addToast({
        type: 'success',
        title: 'Governance Policy Saved',
        description: `Updated policy gates for ${activeEnv.name}.`,
      });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Policy Save Failed',
        description: err?.message || 'Unable to update environment policy.',
      });
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteEnv) return;
    try {
      await cdApi.deleteEnvironment(confirmDeleteEnv.id);
      await refreshGitOpsData();
      addToast({ type: 'info', title: 'Environment Deleted', description: confirmDeleteEnv.name });
      setConfirmDeleteEnv(null);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Delete Blocked',
        description: err?.message || 'Environment may have active applications.',
      });
      deleteEnvironment(confirmDeleteEnv.id);
      setConfirmDeleteEnv(null);
    }
  };

  const envApps = activeEnv
    ? gitops.applications.filter((a) => a.environmentId === activeEnv.id)
    : [];
  const envDeployments = activeEnv
    ? gitops.deployments.filter((d) => d.environmentId === activeEnv.id)
    : [];

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'Environments' }]}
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
            onClick={() => navigate('/cd/releases')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0C3346] cursor-pointer"
          >
            <Rocket className="w-3.5 h-3.5" />
            <span>Promote Release</span>
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Environment</span>
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {gitops.environments.length === 0 ? (
          <div className="rounded-lg border border-[#CBD5E1] bg-white px-6 py-14 text-center space-y-3">
            <div className="w-11 h-11 rounded-full bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center mx-auto">
              <Globe2 className="w-5 h-5 text-[#0C3346]" />
            </div>
            <h2 className="text-base font-semibold text-[#0C3346]">No environments created</h2>
            <p className="text-xs text-[#475569] max-w-md mx-auto">
              Create an environment and configure cluster bindings plus promotion governance policies.
            </p>
            <div className="pt-2">
              <button
                type="button"
                onClick={openCreateModal}
                className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
              >
                Create Environment
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Environments List */}
            <div className="lg:col-span-4 space-y-2.5">
              {gitops.environments.map((env) => {
                const appsCount = gitops.applications.filter((a) => a.environmentId === env.id).length;
                const isSelected = activeEnv?.id === env.id;
                return (
                  <div
                    key={env.id}
                    onClick={() => setSelectedEnvId(env.id)}
                    className={`rounded-lg border p-4 cursor-pointer transition-colors ${
                      isSelected
                        ? 'border-[#0C3346] bg-white'
                        : 'border-[#CBD5E1] bg-white hover:border-[#9EB5C9]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold text-[#0C3346]">{env.name}</div>
                        <div className="text-[11px] text-[#0C3346] mt-0.5">
                          {env.type === 'Custom' && env.customTypeName ? env.customTypeName : env.type}
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditModal(env);
                          }}
                          className="p-1 text-[#64748B] hover:text-[#0C3346] cursor-pointer"
                          title="Edit Environment"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteEnv(env);
                          }}
                          className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                          title="Delete Environment"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    {env.description && (
                      <p className="text-xs text-[#64748B] mt-2 line-clamp-2">{env.description}</p>
                    )}
                    <div className="mt-3 pt-2.5 border-t border-[#DCE4EC] flex items-center justify-between text-[11px] text-[#475569] tabular-nums">
                      <span>{env.clusterBindings.length} cluster binding(s)</span>
                      <span>{appsCount} application(s)</span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Environment Details + Governance Policy */}
            {activeEnv && (
              <div className="lg:col-span-8 space-y-5">
                <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <Globe2 className="w-4 h-4 text-[#0C3346]" />
                        <h2 className="text-base font-bold text-[#0C3346]">{activeEnv.name}</h2>
                      </div>
                      {activeEnv.description && (
                        <p className="text-xs text-[#64748B] mt-1">{activeEnv.description}</p>
                      )}
                    </div>
                    <div className="text-right text-xs">
                      <div className="text-[#64748B]">Default Sync Mode</div>
                      <div className="font-semibold text-[#0C3346] mt-0.5">
                        {policy.syncMode || activeEnv.defaultSyncPolicy?.mode || 'Manual'}
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="text-xs font-semibold text-[#0C3346] mb-2">
                      Associated Clusters & Namespace Isolation
                    </div>
                    {activeEnv.clusterBindings.length === 0 ? (
                      <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 text-xs text-[#64748B]">
                        No clusters bound to this environment yet. Edit the environment to attach a cluster and namespace.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        {activeEnv.clusterBindings.map((b, idx) => {
                          const cluster = gitops.clusters.find((c) => c.id === b.clusterId);
                          return (
                            <div
                              key={`${b.clusterId}-${idx}`}
                              onClick={() => navigate(`/cd/clusters/${b.clusterId}`)}
                              className="rounded-md border border-[#CBD5E1] bg-[#F4F7FA] hover:border-[#0C3346]/40 p-3 flex items-center justify-between gap-2 text-xs cursor-pointer"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <Server className="w-3.5 h-3.5 text-[#0C3346] shrink-0" />
                                <div className="min-w-0">
                                  <div className="font-semibold text-[#0C3346] truncate">
                                    {cluster?.name || b.clusterId}
                                  </div>
                                  <div className="text-[11px] text-[#64748B]">{cluster?.distribution}</div>
                                </div>
                              </div>
                              <span className="font-mono text-[11px] text-[#0C3346] shrink-0">
                                ns: {b.namespace}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* Environment Governance & Security Policy Card */}
                <form
                  onSubmit={(e) => void handleSavePolicy(e)}
                  className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-4"
                >
                  <div className="flex items-center justify-between gap-3 border-b border-[#DCE4EC] pb-3">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-[#0C3346]" />
                      <div>
                        <h3 className="text-sm font-semibold text-[#0C3346]">
                          Environment Promotion & Sync Policy Gates
                        </h3>
                        <p className="text-[11px] text-[#64748B]">
                          Enforced server-side before Argo CD syncs or release promotions into {activeEnv.name}.
                        </p>
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={savingPolicy || loadingPolicy}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                    >
                      {savingPolicy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                      <span>Save Policy</span>
                    </button>
                  </div>

                  {loadingPolicy ? (
                    <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#64748B]">
                      <Loader2 className="w-4 h-4 animate-spin text-[#0C3346]" />
                      <span>Loading environment policy...</span>
                    </div>
                  ) : (
                    <div className="space-y-4 text-xs">
                      {/* Row 1: Sync & Approvals */}
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] text-[#64748B] mb-1">Sync Mode</label>
                          <select
                            value={policy.syncMode}
                            onChange={(e) =>
                              setPolicy((p) => ({
                                ...p,
                                syncMode: e.target.value as 'Manual' | 'Automatic',
                              }))
                            }
                            className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-[#0C3346]"
                          >
                            <option value="Manual">Manual</option>
                            <option value="Automatic">Automatic</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] text-[#64748B] mb-1">
                            Minimum Approvals Required
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={10}
                            value={policy.minApprovals}
                            onChange={(e) =>
                              setPolicy((p) => ({ ...p, minApprovals: Number(e.target.value) || 1 }))
                            }
                            className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-[#0C3346]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-[#64748B] mb-1">
                            Authorized Approver Roles
                          </label>
                          <input
                            type="text"
                            value={approverRolesInput}
                            onChange={(e) => setApproverRolesInput(e.target.value)}
                            placeholder="PlatformAdmin, CDReleaseManager"
                            className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 font-mono text-[#0C3346]"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                        <label className="flex items-center gap-2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-[#0F2433] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={policy.requireManualApproval}
                            onChange={(e) =>
                              setPolicy((p) => ({ ...p, requireManualApproval: e.target.checked }))
                            }
                          />
                          <span>Require Manual Approval</span>
                        </label>
                        <label className="flex items-center gap-2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-[#0F2433] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={policy.preventSelfApproval}
                            onChange={(e) =>
                              setPolicy((p) => ({ ...p, preventSelfApproval: e.target.checked }))
                            }
                          />
                          <span>Prevent Self-Approval (SoD)</span>
                        </label>
                        <label className="flex items-center gap-2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-[#0F2433] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={policy.enforceDeploymentWindows}
                            onChange={(e) =>
                              setPolicy((p) => ({ ...p, enforceDeploymentWindows: e.target.checked }))
                            }
                          />
                          <span>Enforce Freeze Windows</span>
                        </label>
                        <label className="flex items-center gap-2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-[#0F2433] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={policy.requireSonarQubeQG}
                            onChange={(e) =>
                              setPolicy((p) => ({ ...p, requireSonarQubeQG: e.target.checked }))
                            }
                          />
                          <span>Require SonarQube Quality Gate</span>
                        </label>
                        <label className="flex items-center gap-2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-[#0F2433] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={policy.requireImmutableDigests}
                            onChange={(e) =>
                              setPolicy((p) => ({ ...p, requireImmutableDigests: e.target.checked }))
                            }
                          />
                          <span>Require Immutable SHA256 Digest</span>
                        </label>
                        <label className="flex items-center gap-2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-[#0F2433] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={policy.blockOnTrivySecrets}
                            onChange={(e) =>
                              setPolicy((p) => ({ ...p, blockOnTrivySecrets: e.target.checked }))
                            }
                          />
                          <span>Block on Trivy Secrets</span>
                        </label>
                        <label className="flex items-center gap-2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-[#0F2433] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={policy.autoPrune}
                            onChange={(e) =>
                              setPolicy((p) => ({ ...p, autoPrune: e.target.checked }))
                            }
                          />
                          <span>Auto-Prune Default</span>
                        </label>
                        <label className="flex items-center gap-2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-[#0F2433] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={policy.selfHeal}
                            onChange={(e) =>
                              setPolicy((p) => ({ ...p, selfHeal: e.target.checked }))
                            }
                          />
                          <span>Self-Heal Default</span>
                        </label>
                      </div>

                      {/* Trivy CVE Thresholds & Allowed Lists */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] text-[#64748B] mb-1">
                            Trivy Max CRITICAL CVEs (blank = unlimited)
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={policy.trivyMaxCritical ?? ''}
                            onChange={(e) =>
                              setPolicy((p) => ({
                                ...p,
                                trivyMaxCritical: e.target.value === '' ? null : Number(e.target.value),
                              }))
                            }
                            placeholder="e.g. 0"
                            className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-[#0C3346]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-[#64748B] mb-1">
                            Trivy Max HIGH CVEs (blank = unlimited)
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={policy.trivyMaxHigh ?? ''}
                            onChange={(e) =>
                              setPolicy((p) => ({
                                ...p,
                                trivyMaxHigh: e.target.value === '' ? null : Number(e.target.value),
                              }))
                            }
                            placeholder="e.g. 5"
                            className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-[#0C3346]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-[#64748B] mb-1">
                            Allowed CI Branches (comma-separated, blank = any)
                          </label>
                          <input
                            type="text"
                            value={allowedBranchesInput}
                            onChange={(e) => setAllowedBranchesInput(e.target.value)}
                            placeholder="main, release/*"
                            className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 font-mono text-[#0C3346]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-[#64748B] mb-1">
                            Allowed Container Registries (comma-separated, blank = any)
                          </label>
                          <input
                            type="text"
                            value={allowedRegistriesInput}
                            onChange={(e) => setAllowedRegistriesInput(e.target.value)}
                            placeholder="harbor.internal, ghcr.io/org"
                            className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 font-mono text-[#0C3346]"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </form>

                {/* Environment Applications */}
                <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
                  <h3 className="text-sm font-semibold text-[#0C3346]">
                    Applications in {activeEnv.name} ({envApps.length})
                  </h3>
                  <div className="divide-y divide-[#DCE4EC]">
                    {envApps.map((app) => (
                      <div
                        key={app.id}
                        onClick={() => navigate(`/cd/applications/${app.id}`)}
                        className="py-2.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-[#EDF2F7] px-2 rounded"
                      >
                        <div>
                          <div className="text-xs font-semibold text-[#0C3346]">{app.name}</div>
                          <div className="text-[11px] font-mono text-[#64748B]">
                            ns: {app.namespace} · rev: {app.currentRevision}
                          </div>
                        </div>
                        <div className="flex items-center gap-4">
                          <HealthStatusIndicator status={app.healthStatus} />
                          <SyncStatusIndicator status={app.syncStatus} />
                        </div>
                      </div>
                    ))}
                    {envApps.length === 0 && (
                      <div className="py-6 text-center text-xs text-[#64748B]">
                        No applications deployed to {activeEnv.name} yet.
                      </div>
                    )}
                  </div>
                </div>

                {/* Environment Deployment History */}
                <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
                  <h3 className="text-sm font-semibold text-[#0C3346]">
                    Deployment History ({envDeployments.length})
                  </h3>
                  <div className="divide-y divide-[#DCE4EC]">
                    {envDeployments.slice(0, 6).map((dep) => (
                      <div key={dep.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                        <div>
                          <div className="font-medium text-[#0C3346]">{dep.applicationName}</div>
                          <div className="text-[11px] text-[#64748B]">
                            {dep.triggerSource} · {dep.actor} · rev{' '}
                            <span className="font-mono">{dep.revision}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <DeploymentOutcomeIndicator status={dep.status} />
                          <span className="text-[11px] text-[#64748B] tabular-nums">
                            {formatRelativeTime(dep.startedAt)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {envDeployments.length === 0 && (
                      <div className="py-6 text-center text-xs text-[#64748B]">
                        No deployment records recorded for this environment yet.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Create / Edit Environment Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between">
              <h2 className="text-base font-bold text-[#0C3346]">
                {editingEnvId ? 'Edit Environment' : 'Create Logical Environment'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-6 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Environment Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Development"
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Environment Type *
                  </label>
                  <select
                    value={envType}
                    onChange={(e) => setEnvType(e.target.value as LogicalEnvironmentType)}
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  >
                    {ENV_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>

                {envType === 'Custom' && (
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">
                      Custom Environment Classification
                    </label>
                    <input
                      type="text"
                      value={customTypeName}
                      onChange={(e) => setCustomTypeName(e.target.value)}
                      placeholder="e.g. Performance-Soak"
                      className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                    />
                  </div>
                )}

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

                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Default Namespace (Optional)
                  </label>
                  <input
                    type="text"
                    value={defaultNamespace}
                    onChange={(e) => setDefaultNamespace(e.target.value)}
                    placeholder="e.g. app-dev"
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Default Sync Policy
                  </label>
                  <select
                    value={defaultSyncMode}
                    onChange={(e) => setDefaultSyncMode(e.target.value as 'Manual' | 'Automatic')}
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  >
                    <option value="Manual">Manual Sync</option>
                    <option value="Automatic">Automatic Sync (with Auto-Prune & Self-Heal)</option>
                  </select>
                </div>

                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Description
                  </label>
                  <input
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Optional environment notes..."
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-[#0C3346]">Cluster & Namespace Bindings</div>
                    <div className="text-[11px] text-[#64748B]">
                      Associate clusters and namespaces allowed for this environment.
                    </div>
                  </div>
                  {gitops.clusters.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setBindings((prev) => [
                          ...prev,
                          {
                            clusterId: gitops.clusters[0]?.id || '',
                            namespace: defaultNamespace || '',
                          },
                        ])
                      }
                      className="text-xs text-[#0C3346] hover:underline cursor-pointer"
                    >
                      + Add Cluster Binding
                    </button>
                  )}
                </div>

                {gitops.clusters.length === 0 ? (
                  <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2.5 flex items-center justify-between gap-3 text-xs text-amber-700">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                      <span>Register a Kubernetes cluster first to bind namespaces to this environment.</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setModalOpen(false);
                        navigate('/cd/clusters?action=create');
                      }}
                      className="px-2.5 py-1 rounded bg-[#0C3346] text-white font-semibold whitespace-nowrap cursor-pointer"
                    >
                      Register Cluster
                    </button>
                  </div>
                ) : (
                  bindings.map((b, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                      <select
                        value={b.clusterId}
                        onChange={(e) =>
                          setBindings((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, clusterId: e.target.value } : item
                            )
                          )
                        }
                        className="col-span-6 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs text-[#0C3346]"
                      >
                        {gitops.clusters.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.distribution})
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={b.namespace}
                        onChange={(e) =>
                          setBindings((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, namespace: e.target.value } : item
                            )
                          )
                        }
                        placeholder="e.g. app-dev"
                        className="col-span-5 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
                      />
                      <button
                        type="button"
                        onClick={() => setBindings((prev) => prev.filter((_, i) => i !== idx))}
                        className="col-span-1 p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>

              <div className="pt-3 border-t border-[#CBD5E1] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
                >
                  {editingEnvId ? 'Save Environment' : 'Create Environment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Environment Modal */}
      {confirmDeleteEnv && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <div className="flex items-center gap-2 text-rose-700">
              <ShieldAlert className="w-4 h-4" />
              <h3 className="text-sm font-bold text-[#0C3346]">Delete Environment {confirmDeleteEnv.name}?</h3>
            </div>
            <p className="text-xs text-[#475569]">
              Removes this logical environment and its governance policy. Environments currently referenced by active applications cannot be deleted until apps are removed.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteEnv(null)}
                className="px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="px-3.5 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
              >
                Delete Environment
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
};
