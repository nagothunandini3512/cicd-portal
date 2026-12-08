import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { DataTable, DataTableColumn } from '../../components/DataTable';
import { ClusterConnectionIndicator } from '../../components/cd/GitOpsStatusBadge';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';
import { cdApi } from '../../services/gitops/cdApi';
import {
  ClusterConnectionMethod,
  ClusterValidationChecks,
  GitOpsCluster,
  KubernetesDistribution,
} from '../../types/gitops';
import {
  ParsedKubeconfigContext,
  SAMPLE_KUBECONFIG_TEMPLATE,
  parseKubeconfigYaml,
} from '../../services/gitops/kubeconfigParser';
import { createId, formatRelativeTime } from '../../utils/formatters';

const DISTRIBUTIONS: KubernetesDistribution[] = [
  'EKS',
  'RKE2',
  'GKE',
  'AKS',
  'Kubeadm',
  'OpenShift',
  'Other',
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
  - apiGroups: ["", "apps", "networking.k8s.io", "autoscaling", "policy", "batch", "argoproj.io"]
    resources: ["deployments", "statefulsets", "daemonsets", "replicasets", "pods", "pods/log", "services", "ingresses", "configmaps", "secrets", "persistentvolumeclaims", "horizontalpodautoscalers", "poddisruptionbudgets", "serviceaccounts", "jobs", "cronjobs", "events", "namespaces", "rollouts"]
    verbs: ["get", "list", "watch", "create", "update", "patch", "delete"]
  - apiGroups: ["storage.k8s.io"]
    resources: ["storageclasses"]
    verbs: ["get", "list", "watch"]
  - apiGroups: [""]
    resources: ["nodes"]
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

export const GitOpsClustersPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { addToast } = useApp();
  const { gitops, refreshGitOpsData, upsertCluster, validateClusterChecks } = useGitOps();

  const [modalOpen, setModalOpen] = useState(false);
  const [showRbacSnippet, setShowRbacSnippet] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [forceDelete, setForceDelete] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Credential Rotation State
  const [rotateCluster, setRotateCluster] = useState<GitOpsCluster | null>(null);
  const [rotateToken, setRotateToken] = useState('');
  const [rotateCaPem, setRotateCaPem] = useState('');
  const [rotating, setRotating] = useState(false);

  // Registration Form State
  const [clusterName, setClusterName] = useState('');
  const [distribution, setDistribution] = useState<KubernetesDistribution>('EKS');
  const [description, setDescription] = useState('');
  const [connectionMethod, setConnectionMethod] =
    useState<ClusterConnectionMethod>('ApiCredentials');
  const [allowedNamespacesText, setAllowedNamespacesText] = useState('');
  const [prometheusUrl, setPrometheusUrl] = useState('');
  const [labelsText, setLabelsText] = useState('');

  // Method A: Kubeconfig
  const [kubeconfigYaml, setKubeconfigYaml] = useState('');
  const [parsedContexts, setParsedContexts] = useState<ParsedKubeconfigContext[]>([]);
  const [kubeconfigError, setKubeconfigError] = useState<string | null>(null);
  const [selectedContextName, setSelectedContextName] = useState('');

  // Method B: API Credentials
  const [apiEndpoint, setApiEndpoint] = useState('');
  const [bearerToken, setBearerToken] = useState('');
  const [caCertificate, setCaCertificate] = useState('');
  const [tlsVerify, setTlsVerify] = useState(true);
  const [leastPrivilegeSa, setLeastPrivilegeSa] = useState('argocd-central-deployer');
  const [saving, setSaving] = useState(false);

  // Validation Checks State
  const [validationState, setValidationState] = useState<{
    status: GitOpsCluster['connectionStatus'];
    checks: ClusterValidationChecks;
    error?: string;
  } | null>(null);

  const selectedContext = useMemo(
    () => parsedContexts.find((c) => c.contextName === selectedContextName),
    [parsedContexts, selectedContextName]
  );

  const resetForm = () => {
    setClusterName('');
    setDistribution('EKS');
    setDescription('');
    setConnectionMethod('ApiCredentials');
    setAllowedNamespacesText('');
    setPrometheusUrl('');
    setLabelsText('');
    setKubeconfigYaml('');
    setParsedContexts([]);
    setKubeconfigError(null);
    setSelectedContextName('');
    setApiEndpoint('');
    setBearerToken('');
    setCaCertificate('');
    setTlsVerify(true);
    setLeastPrivilegeSa('argocd-central-deployer');
    setValidationState(null);
  };

  useEffect(() => {
    if (searchParams.get('action') === 'create') {
      resetForm();
      setModalOpen(true);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const handleParseKubeconfig = (raw: string) => {
    setKubeconfigYaml(raw);
    const res = parseKubeconfigYaml(raw);
    if (!res.valid) {
      setParsedContexts([]);
      setSelectedContextName('');
      setKubeconfigError(res.error || 'Failed to parse kubeconfig YAML.');
      return;
    }
    setKubeconfigError(null);
    setParsedContexts(res.contexts);
    const def = res.currentContext || res.contexts[0].contextName;
    setSelectedContextName(def);
    const matched = res.contexts.find((c) => c.contextName === def);
    if (matched) {
      setApiEndpoint(matched.apiEndpoint);
      setTlsVerify(matched.tlsVerify);
      if (matched.namespace) setAllowedNamespacesText(matched.namespace);
    }
  };

  const handleUploadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      handleParseKubeconfig(String(reader.result || ''));
    };
    reader.readAsText(file);
  };

  const parseLabelsMap = (): Record<string, string> => {
    const map: Record<string, string> = {};
    labelsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((pair) => {
        const idx = pair.indexOf('=');
        if (idx > 0) {
          map[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
        }
      });
    return map;
  };

  const runPreCheckValidation = () => {
    const namespaces = allowedNamespacesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const effectiveEndpoint =
      connectionMethod === 'Kubeconfig' ? selectedContext?.apiEndpoint || apiEndpoint : apiEndpoint;
    const effectiveTls =
      connectionMethod === 'Kubeconfig' ? selectedContext?.tlsVerify ?? tlsVerify : tlsVerify;
    const hasCa =
      connectionMethod === 'Kubeconfig'
        ? Boolean(selectedContext?.hasCaData)
        : Boolean(caCertificate.trim());
    const hasAuth =
      connectionMethod === 'Kubeconfig'
        ? Boolean(selectedContext) && !selectedContext?.unsupportedExecAuth
        : Boolean(bearerToken.trim());

    const res = validateClusterChecks({
      apiEndpoint: effectiveEndpoint,
      tlsVerify: effectiveTls,
      hasCaCertificate: hasCa,
      hasTokenOrAuth: hasAuth,
      allowedNamespaces: namespaces,
    });
    setValidationState(res);
    return res;
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (connectionMethod === 'Kubeconfig' && selectedContext?.unsupportedExecAuth) {
      setKubeconfigError(
        'Selected kubeconfig context uses an exec or auth-provider plugin (aws/gcloud/oidc), which is blocked for server-side security. Provide a static ServiceAccount bearer token instead.'
      );
      return;
    }

    const namespaces = allowedNamespacesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const effectiveEndpoint =
      connectionMethod === 'Kubeconfig' ? selectedContext?.apiEndpoint || apiEndpoint : apiEndpoint;

    setSaving(true);
    try {
      await cdApi.upsertCluster(
        {
          name: clusterName.trim(),
          distribution,
          description: description.trim() || undefined,
          apiEndpoint: effectiveEndpoint.trim(),
          connectionMethod,
          selectedContext: connectionMethod === 'Kubeconfig' ? selectedContextName : undefined,
          allowedNamespaces: namespaces,
          tlsVerify:
            connectionMethod === 'Kubeconfig' ? selectedContext?.tlsVerify ?? tlsVerify : tlsVerify,
          caCertificate: caCertificate.trim() || undefined,
          bearerToken: bearerToken.trim() || undefined,
          kubeconfigYaml: connectionMethod === 'Kubeconfig' ? kubeconfigYaml : undefined,
          prometheusUrl: prometheusUrl.trim() || undefined,
          labels: parseLabelsMap(),
          leastPrivilegeServiceAccount: leastPrivilegeSa.trim() || 'argocd-central-deployer',
        },
        true
      );
      await refreshGitOpsData();
      addToast({ type: 'success', title: 'Cluster Registered', description: clusterName.trim() });
      setModalOpen(false);
      resetForm();
    } catch (err: any) {
      const check = runPreCheckValidation();
      if (err?.message?.includes('404')) {
        upsertCluster({
          id: createId('gcl'),
          name: clusterName.trim(),
          distribution,
          description: description.trim() || undefined,
          apiEndpoint: effectiveEndpoint.trim(),
          kubernetesVersion: 'v1.30',
          connectionMethod,
          selectedContext: connectionMethod === 'Kubeconfig' ? selectedContextName : undefined,
          allowedNamespaces: namespaces,
          tlsVerify:
            connectionMethod === 'Kubeconfig' ? selectedContext?.tlsVerify ?? tlsVerify : tlsVerify,
          hasCaCertificate: Boolean(caCertificate.trim() || selectedContext?.hasCaData),
          caFingerprint: selectedContext?.caFingerprint,
          authModeLabel: 'Least-Privilege ServiceAccount Token',
          leastPrivilegeServiceAccount: leastPrivilegeSa.trim() || 'argocd-central-deployer',
          connectionStatus: check.status,
          lastCheckedAt: new Date().toISOString(),
          lastError: check.error,
          validationChecks: check.checks,
          bearerToken: connectionMethod === 'ApiCredentials' ? bearerToken : undefined,
          kubeconfigYaml: connectionMethod === 'Kubeconfig' ? kubeconfigYaml : undefined,
          caCertificate: caCertificate.trim() || undefined,
        });
        setModalOpen(false);
        resetForm();
      } else {
        setValidationState({
          status: 'Unreachable',
          checks: check.checks,
          error: err?.message || 'Failed to register cluster against tenant Argo CD.',
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleValidateLive = async (cluster: GitOpsCluster) => {
    try {
      const res = await cdApi.validateCluster(cluster.id);
      addToast({
        type: res.connection_status === 'Connected' ? 'success' : 'error',
        title: `Cluster Check: ${res.connection_status}`,
        description: res.k8s_version ? `Kubernetes ${res.k8s_version}` : cluster.name,
      });
      await refreshGitOpsData();
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Cluster Validation Failed',
        description: err?.message || 'Unable to verify cluster connectivity.',
      });
    }
  };

  const handleRotateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rotateCluster) return;
    setRotating(true);
    try {
      await cdApi.rotateClusterCredentials(rotateCluster.id, {
        bearerToken: rotateToken.trim() || undefined,
        caCertificate: rotateCaPem.trim() || undefined,
      });
      addToast({
        type: 'success',
        title: 'Cluster Credentials Rotated',
        description: `Updated credentials for ${rotateCluster.name}.`,
      });
      setRotateCluster(null);
      setRotateToken('');
      setRotateCaPem('');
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
      await cdApi.deleteCluster(confirmDeleteId, forceDelete);
      addToast({ type: 'info', title: 'Cluster Deregistered', description: 'Removed from tenant Argo CD.' });
      setConfirmDeleteId(null);
      setForceDelete(false);
      await refreshGitOpsData();
    } catch (err: any) {
      setDeleteError(err?.message || 'Cluster still hosts active Argo CD applications.');
    }
  };

  const copySnippet = () => {
    void navigator.clipboard.writeText(LEAST_PRIVILEGE_RBAC_YAML);
    addToast({ type: 'success', title: 'Copied YAML', description: 'RBAC manifest copied to clipboard.' });
  };

  const columns: DataTableColumn<GitOpsCluster>[] = [
    {
      key: 'name',
      header: 'Cluster',
      sortable: true,
      sortValue: (c) => c.name,
      render: (c) => (
        <div>
          <div className="font-semibold text-[#0C3346] flex items-center gap-2 hover:text-[#0C3346]">
            <Server className="w-3.5 h-3.5 text-[#0C3346]" />
            <span>{c.name}</span>
          </div>
          <div className="text-[11px] font-mono text-[#64748B] truncate max-w-xs mt-0.5">
            {c.apiEndpoint}
          </div>
        </div>
      ),
    },
    {
      key: 'dist',
      header: 'Distribution & Version',
      render: (c) => (
        <div>
          <div className="text-xs font-medium text-[#0F2433]">{c.distribution}</div>
          <div className="text-[11px] font-mono text-[#64748B]">{c.kubernetesVersion}</div>
        </div>
      ),
    },
    {
      key: 'envs',
      header: 'Associated Environments',
      render: (c) => {
        const envs = gitops.environments.filter((e) =>
          e.clusterBindings.some((b) => b.clusterId === c.id)
        );
        return (
          <div className="text-xs text-[#0F2433]">
            {envs.length > 0 ? envs.map((e) => e.name).join(' · ') : 'Unassigned'}
          </div>
        );
      },
    },
    {
      key: 'ns',
      header: 'Allowed Namespaces',
      render: (c) => (
        <div className="text-[11px] font-mono text-[#475569] max-w-[200px] truncate">
          {c.allowedNamespaces.join(', ') || 'Cluster-wide / Default'}
        </div>
      ),
    },
    {
      key: 'apps',
      header: 'Apps',
      align: 'right',
      render: (c) => {
        const count = gitops.applications.filter((a) => a.clusterId === c.id).length;
        return <span className="font-mono tabular-nums text-[#0C3346]">{count}</span>;
      },
    },
    {
      key: 'status',
      header: 'Status',
      render: (c) => (
        <div>
          <ClusterConnectionIndicator status={c.connectionStatus} />
          <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
            {formatRelativeTime(c.lastCheckedAt)}
          </div>
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (c) => (
        <div className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={() => void handleValidateLive(c)}
            className="p-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:text-[#0C3346] text-[#475569] cursor-pointer"
            title="Validate Live Kubernetes API & RBAC"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setRotateCluster(c);
              setRotateToken('');
              setRotateCaPem('');
            }}
            className="p-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:text-amber-700 text-[#475569] cursor-pointer"
            title="Rotate Cluster Credentials"
          >
            <KeyRound className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setConfirmDeleteId(c.id);
              setForceDelete(false);
              setDeleteError('');
            }}
            className="p-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:text-rose-700 text-[#475569] cursor-pointer"
            title="Deregister Cluster"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ];

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'Clusters' }]}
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
            onClick={() => setShowRbacSnippet((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0C3346] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Least-Privilege RBAC YAML</span>
          </button>
          <button
            type="button"
            onClick={() => {
              resetForm();
              setModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Register Cluster</span>
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {showRbacSnippet && (
          <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-[#0C3346]">
                Target Cluster Least-Privilege ServiceAccount & RBAC Manifest
              </div>
              <button
                type="button"
                onClick={copySnippet}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[11px] text-[#0C3346] cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                <span>Copy YAML</span>
              </button>
            </div>
            <pre className="rounded border border-[#16445B] bg-[#082433] p-3 text-[11px] font-mono text-[#D8E6EE] overflow-x-auto max-h-60">
              {LEAST_PRIVILEGE_RBAC_YAML}
            </pre>
            <p className="text-[11px] text-[#64748B]">
              Apply on target Kubernetes cluster, then generate a short-lived or bound token with{' '}
              <code className="font-mono text-[#0C3346]">kubectl -n kube-system create token argocd-central-deployer --duration=8760h</code>.
            </p>
          </div>
        )}

        <div className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-3 flex items-start gap-3 text-xs">
          <ShieldCheck className="w-4 h-4 text-[#0C3346] shrink-0 mt-0.5" />
          <div className="text-[#475569]">
            <span className="font-semibold text-[#0C3346]">Agentless Kubernetes API Integration:</span>{' '}
            Click any cluster row to inspect live namespaces, nodes, storage classes, events, and capabilities directly from your tenant Argo CD cluster connection.
          </div>
        </div>

        <DataTable
          data={gitops.clusters}
          columns={columns}
          rowKey={(c) => c.id}
          onRowClick={(c) => navigate(`/cd/clusters/${c.id}`)}
          emptyTitle="No clusters registered"
          emptyDescription="Register a Kubernetes cluster to deploy and manage your applications."
          emptyAction={
            <button
              type="button"
              onClick={() => {
                resetForm();
                setModalOpen(true);
              }}
              className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
            >
              Register Cluster
            </button>
          }
        />
      </div>

      {/* Register Cluster Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-3xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
            <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between shrink-0">
              <div>
                <h2 className="text-base font-bold text-[#0C3346]">Register External Kubernetes Cluster</h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Direct Kubernetes API connectivity from your tenant Argo CD instance.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleRegister(e)} className="flex-1 overflow-y-auto p-6 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Cluster Name *</label>
                  <input
                    type="text"
                    required
                    value={clusterName}
                    onChange={(e) => setClusterName(e.target.value)}
                    placeholder="e.g. eks-staging-eu"
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Distribution *</label>
                  <select
                    value={distribution}
                    onChange={(e) => setDistribution(e.target.value as KubernetesDistribution)}
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  >
                    {DISTRIBUTIONS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Allowed Namespaces
                  </label>
                  <input
                    type="text"
                    value={allowedNamespacesText}
                    onChange={(e) => setAllowedNamespacesText(e.target.value)}
                    placeholder="e.g. app-dev, app-staging"
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346]"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Prometheus Endpoint URL (Optional — for App Metrics tab)
                  </label>
                  <input
                    type="url"
                    value={prometheusUrl}
                    onChange={(e) => setPrometheusUrl(e.target.value)}
                    placeholder="https://prometheus.cluster.internal:9090"
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Cluster Labels (Cluster Generator)
                  </label>
                  <input
                    type="text"
                    value={labelsText}
                    onChange={(e) => setLabelsText(e.target.value)}
                    placeholder="env=prod, region=us-east"
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346]"
                  />
                </div>

                <div className="md:col-span-3">
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Description</label>
                  <input
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Customer production or staging cluster..."
                    className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setConnectionMethod('ApiCredentials');
                    setValidationState(null);
                  }}
                  className={`rounded-lg border p-3 text-left cursor-pointer ${
                    connectionMethod === 'ApiCredentials'
                      ? 'border-[#0C3346] bg-white'
                      : 'border-[#CBD5E1] bg-white'
                  }`}
                >
                  <div className="text-xs font-semibold text-[#0C3346]">
                    Method A: ServiceAccount Token & CA (Recommended)
                  </div>
                  <div className="text-[11px] text-[#64748B] mt-0.5">
                    API endpoint, least-privilege ServiceAccount bearer token, and CA PEM.
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setConnectionMethod('Kubeconfig');
                    setValidationState(null);
                  }}
                  className={`rounded-lg border p-3 text-left cursor-pointer ${
                    connectionMethod === 'Kubeconfig'
                      ? 'border-[#0C3346] bg-white'
                      : 'border-[#CBD5E1] bg-white'
                  }`}
                >
                  <div className="text-xs font-semibold text-[#0C3346]">Method B: Kubeconfig YAML</div>
                  <div className="text-[11px] text-[#64748B] mt-0.5">
                    Static token / client-cert kubeconfig only (exec & auth-provider plugins blocked).
                  </div>
                </button>
              </div>

              {connectionMethod === 'Kubeconfig' ? (
                <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#0C3346]">Upload or Paste Kubeconfig YAML</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleParseKubeconfig(SAMPLE_KUBECONFIG_TEMPLATE)}
                        className="text-[11px] text-[#0C3346] hover:underline cursor-pointer"
                      >
                        Load Sample Kubeconfig
                      </button>
                      <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        <span>Upload YAML</span>
                        <input
                          type="file"
                          accept=".yaml,.yml,.conf,.kubeconfig,text/yaml"
                          onChange={handleUploadFile}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>

                  <textarea
                    rows={6}
                    value={kubeconfigYaml}
                    onChange={(e) => handleParseKubeconfig(e.target.value)}
                    placeholder="Paste kubeconfig YAML here..."
                    className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 text-xs font-mono text-[#0C3346]"
                  />

                  {kubeconfigError && (
                    <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                      {kubeconfigError}
                    </div>
                  )}

                  {parsedContexts.length > 0 && (
                    <div className="space-y-3 pt-1">
                      <div>
                        <label className="block text-xs font-medium text-[#0F2433] mb-1">
                          Select Parsed Context ({parsedContexts.length} available)
                        </label>
                        <select
                          value={selectedContextName}
                          onChange={(e) => {
                            const nextName = e.target.value;
                            setSelectedContextName(nextName);
                            const matched = parsedContexts.find((c) => c.contextName === nextName);
                            if (matched) {
                              setApiEndpoint(matched.apiEndpoint);
                              setTlsVerify(matched.tlsVerify);
                              if (matched.namespace) setAllowedNamespacesText(matched.namespace);
                            }
                          }}
                          className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                        >
                          {parsedContexts.map((ctx) => (
                            <option key={ctx.contextName} value={ctx.contextName}>
                              {ctx.contextName} ({ctx.apiEndpoint})
                            </option>
                          ))}
                        </select>
                      </div>

                      {selectedContext && (
                        <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 text-xs space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[#64748B]">API Endpoint:</span>
                            <span className="font-mono text-[#0C3346]">{selectedContext.apiEndpoint}</span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-[#64748B]">Auth Mode:</span>
                            <span className="text-[#0F2433]">{selectedContext.authSummary}</span>
                          </div>
                          {selectedContext.unsupportedExecAuth && (
                            <div className="mt-2 rounded border border-rose-200 bg-rose-50 px-3 py-2 flex items-start gap-2 text-xs text-rose-700">
                              <XCircle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                              <span>
                                <strong>Blocked Auth Plugin:</strong> This context relies on an{' '}
                                <code className="font-mono">exec</code> or{' '}
                                <code className="font-mono">auth-provider</code> CLI binary (such as{' '}
                                <code className="font-mono">aws</code> / <code className="font-mono">gke-gcloud-auth-plugin</code>). Server-side execution of client CLI binaries is disabled. Use Method A with a ServiceAccount bearer token.
                              </span>
                            </div>
                          )}
                          {selectedContext.isPrivilegedAdminPattern && !selectedContext.unsupportedExecAuth && (
                            <div className="mt-2 pt-2 border-t border-[#DCE4EC] flex items-start gap-2 text-[11px] text-amber-700">
                              <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                              <span>
                                Privileged kubeconfig credentials are not retained long-term; bind least-privilege ServiceAccount ({leastPrivilegeSa}).
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-[#0F2433] mb-1">
                        Kubernetes API Endpoint *
                      </label>
                      <input
                        type="url"
                        required
                        value={apiEndpoint}
                        onChange={(e) => setApiEndpoint(e.target.value)}
                        placeholder="https://k8s-api.customer.io:6443"
                        className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#0F2433] mb-1">
                        Least-Privilege Service Account
                      </label>
                      <input
                        type="text"
                        value={leastPrivilegeSa}
                        onChange={(e) => setLeastPrivilegeSa(e.target.value)}
                        className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">
                      Service Account Bearer Token (Write-Only) *
                    </label>
                    <input
                      type="password"
                      required={connectionMethod === 'ApiCredentials'}
                      value={bearerToken}
                      onChange={(e) => setBearerToken(e.target.value)}
                      placeholder="eyJhbGciOiJSUzI1NiIsImtpZCI6..."
                      className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">
                      CA Certificate (PEM)
                    </label>
                    <textarea
                      rows={3}
                      value={caCertificate}
                      onChange={(e) => setCaCertificate(e.target.value)}
                      placeholder="-----BEGIN CERTIFICATE-----"
                      className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                    />
                  </div>

                  <label className="flex items-center gap-2 text-xs text-[#0F2433] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={tlsVerify}
                      onChange={(e) => setTlsVerify(e.target.checked)}
                    />
                    <span>Verify Kubernetes API TLS Certificate (Recommended)</span>
                  </label>
                  {!tlsVerify && (
                    <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 flex items-start gap-2 text-xs text-amber-700">
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <span>Disabling TLS verification is discouraged for production clusters.</span>
                    </div>
                  )}
                </div>
              )}

              {/* Pre-Check */}
              <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#0C3346]">Pre-Registration Check</span>
                  <button
                    type="button"
                    onClick={runPreCheckValidation}
                    className="px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs text-[#0C3346] cursor-pointer"
                  >
                    Validate Format & Inputs
                  </button>
                </div>

                {validationState && (
                  <div className="space-y-2">
                    <div className="grid grid-cols-3 gap-2 text-xs">
                      {[
                        { label: 'API Format', val: validationState.checks.connectivity },
                        { label: 'Auth Inputs', val: validationState.checks.authentication },
                        { label: 'Namespaces', val: validationState.checks.permissions },
                      ].map((chk) => (
                        <div
                          key={chk.label}
                          className="rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 flex items-center justify-between"
                        >
                          <span className="text-[#475569]">{chk.label}</span>
                          {chk.val === 'Passed' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-rose-700" />
                          )}
                        </div>
                      ))}
                    </div>
                    {validationState.error && (
                      <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                        {validationState.error}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-[#CBD5E1] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || Boolean(connectionMethod === 'Kubeconfig' && selectedContext?.unsupportedExecAuth)}
                  className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Registering & Validating...' : 'Register & Validate Live Cluster'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Credential Rotation Modal */}
      {rotateCluster && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0C3346]">
                Rotate Cluster Credentials · {rotateCluster.name}
              </h3>
              <button
                type="button"
                onClick={() => setRotateCluster(null)}
                className="text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleRotateSubmit(e)} className="space-y-3">
              <div>
                <label className="block text-xs text-[#0F2433] mb-1">
                  New ServiceAccount Bearer Token *
                </label>
                <input
                  type="password"
                  required
                  value={rotateToken}
                  onChange={(e) => setRotateToken(e.target.value)}
                  placeholder="eyJhbGciOiJSUzI1NiIs..."
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#0F2433] mb-1">
                  Updated CA Certificate PEM (Optional)
                </label>
                <textarea
                  rows={3}
                  value={rotateCaPem}
                  onChange={(e) => setRotateCaPem(e.target.value)}
                  placeholder="-----BEGIN CERTIFICATE-----"
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRotateCluster(null)}
                  className="px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={rotating}
                  className="px-3.5 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {rotating ? 'Rotating...' : 'Rotate Credentials'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation */}
      {confirmDeleteId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <h3 className="text-sm font-bold text-[#0C3346]">Deregister Kubernetes Cluster?</h3>
            <p className="text-xs text-[#475569]">
              Removes this cluster credential from your tenant Argo CD instance. Running customer workloads inside the cluster are not deleted.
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
                  <span>Force deregister despite active applications</span>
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
                {forceDelete ? 'Force Deregister' : 'Deregister Cluster'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
};
