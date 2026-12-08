import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Copy,
  Loader2,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Shield,
  Snowflake,
  Trash2,
  X,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';
import { cdApi } from '../../services/gitops/cdApi';
import {
  CDDeploymentWindow,
  CDOverviewSummary,
  CDProjectRBACBinding,
  CDRBACRole,
} from '../../types/gitops';
import { formatTimestamp } from '../../utils/formatters';

const RBAC_ROLES: CDRBACRole[] = [
  'PlatformAdmin',
  'CDProjectAdmin',
  'CDReleaseManager',
  'CDOperator',
  'CDDeveloper',
  'CDViewer',
];

const LEAST_PRIVILEGE_RBAC_YAML = `apiVersion: v1
kind: ServiceAccount
metadata:
  name: argocd-central-deployer
  namespace: kube-system
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: argocd-central-deployer-role
rules:
  - apiGroups: ["", "apps", "batch", "networking.k8s.io", "autoscaling", "argoproj.io"]
    resources: ["namespaces", "deployments", "statefulsets", "daemonsets", "replicasets", "pods", "pods/log", "services", "ingresses", "configmaps", "secrets", "serviceaccounts", "persistentvolumeclaims", "jobs", "cronjobs", "horizontalpodautoscalers", "rollouts", "events"]
    verbs: ["get", "list", "watch", "create", "update", "patch", "delete"]
  - apiGroups: ["storage.k8s.io"]
    resources: ["storageclasses"]
    verbs: ["get", "list"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: argocd-central-deployer-binding
subjects:
  - kind: ServiceAccount
    name: argocd-central-deployer
    namespace: kube-system
roleRef:
  kind: ClusterRole
  name: argocd-central-deployer-role
  apiGroup: rbac.authorization.k8s.io`;

