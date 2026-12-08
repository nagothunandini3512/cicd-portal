import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FolderGit2,
  Globe2,
  Layers,
  Loader2,
  RefreshCw,
  Rocket,
  Server,
  ShieldAlert,
  ShieldCheck,
  Snowflake,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Layout } from '../../components/Layout';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';
import { cdApi } from '../../services/gitops/cdApi';
import { CDOverviewSummary } from '../../types/gitops';
import {
  DeploymentOutcomeIndicator,
  HealthStatusIndicator,
  SyncStatusIndicator,
} from '../../components/cd/GitOpsStatusBadge';
import { formatRelativeTime } from '../../utils/formatters';

interface OnboardingStep {
  number: 1 | 2 | 3 | 4 | 5;
  title: string;
  description: string;
  buttonLabel: string;
  to: string;
  completed: boolean;
  summaryText?: string;
  Icon: React.ElementType;
}

export const GitOpsOverviewPage: React.FC = () => {
  const navigate = useNavigate();
  const { gitops, syncApplication } = useGitOps();
  const { addToast } = useApp();

  const [showCompletedChecklist, setShowCompletedChecklist] = useState(false);
  const [overview, setOverview] = useState<CDOverviewSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [projectFilter, setProjectFilter] = useState('');
  const [envFilter, setEnvFilter] = useState('');
  const [clusterFilter, setClusterFilter] = useState('');
  const [healthFilter, setHealthFilter] = useState('');
  const [syncFilter, setSyncFilter] = useState('');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await cdApi.getOverview({
        projectId: projectFilter || undefined,
        environmentId: envFilter || undefined,
        clusterId: clusterFilter || undefined,
        health: healthFilter || undefined,
        sync: syncFilter || undefined,
      });
      setOverview(res);
    } catch {
      setOverview(null);
    } finally {
      setLoading(false);
    }
  }, [clusterFilter, envFilter, healthFilter, projectFilter, syncFilter]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const hasSyncedDeployment = useMemo(
    () =>
      gitops.deployments.some((d) => d.status === 'Succeeded') ||
      gitops.applications.some((a) => a.syncStatus === 'Synced'),
    [gitops.applications, gitops.deployments]
  );

  const steps: OnboardingStep[] = useMemo(
    () => [
      {
        number: 1,
        title: 'Connect a Repository',
        description:
          'Connect a Git repository, Helm repository or OCI Helm registry containing your deployment configuration.',
        buttonLabel: 'Connect Repository',
        to: '/cd/repositories?action=create',
        completed: overview ? overview.onboarding.repositoryConnected : gitops.repositories.length > 0,
        summaryText:
          gitops.repositories.length > 0
            ? `${gitops.repositories.length} ${gitops.repositories.length === 1 ? 'repository' : 'repositories'} connected`
            : undefined,
        Icon: FolderGit2,
      },
      {
        number: 2,
        title: 'Register a Kubernetes Cluster',
        description:
          'Connect the Kubernetes cluster where your applications will be deployed.',
        buttonLabel: 'Register Cluster',
        to: '/cd/clusters?action=create',
        completed: overview ? overview.onboarding.clusterRegistered : gitops.clusters.length > 0,
        summaryText:
          gitops.clusters.length > 0
            ? `${gitops.clusters.length} ${gitops.clusters.length === 1 ? 'cluster' : 'clusters'} registered`
            : undefined,
        Icon: Server,
      },
      {
        number: 3,
        title: 'Create an Environment',
        description:
          'Organize your registered Kubernetes clusters into deployment environments such as Development, QA, Pre-Production or Production.',
        buttonLabel: 'Create Environment',
        to: '/cd/environments?action=create',
        completed: overview ? overview.onboarding.environmentConfigured : gitops.environments.length > 0,
        summaryText:
          gitops.environments.length > 0
            ? `${gitops.environments.length} ${gitops.environments.length === 1 ? 'environment' : 'environments'} configured`
            : undefined,
        Icon: Globe2,
      },
      {
        number: 4,
        title: 'Create a GitOps Application',
        description:
          'Configure your application deployment source, destination environment, Kubernetes namespace and synchronization policy.',
        buttonLabel: 'Create Application',
        to: '/cd/applications?action=create',
        completed: (overview ? overview.metrics.totalApplications : gitops.applications.length) > 0,
        summaryText:
          gitops.applications.length > 0
            ? `${gitops.applications.length} ${gitops.applications.length === 1 ? 'application' : 'applications'} created`
            : undefined,
        Icon: Layers,
      },
      {
        number: 5,
        title: 'Deploy and Monitor',
        description:
          'Synchronize your application and monitor Kubernetes resource health, drift, logs and deployment history.',
        buttonLabel: 'View Applications',
        to: '/cd/applications',
        completed: overview ? overview.onboarding.applicationDeployed : hasSyncedDeployment,
        summaryText: hasSyncedDeployment
          ? `${gitops.deployments.length} deployment ${gitops.deployments.length === 1 ? 'event' : 'events'} recorded`
          : undefined,
        Icon: Rocket,
      },
    ],
    [
      gitops.applications.length,
      gitops.clusters.length,
      gitops.deployments.length,
      gitops.environments.length,
      gitops.repositories.length,
      hasSyncedDeployment,
      overview,
    ]
  );

  const completedCount = steps.filter((s) => s.completed).length;
  const allCompleted = overview ? overview.onboarding.isOperational : completedCount === steps.length;
  const nextRecommendedNumber = steps.find((s) => !s.completed)?.number ?? null;
  const progressPercent = Math.round((completedCount / steps.length) * 100);

  const appsList = overview ? overview.applications : gitops.applications;
  const deploymentsList = overview ? overview.recentDeployments : gitops.deployments;

  const healthChartData = useMemo(() => {
    const m = overview?.metrics;
    if (m) {
      return [
        { name: 'Healthy', count: m.healthyApps, color: '#10b981' },
        { name: 'Progressing', count: m.progressingApps, color: '#0C3346' },
        { name: 'Degraded', count: m.degradedApps, color: '#f43f5e' },
      ];
    }
    return [
      {
        name: 'Healthy',
        count: gitops.applications.filter((a) => a.healthStatus === 'Healthy').length,
        color: '#10b981',
      },
      {
        name: 'Progressing',
        count: gitops.applications.filter((a) => a.healthStatus === 'Progressing').length,
        color: '#0C3346',
      },
      {
        name: 'Degraded',
        count: gitops.applications.filter((a) => a.healthStatus === 'Degraded').length,
        color: '#f43f5e',
      },
    ];
  }, [gitops.applications, overview]);

  const syncChartData = useMemo(() => {
    const m = overview?.metrics;
    const synced = m
      ? m.syncedApps
      : gitops.applications.filter((a) => a.syncStatus === 'Synced').length;
    const outOfSync = m
      ? m.outOfSyncApps
      : gitops.applications.filter((a) => a.syncStatus === 'OutOfSync').length;
    return [
      { name: 'Synced', value: synced, color: '#10b981' },
      { name: 'OutOfSync', value: outOfSync, color: '#f59e0b' },
    ];
  }, [gitops.applications, overview]);

  const handleQuickSync = async (appId: string) => {
    try {
      const res = await cdApi.syncApplication(appId, {});
      if (res.status === 'PendingApproval') {
        addToast({
          type: 'info',
          title: 'Approval Required',
          description: res.message || 'Environment policy requires approval before syncing.',
        });
      } else {
        addToast({ type: 'success', title: 'Sync Dispatched', description: 'Sync queued in tenant Argo CD.' });
      }
      void loadOverview();
    } catch {
      syncApplication(appId);
    }
  };

  const renderOnboardingChecklist = () => (
    <div className="space-y-3">
      {steps.map((step) => {
        const Icon = step.Icon;
        const isNext = step.number === nextRecommendedNumber;
        return (
          <div
            key={step.number}
            className={`rounded-lg border px-5 py-4 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
              isNext
                ? 'border-[#0C3346]/40 bg-white'
                : step.completed
                ? 'border-emerald-200 bg-white'
                : 'border-[#CBD5E1] bg-white'
            }`}
          >
            <div className="flex items-start gap-4 min-w-0">
              <div
                className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold tabular-nums shrink-0 mt-0.5 ${
                  step.completed
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : isNext
                    ? 'bg-[#0C3346] text-white'
                    : 'bg-[#F8FAFC] text-[#64748B] border border-[#CBD5E1]'
                }`}
              >
                {step.completed ? <CheckCircle2 className="w-4 h-4" /> : step.number}
              </div>

              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      step.completed
                        ? 'text-emerald-700'
                        : isNext
                        ? 'text-[#0C3346]'
                        : 'text-[#64748B]'
                    }`}
                  />
                  <h2 className="text-sm font-semibold text-[#0C3346]">
                    Step {step.number}: {step.title}
                  </h2>
                  {isNext && (
                    <span className="text-[11px] font-medium text-[#0C3346]">
                      Recommended next step
                    </span>
                  )}
                  {step.completed && step.summaryText && (
                    <span className="text-[11px] text-emerald-700 tabular-nums">
                      · {step.summaryText}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#475569] leading-relaxed max-w-2xl">
                  {step.description}
                </p>
              </div>
            </div>

            <div className="shrink-0 sm:pl-4">
              <button
                type="button"
                onClick={() => navigate(step.to)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  isNext
                    ? 'bg-[#0C3346] hover:bg-[#134760] text-white'
                    : 'border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-white'
                }`}
              >
                <span>{step.buttonLabel}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <Layout breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'Overview' }]}>
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Tenant Argo CD Instance Health Strip */}
        {overview?.argoInstance && (
          <div className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-3 min-w-0">
              {overview.argoInstance.liveReachable ? (
                <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[#0C3346]">Tenant Argo CD Control Plane</span>
                  <span className="font-mono text-[#0C3346]">
                    {overview.argoInstance.version || 'v2.x'}
                  </span>
                  {overview.argoInstance.namespace && (
                    <span className="font-mono text-[#64748B]">
                      ns: {overview.argoInstance.namespace}
                    </span>
                  )}
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                      overview.argoInstance.liveReachable
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-amber-50 text-amber-700'
                    }`}
                  >
                    {overview.argoInstance.liveReachable
                      ? 'Live Reachable'
                      : overview.argoInstance.status || 'Not Live'}
                  </span>
                </div>
                {overview.argoInstance.liveError && (
                  <p className="text-[11px] text-amber-700 mt-0.5 truncate">
                    {overview.argoInstance.liveError}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span className="text-[11px] text-[#64748B]">Role: {overview.role}</span>
              <button
                type="button"
                onClick={() => void loadOverview()}
                disabled={loading}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[11px] text-[#0F2433] hover:text-[#0C3346] cursor-pointer"
              >
                {loading ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                <span>Refresh</span>
              </button>
            </div>
          </div>
        )}

        {/* Governance Alerts (Freeze Windows & Pending Approvals) */}
        {(overview?.metrics?.activeFreezeWindows ?? 0) > 0 || (overview?.metrics?.pendingApprovals ?? 0) > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {(overview?.metrics?.pendingApprovals ?? 0) > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 flex items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2.5">
                  <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
                  <span className="text-amber-700">
                    <strong>{overview?.metrics.pendingApprovals}</strong> pending promotion/sync approval request(s) awaiting review.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/cd/approvals')}
                  className="px-2.5 py-1 rounded bg-amber-50 border border-amber-200 text-amber-700 hover:bg-amber-50 font-medium cursor-pointer shrink-0"
                >
                  Review
                </button>
              </div>
            )}
            {(overview?.metrics?.activeFreezeWindows ?? 0) > 0 && (
              <div className="rounded-lg border border-[#CBD8E4] bg-[#EBF2F7] px-4 py-3 flex items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2.5">
                  <Snowflake className="w-4 h-4 text-[#0C3346] shrink-0" />
                  <span className="text-[#0C3346]">
                    <strong>{overview?.metrics.activeFreezeWindows}</strong> deployment freeze/allow window rule(s) active.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/cd/settings')}
                  className="px-2.5 py-1 rounded bg-[#EBF2F7] border border-[#0C3346]/40 text-[#0C3346] font-medium cursor-pointer shrink-0"
                >
                  Manage Windows
                </button>
              </div>
            )}
          </div>
        ) : null}

        {!allCompleted ? (
          <>
            <div className="rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
                <div className="space-y-1.5">
                  <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">
                    Get Started with GitOps
                  </h1>
                  <p className="text-sm text-[#475569] max-w-2xl">
                    Connect your deployment source and Kubernetes clusters to start deploying and managing applications using your tenant Argo CD instance.
                  </p>
                </div>

                <div className="shrink-0 text-left md:text-right">
                  <div className="text-xs font-semibold text-[#0C3346] tabular-nums">
                    {completedCount} of {steps.length} steps completed
                  </div>
                  <div className="w-52 h-1.5 rounded-full bg-[#F8FAFC] overflow-hidden mt-2">
                    <div
                      className="h-full bg-[#0C3346] transition-all duration-300"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {renderOnboardingChecklist()}
          </>
        ) : (
          <div className="space-y-6">
            <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-lg font-bold text-[#0C3346] tracking-tight">
                  GitOps Operations Overview
                </h1>
                <p className="text-xs text-[#475569] mt-1">
                  Live fleet status, sync health, governance gates, and recent reconciliations from your tenant Argo CD.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowCompletedChecklist((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Setup Checklist</span>
                  {showCompletedChecklist ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/cd/releases')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
                >
                  <span>Releases & Promotions</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/cd/applications?action=create')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
                >
                  <span>Create Application</span>
                </button>
              </div>
            </div>

            {showCompletedChecklist && renderOnboardingChecklist()}

            {/* Fleet KPI Row */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {[
                {
                  label: 'Applications',
                  value: overview?.metrics?.totalApplications ?? gitops.applications.length,
                  to: '/cd/applications',
                },
                {
                  label: 'Environments',
                  value: overview?.metrics?.totalEnvironments ?? gitops.environments.length,
                  to: '/cd/environments',
                },
                {
                  label: 'Clusters',
                  value: overview?.metrics?.totalClusters ?? gitops.clusters.length,
                  to: '/cd/clusters',
                },
                {
                  label: 'Repositories',
                  value: overview?.metrics?.totalRepositories ?? gitops.repositories.length,
                  to: '/cd/repositories',
                },
                {
                  label: 'Pending Approvals',
                  value: overview?.metrics?.pendingApprovals ?? 0,
                  to: '/cd/approvals',
                },
                {
                  label: 'Failed Deploys',
                  value: overview?.metrics?.failedDeployments ?? 0,
                  to: '/cd/history',
                },
              ].map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => navigate(item.to)}
                  className="rounded-lg border border-[#CBD5E1] bg-white hover:border-[#9EB5C9] px-4 py-3.5 text-left transition-colors cursor-pointer"
                >
                  <div className="text-[11px] font-medium text-[#64748B]">{item.label}</div>
                  <div className="text-2xl font-bold text-[#0C3346] mt-1 tabular-nums">{item.value}</div>
                </button>
              ))}
            </div>

            {/* Fleet Health & Sync Breakdown Charts */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-7 rounded-lg border border-[#CBD5E1] bg-white p-4">
                <h2 className="text-xs font-semibold text-[#0C3346] mb-3">Application Health Distribution</h2>
                <div className="h-44">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={healthChartData} barSize={36}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                      <XAxis dataKey="name" stroke="#64748B" tick={{ fontSize: 11 }} />
                      <YAxis stroke="#64748B" tick={{ fontSize: 11 }} allowDecimals={false} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#FFFFFF',
                          borderColor: '#CBD5E1',
                          fontSize: '12px',
                          color: '#0F2433',
                        }}
                      />
                      <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                        {healthChartData.map((entry) => (
                          <Cell key={entry.name} fill={entry.color} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="lg:col-span-5 rounded-lg border border-[#CBD5E1] bg-white p-4">
                <h2 className="text-xs font-semibold text-[#0C3346] mb-3">Sync State Breakdown</h2>
                <div className="h-44 flex items-center">
                  <ResponsiveContainer width="60%" height="100%">
                    <PieChart>
                      <Pie
                        data={syncChartData}
                        dataKey="value"
                        nameKey="name"
                        innerRadius={38}
                        outerRadius={60}
                        paddingAngle={3}
                      >
                        {syncChartData.map((entry) => (
                          <Cell key={entry.name} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#FFFFFF',
                          borderColor: '#CBD5E1',
                          fontSize: '12px',
                          color: '#0F2433',
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="space-y-2 text-xs">
                    {syncChartData.map((s) => (
                      <div key={s.name} className="flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: s.color }}
                        />
                        <span className="text-[#0F2433]">{s.name}:</span>
                        <span className="font-mono font-bold text-[#0C3346] tabular-nums">{s.value}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Fleet Filters */}
            <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-[#CBD5E1] bg-white p-3">
              <select
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0C3346]"
              >
                <option value="">All Projects</option>
                {gitops.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                value={envFilter}
                onChange={(e) => setEnvFilter(e.target.value)}
                className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0C3346]"
              >
                <option value="">All Environments</option>
                {gitops.environments.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name}
                  </option>
                ))}
              </select>
              <select
                value={clusterFilter}
                onChange={(e) => setClusterFilter(e.target.value)}
                className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0C3346]"
              >
                <option value="">All Clusters</option>
                {gitops.clusters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                value={healthFilter}
                onChange={(e) => setHealthFilter(e.target.value)}
                className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0C3346]"
              >
                <option value="">All Health</option>
                <option value="Healthy">Healthy</option>
                <option value="Progressing">Progressing</option>
                <option value="Degraded">Degraded</option>
              </select>
              <select
                value={syncFilter}
                onChange={(e) => setSyncFilter(e.target.value)}
                className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0C3346]"
              >
                <option value="">All Sync</option>
                <option value="Synced">Synced</option>
                <option value="OutOfSync">OutOfSync</option>
              </select>
              {(projectFilter || envFilter || clusterFilter || healthFilter || syncFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setProjectFilter('');
                    setEnvFilter('');
                    setClusterFilter('');
                    setHealthFilter('');
                    setSyncFilter('');
                  }}
                  className="text-xs text-[#0C3346] hover:underline ml-auto cursor-pointer"
                >
                  Reset Filters
                </button>
              )}
            </div>

            {/* Active Applications & Recent Deployments */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-7 rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-[#0C3346]">
                    Applications ({appsList.length})
                  </h2>
                  <button
                    type="button"
                    onClick={() => navigate('/cd/applications')}
                    className="text-xs text-[#0C3346] hover:underline cursor-pointer"
                  >
                    View All
                  </button>
                </div>
                <div className="divide-y divide-[#DCE4EC]">
                  {appsList.map((app) => {
                    const env = gitops.environments.find((e) => e.id === app.environmentId);
                    const cluster = gitops.clusters.find((c) => c.id === app.clusterId);
                    return (
                      <div
                        key={app.id}
                        className="py-2.5 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div
                          onClick={() => navigate(`/cd/applications/${app.id}`)}
                          className="min-w-0 cursor-pointer group"
                        >
                          <div className="text-xs font-semibold text-[#0C3346] group-hover:text-[#0C3346] transition-colors">
                            {app.name}
                          </div>
                          <div className="text-[11px] text-[#64748B] mt-0.5">
                            {env?.name || '—'} · {cluster?.name || '—'} /{' '}
                            <span className="font-mono">{app.namespace}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-4">
                          <HealthStatusIndicator status={app.healthStatus} />
                          <SyncStatusIndicator status={app.syncStatus} />
                          <button
                            type="button"
                            onClick={() => void handleQuickSync(app.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] font-medium text-[#0F2433] cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3 text-[#0C3346]" />
                            <span>Sync</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {appsList.length === 0 && (
                    <div className="py-6 text-center text-xs text-[#64748B]">
                      No applications match the active fleet filters.
                    </div>
                  )}
                </div>
              </div>

              <div className="lg:col-span-5 rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Activity className="w-4 h-4 text-[#0C3346]" />
                    <h2 className="text-sm font-semibold text-[#0C3346]">Recent Deployments</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate('/cd/history')}
                    className="text-xs text-[#0C3346] hover:underline cursor-pointer"
                  >
                    History
                  </button>
                </div>
                <div className="divide-y divide-[#DCE4EC]">
                  {deploymentsList.slice(0, 6).map((dep: any) => (
                    <div
                      key={dep.id}
                      onClick={() => navigate(`/cd/applications/${dep.applicationId}`)}
                      className="py-2.5 space-y-1 text-xs cursor-pointer hover:bg-[#EDF2F7] px-1.5 rounded"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-[#0C3346] truncate">
                              {dep.applicationName}
                            </span>
                            {dep.isExternalDrift && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 text-[10px]">
                                External Drift
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#64748B] truncate">
                            {dep.environmentName || '—'} · rev{' '}
                            <span className="font-mono">{dep.revision || 'HEAD'}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <DeploymentOutcomeIndicator status={dep.status} />
                          <span className="text-[11px] text-[#64748B] tabular-nums">
                            {formatRelativeTime(dep.startedAt)}
                          </span>
                        </div>
                      </div>
                      {dep.failureSummary && (
                        <div className="text-[11px] text-rose-700 truncate">{dep.failureSummary}</div>
                      )}
                    </div>
                  ))}
                  {deploymentsList.length === 0 && (
                    <div className="py-6 text-center text-xs text-[#64748B]">
                      No deployments recorded yet.
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
};
