import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Copy,
  Download,
  Edit3,
  History,
  Link2,
  Loader2,
  Lock,
  Pause,
  Play,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Layout } from '../../components/Layout';
import {
  HealthStatusIndicator,
  SyncStatusIndicator,
} from '../../components/cd/GitOpsStatusBadge';
import { ResourceTreeCanvas } from '../../components/cd/ResourceTreeCanvas';
import { DiffViewer } from '../../components/cd/DiffViewer';
import { CiToCdIntegrationModal } from '../../components/cd/CiToCdIntegrationModal';
import { EmbeddedAIAnalysisPanel } from '../../components/ai/EmbeddedAIAnalysisPanel';
import { useGitOps } from '../../context/GitOpsContext';
import { useAI } from '../../context/AIContext';
import { useApp } from '../../context/AppContext';
import { aiService } from '../../services/aiService';
import { cdApi } from '../../services/gitops/cdApi';
import { AIAnalysisRecord } from '../../types/ai';
import {
  CDCopilotAnalysisResponse,
  CDOperation,
  GitOpsResourceNode,
} from '../../types/gitops';
import { generateArgoApplicationYaml } from '../../services/gitops/argoYamlGenerator';
import { downloadTextFile, formatRelativeTime, formatTimestamp } from '../../utils/formatters';

type DetailsTab =
  | 'overview'
  | 'tree'
  | 'resources'
  | 'logs'
  | 'events'
  | 'manifests'
  | 'diff'
  | 'metrics'
  | 'rollouts'
  | 'history'
  | 'config';