export const GitOpsSettingsPage: React.FC = () => {
  const navigate = useNavigate();
  const { addToast } = useApp();
  const { gitops } = useGitOps();

  const [overview, setOverview] = useState<CDOverviewSummary | null>(null);
  const [bindings, setBindings] = useState<CDProjectRBACBinding[]>([]);
  const [windows, setWindows] = useState<CDDeploymentWindow[]>([]);
  const [loading, setLoading] = useState(true);

  // RBAC Modal
  const [rbacOpen, setRbacOpen] = useState(false);
  const [rbacProjectId, setRbacProjectId] = useState(gitops.projects[0]?.id || 'default');
  const [rbacUsername, setRbacUsername] = useState('');
  const [rbacGroupName, setRbacGroupName] = useState('');
  const [rbacRole, setRbacRole] = useState<CDRBACRole>('CDOperator');
  const [savingRbac, setSavingRbac] = useState(false);

  // Window Modal
  const [winOpen, setWinOpen] = useState(false);
  const [winEditingId, setWinEditingId] = useState<string | undefined>(undefined);
  const [winName, setWinName] = useState('');
  const [winProjectId, setWinProjectId] = useState(gitops.projects[0]?.id || 'default');
  const [winEnvId, setWinEnvId] = useState('');
  const [winType, setWinType] = useState<'freeze' | 'allow'>('freeze');
  const [winCron, setWinCron] = useState('0 22 * * 5');
  const [winDuration, setWinDuration] = useState('48h');
  const [winTz, setWinTz] = useState('UTC');
  const [winAppsPattern, setWinAppsPattern] = useState('*');
  const [winNamespaces, setWinNamespaces] = useState('*');
  const [winManualOverride, setWinManualOverride] = useState(false);
  const [winIsActive, setWinIsActive] = useState(true);
  const [winReason, setWinReason] = useState('');
  const [savingWin, setSavingWin] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, rbacList, winList] = await Promise.all([
        cdApi.getOverview(),
        cdApi.listRbacBindings(),
        cdApi.listWindows(),
      ]);
      setOverview(ov);
      setBindings(rbacList || []);
      setWindows(winList || []);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Failed to Load CD Settings',
        description: err?.message || 'Unable to load governance & control-plane settings.',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveRbac = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rbacUsername.trim() && !rbacGroupName.trim()) {
      addToast({
        type: 'warning',
        title: 'Subject Required',
        description: 'Enter a username or group name.',
      });
      return;
    }
    setSavingRbac(true);
    try {
      const saved = await cdApi.upsertRbacBinding({
        projectId: rbacProjectId || 'default',
        username: rbacUsername.trim() || undefined,
        groupName: rbacGroupName.trim() || undefined,
        role: rbacRole,
      });
      setBindings((prev) => [saved, ...prev]);
      setRbacOpen(false);
      setRbacUsername('');
      setRbacGroupName('');
      addToast({
        type: 'success',
        title: 'RBAC Binding Saved',
        description: `${saved.username || saved.groupName} assigned ${saved.role}`,
      });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'RBAC Save Failed',
        description: err?.message || 'Unable to save RBAC binding.',
      });
    } finally {
      setSavingRbac(false);
    }
  };

  const handleDeleteRbac = async (b: CDProjectRBACBinding) => {
    try {
      await cdApi.deleteRbacBinding(b.id);
      setBindings((prev) => prev.filter((item) => item.id !== b.id));
      addToast({ type: 'info', title: 'RBAC Binding Removed' });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Remove Failed',
        description: err?.message || 'Unable to delete RBAC binding.',
      });
    }
  };

  const openCreateWindow = () => {
    setWinEditingId(undefined);
    setWinName('');
    setWinProjectId(gitops.projects[0]?.id || 'default');
    setWinEnvId('');
    setWinType('freeze');
    setWinCron('0 22 * * 5');
    setWinDuration('48h');
    setWinTz('UTC');
    setWinAppsPattern('*');
    setWinNamespaces('*');
    setWinManualOverride(false);
    setWinIsActive(true);
    setWinReason('');
    setWinOpen(true);
  };

  const openEditWindow = (w: CDDeploymentWindow) => {
    setWinEditingId(w.id);
    setWinName(w.name);
    setWinProjectId(w.projectId);
    setWinEnvId(w.environmentId || '');
    setWinType(w.windowType);
    setWinCron(w.cronSchedule);
    setWinDuration(w.duration);
    setWinTz(w.timezoneName);
    setWinAppsPattern(w.applicationsPattern);
    setWinNamespaces((w.namespaces || ['*']).join(', '));
    setWinManualOverride(w.manualSyncOverride);
    setWinIsActive(w.isActive);
    setWinReason(w.reason);
    setWinOpen(true);
  };

  const handleSaveWindow = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingWin(true);
    try {
      const saved = await cdApi.upsertWindow({
        id: winEditingId,
        projectId: winProjectId || 'default',
        environmentId: winEnvId || undefined,
        name: winName.trim(),
        windowType: winType,
        cronSchedule: winCron.trim(),
        duration: winDuration.trim(),
        timezoneName: winTz.trim() || 'UTC',
        applicationsPattern: winAppsPattern.trim() || '*',
        namespaces: winNamespaces
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        manualSyncOverride: winManualOverride,
        isActive: winIsActive,
        reason: winReason.trim(),
      });
      setWindows((prev) =>
        winEditingId ? prev.map((w) => (w.id === saved.id ? saved : w)) : [saved, ...prev]
      );
      setWinOpen(false);
      addToast({
        type: 'success',
        title: 'Deployment Window Saved',
        description: `${saved.name} (${saved.windowType})`,
      });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Save Failed',
        description: err?.message || 'Unable to save deployment window.',
      });
    } finally {
      setSavingWin(false);
    }
  };

  const handleDeleteWindow = async (w: CDDeploymentWindow) => {
    try {
      await cdApi.deleteWindow(w.id);
      setWindows((prev) => prev.filter((item) => item.id !== w.id));
      addToast({ type: 'info', title: 'Deployment Window Deleted', description: w.name });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Delete Failed',
        description: err?.message || 'Unable to delete deployment window.',
      });
    }
  };

  const handleCopyRbacYaml = () => {
    void navigator.clipboard.writeText(LEAST_PRIVILEGE_RBAC_YAML);
    addToast({
      type: 'success',
      title: 'RBAC YAML Copied',
      description: 'Apply to target clusters using kubectl apply -f.',
    });
  };

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'CD Settings & Governance' }]}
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
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-4">
          <h1 className="text-base font-bold text-[#0C3346] flex items-center gap-2">
            <Settings className="w-4 h-4 text-[#0C3346]" />
            <span>CD Control Plane, Project RBAC & Freeze Windows</span>
          </h1>
          <p className="text-xs text-[#475569] mt-0.5">
            Inspect tenant Argo CD control-plane health, assign granular AppProject RBAC roles, and enforce cron-based release freeze or allow windows.
          </p>
        </div>

        {/* Section 1: Tenant Argo CD Control Plane */}
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#0C3346] flex items-center gap-2">
              <Server className="w-4 h-4 text-[#0C3346]" />
              <span>Dedicated Tenant Argo CD Control Plane</span>
            </h2>
            {overview?.argoInstance.liveReachable ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Live & Reachable</span>
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-xs">
                {overview?.argoInstance.provisioned ? 'Unreachable' : 'Not Provisioned'}
              </span>
            )}
          </div>

          {loading ? (
            <div className="py-4 flex items-center gap-2 text-xs text-[#64748B]">
              <Loader2 className="w-4 h-4 animate-spin text-[#0C3346]" />
              <span>Loading control plane telemetry...</span>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3">
                <div className="text-[#64748B] text-[11px]">Namespace</div>
                <div className="font-mono text-[#0C3346] mt-0.5">
                  {overview?.argoInstance.namespace || '—'}
                </div>
              </div>
              <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3">
                <div className="text-[#64748B] text-[11px]">Service URL</div>
                <div className="font-mono text-[#0C3346] mt-0.5 truncate">
                  {overview?.argoInstance.serviceUrl || '—'}
                </div>
              </div>
              <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3">
                <div className="text-[#64748B] text-[11px]">Argo CD Version</div>
                <div className="font-mono text-[#0C3346] mt-0.5">
                  {overview?.argoInstance.version || 'v2.x'}
                </div>
              </div>
              <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3">
                <div className="text-[#64748B] text-[11px]">Your Effective CD Role</div>
                <div className="font-semibold text-[#0C3346] mt-0.5">
                  {overview?.role || 'CDDeveloper'}
                </div>
              </div>
            </div>
          )}
          {overview?.argoInstance.liveError && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded p-2.5">
              Control Plane Note: {overview.argoInstance.liveError}
            </div>
          )}
        </div>

        {/* Section 2: Project RBAC Bindings */}
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#0C3346] flex items-center gap-2">
                <Shield className="w-4 h-4 text-[#0C3346]" />
                <span>AppProject RBAC Role Bindings ({bindings.length})</span>
              </h2>
              <p className="text-[11px] text-[#64748B] mt-0.5">
                Granular access control: PlatformAdmin, CDProjectAdmin, CDReleaseManager, CDOperator, CDDeveloper, CDViewer.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRbacOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Assign Role</span>
            </button>
          </div>

          {bindings.length === 0 ? (
            <div className="py-6 text-center text-xs text-[#64748B] border border-dashed border-[#CBD5E1] rounded">
              No custom project RBAC bindings configured. Platform defaults apply.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#DCE4EC] bg-[#F4F7FA] text-[11px] uppercase tracking-wider text-[#64748B]">
                    <th className="py-2 px-3">Project</th>
                    <th className="py-2 px-3">User / Group</th>
                    <th className="py-2 px-3">Role</th>
                    <th className="py-2 px-3">Created By</th>
                    <th className="py-2 px-3">Created</th>
                    <th className="py-2 px-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DCE4EC]">
                  {bindings.map((b) => {
                    const proj = gitops.projects.find((p) => p.id === b.projectId);
                    return (
                      <tr key={b.id} className="hover:bg-[#EDF2F7]">
                        <td className="py-2.5 px-3 text-[#0C3346] font-medium">
                          {proj?.name || b.projectId}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[#0F2433]">
                          {b.username ? `user:${b.username}` : b.groupName ? `group:${b.groupName}` : b.userId}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="px-2 py-0.5 rounded bg-[#EBF2F7] text-[#0C3346] border border-[#CBD8E4] font-semibold text-[11px]">
                            {b.role}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-[#475569]">{b.createdBy}</td>
                        <td className="py-2.5 px-3 text-[11px] text-[#64748B]">
                          {formatTimestamp(b.createdAt)}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => void handleDeleteRbac(b)}
                            className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                            title="Delete Binding"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Section 3: Deployment Windows (Freeze / Allow) */}
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#0C3346] flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-[#0C3346]" />
                <span>Deployment & Freeze Windows ({windows.length})</span>
              </h2>
              <p className="text-[11px] text-[#64748B] mt-0.5">
                Prevent unauthorized production syncs or promotions during change freezes or restrict deployments to approved maintenance windows.
              </p>
            </div>
            <button
              type="button"
              onClick={openCreateWindow}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Window</span>
            </button>
          </div>

          {windows.length === 0 ? (
            <div className="py-6 text-center text-xs text-[#64748B] border border-dashed border-[#CBD5E1] rounded">
              No freeze or allow windows configured. Deployments are unrestricted by schedule.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {windows.map((w) => {
                const proj = gitops.projects.find((p) => p.id === w.projectId);
                const env = gitops.environments.find((e) => e.id === w.environmentId);
                return (
                  <div
                    key={w.id}
                    className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-4 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <Snowflake
                            className={`w-3.5 h-3.5 ${
                              w.windowType === 'freeze' ? 'text-rose-700' : 'text-emerald-700'
                            }`}
                          />
                          <span className="text-sm font-semibold text-[#0C3346]">{w.name}</span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
                              w.windowType === 'freeze'
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            }`}
                          >
                            {w.windowType}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] ${
                              w.isActive
                                ? 'bg-[#EBF2F7] text-[#0C3346]'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {w.isActive ? 'Active' : 'Paused'}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-[#475569] mt-1">
                          cron: {w.cronSchedule} · duration: {w.duration} · tz: {w.timezoneName}
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditWindow(w)}
                          className="px-2 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteWindow(w)}
                          className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                          title="Delete Window"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="text-[11px] text-[#64748B]">
                      Scope: {proj?.name || w.projectId}
                      {env ? ` / ${env.name}` : ''} · Apps: <span className="font-mono">{w.applicationsPattern}</span> ·
                      Override: {w.manualSyncOverride ? 'Allowed' : 'Blocked'}
                    </div>
                    {w.reason && <div className="text-xs text-[#0F2433]">{w.reason}</div>}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Section 4: Target Cluster Least-Privilege RBAC YAML */}
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#0C3346]">
                Target Cluster Least-Privilege RBAC Reference
              </h2>
              <p className="text-[11px] text-[#64748B]">
                Apply this ServiceAccount & ClusterRole manifest on external Kubernetes clusters instead of using cluster-admin credentials.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopyRbacYaml}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs text-[#0C3346] cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy RBAC YAML</span>
            </button>
          </div>
          <pre className="rounded border border-[#16445B] bg-[#082433] p-4 text-[11px] font-mono text-[#D8E6EE] overflow-x-auto max-h-72">
            {LEAST_PRIVILEGE_RBAC_YAML}
          </pre>
        </div>
      </div>

      {/* Assign RBAC Modal */}
      {rbacOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0C3346]">Assign AppProject CD Role</h3>
              <button
                type="button"
                onClick={() => setRbacOpen(false)}
                className="p-1 text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveRbac(e)} className="space-y-3">
              <div>
                <label className="block text-[#0F2433] mb-1">AppProject</label>
                <select
                  value={rbacProjectId}
                  onChange={(e) => setRbacProjectId(e.target.value)}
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
                <label className="block text-[#0F2433] mb-1">Username</label>
                <input
                  type="text"
                  value={rbacUsername}
                  onChange={(e) => setRbacUsername(e.target.value)}
                  placeholder="alice"
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                />
              </div>
              <div>
                <label className="block text-[#0F2433] mb-1">Or Group Name</label>
                <input
                  type="text"
                  value={rbacGroupName}
                  onChange={(e) => setRbacGroupName(e.target.value)}
                  placeholder="sre-release-managers"
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                />
              </div>
              <div>
                <label className="block text-[#0F2433] mb-1">Role</label>
                <select
                  value={rbacRole}
                  onChange={(e) => setRbacRole(e.target.value as CDRBACRole)}
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                >
                  {RBAC_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRbacOpen(false)}
                  className="px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingRbac}
                  className="px-4 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {savingRbac ? 'Saving...' : 'Save Binding'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Window Modal */}
      {winOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between">
              <h2 className="text-base font-bold text-[#0C3346]">
                {winEditingId ? 'Edit Deployment Window' : 'Create Deployment Window'}
              </h2>
              <button
                type="button"
                onClick={() => setWinOpen(false)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveWindow(e)} className="p-6 space-y-3 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#0F2433] mb-1">Window Name *</label>
                  <input
                    type="text"
                    required
                    value={winName}
                    onChange={(e) => setWinName(e.target.value)}
                    placeholder="Weekend Production Freeze"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">Window Type</label>
                  <select
                    value={winType}
                    onChange={(e) => setWinType(e.target.value as 'freeze' | 'allow')}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    <option value="freeze">Freeze (Deny deployments during window)</option>
                    <option value="allow">Allow (Permit only during window)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">AppProject</label>
                  <select
                    value={winProjectId}
                    onChange={(e) => setWinProjectId(e.target.value)}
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
                  <label className="block text-[#0F2433] mb-1">Environment (Optional)</label>
                  <select
                    value={winEnvId}
                    onChange={(e) => setWinEnvId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    <option value="">All Environments</option>
                    {gitops.environments.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">Cron Schedule *</label>
                  <input
                    type="text"
                    required
                    value={winCron}
                    onChange={(e) => setWinCron(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">Duration *</label>
                  <input
                    type="text"
                    required
                    value={winDuration}
                    onChange={(e) => setWinDuration(e.target.value)}
                    placeholder="48h"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">Timezone</label>
                  <input
                    type="text"
                    value={winTz}
                    onChange={(e) => setWinTz(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">Applications Pattern</label>
                  <input
                    type="text"
                    value={winAppsPattern}
                    onChange={(e) => setWinAppsPattern(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[#0F2433] mb-1">Namespaces (comma-separated)</label>
                  <input
                    type="text"
                    value={winNamespaces}
                    onChange={(e) => setWinNamespaces(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[#0F2433] mb-1">Reason / Change Advisory Note</label>
                  <input
                    type="text"
                    value={winReason}
                    onChange={(e) => setWinReason(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-2 text-[#0F2433] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={winManualOverride}
                    onChange={(e) => setWinManualOverride(e.target.checked)}
                  />
                  <span>Allow Manual Sync Override (break-glass)</span>
                </label>
                <label className="flex items-center gap-2 text-[#0F2433] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={winIsActive}
                    onChange={(e) => setWinIsActive(e.target.checked)}
                  />
                  <span>Window Active</span>
                </label>
              </div>

              <div className="pt-3 border-t border-[#CBD5E1] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setWinOpen(false)}
                  className="px-3.5 py-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingWin}
                  className="px-4 py-2 rounded bg-[#0C3346] hover:bg-[#134760] font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {savingWin ? 'Saving...' : 'Save Window'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Layout>
  );
};
