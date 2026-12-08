import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  Cpu,
  HardDrive,
  Layers,
  Loader2,
  RefreshCw,
  Server,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import {
  ClusterConnectionIndicator,
  HealthStatusIndicator,
  SyncStatusIndicator,
} from '../../components/cd/GitOpsStatusBadge';
import { cdApi } from '../../services/gitops/cdApi';
import { useApp } from '../../context/AppContext';
import { CDClusterLiveDetails } from '../../types/gitops';

export const GitOpsClusterDetailsPage: React.FC = () => {
  const { clusterId } = useParams<{ clusterId: string }>();
  const navigate = useNavigate();
  const { addToast } = useApp();

  const [details, setDetails] = useState<CDClusterLiveDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState('');

  const loadDetails = useCallback(async () => {
    if (!clusterId) return;
    setLoading(true);
    setError('');
    try {
      const data = await cdApi.getClusterDetails(clusterId);
      setDetails(data);
    } catch (err: any) {
      setError(err?.message || 'Failed to fetch live cluster inspection details.');
    } finally {
      setLoading(false);
    }
  }, [clusterId]);

  useEffect(() => {
    void loadDetails();
  }, [loadDetails]);

  const handleValidate = async () => {
    if (!clusterId) return;
    setValidating(true);
    try {
      const res = await cdApi.validateCluster(clusterId);
      addToast({
        type: res.connection_status === 'Connected' ? 'success' : 'error',
        title: `Cluster Check: ${res.connection_status}`,
        description: res.k8s_version ? `Kubernetes ${res.k8s_version}` : 'Live check completed',
      });
      await loadDetails();
    } catch (err: any) {
      addToast({ type: 'error', title: 'Validation Failed', description: err?.message || 'Error' });
    } finally {
      setValidating(false);
    }
  };

  if (loading && !details) {
    return (
      <Layout
        breadcrumbs={[
          { label: 'CD (GitOps)', to: '/cd' },
          { label: 'Clusters', to: '/cd/clusters' },
          { label: 'Cluster Details' },
        ]}
      >
        <div className="py-16 flex flex-col items-center justify-center text-xs text-[#64748B] gap-2">
          <Loader2 className="w-6 h-6 animate-spin text-[#0C3346]" />
          <span>Querying live Kubernetes API & Argo CD cluster state...</span>
        </div>
      </Layout>
    );
  }

  if (error && !details) {
    return (
      <Layout
        breadcrumbs={[
          { label: 'CD (GitOps)', to: '/cd' },
          { label: 'Clusters', to: '/cd/clusters' },
          { label: 'Unavailable' },
        ]}
      >
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-6 space-y-3 text-xs">
          <div className="font-semibold text-rose-700">{error}</div>
          <button
            type="button"
            onClick={() => navigate('/cd/clusters')}
            className="px-3 py-1.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346] cursor-pointer"
          >
            Back to Clusters
          </button>
        </div>
      </Layout>
    );
  }

  const cluster = details?.cluster;
  const live = details?.live;
  const capabilities = (cluster?.capabilities || {}) as Record<string, any>;

  return (
    <Layout
      breadcrumbs={[
        { label: 'CD (GitOps)', to: '/cd' },
        { label: 'Clusters', to: '/cd/clusters' },
        { label: cluster?.name || 'Cluster' },
      ]}
      headerActions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/cd/clusters')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Clusters</span>
          </button>
          <button
            type="button"
            onClick={() => void handleValidate()}
            disabled={validating}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {validating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>Validate Live Cluster</span>
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {/* Cluster Summary Banner */}
        {cluster && (
          <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2.5">
                <Server className="w-4 h-4 text-[#0C3346]" />
                <h1 className="text-lg font-bold text-[#0C3346]">{cluster.name}</h1>
                <ClusterConnectionIndicator status={cluster.connectionStatus} />
              </div>
              <div className="text-xs font-mono text-[#64748B]">{cluster.apiEndpoint}</div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#0F2433] pt-1">
                <span>Distribution: <strong>{cluster.distribution}</strong></span>
                <span>·</span>
                <span>K8s Version: <strong className="font-mono text-[#0C3346]">{cluster.k8sVersion || cluster.kubernetesVersion || 'Unknown'}</strong></span>
                <span>·</span>
                <span>TLS Verify: <strong>{cluster.tlsVerify ? 'Enabled' : 'Disabled'}</strong></span>
                {cluster.prometheusUrl && (
                  <>
                    <span>·</span>
                    <span>Prometheus: <strong className="font-mono">{cluster.prometheusUrl}</strong></span>
                  </>
                )}
              </div>
            </div>

            {/* Capabilities */}
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span
                className={`px-2.5 py-1 rounded border ${
                  capabilities.argoRolloutsInstalled
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-[#CBD5E1] bg-[#F8FAFC] text-[#64748B]'
                }`}
              >
                Argo Rollouts: {capabilities.argoRolloutsInstalled ? 'Detected' : 'Not Detected'}
              </span>
              <span
                className={`px-2.5 py-1 rounded border ${
                  capabilities.gpuNodes
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-[#CBD5E1] bg-[#F8FAFC] text-[#64748B]'
                }`}
              >
                GPU Nodes: {capabilities.gpuNodes ? 'Available' : 'None'}
              </span>
              <span
                className={`px-2.5 py-1 rounded border ${
                  cluster.prometheusUrl
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-[#CBD5E1] bg-[#F8FAFC] text-[#64748B]'
                }`}
              >
                Metrics: {cluster.prometheusUrl ? 'Configured' : 'Not Configured'}
              </span>
            </div>
          </div>
        )}

        {live?.errors && live.errors.length > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-1 text-xs text-amber-700">
            <div className="font-semibold">Live Kubernetes API Inspection Notes:</div>
            {live.errors.map((errMsg, idx) => (
              <div key={idx} className="font-mono text-[11px]">• {errMsg}</div>
            ))}
          </div>
        )}

        {/* Validation Checks */}
        {cluster?.validationChecks && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {[
              { label: 'API Connectivity', value: cluster.validationChecks.connectivity },
              { label: 'ServiceAccount Auth', value: cluster.validationChecks.authentication },
              { label: 'RBAC SelfSubjectAccess', value: cluster.validationChecks.permissions },
            ].map((chk) => (
              <div
                key={chk.label}
                className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-3 flex items-center justify-between text-xs"
              >
                <div className="flex items-center gap-2 text-[#0F2433]">
                  <ShieldCheck className="w-4 h-4 text-[#0C3346]" />
                  <span>{chk.label}</span>
                </div>
                {chk.value === 'Passed' ? (
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Passed
                  </span>
                ) : chk.value === 'Failed' ? (
                  <span className="inline-flex items-center gap-1 text-rose-700 font-medium">
                    <XCircle className="w-3.5 h-3.5" /> Failed
                  </span>
                ) : (
                  <span className="text-[#64748B]">Pending</span>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Nodes & StorageClasses */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[#0C3346]" />
              <h2 className="text-sm font-semibold text-[#0C3346]">
                Cluster Nodes ({live?.nodes?.length || 0})
              </h2>
            </div>
            <div className="divide-y divide-[#DCE4EC]">
              {(live?.nodes || []).map((n) => (
                <div key={n.name} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <div className="font-mono font-semibold text-[#0C3346]">{n.name}</div>
                    <div className="text-[11px] text-[#64748B]">
                      {n.kubeletVersion || 'kubelet'} · {n.roles?.join(', ') || 'worker'}
                    </div>
                  </div>
                  <div className="text-right font-mono text-[11px] text-[#0F2433]">
                    <div>{n.cpu || '—'} CPU · {n.memory || '—'}</div>
                    <div className={n.status === 'Ready' ? 'text-emerald-700' : 'text-amber-700'}>
                      {n.status}
                    </div>
                  </div>
                </div>
              ))}
              {(!live?.nodes || live.nodes.length === 0) && (
                <div className="py-6 text-center text-xs text-[#64748B]">
                  No nodes returned from Kubernetes API (check cluster connectivity or Node list RBAC permission).
                </div>
              )}
            </div>
          </div>

          <div className="lg:col-span-5 rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-4">
            <div>
              <div className="flex items-center gap-2 mb-2.5">
                <HardDrive className="w-4 h-4 text-[#0C3346]" />
                <h2 className="text-sm font-semibold text-[#0C3346]">
                  Storage Classes ({live?.storage_classes?.length || 0})
                </h2>
              </div>
              <div className="space-y-1.5">
                {(live?.storage_classes || []).map((sc) => (
                  <div
                    key={sc.name}
                    className="rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 flex items-center justify-between text-xs"
                  >
                    <span className="font-mono text-[#0C3346]">{sc.name}</span>
                    <div className="text-[11px] text-[#64748B]">
                      {sc.provisioner || 'csi'}
                      {sc.isDefault && <span className="ml-2 text-emerald-700">(default)</span>}
                    </div>
                  </div>
                ))}
                {(!live?.storage_classes || live.storage_classes.length === 0) && (
                  <div className="text-xs text-[#64748B]">No storage classes discovered.</div>
                )}
              </div>
            </div>

            <div>
              <div className="flex items-center gap-2 mb-2.5">
                <Layers className="w-4 h-4 text-[#0C3346]" />
                <h2 className="text-sm font-semibold text-[#0C3346]">
                  Namespaces ({live?.namespaces?.length || 0})
                </h2>
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
                {(live?.namespaces || []).map((ns) => (
                  <span
                    key={ns.name}
                    className="px-2 py-0.5 rounded border border-[#CBD5E1] bg-[#F4F7FA] text-[11px] font-mono text-[#0F2433]"
                  >
                    {ns.name}
                  </span>
                ))}
                {(!live?.namespaces || live.namespaces.length === 0) && (
                  <span className="text-xs text-[#64748B]">No namespaces listed.</span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Hosted Argo CD Applications & Live Cluster Events */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-6 rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
            <h2 className="text-sm font-semibold text-[#0C3346]">
              Hosted Argo CD Applications ({details?.applications?.length || 0})
            </h2>
            <div className="divide-y divide-[#DCE4EC]">
              {(details?.applications || []).map((app) => (
                <div
                  key={app.id}
                  onClick={() => navigate(`/cd/applications/${app.id}`)}
                  className="py-2.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-[#EDF2F7] px-2 rounded"
                >
                  <div>
                    <div className="text-xs font-semibold text-[#0C3346]">{app.name}</div>
                    <div className="text-[11px] font-mono text-[#64748B]">ns: {app.namespace}</div>
                  </div>
                  <div className="flex items-center gap-3">
                    <HealthStatusIndicator status={app.healthStatus} />
                    <SyncStatusIndicator status={app.syncStatus} />
                  </div>
                </div>
              ))}
              {(!details?.applications || details.applications.length === 0) && (
                <div className="py-6 text-center text-xs text-[#64748B]">
                  No Argo CD applications target this cluster yet.
                </div>
              )}
            </div>
          </div>

          <div className="lg:col-span-6 rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#0C3346]" />
              <h2 className="text-sm font-semibold text-[#0C3346]">
                Recent Kubernetes Events ({live?.events?.length || 0})
              </h2>
            </div>
            <div className="divide-y divide-[#DCE4EC] max-h-72 overflow-y-auto">
              {(live?.events || []).slice(0, 20).map((ev, idx) => (
                <div key={idx} className="py-2 text-xs space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`font-semibold ${
                        ev.type === 'Warning' ? 'text-amber-700' : 'text-[#0C3346]'
                      }`}
                    >
                      {ev.reason} · {ev.object || ev.namespace || 'cluster'}
                    </span>
                    <span className="text-[11px] text-[#64748B]">{ev.lastSeen || ''}</span>
                  </div>
                  <p className="text-[11px] text-[#475569]">{ev.message}</p>
                </div>
              ))}
              {(!live?.events || live.events.length === 0) && (
                <div className="py-6 text-center text-xs text-[#64748B]">
                  No recent cluster events reported.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </Layout>
  );
};