export const GitOpsApplicationDetailsPage: React.FC = () => {
  const { appId } = useParams<{ appId: string }>();
  const navigate = useNavigate();
  const { addToast } = useApp();
  const {
    gitops,
    refreshGitOpsData,
    updateApplication,
    syncApplication,
    refreshApplication,
    rollbackApplication,
    deleteApplication,
  } = useGitOps();

  const app = gitops.applications.find((a) => a.id === appId);
  const project = gitops.projects.find((p) => p.id === app?.projectId);
  const environment = gitops.environments.find((e) => e.id === app?.environmentId);
  const cluster = gitops.clusters.find((c) => c.id === app?.clusterId);
  const linkedCi = gitops.ciToCdLinks.find((l) => l.gitopsApplicationId === app?.id);

  const [activeTab, setActiveTab] = useState<DetailsTab>('tree');

  // Live Argo CD tab states
  const [liveTreeNodes, setLiveTreeNodes] = useState<any[]>([]);
  const [liveResources, setLiveResources] = useState<any[]>([]);
  const [liveEvents, setLiveEvents] = useState<any[]>([]);
  const [liveManifests, setLiveManifests] = useState<Record<string, unknown> | null>(null);
  const [liveDiffResources, setLiveDiffResources] = useState<
    { kind: string; name: string; namespace: string; group: string; modified: boolean; desired: string; live: string }[]
  >([]);
  const [metricsState, setMetricsState] = useState<{
    configured: boolean;
    message?: string;
    metrics?: Record<string, unknown>;
  } | null>(null);
  const [operations, setOperations] = useState<CDOperation[]>([]);
  const [tabLoading, setTabLoading] = useState(false);

  // Selective Resource Sync
  const [selectedResources, setSelectedResources] = useState<Record<string, boolean>>({});
  const [resourceSearch, setResourceSearch] = useState('');

  // Live Pod Logs + SSE Streaming
  const [selectedPod, setSelectedPod] = useState('');
  const [selectedContainer, setSelectedContainer] = useState('');
  const [logStreaming, setLogStreaming] = useState(false);
  const [logPaused, setLogPaused] = useState(false);
  const [logPrevious, setLogPrevious] = useState(false);
  const [logTailLines, setLogTailLines] = useState(200);
  const [logSearch, setLogSearch] = useState('');
  const [liveLogLines, setLiveLogLines] = useState<string[]>([]);
  const [logLoading, setLogLoading] = useState(false);
  const streamStopRef = useRef<(() => void) | null>(null);

  // Modals
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [syncPrune, setSyncPrune] = useState(true);
  const [syncDryRun, setSyncDryRun] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);

  const [rollbackModalOpen, setRollbackModalOpen] = useState(false);
  const [rollbackMode, setRollbackMode] = useState<'ArgoHistory' | 'GitRevert'>('ArgoHistory');
  const [selectedHistoryId, setSelectedHistoryId] = useState('');
  const [rollbackPauseAutoSync, setRollbackPauseAutoSync] = useState(true);
  const [rollbackBusy, setRollbackBusy] = useState(false);

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deletePreview, setDeletePreview] = useState<{
    managedByApplicationSet: boolean;
    resourceCount: number;
    resources: { kind: string; name: string; namespace: string }[];
  } | null>(null);
  const [deleteCascade, setDeleteCascade] = useState(true);
  const [propagationPolicy, setPropagationPolicy] = useState<'foreground' | 'background' | 'orphan'>('foreground');

  const [ciLinkModalOpen, setCiLinkModalOpen] = useState(false);

  // Diff & Manifest sub-views
  const [manifestSubView, setManifestSubView] = useState<'argo' | 'live_manifests'>('argo');
  const [diffFilter, setDiffFilter] = useState<'modified' | 'all'>('modified');

  // Config tab editable fields
  const [editRevision, setEditRevision] = useState(app?.targetRevision || 'main');
  const [savingConfig, setSavingConfig] = useState(false);

  // AI Copilot states
  const { setPageContext } = useAI();
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiAnalysis, setAiAnalysis] = useState<AIAnalysisRecord | null>(null);
  const [cdCopilotResult, setCdCopilotResult] = useState<CDCopilotAnalysisResponse | null>(null);
  const [cdCopilotLoading, setCdCopilotLoading] = useState(false);

  useEffect(() => {
    if (!app) return;
    setEditRevision(app.targetRevision || 'main');
    setPageContext({
      argocd_application_id: app.id,
      argocd_application_name: app.name,
      repository_url: app.sources?.[0]?.repoUrl,
      branch: app.targetRevision,
    });
  }, [app?.id, app?.name, app?.targetRevision, setPageContext]);

  const loadLiveTree = useCallback(async () => {
    if (!appId) return;
    setTabLoading(true);
    try {
      const res = await cdApi.getApplicationTree(appId);
      setLiveTreeNodes(res.nodes || []);
    } catch {
      setLiveTreeNodes([]);
    } finally {
      setTabLoading(false);
    }
  }, [appId]);

  useEffect(() => {
    if (!appId) return;
    if (activeTab === 'tree') {
      void loadLiveTree();
    } else if (activeTab === 'resources') {
      setTabLoading(true);
      cdApi
        .getApplicationResources(appId)
        .then((r) => setLiveResources(r.items || []))
        .catch(() => setLiveResources([]))
        .finally(() => setTabLoading(false));
    } else if (activeTab === 'events') {
      setTabLoading(true);
      cdApi
        .getApplicationEvents(appId)
        .then((r) => setLiveEvents(r.items || []))
        .catch(() => setLiveEvents([]))
        .finally(() => setTabLoading(false));
    } else if (activeTab === 'manifests') {
      setTabLoading(true);
      cdApi
        .getApplicationManifests(appId)
        .then((r) => setLiveManifests(r))
        .catch(() => setLiveManifests(null))
        .finally(() => setTabLoading(false));
    } else if (activeTab === 'diff') {
      setTabLoading(true);
      cdApi
        .getApplicationDiff(appId)
        .then((r) => setLiveDiffResources(r.resources || []))
        .catch(() => setLiveDiffResources([]))
        .finally(() => setTabLoading(false));
    } else if (activeTab === 'metrics') {
      setTabLoading(true);
      cdApi
        .getApplicationMetrics(appId)
        .then((r) => setMetricsState(r))
        .catch(() => setMetricsState({ configured: false, message: 'Metrics endpoint unreachable.' }))
        .finally(() => setTabLoading(false));
    } else if (activeTab === 'history') {
      setTabLoading(true);
      cdApi
        .listApplicationOperations(appId)
        .then((r) => setOperations(r || []))
        .catch(() => setOperations([]))
        .finally(() => setTabLoading(false));
    } else if (activeTab === 'logs') {
      void loadLiveTree();
    }
  }, [activeTab, appId, loadLiveTree]);

  useEffect(() => {
    return () => {
      if (streamStopRef.current) {
        streamStopRef.current();
        streamStopRef.current = null;
      }
    };
  }, []);

  // Derive tree nodes compatible with ResourceTreeCanvas
  const mappedTreeApplication = useMemo(() => {
    if (!app) return null;
    if (liveTreeNodes.length === 0) return app;
    const mapped: GitOpsResourceNode[] = liveTreeNodes.map((n: any, idx: number) => ({
      id: n.uid || `${n.kind}-${n.name}-${idx}`,
      uid: n.uid || `${n.kind}-${n.name}-${idx}`,
      group: n.group || '',
      version: n.version || 'v1',
      kind: (n.kind || 'Pod') as any,
      name: n.name || 'resource',
      namespace: n.namespace || app.namespace,
      healthStatus: (n.health?.status || 'Healthy') as any,
      syncStatus: (n.status || 'Synced') as any,
      parentIds: (n.parentRefs || []).map((pr: any) => pr.uid).filter(Boolean),
      createdAt: n.createdAt || app.createdAt,
      summary: n.health?.message || (n.info || []).map((i: any) => `${i.name}: ${i.value}`).join(' · ') || n.kind,
      images: n.images || [],
      desiredManifest: '',
      liveManifest: '',
      events: [],
    }));
    return { ...app, resources: mapped };
  }, [app, liveTreeNodes]);

  // Discover Pods & Rollouts from live resources/tree
  const podOptions = useMemo(() => {
    const fromTree = liveTreeNodes
      .filter((n: any) => n.kind === 'Pod' && n.name)
      .map((n: any) => ({ name: n.name as string, namespace: (n.namespace || app?.namespace || 'default') as string }));
    if (fromTree.length > 0) return fromTree;
    const fromApp = (app?.resources || [])
      .filter((r) => r.kind === 'Pod')
      .map((r) => ({ name: r.name, namespace: r.namespace }));
    if (fromApp.length > 0) return fromApp;
    return Object.keys(app?.podLogs || {}).map((name) => ({ name, namespace: app?.namespace || 'default' }));
  }, [app?.namespace, app?.podLogs, app?.resources, liveTreeNodes]);

  const rolloutNodes = useMemo(() => {
    const combined = [
      ...liveTreeNodes.filter((n: any) => n.kind === 'Rollout'),
      ...liveResources.filter((r: any) => r.kind === 'Rollout'),
    ];
    const seen = new Set<string>();
    return combined.filter((r: any) => {
      const k = `${r.namespace || ''}/${r.name}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [liveResources, liveTreeNodes]);

  useEffect(() => {
    if (!selectedPod && podOptions.length > 0) {
      setSelectedPod(podOptions[0].name);
    }
  }, [podOptions, selectedPod]);

  const activeResourcesList = useMemo(() => {
    const items = liveResources.length > 0
      ? liveResources.map((r: any, idx: number) => ({
          id: `${r.group || ''}-${r.kind}-${r.name}-${idx}`,
          group: r.group || '',
          kind: r.kind || '',
          name: r.name || '',
          namespace: r.namespace || app?.namespace || '',
          healthStatus: (r.health?.status || 'Unknown') as any,
          syncStatus: (r.status || 'Unknown') as any,
          summary: r.health?.message || r.kind || '',
        }))
      : (app?.resources || []).map((r) => ({
          id: r.id,
          group: r.group,
          kind: r.kind,
          name: r.name,
          namespace: r.namespace,
          healthStatus: r.healthStatus,
          syncStatus: r.syncStatus,
          summary: r.summary,
        }));
    const q = resourceSearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.kind.toLowerCase().includes(q) ||
        r.namespace.toLowerCase().includes(q)
    );
  }, [app?.namespace, app?.resources, liveResources, resourceSearch]);

  const fetchLogSnapshot = async () => {
    if (!appId || !selectedPod) return;
    setLogLoading(true);
    try {
      const podObj = podOptions.find((p) => p.name === selectedPod);
      const res = await cdApi.getApplicationLogs(appId, {
        pod_name: selectedPod,
        container: selectedContainer || undefined,
        namespace: podObj?.namespace || app?.namespace,
        tail_lines: logTailLines,
        previous: logPrevious,
      });
      setLiveLogLines((res.logs || '').split('\n').filter(Boolean));
    } catch (err: any) {
      addToast({ type: 'error', title: 'Log Fetch Failed', description: err?.message || 'Unable to read pod logs.' });
    } finally {
      setLogLoading(false);
    }
  };

  const toggleLogStreaming = () => {
    if (logStreaming) {
      if (streamStopRef.current) {
        streamStopRef.current();
        streamStopRef.current = null;
      }
      setLogStreaming(false);
      return;
    }
    if (!appId || !selectedPod) return;
    setLogStreaming(true);
    setLogPaused(false);
    const podObj = podOptions.find((p) => p.name === selectedPod);
    streamStopRef.current = cdApi.streamAppLogs(
      appId,
      {
        pod_name: selectedPod,
        container: selectedContainer || undefined,
        namespace: podObj?.namespace || app?.namespace,
        tail_lines: logTailLines,
        previous: logPrevious,
      },
      (payload) => {
        if (payload.error) {
          addToast({ type: 'error', title: 'Log Stream Error', description: payload.error });
          setLogStreaming(false);
        } else if (payload.line && !logPaused) {
          setLiveLogLines((prev) => [...prev.slice(-1500), payload.line!]);
        } else if (payload.eof) {
          setLogStreaming(false);
        }
      },
      (err) => {
        addToast({ type: 'error', title: 'Log Stream Closed', description: err.message });
        setLogStreaming(false);
      }
    );
  };

  const handleAnalyzeArgo = async (question?: string) => {
    if (!app) return;
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await aiService.analyzeArgoCd({
        application_id: app.id,
        application_name: app.name,
        question,
      });
      setAiAnalysis(res.analysis);
    } catch (err: any) {
      setAiError(err?.detail || err?.message || 'Failed to analyze Argo CD application.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleCdCopilotAction = async (
    action: 'diagnose' | 'explain_diff' | 'propose_fix'
  ) => {
    if (!app) return;
    setCdCopilotLoading(true);
    try {
      const res = await cdApi.analyzeWithCopilot({
        applicationId: app.id,
        action,
      });
      setCdCopilotResult(res);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'CD Copilot Unavailable',
        description: err?.message || 'Could not analyze application.',
      });
    } finally {
      setCdCopilotLoading(false);
    }
  };

  const handleSync = async (selectedOnly = false) => {
    if (!app) return;
    setSyncBusy(true);
    try {
      const chosenResources = selectedOnly
        ? activeResourcesList
            .filter((r) => selectedResources[r.id])
            .map((r) => ({ group: r.group, kind: r.kind, name: r.name, namespace: r.namespace }))
        : undefined;
      const res = await cdApi.syncApplication(app.id, {
        prune: syncPrune,
        dryRun: syncDryRun,
        resources: chosenResources,
      });
      if (res.status === 'approval_required' || res.status === 'PendingApproval') {
        addToast({
          type: 'info',
          title: 'Approval Request Created',
          description: res.message || 'Environment policy requires approval before syncing.',
        });
      } else {
        addToast({ type: 'success', title: 'Sync Triggered', description: res.message || app.name });
      }
      setSyncModalOpen(false);
      setSelectedResources({});
      await refreshGitOpsData();
    } catch (err: any) {
      addToast({ type: 'error', title: 'Sync Blocked/Failed', description: err?.message || 'Sync failed.' });
      syncApplication(app.id, { prune: syncPrune, dryRun: syncDryRun });
      setSyncModalOpen(false);
    } finally {
      setSyncBusy(false);
    }
  };

  const handleTerminateOp = async () => {
    if (!app) return;
    try {
      await cdApi.terminateApplicationOperation(app.id);
      addToast({ type: 'info', title: 'Operation Terminated', description: `Terminated active sync for ${app.name}.` });
      const ops = await cdApi.listApplicationOperations(app.id);
      setOperations(ops);
    } catch (err: any) {
      addToast({ type: 'error', title: 'Terminate Failed', description: err?.message || 'Error' });
    }
  };

  const handleRollback = async () => {
    if (!app) return;
    setRollbackBusy(true);
    try {
      await cdApi.rollbackApplication(app.id, {
        revisionId: selectedHistoryId || undefined,
        pauseAutoSync: rollbackPauseAutoSync,
        mode: rollbackMode,
      });
      addToast({
        type: 'success',
        title: 'Rollback Executed',
        description:
          rollbackMode === 'GitRevert'
            ? 'Created Git revert commit/PR and synced.'
            : 'Rolled back via Argo CD revision history.',
      });
      setRollbackModalOpen(false);
      await refreshGitOpsData();
    } catch (err: any) {
      addToast({ type: 'error', title: 'Rollback Failed', description: err?.message || 'Error' });
      if (selectedHistoryId) rollbackApplication(app.id, selectedHistoryId);
      setRollbackModalOpen(false);
    } finally {
      setRollbackBusy(false);
    }
  };

  const handleRolloutAction = async (
    resourceName: string,
    namespace: string,
    actionName: 'promote' | 'promote-full' | 'pause' | 'resume' | 'abort' | 'retry'
  ) => {
    if (!app) return;
    try {
      await cdApi.runRolloutAction(app.id, {
        resourceName,
        namespace,
        actionName,
      });
      addToast({
        type: 'success',
        title: `Rollout ${actionName} executed`,
        description: `${resourceName} (${namespace})`,
      });
      void loadLiveTree();
    } catch (err: any) {
      addToast({
        type: 'error',
        title: `Rollout ${actionName} failed`,
        description: err?.message || 'Error executing Rollout action.',
      });
    }
  };

  const openDeleteModal = async () => {
    if (!app) return;
    setDeleteModalOpen(true);
    setDeletePreview(null);
    try {
      const preview = await cdApi.getDeletePreview(app.id);
      setDeletePreview(preview);
    } catch {
      setDeletePreview(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!app) return;
    try {
      await cdApi.deleteApplication(app.id, deleteCascade, propagationPolicy);
      await refreshGitOpsData();
      navigate('/cd/applications');
    } catch {
      deleteApplication(app.id, deleteCascade);
      navigate('/cd/applications');
    }
  };

  const handleSaveConfig = async (updatedPayload: Record<string, unknown>) => {
    if (!app) return;
    setSavingConfig(true);
    try {
      await cdApi.updateApplication(app.id, updatedPayload);
      addToast({ type: 'success', title: 'Application Updated', description: app.name });
      await refreshGitOpsData();
    } catch (err: any) {
      addToast({ type: 'error', title: 'Update Failed', description: err?.message || 'Error' });
    } finally {
      setSavingConfig(false);
    }
  };

  if (!app) {
    return (
      <Layout
        breadcrumbs={[
          { label: 'CD (GitOps)', to: '/cd' },
          { label: 'Applications', to: '/cd/applications' },
          { label: 'Not Found' },
        ]}
      >
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-8 text-center space-y-3">
          <h2 className="text-base font-bold text-[#0C3346]">Application Not Found</h2>
          <button
            type="button"
            onClick={() => navigate('/cd/applications')}
            className="px-4 py-2 rounded-md bg-[#0C3346] text-white text-xs font-semibold cursor-pointer"
          >
            Back to Applications
          </button>
        </div>
      </Layout>
    );
  }

  const argoAppYaml = generateArgoApplicationYaml(
    app,
    project?.name || 'default',
    cluster?.apiEndpoint || 'https://kubernetes.default.svc'
  );

  const displayLogs = (
    liveLogLines.length > 0
      ? liveLogLines
      : app.podLogs[selectedPod] || app.podLogs[Object.keys(app.podLogs)[0]] || []
  ).filter((line) => !logSearch.trim() || line.toLowerCase().includes(logSearch.trim().toLowerCase()));

  const selectedResourceCount = Object.values(selectedResources).filter(Boolean).length;

  const displayedDiffs =
    liveDiffResources.length > 0
      ? liveDiffResources.filter((d) => (diffFilter === 'modified' ? d.modified : true))
      : (app.resources || [])
          .filter((r) => (diffFilter === 'modified' ? r.desiredManifest !== r.liveManifest : true))
          .map((r) => ({
            kind: r.kind,
            name: r.name,
            namespace: r.namespace,
            group: r.group,
            modified: r.desiredManifest !== r.liveManifest,
            desired: r.desiredManifest,
            live: r.liveManifest,
          }));

  const metricChartData = useMemo(() => {
    const m = metricsState?.metrics as any;
    if (!m) return [];
    if (Array.isArray(m.series)) return m.series;
    return [
      { name: 'CPU (m)', value: Number(m.cpuMillicores || m.cpu || 0) },
      { name: 'Mem (MiB)', value: Number(m.memoryMiB || m.memory || 0) },
      { name: '5xx/s', value: Number(m.errorRate || 0) },
    ];
  }, [metricsState]);

  return (
    <Layout
      breadcrumbs={[
        { label: 'CD (GitOps)', to: '/cd' },
        { label: 'Applications', to: '/cd/applications' },
        { label: app.name },
      ]}
      headerActions={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={aiLoading}
            onClick={() => void handleAnalyzeArgo()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-xs font-semibold text-[#0C3346] cursor-pointer disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Analyze with AI</span>
          </button>
          <button
            type="button"
            onClick={() => refreshApplication(app.id, false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setSyncModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Sync</span>
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {/* Application Summary Header */}
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="text-lg font-bold text-[#0C3346]">{app.name}</h1>
                <HealthStatusIndicator status={app.healthStatus} />
                <SyncStatusIndicator status={app.syncStatus} />
                {app.managedByApplicationSetName && (
                  <button
                    type="button"
                    onClick={() => navigate('/cd/applicationsets')}
                    className="text-[11px] font-mono text-[#0C3346] hover:underline cursor-pointer"
                  >
                    AppSet: {app.managedByApplicationSetName}
                  </button>
                )}
              </div>
              <p className="text-xs text-[#64748B] mt-1">{app.description}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={cdCopilotLoading}
                onClick={() => void handleCdCopilotAction('diagnose')}
                className="px-2.5 py-1.5 rounded border border-[#0C3346]/40 bg-[#EBF2F7] text-xs text-[#0C3346] cursor-pointer disabled:opacity-50"
              >
                Diagnose Failure
              </button>
              <button
                type="button"
                disabled={cdCopilotLoading}
                onClick={() => void handleCdCopilotAction('explain_diff')}
                className="px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0C3346] cursor-pointer disabled:opacity-50"
              >
                Explain Diff
              </button>
              <button
                type="button"
                disabled={cdCopilotLoading}
                onClick={() => void handleCdCopilotAction('propose_fix')}
                className="px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0C3346] cursor-pointer disabled:opacity-50"
              >
                Propose Fix YAML
              </button>
              <button
                type="button"
                onClick={() => refreshApplication(app.id, true)}
                className="px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:text-[#0C3346] text-xs text-[#0F2433] cursor-pointer"
              >
                Hard Refresh
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedHistoryId(app.history[1]?.id || app.history[0]?.id || '');
                  setRollbackModalOpen(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-amber-200 bg-amber-50 hover:bg-amber-50 text-xs text-amber-700 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Rollback</span>
              </button>
              <button
                type="button"
                onClick={() => void openDeleteModal()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-rose-200 bg-rose-50 hover:bg-rose-50 text-xs text-rose-700 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-3 border-t border-[#DCE4EC] text-xs">
            <div>
              <div className="text-[#64748B]">Project</div>
              <div className="font-semibold text-[#0C3346] mt-0.5">{project?.name || app.projectId || '—'}</div>
            </div>
            <div>
              <div className="text-[#64748B]">Environment</div>
              <div className="font-semibold text-[#0C3346] mt-0.5">{environment?.name || '—'}</div>
            </div>
            <div>
              <div className="text-[#64748B]">Cluster & Namespace</div>
              <div className="font-mono text-[#0F2433] mt-0.5 truncate">
                {cluster?.name} / {app.namespace}
              </div>
            </div>
            <div>
              <div className="text-[#64748B]">Source Type</div>
              <div className="font-semibold text-[#0C3346] mt-0.5">{app.sourceType}</div>
            </div>
            <div>
              <div className="text-[#64748B]">Current Revision</div>
              <div className="font-mono text-[#0C3346] mt-0.5 tabular-nums">{app.currentRevision}</div>
            </div>
            <div>
              <div className="text-[#64748B]">Last Synced</div>
              <div className="text-[#0F2433] mt-0.5 tabular-nums">
                {formatRelativeTime(app.lastSyncedAt)}
              </div>
            </div>
          </div>
        </div>

        <EmbeddedAIAnalysisPanel
          title={`Argo CD AI Sync & Health Analysis — ${app.name}`}
          loading={aiLoading}
          error={aiError}
          analysis={aiAnalysis}
          contextRefs={{
            argocd_application_id: app.id,
            argocd_application_name: app.name,
            repository_url: app.sources?.[0]?.repoUrl,
            branch: app.targetRevision,
          }}
          onFollowUp={(q) => void handleAnalyzeArgo(q)}
          onClose={() => {
            setAiAnalysis(null);
            setAiError(null);
          }}
        />

        {/* Read-Only CD Copilot Advisory Drawer */}
        {cdCopilotResult && (
          <div className="rounded-lg border border-[#0C3346]/40 bg-white p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#0C3346]" />
                <span className="font-bold text-[#0C3346]">CD Copilot Advisory</span>
                {cdCopilotResult.requiresHumanConfirmation && (
                  <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-700 text-[10px]">
                    Read-Only Suggestion · Human Confirmation Required
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setCdCopilotResult(null)}
                className="text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {cdCopilotResult.analysis.summary && (
              <p className="text-[#0F2433]">{cdCopilotResult.analysis.summary}</p>
            )}
            {cdCopilotResult.analysis.root_cause && (
              <div className="text-amber-700">
                <strong>Root Cause:</strong> {cdCopilotResult.analysis.root_cause}
              </div>
            )}
            {cdCopilotResult.analysis.recommendations && cdCopilotResult.analysis.recommendations.length > 0 && (
              <ul className="list-disc pl-5 space-y-1 text-[#0F2433]">
                {cdCopilotResult.analysis.recommendations.map((rec, i) => (
                  <li key={i}>{rec}</li>
                ))}
              </ul>
            )}
            {cdCopilotResult.analysis.patch_yaml && (
              <pre className="rounded border border-[#16445B] bg-[#082433] p-3 font-mono text-[11px] text-[#A3D42B] overflow-x-auto">
                {cdCopilotResult.analysis.patch_yaml}
              </pre>
            )}
            {cdCopilotResult.analysis.raw_response && !cdCopilotResult.analysis.summary && (
              <pre className="whitespace-pre-wrap text-[#0F2433]">{cdCopilotResult.analysis.raw_response}</pre>
            )}
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="border-b border-[#CBD5E1] flex items-center gap-5 overflow-x-auto text-xs">
          {[
            { id: 'overview', label: 'Overview' },
            { id: 'tree', label: 'Resource Tree' },
            { id: 'resources', label: `Managed Resources (${activeResourcesList.length})` },
            { id: 'logs', label: 'Live Logs' },
            { id: 'events', label: `Events (${liveEvents.length || app.events.length})` },
            { id: 'manifests', label: 'Manifests' },
            { id: 'diff', label: 'Diff' },
            { id: 'metrics', label: 'Metrics' },
            ...(rolloutNodes.length > 0 ? [{ id: 'rollouts', label: `Rollouts (${rolloutNodes.length})` }] : []),
            { id: 'history', label: `Operations & History (${operations.length || app.history.length})` },
            { id: 'config', label: 'Config' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as DetailsTab)}
              className={`pb-3 font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === tab.id
                  ? 'border-[#0C3346] text-[#0C3346]'
                  : 'border-transparent text-[#64748B] hover:text-[#0C3346]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Overview Tab */}
        {activeTab === 'overview' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3 text-xs">
              <h3 className="text-sm font-semibold text-[#0C3346]">Source Configuration ({app.sourceType})</h3>
              <div className="space-y-2.5">
                {app.sources.map((src, idx) => (
                  <div
                    key={src.id}
                    className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[#0C3346]">
                        Source #{idx + 1} · {src.sourceKind}
                      </span>
                      {src.ref && (
                        <span className="font-mono text-[11px] text-emerald-700">ref: ${src.ref}</span>
                      )}
                    </div>
                    <div className="font-mono text-[#0F2433] break-all">{src.repoUrl}</div>
                    <div className="text-[#64748B] font-mono">
                      revision: {src.targetRevision} · {src.chart ? `chart: ${src.chart}` : `path: ${src.path || '.'}`}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#0C3346]">Sync Policy & CI-to-CD Linkage</h3>
                <button
                  type="button"
                  onClick={() => setCiLinkModalOpen(true)}
                  className="inline-flex items-center gap-1 text-[#0C3346] hover:underline cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>{linkedCi ? 'Manage CI Link' : 'Link CI Pipeline'}</span>
                </button>
              </div>
              <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Reconciliation Mode:</span>
                  <span className="font-semibold text-[#0C3346]">{app.syncPolicy.mode}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Auto-Prune / Self-Heal:</span>
                  <span className="font-mono text-[#0F2433]">
                    prune={String(app.syncPolicy.autoPrune)} · selfHeal={String(app.syncPolicy.selfHeal)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">ImagePullSecret:</span>
                  <span className="font-mono text-[#0F2433]">{app.imagePullSecretName || 'None'}</span>
                </div>
              </div>

              {linkedCi && (
                <div className="rounded border border-[#0C3346]/40 bg-white p-3 space-y-1">
                  <div className="font-semibold text-[#0C3346]">Linked CI Pipeline: {linkedCi.ciPipelineName}</div>
                  <div className="font-mono text-[11px] text-[#0F2433]">
                    {linkedCi.targetFilePath} ({linkedCi.updateMethod}) · Last tag: {linkedCi.lastImageTag || '—'}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Resource Tree Tab */}
        {activeTab === 'tree' && mappedTreeApplication && (
          <div className="space-y-3">
            {tabLoading && (
              <div className="flex items-center gap-2 text-xs text-[#64748B]">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0C3346]" /> Loading live Argo CD resource tree...
              </div>
            )}
            <ResourceTreeCanvas
              application={mappedTreeApplication}
              onSelectPodForLogs={(podName) => {
                setSelectedPod(podName);
                setActiveTab('logs');
              }}
            />
          </div>
        )}

        {/* Managed Resources & Selective Sync Tab */}
        {activeTab === 'resources' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative w-72">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={resourceSearch}
                  onChange={(e) => setResourceSearch(e.target.value)}
                  placeholder="Filter Kind, Name, Namespace..."
                  className="pl-9 pr-3 py-2 w-full rounded-md border border-[#CBD5E1] bg-white text-xs text-[#0C3346]"
                />
              </div>
              {selectedResourceCount > 0 && (
                <button
                  type="button"
                  disabled={syncBusy}
                  onClick={() => void handleSync(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Sync Selected ({selectedResourceCount})</span>
                </button>
              )}
            </div>

            <div className="rounded-lg border border-[#CBD5E1] bg-white overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#CBD5E1] bg-white text-[#64748B]">
                    <th className="px-3 py-2.5 w-8"></th>
                    <th className="px-4 py-2.5 font-medium">Kind</th>
                    <th className="px-4 py-2.5 font-medium">Name</th>
                    <th className="px-4 py-2.5 font-medium">Namespace</th>
                    <th className="px-4 py-2.5 font-medium">Health</th>
                    <th className="px-4 py-2.5 font-medium">Sync</th>
                    <th className="px-4 py-2.5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DCE4EC]">
                  {activeResourcesList.map((r) => (
                    <tr key={r.id} className="hover:bg-[#EDF2F7]">
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedResources[r.id])}
                          onChange={() =>
                            setSelectedResources((prev) => ({ ...prev, [r.id]: !prev[r.id] }))
                          }
                        />
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[#0C3346]">{r.kind}</td>
                      <td className="px-4 py-2.5 font-semibold text-[#0C3346]">{r.name}</td>
                      <td className="px-4 py-2.5 font-mono text-[#475569]">{r.namespace}</td>
                      <td className="px-4 py-2.5">
                        <HealthStatusIndicator status={r.healthStatus} />
                      </td>
                      <td className="px-4 py-2.5">
                        <SyncStatusIndicator status={r.syncStatus} />
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {r.kind === 'Pod' ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedPod(r.name);
                              setActiveTab('logs');
                            }}
                            className="text-[#0C3346] hover:underline cursor-pointer"
                          >
                            Logs
                          </button>
                        ) : r.kind === 'Rollout' ? (
                          <button
                            type="button"
                            onClick={() => setActiveTab('rollouts')}
                            className="text-[#0C3346] hover:underline cursor-pointer"
                          >
                            Controls
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setActiveTab('diff')}
                            className="text-[#0C3346] hover:underline cursor-pointer"
                          >
                            Inspect Diff
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {activeResourcesList.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-[#64748B]">
                        No managed resources returned by Argo CD yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Live Logs Tab */}
        {activeTab === 'logs' && (
          <div className="space-y-3">
            <div className="rounded-lg border border-[#CBD5E1] bg-white p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Terminal className="w-4 h-4 text-[#0C3346]" />
                <select
                  value={selectedPod}
                  onChange={(e) => setSelectedPod(e.target.value)}
                  className="rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 font-mono text-[#0C3346]"
                >
                  {podOptions.length === 0 && <option value="">No Pods Found</option>}
                  {podOptions.map((p) => (
                    <option key={p.name} value={p.name}>
                      Pod: {p.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={selectedContainer}
                  onChange={(e) => setSelectedContainer(e.target.value)}
                  placeholder="Container (optional)"
                  className="rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 font-mono text-[#0C3346] w-40"
                />
                <select
                  value={logTailLines}
                  onChange={(e) => setLogTailLines(Number(e.target.value))}
                  className="rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-[#0C3346]"
                >
                  <option value={100}>Tail: 100</option>
                  <option value={200}>Tail: 200</option>
                  <option value={500}>Tail: 500</option>
                  <option value={1000}>Tail: 1000</option>
                </select>
                <input
                  type="text"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="Search logs..."
                  className="rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-[#0C3346] w-44"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-[#0F2433] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={logPrevious}
                    onChange={(e) => setLogPrevious(e.target.checked)}
                  />
                  <span>Previous</span>
                </label>
                <button
                  type="button"
                  disabled={!selectedPod || logLoading}
                  onClick={() => void fetchLogSnapshot()}
                  className="px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0C3346] cursor-pointer disabled:opacity-50"
                >
                  {logLoading ? 'Loading...' : 'Fetch Snapshot'}
                </button>
                <button
                  type="button"
                  disabled={!selectedPod}
                  onClick={toggleLogStreaming}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded font-semibold cursor-pointer disabled:opacity-50 ${
                    logStreaming
                      ? 'bg-rose-600 text-white'
                      : 'bg-[#0C3346] hover:bg-[#134760] text-white'
                  }`}
                >
                  {logStreaming ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  <span>{logStreaming ? 'Stop Stream' : 'Stream SSE'}</span>
                </button>
                {logStreaming && (
                  <button
                    type="button"
                    onClick={() => setLogPaused((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-amber-700 cursor-pointer"
                  >
                    <Pause className="w-3 h-3" />
                    <span>{logPaused ? 'Resume' : 'Pause'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setLiveLogLines([])}
                  className="px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#475569] cursor-pointer"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      `${selectedPod || app.name}.log`,
                      displayLogs.join('\n'),
                      'text/plain'
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] p-4 font-mono text-xs leading-6 max-h-[480px] overflow-y-auto">
              {displayLogs.map((line, i) => {
                const tone = /FATAL|ERROR|OOMKilled/i.test(line)
                  ? 'text-rose-700'
                  : /WARN/i.test(line)
                  ? 'text-amber-700'
                  : 'text-[#0F2433]';
                return (
                  <div key={i} className={`whitespace-pre-wrap ${tone}`}>
                    {line}
                  </div>
                );
              })}
              {displayLogs.length === 0 && (
                <div className="text-[#64748B]">
                  Select a pod and click Fetch Snapshot or Stream SSE to view live container logs.
                </div>
              )}
            </div>
          </div>
        )}

        {/* Events Tab */}
        {activeTab === 'events' && (
          <div className="rounded-lg border border-[#CBD5E1] bg-white divide-y divide-[#DCE4EC]">
            {(liveEvents.length > 0 ? liveEvents : app.events).map((ev: any, idx: number) => (
              <div key={ev.id || idx} className="p-4 flex items-start justify-between gap-4 text-xs">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 font-semibold ${
                        ev.type === 'Warning' ? 'text-amber-700' : 'text-[#0C3346]'
                      }`}
                    >
                      {ev.type === 'Warning' && <ShieldAlert className="w-3.5 h-3.5" />}
                      {ev.reason}
                    </span>
                    <span className="font-mono text-[#64748B]">
                      {ev.involvedObject?.kind || ev.objectKind}/{ev.involvedObject?.name || ev.objectName}
                    </span>
                  </div>
                  <p className="text-[#0F2433]">{ev.message}</p>
                </div>
                <div className="text-right text-[11px] text-[#64748B] tabular-nums shrink-0">
                  <div>Count: {ev.count || 1}</div>
                  <div>{formatRelativeTime(ev.lastTimestamp || ev.lastSeen || new Date().toISOString())}</div>
                </div>
              </div>
            ))}
            {liveEvents.length === 0 && app.events.length === 0 && (
              <div className="p-8 text-center text-xs text-[#64748B]">No Kubernetes events returned.</div>
            )}
          </div>
        )}

        {/* Manifests Tab */}
        {activeTab === 'manifests' && (
          <div className="space-y-3">
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2 flex items-center gap-2 text-xs text-amber-700">
              <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
              <span>Kubernetes Secret data keys are automatically redacted by the backend before rendering.</span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setManifestSubView('argo')}
                  className={`px-3 py-1.5 rounded-md border font-medium cursor-pointer ${
                    manifestSubView === 'argo'
                      ? 'border-[#0C3346] bg-[#EBF2F7] text-[#0C3346]'
                      : 'border-[#CBD5E1] bg-white text-[#64748B]'
                  }`}
                >
                  Argo CD Application YAML
                </button>
                <button
                  type="button"
                  onClick={() => setManifestSubView('live_manifests')}
                  className={`px-3 py-1.5 rounded-md border font-medium cursor-pointer ${
                    manifestSubView === 'live_manifests'
                      ? 'border-[#0C3346] bg-[#EBF2F7] text-[#0C3346]'
                      : 'border-[#CBD5E1] bg-white text-[#64748B]'
                  }`}
                >
                  Rendered Manifests (Redacted)
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void navigator.clipboard.writeText(argoAppYaml)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadTextFile(`${app.name}-manifests.yaml`, argoAppYaml, 'text/yaml')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download</span>
                </button>
              </div>
            </div>

            {manifestSubView === 'argo' ? (
              <pre className="rounded-lg border border-[#16445B] bg-[#082433] p-4 text-xs font-mono text-[#D8E6EE] overflow-x-auto leading-5">
                {argoAppYaml}
              </pre>
            ) : (
              <pre className="rounded-lg border border-[#16445B] bg-[#082433] p-4 text-xs font-mono text-[#D8E6EE] overflow-x-auto leading-5 max-h-[540px]">
                {Array.isArray((liveManifests as any)?.manifests)
                  ? ((liveManifests as any).manifests as string[]).join('\n---\n')
                  : JSON.stringify(liveManifests || {}, null, 2)}
              </pre>
            )}
          </div>
        )}

        {/* Diff Tab */}
        {activeTab === 'diff' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-[#475569]">
                Live Kubernetes cluster state vs desired Git revision ({app.targetRevision})
              </div>
              <select
                value={diffFilter}
                onChange={(e) => setDiffFilter(e.target.value as 'modified' | 'all')}
                className="rounded border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs text-[#0C3346]"
              >
                <option value="modified">Modified Resources Only</option>
                <option value="all">All Resources</option>
              </select>
            </div>

            {displayedDiffs.length === 0 ? (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-8 text-center text-xs text-emerald-700">
                All resources match desired Git manifests (zero drift).
              </div>
            ) : (
              displayedDiffs.map((res, idx) => (
                <DiffViewer
                  key={`${res.kind}-${res.name}-${idx}`}
                  liveYaml={res.live}
                  desiredYaml={res.desired}
                  resourceLabel={`${res.kind}/${res.name} (ns: ${res.namespace || app.namespace})`}
                />
              ))
            )}
          </div>
        )}

        {/* Metrics Tab */}
        {activeTab === 'metrics' && (
          <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-4">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-[#0C3346]" />
              <h3 className="text-sm font-semibold text-[#0C3346]">Runtime Workload Metrics</h3>
            </div>
            {!metricsState?.configured ? (
              <div className="rounded border border-amber-200 bg-amber-50 p-4 text-xs text-amber-700 space-y-2">
                <div className="font-semibold">Prometheus Metrics Not Configured for Target Cluster</div>
                <p>
                  {metricsState?.message ||
                    'Configure a Prometheus endpoint URL on the target cluster to display live CPU, memory, and HTTP error rates.'}
                </p>
                {cluster && (
                  <button
                    type="button"
                    onClick={() => navigate(`/cd/clusters/${cluster.id}`)}
                    className="px-3 py-1.5 rounded bg-[#0C3346] text-white font-semibold cursor-pointer"
                  >
                    Inspect Cluster Settings
                  </button>
                )}
              </div>
            ) : (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={metricChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="name" stroke="#64748B" tick={{ fontSize: 11 }} />
                    <YAxis stroke="#64748B" tick={{ fontSize: 11 }} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#FFFFFF', borderColor: '#CBD5E1', color: '#0F2433', fontSize: '12px' }}
                    />
                    <Bar dataKey="value" fill="#64A70B" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        )}

        {/* Rollouts Tab (Argo Rollouts Canary / Blue-Green controls) */}
        {activeTab === 'rollouts' && (
          <div className="space-y-4">
            {rolloutNodes.map((ro: any, idx: number) => (
              <div
                key={idx}
                className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <Rocket className="w-4 h-4 text-[#0C3346]" />
                      <span className="text-sm font-bold text-[#0C3346]">{ro.name}</span>
                      <span className="font-mono text-[#64748B]">ns: {ro.namespace || app.namespace}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleRolloutAction(ro.name, ro.namespace || app.namespace, 'promote')}
                      className="px-3 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] text-white font-semibold cursor-pointer"
                    >
                      Promote Step
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRolloutAction(ro.name, ro.namespace || app.namespace, 'promote-full')}
                      className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
                    >
                      Promote Full
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRolloutAction(ro.name, ro.namespace || app.namespace, 'pause')}
                      className="px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-amber-700 cursor-pointer"
                    >
                      Pause
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRolloutAction(ro.name, ro.namespace || app.namespace, 'resume')}
                      className="px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0C3346] cursor-pointer"
                    >
                      Resume
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRolloutAction(ro.name, ro.namespace || app.namespace, 'abort')}
                      className="px-3 py-1.5 rounded border border-rose-200 bg-rose-50 text-rose-700 cursor-pointer"
                    >
                      Abort
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Operations & History Tab */}
        {activeTab === 'history' && (
          <div className="space-y-5">
            <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#0C3346]">
                  Tracked CD Operations ({operations.length})
                </h3>
                <button
                  type="button"
                  onClick={() => void handleTerminateOp()}
                  className="px-3 py-1 rounded border border-rose-200 bg-rose-50 text-xs text-rose-700 cursor-pointer"
                >
                  Terminate Active Operation
                </button>
              </div>
              <div className="divide-y divide-[#DCE4EC] text-xs">
                {operations.map((op) => (
                  <div key={op.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-[#0C3346]">
                        {op.operationType} · <span className="text-[#0C3346]">{op.status}</span>
                      </div>
                      <div className="text-[11px] text-[#64748B]">
                        Requested by {op.requestedBy}
                        {op.errorMessage ? ` · ${op.errorMessage}` : ''}
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-[#64748B]">
                      {formatTimestamp(op.createdAt)}
                    </span>
                  </div>
                ))}
                {operations.length === 0 && (
                  <div className="py-4 text-xs text-[#64748B]">No tracked async operations recorded.</div>
                )}
              </div>
            </div>

            <div className="rounded-lg border border-[#CBD5E1] bg-white overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#CBD5E1] bg-white text-[#64748B]">
                    <th className="px-4 py-2.5 font-medium">Revision</th>
                    <th className="px-4 py-2.5 font-medium">Message</th>
                    <th className="px-4 py-2.5 font-medium">Author / Trigger</th>
                    <th className="px-4 py-2.5 font-medium">Deployed At</th>
                    <th className="px-4 py-2.5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DCE4EC]">
                  {app.history.map((h) => (
                    <tr key={h.id} className="hover:bg-[#EDF2F7]">
                      <td className="px-4 py-3 font-mono text-[#0C3346] tabular-nums">{h.shortRevision}</td>
                      <td className="px-4 py-3 text-[#0C3346]">{h.message}</td>
                      <td className="px-4 py-3 text-[#475569]">
                        {h.author} · {h.triggeredBy}
                      </td>
                      <td className="px-4 py-3 text-[#64748B] tabular-nums">
                        {formatTimestamp(h.deployedAt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedHistoryId(h.id);
                            setRollbackModalOpen(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-200 bg-amber-50 text-amber-700 text-[11px] cursor-pointer"
                        >
                          <History className="w-3 h-3" />
                          <span>Rollback</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Config Tab */}
        {activeTab === 'config' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-4 text-xs">
              <h3 className="text-sm font-semibold text-[#0C3346]">Sync Policy & Source Revision</h3>

              <div>
                <label className="block text-[#0F2433] mb-1">Target Git Revision / Chart Version</label>
                <input
                  type="text"
                  value={editRevision}
                  onChange={(e) => setEditRevision(e.target.value)}
                  className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 font-mono text-[#0C3346]"
                />
              </div>

              <div className="space-y-2 pt-2">
                <div className="font-medium text-[#0F2433]">Reconciliation Mode</div>
                <div className="flex gap-3">
                  {(['Manual', 'Automatic'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() =>
                        void handleSaveConfig({
                          syncPolicy: { ...app.syncPolicy, mode },
                        })
                      }
                      className={`px-3.5 py-2 rounded border text-xs font-medium cursor-pointer ${
                        app.syncPolicy.mode === mode
                          ? 'border-[#0C3346] bg-[#EBF2F7] text-[#0C3346]'
                          : 'border-[#CBD5E1] bg-[#F4F7FA] text-[#64748B]'
                      }`}
                    >
                      {mode} Sync
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-2 text-[#0F2433] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={app.syncPolicy.autoPrune}
                    onChange={(e) =>
                      void handleSaveConfig({
                        syncPolicy: { ...app.syncPolicy, autoPrune: e.target.checked },
                      })
                    }
                  />
                  <span>Auto Prune</span>
                </label>
                <label className="flex items-center gap-2 text-[#0F2433] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={app.syncPolicy.selfHeal}
                    onChange={(e) =>
                      void handleSaveConfig({
                        syncPolicy: { ...app.syncPolicy, selfHeal: e.target.checked },
                      })
                    }
                  />
                  <span>Self Heal</span>
                </label>
                <label className="flex items-center gap-2 text-[#0F2433] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(app.syncPolicy.allowEmpty)}
                    onChange={(e) =>
                      void handleSaveConfig({
                        syncPolicy: { ...app.syncPolicy, allowEmpty: e.target.checked },
                      })
                    }
                  />
                  <span>Allow Empty</span>
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-[#DCE4EC]">
                {[
                  { key: 'createNamespace', label: 'Create Namespace' },
                  { key: 'pruneLast', label: 'Prune Last' },
                  { key: 'serverSideApply', label: 'Server-Side Apply' },
                  { key: 'applyOutOfSyncOnly', label: 'Apply OutOfSync Only' },
                  { key: 'respectIgnoreDifferences', label: 'Respect Ignore Diff' },
                  { key: 'skipDryRunOnMissingResource', label: 'Skip Dry Run Missing' },
                  { key: 'force', label: 'Force' },
                  { key: 'replace', label: 'Replace' },
                ].map((opt) => (
                  <label key={opt.key} className="flex items-center gap-2 text-[11px] text-[#0F2433] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(
                        app.syncPolicy.syncOptions?.[
                          opt.key as keyof typeof app.syncPolicy.syncOptions
                        ]
                      )}
                      onChange={(e) =>
                        void handleSaveConfig({
                          syncPolicy: {
                            ...app.syncPolicy,
                            syncOptions: {
                              ...app.syncPolicy.syncOptions,
                              [opt.key]: e.target.checked,
                            },
                          },
                        })
                      }
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>

              <button
                type="button"
                disabled={savingConfig}
                onClick={() =>
                  void handleSaveConfig({
                    targetRevision: editRevision,
                    sources: app.sources.map((s, idx) =>
                      idx === 0 ? { ...s, targetRevision: editRevision } : s
                    ),
                  })
                }
                className="px-4 py-2 rounded bg-[#0C3346] hover:bg-[#134760] text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {savingConfig ? 'Saving...' : 'Save Source Revision'}
              </button>
            </div>

            <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-4 text-xs">
              <h3 className="text-sm font-semibold text-[#0C3346]">
                Container Registry ImagePullSecret & CI-to-CD
              </h3>

              <div>
                <label className="block text-[#0F2433] mb-1">
                  Assigned Container Registry Credential
                </label>
                <select
                  value={app.containerRegistryId || ''}
                  onChange={(e) => {
                    const reg = gitops.containerRegistries.find((r) => r.id === e.target.value);
                    updateApplication({
                      ...app,
                      containerRegistryId: e.target.value || undefined,
                      imagePullSecretName: reg?.imagePullSecretName,
                    });
                  }}
                  className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-[#0C3346]"
                >
                  <option value="">None (Public Registry)</option>
                  {gitops.containerRegistries.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.imagePullSecretName})
                    </option>
                  ))}
                </select>
              </div>

              <div className="pt-2 border-t border-[#DCE4EC] flex items-center justify-between">
                <div>
                  <div className="font-semibold text-[#0C3346]">CI-to-CD Pipeline Integration</div>
                  <div className="text-[#64748B] mt-0.5">
                    {linkedCi
                      ? `${linkedCi.ciPipelineName} -> ${linkedCi.targetFilePath} (${linkedCi.updateMethod})`
                      : 'No CI pipeline linked yet.'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setCiLinkModalOpen(true)}
                  className="px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0C3346] font-medium cursor-pointer"
                >
                  {linkedCi ? 'Configure' : 'Link CI Pipeline'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Sync Options Modal */}
      {syncModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0C3346]">Sync Application: {app.name}</h3>
              <button
                type="button"
                onClick={() => setSyncModalOpen(false)}
                className="p-1 text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs text-[#0F2433]">
              <div className="rounded border border-[#CBD5E1] bg-[#F8FAFC] p-3 font-mono">
                Revision: {app.targetRevision} · {cluster?.name} ({app.namespace})
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncPrune}
                  onChange={(e) => setSyncPrune(e.target.checked)}
                />
                <span>Prune orphaned resources removed from Git</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncDryRun}
                  onChange={(e) => setSyncDryRun(e.target.checked)}
                />
                <span>Dry-run only (validate without applying changes)</span>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSyncModalOpen(false)}
                className="px-3.5 py-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={syncBusy}
                onClick={() => void handleSync(false)}
                className="px-4 py-2 rounded bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {syncBusy ? 'Dispatching...' : syncDryRun ? 'Run Dry-Run' : 'Synchronize'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rollback Modal */}
      {rollbackModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-lg rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <h3 className="text-sm font-bold text-[#0C3346]">Rollback Application · {app.name}</h3>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <button
                type="button"
                onClick={() => setRollbackMode('ArgoHistory')}
                className={`p-3 rounded border text-left cursor-pointer ${
                  rollbackMode === 'ArgoHistory'
                    ? 'border-[#0C3346] bg-white text-[#0C3346]'
                    : 'border-[#CBD5E1] bg-white text-[#475569]'
                }`}
              >
                <div className="font-semibold">Argo CD History Rollback</div>
                <div className="text-[11px] opacity-80">Revert directly to prior synced Argo revision</div>
              </button>
              <button
                type="button"
                onClick={() => setRollbackMode('GitRevert')}
                className={`p-3 rounded border text-left cursor-pointer ${
                  rollbackMode === 'GitRevert'
                    ? 'border-[#0C3346] bg-white text-[#0C3346]'
                    : 'border-[#CBD5E1] bg-white text-[#475569]'
                }`}
              >
                <div className="font-semibold">GitOps Revert Commit</div>
                <div className="text-[11px] opacity-80">Revert Git commit/PR to preserve Git truth</div>
              </button>
            </div>

            {app.syncPolicy.mode === 'Automatic' && rollbackMode === 'ArgoHistory' && (
              <label className="flex items-start gap-2 rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rollbackPauseAutoSync}
                  onChange={(e) => setRollbackPauseAutoSync(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Pause Auto-Sync & Self-Heal during rollback so Argo CD does not immediately re-sync forward to Git HEAD.
                </span>
              </label>
            )}

            <div className="space-y-1.5 text-xs">
              <label className="block font-medium text-[#0F2433]">Select Target Revision</label>
              <select
                value={selectedHistoryId}
                onChange={(e) => setSelectedHistoryId(e.target.value)}
                className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
              >
                {app.history.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.shortRevision} — {h.message} ({formatRelativeTime(h.deployedAt)})
                  </option>
                ))}
                {app.history.length === 0 && <option value="0">Revision 0 (Previous)</option>}
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRollbackModalOpen(false)}
                className="px-3.5 py-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={rollbackBusy}
                onClick={() => void handleRollback()}
                className="px-4 py-2 rounded bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {rollbackBusy ? 'Rolling Back...' : 'Execute Rollback'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Safe Cascade vs Non-Cascade Delete Modal */}
      {deleteModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-lg rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <h3 className="text-sm font-bold text-[#0C3346]">Delete Application: {app.name}</h3>
            {deletePreview?.managedByApplicationSet && (
              <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
                Warning: Managed by an ApplicationSet; it may be regenerated automatically.
              </div>
            )}
            <div className="space-y-2.5 text-xs">
              <label
                className={`flex items-start gap-2.5 rounded border p-3 cursor-pointer ${
                  deleteCascade ? 'border-rose-200 bg-rose-50' : 'border-[#CBD5E1] bg-[#F8FAFC]'
                }`}
              >
                <input
                  type="radio"
                  name="delMode"
                  checked={deleteCascade}
                  onChange={() => setDeleteCascade(true)}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-semibold text-[#0C3346]">
                    Cascade Delete (Argo CD Application + {deletePreview?.resourceCount ?? activeResourcesList.length} Kubernetes Resources)
                  </div>
                  <div className="text-[#475569] mt-0.5">
                    Terminates Deployments, Services, Pods, and Ingresses in {cluster?.name}/{app.namespace}.
                  </div>
                </div>
              </label>

              <label
                className={`flex items-start gap-2.5 rounded border p-3 cursor-pointer ${
                  !deleteCascade ? 'border-[#0C3346] bg-white' : 'border-[#CBD5E1] bg-[#F8FAFC]'
                }`}
              >
                <input
                  type="radio"
                  name="delMode"
                  checked={!deleteCascade}
                  onChange={() => setDeleteCascade(false)}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-semibold text-[#0C3346]">Non-Cascade Delete (Orphan Workloads)</div>
                  <div className="text-[#475569] mt-0.5">
                    Detaches the application from Argo CD while leaving Kubernetes workloads running.
                  </div>
                </div>
              </label>

              {deleteCascade && (
                <div>
                  <label className="block text-[11px] text-[#64748B] mb-1">Propagation Policy</label>
                  <select
                    value={propagationPolicy}
                    onChange={(e) => setPropagationPolicy(e.target.value as any)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-1.5 text-[#0C3346]"
                  >
                    <option value="foreground">foreground</option>
                    <option value="background">background</option>
                    <option value="orphan">orphan</option>
                  </select>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteModalOpen(false)}
                className="px-3.5 py-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="px-4 py-2 rounded bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}

      <CiToCdIntegrationModal
        open={ciLinkModalOpen}
        onClose={() => setCiLinkModalOpen(false)}
        defaultApplicationId={app.id}
      />
    </Layout>
  );
};
