import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileCode2,
  GitPullRequest,
  Loader2,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { cdApi } from '../../services/gitops/cdApi';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';

export interface VisualManifestBuilderProps {
  initialSpec?: Record<string, any>;
  defaultRepoId?: string;
  defaultBranch?: string;
  defaultBasePath?: string;
  onCommitted?: (result: {
    repositoryId: string;
    branch: string;
    basePath: string;
    outputFormat: 'k8s' | 'helm' | 'kustomize';
    appName: string;
    commitSha?: string;
    prUrl?: string;
  }) => void;
}

interface EnvVarItem {
  name: string;
  mode: 'value' | 'configMapKeyRef';
  value: string;
  configMapName: string;
  configMapKey: string;
}

interface TolerationItem {
  key: string;
  operator: 'Equal' | 'Exists';
  value: string;
  effect: 'NoSchedule' | 'PreferNoSchedule' | 'NoExecute';
}

type AffinityPreset = 'none' | 'podAntiAffinity' | 'topologySpread' | 'custom';

export const VisualManifestBuilder: React.FC<VisualManifestBuilderProps> = ({
  initialSpec,
  defaultRepoId,
  defaultBranch = 'main',
  defaultBasePath = '',
  onCommitted,
}) => {
  const { gitops } = useGitOps();
  const { addToast } = useApp();

  const gitRepos = gitops.repositories.filter((r) => r.type === 'Git');

  // 1. Workload & Container
  const [appName, setAppName] = useState(String(initialSpec?.name || initialSpec?.appName || 'my-service'));
  const [namespace, setNamespace] = useState(String(initialSpec?.namespace || 'default'));
  const [workloadKind, setWorkloadKind] = useState<string>(String(initialSpec?.workloadKind || 'Deployment'));
  const [image, setImage] = useState(String(initialSpec?.image || 'ghcr.io/org/service'));
  const [imageTag, setImageTag] = useState(String(initialSpec?.imageTag || 'v1.0.0'));
  const [imageDigest, setImageDigest] = useState(String(initialSpec?.imageDigest || ''));
  const [replicas, setReplicas] = useState<number>(Number(initialSpec?.replicas || 2));
  const [containerPort, setContainerPort] = useState<number>(
    Number(initialSpec?.containerPort || initialSpec?.ports?.[0]?.containerPort || 8080)
  );
  const [cronSchedule, setCronSchedule] = useState(String(initialSpec?.cronSchedule || '0 * * * *'));

  // 2. Deployment Strategy & Rollout Strategy
  const [deployStrategyType, setDeployStrategyType] = useState<'RollingUpdate' | 'Recreate'>(
    initialSpec?.strategy?.type === 'Recreate' ? 'Recreate' : 'RollingUpdate'
  );
  const [maxSurge, setMaxSurge] = useState(String(initialSpec?.strategy?.rollingUpdate?.maxSurge ?? '25%'));
  const [maxUnavailable, setMaxUnavailable] = useState(
    String(initialSpec?.strategy?.rollingUpdate?.maxUnavailable ?? '25%')
  );
  const [rolloutStrategy, setRolloutStrategy] = useState<'canary' | 'blueGreen'>(
    initialSpec?.rollout?.strategy === 'blueGreen' ? 'blueGreen' : 'canary'
  );

  // 3. Resources & GPU
  const [cpuRequest, setCpuRequest] = useState(String(initialSpec?.resources?.cpuRequest || '200m'));
  const [cpuLimit, setCpuLimit] = useState(String(initialSpec?.resources?.cpuLimit || '1000m'));
  const [memoryRequest, setMemoryRequest] = useState(String(initialSpec?.resources?.memoryRequest || '256Mi'));
  const [memoryLimit, setMemoryLimit] = useState(String(initialSpec?.resources?.memoryLimit || '1Gi'));
  const [gpuCount, setGpuCount] = useState<number>(Number(initialSpec?.resources?.gpuCount || 0));

  // 4. Networking & Ingress & Storage
  const [enableService, setEnableService] = useState<boolean>(initialSpec?.service?.enabled ?? true);
  const [serviceType, setServiceType] = useState(String(initialSpec?.service?.type || 'ClusterIP'));
  const [servicePort, setServicePort] = useState<number>(Number(initialSpec?.service?.port || 80));

  const [enableIngress, setEnableIngress] = useState<boolean>(Boolean(initialSpec?.ingress?.enabled));
  const [ingressHost, setIngressHost] = useState(String(initialSpec?.ingress?.host || ''));
  const [ingressClassName, setIngressClassName] = useState(
    String(initialSpec?.ingress?.ingressClassName || 'nginx')
  );
  const [ingressTlsEnabled, setIngressTlsEnabled] = useState<boolean>(
    Boolean(initialSpec?.ingress?.tlsEnabled ?? initialSpec?.ingress?.tlsSecretName)
  );
  const [ingressTlsSecret, setIngressTlsSecret] = useState(String(initialSpec?.ingress?.tlsSecretName || ''));

  const [enablePvc, setEnablePvc] = useState<boolean>(Boolean(initialSpec?.storage?.enabled));
  const [pvcSize, setPvcSize] = useState(String(initialSpec?.storage?.size || '10Gi'));
  const [pvcMountPath, setPvcMountPath] = useState(String(initialSpec?.storage?.mountPath || '/var/lib/app/data'));
  const [storageClassName, setStorageClassName] = useState(String(initialSpec?.storage?.storageClassName || ''));

  // 5. Scaling (HPA) & Health Checks (Liveness, Readiness, Startup Probes)
  const [enableHpa, setEnableHpa] = useState<boolean>(Boolean(initialSpec?.hpa?.enabled));
  const [hpaMin, setHpaMin] = useState<number>(Number(initialSpec?.hpa?.minReplicas || 2));
  const [hpaMax, setHpaMax] = useState<number>(Number(initialSpec?.hpa?.maxReplicas || 8));
  const [hpaCpu, setHpaCpu] = useState<number>(Number(initialSpec?.hpa?.targetCpuUtilization || 75));

  const [enableProbes, setEnableProbes] = useState<boolean>(true);
  const [livenessEnabled, setLivenessEnabled] = useState<boolean>(
    initialSpec?.probes?.livenessProbe?.enabled ?? true
  );
  const [livenessPath, setLivenessPath] = useState(
    String(initialSpec?.probes?.livenessProbe?.path || '/healthz')
  );
  const [readinessEnabled, setReadinessEnabled] = useState<boolean>(
    initialSpec?.probes?.readinessProbe?.enabled ?? true
  );
  const [readinessPath, setReadinessPath] = useState(
    String(initialSpec?.probes?.readinessProbe?.path || '/ready')
  );
  const [startupEnabled, setStartupEnabled] = useState<boolean>(
    Boolean(initialSpec?.probes?.startupProbe?.enabled)
  );
  const [startupPath, setStartupPath] = useState(
    String(initialSpec?.probes?.startupProbe?.path || '/healthz')
  );
  const [startupFailureThreshold, setStartupFailureThreshold] = useState<number>(
    Number(initialSpec?.probes?.startupProbe?.failureThreshold || 12)
  );
  const [startupPeriodSeconds, setStartupPeriodSeconds] = useState<number>(
    Number(initialSpec?.probes?.startupProbe?.periodSeconds || 5)
  );

  // Security & PDB
  const [runAsNonRoot, setRunAsNonRoot] = useState<boolean>(initialSpec?.securityContext?.runAsNonRoot ?? true);
  const [readOnlyRootFs, setReadOnlyRootFs] = useState<boolean>(
    Boolean(initialSpec?.securityContext?.readOnlyRootFilesystem)
  );
  const [enablePdb, setEnablePdb] = useState<boolean>(Boolean(initialSpec?.pdb?.enabled));

  // 6. Configuration (Env Vars, ConfigMaps) & Secrets (SecretKeyRef, envFrom SecretRefs, ImagePullSecret)
  const [envVars, setEnvVars] = useState<EnvVarItem[]>(() => {
    const raw = Array.isArray(initialSpec?.envVars) ? initialSpec.envVars : [];
    return raw
      .filter((item: any) => item && item.name && !item.secretName)
      .map((item: any) => ({
        name: String(item.name || ''),
        mode: item.configMapName ? 'configMapKeyRef' : 'value',
        value: String(item.value || ''),
        configMapName: String(item.configMapName || ''),
        configMapKey: String(item.configMapKey || ''),
      }));
  });
  const [configVars, setConfigVars] = useState<{ key: string; value: string }[]>(() => {
    const cm = initialSpec?.configMapData;
    if (!cm || typeof cm !== 'object') return [];
    return Object.entries(cm).map(([k, v]) => ({ key: String(k), value: String(v ?? '') }));
  });
  const [secretRefs, setSecretRefs] = useState<{ name: string; secretName: string; secretKey: string }[]>(() => {
    const raw = Array.isArray(initialSpec?.envVars) ? initialSpec.envVars : [];
    return raw
      .filter((item: any) => item && item.secretName)
      .map((item: any) => ({
        name: String(item.name || ''),
        secretName: String(item.secretName || ''),
        secretKey: String(item.secretKey || item.name || ''),
      }));
  });
  const [secretRefNamesText, setSecretRefNamesText] = useState<string>(
    Array.isArray(initialSpec?.secretRefNames) ? initialSpec.secretRefNames.join(', ') : ''
  );
  const [imagePullSecretName, setImagePullSecretName] = useState(
    String(initialSpec?.imagePullSecretName || gitops.containerRegistries[0]?.imagePullSecretName || '')
  );

  // 7. Scheduling (nodeSelector, tolerations, affinity)
  const [showScheduling, setShowScheduling] = useState<boolean>(
    Boolean(
      (initialSpec?.nodeSelector && Object.keys(initialSpec.nodeSelector).length > 0) ||
        (Array.isArray(initialSpec?.tolerations) && initialSpec.tolerations.length > 0) ||
        initialSpec?.affinity
    )
  );
  const [nodeSelectors, setNodeSelectors] = useState<{ key: string; value: string }[]>(() => {
    const ns = initialSpec?.nodeSelector;
    if (!ns || typeof ns !== 'object') return [];
    return Object.entries(ns).map(([k, v]) => ({ key: String(k), value: String(v ?? '') }));
  });
  const [tolerations, setTolerations] = useState<TolerationItem[]>(() => {
    const t = Array.isArray(initialSpec?.tolerations) ? initialSpec.tolerations : [];
    return t.map((item: any) => ({
      key: String(item.key || ''),
      operator: item.operator === 'Exists' ? 'Exists' : 'Equal',
      value: String(item.value || ''),
      effect:
        item.effect === 'PreferNoSchedule' || item.effect === 'NoExecute' ? item.effect : 'NoSchedule',
    }));
  });
  const [affinityPreset, setAffinityPreset] = useState<AffinityPreset>(
    initialSpec?.affinity ? 'custom' : 'none'
  );
  const [customAffinityJson, setCustomAffinityJson] = useState<string>(
    initialSpec?.affinity ? JSON.stringify(initialSpec.affinity, null, 2) : ''
  );

  // Output & Git Commit Settings
  const [outputFormat, setOutputFormat] = useState<'k8s' | 'helm' | 'kustomize'>('k8s');
  const [repoId, setRepoId] = useState(defaultRepoId || gitRepos[0]?.id || '');
  const [branch, setBranch] = useState(defaultBranch);
  const [basePath, setBasePath] = useState(defaultBasePath);
  const [commitMode, setCommitMode] = useState<'DirectCommit' | 'PullRequest'>('PullRequest');

  const [generating, setGenerating] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [generatedFiles, setGeneratedFiles] = useState<{ path: string; content: string }[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState('');
  const [commitResult, setCommitResult] = useState<{ mode: string; commit_sha?: string; pr_url?: string } | null>(null);

  useEffect(() => {
    if (!repoId && gitRepos[0]?.id) {
      setRepoId(gitRepos[0].id);
    }
  }, [gitRepos, repoId]);

  const buildAffinityPayload = (): Record<string, unknown> | undefined => {
    const cleanName = appName.trim() || 'my-service';
    if (affinityPreset === 'none') return undefined;
    if (affinityPreset === 'podAntiAffinity') {
      return {
        podAntiAffinity: {
          preferredDuringSchedulingIgnoredDuringExecution: [
            {
              weight: 100,
              podAffinityTerm: {
                labelSelector: {
                  matchExpressions: [
                    { key: 'app.kubernetes.io/name', operator: 'In', values: [cleanName] },
                  ],
                },
                topologyKey: 'kubernetes.io/hostname',
              },
            },
          ],
        },
      };
    }
    if (affinityPreset === 'topologySpread') {
      return {
        podAntiAffinity: {
          preferredDuringSchedulingIgnoredDuringExecution: [
            {
              weight: 100,
              podAffinityTerm: {
                labelSelector: {
                  matchExpressions: [
                    { key: 'app.kubernetes.io/name', operator: 'In', values: [cleanName] },
                  ],
                },
                topologyKey: 'topology.kubernetes.io/zone',
              },
            },
          ],
        },
      };
    }
    if (affinityPreset === 'custom' && customAffinityJson.trim()) {
      return JSON.parse(customAffinityJson) as Record<string, unknown>;
    }
    return undefined;
  };

  const buildSpecPayload = (): Record<string, unknown> => {
    const combinedEnvVars: Record<string, unknown>[] = [];
    for (const ev of envVars) {
      const name = ev.name.trim();
      if (!name) continue;
      if (ev.mode === 'configMapKeyRef' && ev.configMapName.trim()) {
        combinedEnvVars.push({
          name,
          configMapName: ev.configMapName.trim(),
          configMapKey: ev.configMapKey.trim() || name,
        });
      } else {
        combinedEnvVars.push({ name, value: ev.value });
      }
    }
    for (const sr of secretRefs) {
      if (sr.name.trim() && sr.secretName.trim()) {
        combinedEnvVars.push({
          name: sr.name.trim(),
          secretName: sr.secretName.trim(),
          secretKey: sr.secretKey.trim() || sr.name.trim(),
        });
      }
    }

    const secretRefNames = secretRefNamesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const nodeSelectorObj = Object.fromEntries(
      nodeSelectors.filter((ns) => ns.key.trim()).map((ns) => [ns.key.trim(), ns.value.trim()])
    );

    const tolerationsList = tolerations
      .filter((t) => t.key.trim())
      .map((t) => ({
        key: t.key.trim(),
        operator: t.operator,
        ...(t.operator === 'Equal' ? { value: t.value.trim() } : {}),
        effect: t.effect,
      }));

    const affinityObj = buildAffinityPayload();

    const probesPayload: Record<string, unknown> = {};
    if (enableProbes) {
      if (livenessEnabled) {
        probesPayload.livenessProbe = {
          enabled: true,
          type: 'httpGet',
          path: livenessPath || '/healthz',
          port: containerPort,
        };
      }
      if (readinessEnabled) {
        probesPayload.readinessProbe = {
          enabled: true,
          type: 'httpGet',
          path: readinessPath || '/ready',
          port: containerPort,
        };
      }
      if (startupEnabled) {
        probesPayload.startupProbe = {
          enabled: true,
          type: 'httpGet',
          path: startupPath || '/healthz',
          port: containerPort,
          initialDelaySeconds: 0,
          periodSeconds: startupPeriodSeconds,
          failureThreshold: startupFailureThreshold,
        };
      }
    }

    return {
      name: appName.trim(),
      namespace: namespace.trim() || 'default',
      workloadKind,
      image: image.trim(),
      imageTag: imageTag.trim() || 'latest',
      ...(imageDigest.trim() ? { imageDigest: imageDigest.trim() } : {}),
      replicas,
      containerPort,
      ports: [{ name: 'http', containerPort, protocol: 'TCP' }],
      cronSchedule: workloadKind === 'CronJob' ? cronSchedule : undefined,
      strategy:
        workloadKind === 'Deployment'
          ? deployStrategyType === 'Recreate'
            ? { type: 'Recreate' }
            : {
                type: 'RollingUpdate',
                rollingUpdate: {
                  maxSurge: maxSurge.trim() || '25%',
                  maxUnavailable: maxUnavailable.trim() || '25%',
                },
              }
          : undefined,
      rollout: workloadKind === 'Rollout' ? { strategy: rolloutStrategy } : undefined,
      resources: {
        cpuRequest,
        cpuLimit,
        memoryRequest,
        memoryLimit,
        ...(gpuCount > 0 ? { gpuCount, gpuResource: 'nvidia.com/gpu' } : {}),
      },
      service: { enabled: enableService, type: serviceType, port: servicePort },
      ingress: {
        enabled: enableIngress,
        host: ingressHost.trim() || `${appName.trim()}.apps.internal`,
        ingressClassName: ingressClassName.trim() || 'nginx',
        tlsEnabled: ingressTlsEnabled && Boolean(ingressTlsSecret.trim()),
        tlsSecretName: ingressTlsSecret.trim() || undefined,
      },
      storage: {
        enabled: enablePvc,
        size: pvcSize,
        mountPath: pvcMountPath,
        storageClassName: storageClassName.trim() || undefined,
      },
      hpa: {
        enabled: enableHpa,
        minReplicas: hpaMin,
        maxReplicas: hpaMax,
        targetCpuUtilization: hpaCpu,
      },
      probes: probesPayload,
      securityContext: {
        runAsNonRoot,
        readOnlyRootFilesystem: readOnlyRootFs,
        allowPrivilegeEscalation: false,
      },
      pdb: { enabled: enablePdb, minAvailable: 1 },
      configMapData: Object.fromEntries(configVars.filter((v) => v.key.trim()).map((v) => [v.key.trim(), v.value])),
      envVars: combinedEnvVars,
      ...(secretRefNames.length > 0 ? { secretRefNames } : {}),
      imagePullSecretName: imagePullSecretName.trim() || undefined,
      ...(Object.keys(nodeSelectorObj).length > 0 ? { nodeSelector: nodeSelectorObj } : {}),
      ...(tolerationsList.length > 0 ? { tolerations: tolerationsList } : {}),
      ...(affinityObj ? { affinity: affinityObj } : {}),
    };
  };

  const handleGeneratePreview = async () => {
    setGenerating(true);
    setErrorMsg('');
    try {
      const spec = buildSpecPayload();
      const res = await cdApi.generateManifests({
        spec,
        outputFormat,
        basePath: basePath.trim() || `apps/${appName.trim()}`,
      });
      setGeneratedFiles(res.files || []);
      setWarnings(res.warnings || []);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Manifest generation failed (check JSON syntax if using custom affinity).');
    } finally {
      setGenerating(false);
    }
  };

  const handleCommitToGit = async () => {
    if (!repoId) {
      setErrorMsg('Select a connected Git repository first.');
      return;
    }
    setCommitting(true);
    setErrorMsg('');
    try {
      const spec = buildSpecPayload();
      const effectivePath = basePath.trim() || `apps/${appName.trim()}`;
      const res = await cdApi.commitManifests({
        repositoryId: repoId,
        branch: branch.trim() || 'main',
        spec,
        outputFormat,
        basePath: effectivePath,
        commitMode,
      });
      setGeneratedFiles(res.bundle.files || []);
      setCommitResult(res.git);
      addToast({
        type: 'success',
        title: res.git.pr_url ? 'Pull Request Opened' : 'Manifests Committed to Git',
        description: res.git.pr_url || `Commit ${res.git.commit_sha?.slice(0, 7) || ''}`,
      });
      onCommitted?.({
        repositoryId: repoId,
        branch: branch.trim() || 'main',
        basePath: effectivePath,
        outputFormat,
        appName: appName.trim(),
        commitSha: res.git.commit_sha,
        prUrl: res.git.pr_url,
      });
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to commit manifests to Git repository.');
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-[#0C3346]">
              <Sparkles className="w-4 h-4 text-[#0C3346]" />
              <span>Visual Manifest Builder (Kubernetes YAML · Helm Chart · Kustomize)</span>
            </div>
            <p className="text-[11px] text-[#64748B] mt-0.5">
              Hardened securityContext defaults enabled. Secrets use Kubernetes SecretKeyRef / SecretRef only (no plaintext values).
            </p>
          </div>
          <div className="flex items-center gap-1.5 rounded border border-[#CBD5E1] bg-[#F4F7FA] p-0.5">
            {([
              { id: 'k8s', label: 'Kubernetes YAML' },
              { id: 'helm', label: 'Helm Chart' },
              { id: 'kustomize', label: 'Kustomize' },
            ] as const).map((fmt) => (
              <button
                key={fmt.id}
                type="button"
                onClick={() => setOutputFormat(fmt.id)}
                className={`px-2.5 py-1 rounded text-[11px] cursor-pointer ${
                  outputFormat === fmt.id ? 'bg-[#0C3346] text-white font-semibold' : 'text-[#64748B] hover:text-[#0C3346]'
                }`}
              >
                {fmt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Workload & Container */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">Workload Kind</label>
            <select
              value={workloadKind}
              onChange={(e) => setWorkloadKind(e.target.value)}
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs text-[#0C3346]"
            >
              <option value="Deployment">Deployment</option>
              <option value="StatefulSet">StatefulSet</option>
              <option value="DaemonSet">DaemonSet</option>
              <option value="Job">Job</option>
              <option value="CronJob">CronJob</option>
              <option value="Rollout">Argo Rollout (Canary / Blue-Green)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">App / Resource Name *</label>
            <input
              type="text"
              value={appName}
              onChange={(e) => setAppName(e.target.value)}
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">Container Image *</label>
            <input
              type="text"
              value={image}
              onChange={(e) => setImage(e.target.value)}
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-[#64748B] mb-1">Tag</label>
              <input
                type="text"
                value={imageTag}
                onChange={(e) => setImageTag(e.target.value)}
                className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2 py-1.5 text-xs font-mono text-[#0C3346]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#64748B] mb-1">Replicas / Port</label>
              <div className="flex gap-1">
                <input
                  type="number"
                  min={1}
                  value={replicas}
                  onChange={(e) => setReplicas(Number(e.target.value) || 1)}
                  className="w-1/2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-1.5 py-1.5 text-xs font-mono text-[#0C3346] tabular-nums"
                />
                <input
                  type="number"
                  value={containerPort}
                  onChange={(e) => setContainerPort(Number(e.target.value) || 8080)}
                  className="w-1/2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-1.5 py-1.5 text-xs font-mono text-[#0C3346] tabular-nums"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Container Digest & Registry Credentials */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">Target Namespace</label>
            <input
              type="text"
              value={namespace}
              onChange={(e) => setNamespace(e.target.value)}
              placeholder="default"
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">Image Digest (Optional, Immutable)</label>
            <input
              type="text"
              value={imageDigest}
              onChange={(e) => setImageDigest(e.target.value)}
              placeholder="sha256:..."
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">Registry Credentials (ImagePullSecret)</label>
            <div className="flex gap-1.5">
              {gitops.containerRegistries.length > 0 && (
                <select
                  value={
                    gitops.containerRegistries.some((r) => r.imagePullSecretName === imagePullSecretName)
                      ? imagePullSecretName
                      : '__custom__'
                  }
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') {
                      setImagePullSecretName(e.target.value);
                    }
                  }}
                  className="w-1/2 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2 py-1.5 text-xs text-[#0C3346]"
                >
                  <option value="">None (Public)</option>
                  {gitops.containerRegistries.map((r) => (
                    <option key={r.id} value={r.imagePullSecretName}>
                      {r.name}
                    </option>
                  ))}
                  <option value="__custom__">Custom Secret</option>
                </select>
              )}
              <input
                type="text"
                value={imagePullSecretName}
                onChange={(e) => setImagePullSecretName(e.target.value)}
                placeholder="registry-pull-secret"
                className="flex-1 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2 py-1.5 text-xs font-mono text-[#0C3346]"
              />
            </div>
          </div>
        </div>

        {/* Deployment Strategy & Conditional Workload Options */}
        {workloadKind === 'Deployment' && (
          <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-semibold text-[#0C3346] mb-1.5">
                Deployment Strategy
              </label>
              <div className="flex items-center gap-4 text-xs text-[#0F2433]">
                {(['RollingUpdate', 'Recreate'] as const).map((strat) => (
                  <label key={strat} className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="deployStrategyType"
                      checked={deployStrategyType === strat}
                      onChange={() => setDeployStrategyType(strat)}
                    />
                    <span>
                      {strat === 'RollingUpdate' ? 'Rolling Update (Zero-Downtime)' : 'Recreate (Terminate First)'}
                    </span>
                  </label>
                ))}
              </div>
            </div>
            {deployStrategyType === 'RollingUpdate' && (
              <>
                <div>
                  <label className="block text-[11px] text-[#64748B] mb-1">Max Surge</label>
                  <input
                    type="text"
                    value={maxSurge}
                    onChange={(e) => setMaxSurge(e.target.value)}
                    placeholder="25% or 1"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#64748B] mb-1">Max Unavailable</label>
                  <input
                    type="text"
                    value={maxUnavailable}
                    onChange={(e) => setMaxUnavailable(e.target.value)}
                    placeholder="25% or 0"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                </div>
              </>
            )}
          </div>
        )}

        {workloadKind === 'CronJob' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-[#64748B] mb-1">Cron Schedule</label>
              <input
                type="text"
                value={cronSchedule}
                onChange={(e) => setCronSchedule(e.target.value)}
                placeholder="0 * * * *"
                className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
              />
            </div>
          </div>
        )}
        {workloadKind === 'Rollout' && (
          <div className="flex items-center gap-4 text-xs text-[#0F2433]">
            <span>Rollout Strategy:</span>
            {(['canary', 'blueGreen'] as const).map((s) => (
              <label key={s} className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  checked={rolloutStrategy === s}
                  onChange={() => setRolloutStrategy(s)}
                />
                <span>{s === 'canary' ? 'Canary Progressive Delivery' : 'Blue-Green Active/Preview'}</span>
              </label>
            ))}
          </div>
        )}

        {/* Resources & GPU */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">CPU Request</label>
            <input
              type="text"
              value={cpuRequest}
              onChange={(e) => setCpuRequest(e.target.value)}
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">CPU Limit</label>
            <input
              type="text"
              value={cpuLimit}
              onChange={(e) => setCpuLimit(e.target.value)}
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">Memory Request</label>
            <input
              type="text"
              value={memoryRequest}
              onChange={(e) => setMemoryRequest(e.target.value)}
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">Memory Limit</label>
            <input
              type="text"
              value={memoryLimit}
              onChange={(e) => setMemoryLimit(e.target.value)}
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">NVIDIA GPUs</label>
            <input
              type="number"
              min={0}
              max={8}
              value={gpuCount}
              onChange={(e) => setGpuCount(Number(e.target.value) || 0)}
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346] tabular-nums"
            />
          </div>
        </div>

        {/* Toggle Features */}
        <div className="flex flex-wrap items-center gap-4 text-xs text-[#0F2433] pt-1">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={enableService} onChange={(e) => setEnableService(e.target.checked)} />
            <span>Service</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={enableIngress} onChange={(e) => setEnableIngress(e.target.checked)} />
            <span>Ingress + TLS</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={enablePvc} onChange={(e) => setEnablePvc(e.target.checked)} />
            <span>PersistentVolumeClaim</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={enableHpa} onChange={(e) => setEnableHpa(e.target.checked)} />
            <span>HPA Autoscaling</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={enableProbes} onChange={(e) => setEnableProbes(e.target.checked)} />
            <span>Health Probes</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={enablePdb} onChange={(e) => setEnablePdb(e.target.checked)} />
            <span>PodDisruptionBudget</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={runAsNonRoot} onChange={(e) => setRunAsNonRoot(e.target.checked)} />
            <span>runAsNonRoot</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={readOnlyRootFs} onChange={(e) => setReadOnlyRootFs(e.target.checked)} />
            <span>readOnlyRootFilesystem</span>
          </label>
        </div>

        {/* Sub-panels for toggled options */}
        {(enableIngress || enablePvc || enableHpa || enableService || enableProbes) && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3">
            {enableService && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-[#0C3346]">Networking (Service)</div>
                <div className="flex gap-2">
                  <select
                    value={serviceType}
                    onChange={(e) => setServiceType(e.target.value)}
                    className="flex-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs text-[#0C3346]"
                  >
                    <option value="ClusterIP">ClusterIP</option>
                    <option value="NodePort">NodePort</option>
                    <option value="LoadBalancer">LoadBalancer</option>
                  </select>
                  <input
                    type="number"
                    value={servicePort}
                    onChange={(e) => setServicePort(Number(e.target.value) || 80)}
                    className="w-20 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                </div>
              </div>
            )}
            {enableIngress && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#0C3346]">Ingress & TLS</span>
                  <label className="flex items-center gap-1 text-[11px] text-[#0F2433] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ingressTlsEnabled}
                      onChange={(e) => setIngressTlsEnabled(e.target.checked)}
                    />
                    <span>TLS</span>
                  </label>
                </div>
                <input
                  type="text"
                  value={ingressHost}
                  onChange={(e) => setIngressHost(e.target.value)}
                  placeholder="app.example.com"
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                />
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={ingressClassName}
                    onChange={(e) => setIngressClassName(e.target.value)}
                    placeholder="Class (nginx, alb)"
                    className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                  <input
                    type="text"
                    value={ingressTlsSecret}
                    onChange={(e) => {
                      setIngressTlsSecret(e.target.value);
                      if (e.target.value.trim()) setIngressTlsEnabled(true);
                    }}
                    placeholder="TLS Secret name"
                    className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                </div>
              </div>
            )}
            {enablePvc && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-[#0C3346]">Storage (PVC)</div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={pvcSize}
                    onChange={(e) => setPvcSize(e.target.value)}
                    placeholder="10Gi"
                    className="w-24 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                  <input
                    type="text"
                    value={pvcMountPath}
                    onChange={(e) => setPvcMountPath(e.target.value)}
                    placeholder="/data"
                    className="flex-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                </div>
                <input
                  type="text"
                  value={storageClassName}
                  onChange={(e) => setStorageClassName(e.target.value)}
                  placeholder="StorageClassName (optional)"
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                />
              </div>
            )}
            {enableHpa && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-[#0C3346]">Scaling (HPA Min / Max / CPU%)</div>
                <div className="grid grid-cols-3 gap-1.5">
                  <input
                    type="number"
                    min={1}
                    value={hpaMin}
                    onChange={(e) => setHpaMin(Number(e.target.value) || 1)}
                    className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                  <input
                    type="number"
                    min={1}
                    value={hpaMax}
                    onChange={(e) => setHpaMax(Number(e.target.value) || 2)}
                    className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                  <input
                    type="number"
                    min={10}
                    max={95}
                    value={hpaCpu}
                    onChange={(e) => setHpaCpu(Number(e.target.value) || 75)}
                    className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                </div>
              </div>
            )}
            {enableProbes && (
              <div className="md:col-span-2 space-y-2">
                <div className="text-[11px] font-semibold text-[#0C3346]">
                  Health Checks (Liveness · Readiness · Startup Probes)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="rounded border border-[#CBD5E1] bg-white p-2 space-y-1">
                    <label className="flex items-center gap-1.5 text-[11px] text-[#0F2433] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={livenessEnabled}
                        onChange={(e) => setLivenessEnabled(e.target.checked)}
                      />
                      <span>Liveness</span>
                    </label>
                    <input
                      type="text"
                      disabled={!livenessEnabled}
                      value={livenessPath}
                      onChange={(e) => setLivenessPath(e.target.value)}
                      placeholder="/healthz"
                      className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346] disabled:opacity-40"
                    />
                  </div>
                  <div className="rounded border border-[#CBD5E1] bg-white p-2 space-y-1">
                    <label className="flex items-center gap-1.5 text-[11px] text-[#0F2433] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={readinessEnabled}
                        onChange={(e) => setReadinessEnabled(e.target.checked)}
                      />
                      <span>Readiness</span>
                    </label>
                    <input
                      type="text"
                      disabled={!readinessEnabled}
                      value={readinessPath}
                      onChange={(e) => setReadinessPath(e.target.value)}
                      placeholder="/ready"
                      className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346] disabled:opacity-40"
                    />
                  </div>
                  <div className="rounded border border-[#CBD5E1] bg-white p-2 space-y-1">
                    <label className="flex items-center gap-1.5 text-[11px] text-[#0F2433] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={startupEnabled}
                        onChange={(e) => setStartupEnabled(e.target.checked)}
                      />
                      <span>Startup Probe</span>
                    </label>
                    <div className="flex gap-1">
                      <input
                        type="text"
                        disabled={!startupEnabled}
                        value={startupPath}
                        onChange={(e) => setStartupPath(e.target.value)}
                        placeholder="/healthz"
                        className="flex-1 min-w-0 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346] disabled:opacity-40"
                      />
                      <input
                        type="number"
                        min={1}
                        title="Failure Threshold"
                        disabled={!startupEnabled}
                        value={startupFailureThreshold}
                        onChange={(e) => setStartupFailureThreshold(Number(e.target.value) || 12)}
                        className="w-12 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-1.5 py-1 text-xs font-mono text-[#0C3346] disabled:opacity-40"
                      />
                      <input
                        type="number"
                        min={1}
                        title="Period (s)"
                        disabled={!startupEnabled}
                        value={startupPeriodSeconds}
                        onChange={(e) => setStartupPeriodSeconds(Number(e.target.value) || 5)}
                        className="w-12 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-1.5 py-1 text-xs font-mono text-[#0C3346] disabled:opacity-40"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Configuration (Env Vars & ConfigMap) + Secrets */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Configuration */}
          <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 space-y-3">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#0C3346]">Environment Variables (env)</span>
                <button
                  type="button"
                  onClick={() =>
                    setEnvVars((p) => [
                      ...p,
                      { name: '', mode: 'value', value: '', configMapName: '', configMapKey: '' },
                    ])
                  }
                  className="inline-flex items-center gap-1 text-[11px] text-[#0C3346] hover:underline cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Add Env Var
                </button>
              </div>
              {envVars.map((ev, i) => (
                <div key={i} className="grid grid-cols-12 gap-1 items-center">
                  <input
                    type="text"
                    value={ev.name}
                    onChange={(e) =>
                      setEnvVars((p) => p.map((x, idx) => (idx === i ? { ...x, name: e.target.value } : x)))
                    }
                    placeholder="LOG_LEVEL"
                    className="col-span-4 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                  <select
                    value={ev.mode}
                    onChange={(e) =>
                      setEnvVars((p) =>
                        p.map((x, idx) =>
                          idx === i ? { ...x, mode: e.target.value as 'value' | 'configMapKeyRef' } : x
                        )
                      )
                    }
                    className="col-span-3 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-1.5 py-1 text-[11px] text-[#0F2433]"
                  >
                    <option value="value">Value</option>
                    <option value="configMapKeyRef">ConfigMapRef</option>
                  </select>
                  {ev.mode === 'value' ? (
                    <input
                      type="text"
                      value={ev.value}
                      onChange={(e) =>
                        setEnvVars((p) => p.map((x, idx) => (idx === i ? { ...x, value: e.target.value } : x)))
                      }
                      placeholder="info"
                      className="col-span-4 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                    />
                  ) : (
                    <div className="col-span-4 flex gap-1">
                      <input
                        type="text"
                        value={ev.configMapName}
                        onChange={(e) =>
                          setEnvVars((p) =>
                            p.map((x, idx) => (idx === i ? { ...x, configMapName: e.target.value } : x))
                          )
                        }
                        placeholder="cm-name"
                        className="w-1/2 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-1.5 py-1 text-xs font-mono text-[#0C3346]"
                      />
                      <input
                        type="text"
                        value={ev.configMapKey}
                        onChange={(e) =>
                          setEnvVars((p) =>
                            p.map((x, idx) => (idx === i ? { ...x, configMapKey: e.target.value } : x))
                          )
                        }
                        placeholder="key"
                        className="w-1/2 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-1.5 py-1 text-xs font-mono text-[#0C3346]"
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setEnvVars((p) => p.filter((_, idx) => idx !== i))}
                    className="col-span-1 p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <div className="space-y-2 pt-2 border-t border-[#DCE4EC]">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#0C3346]">ConfigMap Data (envFrom)</span>
                <button
                  type="button"
                  onClick={() => setConfigVars((p) => [...p, { key: '', value: '' }])}
                  className="inline-flex items-center gap-1 text-[11px] text-[#0C3346] hover:underline cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Add ConfigMap Key
                </button>
              </div>
              {configVars.map((cv, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={cv.key}
                    onChange={(e) =>
                      setConfigVars((p) => p.map((x, idx) => (idx === i ? { ...x, key: e.target.value } : x)))
                    }
                    placeholder="CONFIG_KEY"
                    className="flex-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                  <input
                    type="text"
                    value={cv.value}
                    onChange={(e) =>
                      setConfigVars((p) => p.map((x, idx) => (idx === i ? { ...x, value: e.target.value } : x)))
                    }
                    placeholder="value"
                    className="flex-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                  />
                  <button
                    type="button"
                    onClick={() => setConfigVars((p) => p.filter((_, idx) => idx !== i))}
                    className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Secrets */}
          <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-[#0C3346]">
                Existing Secret References (SecretKeyRef)
              </span>
              <button
                type="button"
                onClick={() =>
                  setSecretRefs((p) => [...p, { name: 'DB_PASSWORD', secretName: '', secretKey: 'password' }])
                }
                className="inline-flex items-center gap-1 text-[11px] text-[#0C3346] hover:underline cursor-pointer"
              >
                <Plus className="w-3 h-3" /> Add SecretRef
              </button>
            </div>
            {secretRefs.map((sr, i) => (
              <div key={i} className="grid grid-cols-12 gap-1 items-center">
                <input
                  type="text"
                  value={sr.name}
                  onChange={(e) =>
                    setSecretRefs((p) => p.map((x, idx) => (idx === i ? { ...x, name: e.target.value } : x)))
                  }
                  placeholder="ENV_VAR"
                  className="col-span-4 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                />
                <input
                  type="text"
                  value={sr.secretName}
                  onChange={(e) =>
                    setSecretRefs((p) => p.map((x, idx) => (idx === i ? { ...x, secretName: e.target.value } : x)))
                  }
                  placeholder="k8s-secret"
                  className="col-span-4 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                />
                <input
                  type="text"
                  value={sr.secretKey}
                  onChange={(e) =>
                    setSecretRefs((p) => p.map((x, idx) => (idx === i ? { ...x, secretKey: e.target.value } : x)))
                  }
                  placeholder="key"
                  className="col-span-3 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                />
                <button
                  type="button"
                  onClick={() => setSecretRefs((p) => p.filter((_, idx) => idx !== i))}
                  className="col-span-1 p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
            <div className="pt-1">
              <label className="block text-[11px] text-[#64748B] mb-1">
                Whole Secret envFrom References (comma-separated)
              </label>
              <input
                type="text"
                value={secretRefNamesText}
                onChange={(e) => setSecretRefNamesText(e.target.value)}
                placeholder="app-db-secret, oauth-credentials"
                className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
              />
            </div>
          </div>
        </div>

        {/* Scheduling: nodeSelector, tolerations, affinity */}
        <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 space-y-3">
          <button
            type="button"
            onClick={() => setShowScheduling((v) => !v)}
            className="w-full flex items-center justify-between text-left cursor-pointer"
          >
            <div>
              <span className="text-[11px] font-semibold text-[#0C3346]">
                Scheduling (Node Selector · Tolerations · Affinity)
              </span>
              <span className="ml-2 text-[11px] text-[#64748B]">
                {nodeSelectors.length} selectors · {tolerations.length} tolerations · affinity: {affinityPreset}
              </span>
            </div>
            {showScheduling ? (
              <ChevronUp className="w-4 h-4 text-[#64748B]" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[#64748B]" />
            )}
          </button>

          {showScheduling && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-[#DCE4EC]">
              {/* NodeSelector */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#0C3346]">nodeSelector</span>
                  <button
                    type="button"
                    onClick={() => setNodeSelectors((p) => [...p, { key: 'node-role.kubernetes.io/worker', value: 'true' }])}
                    className="inline-flex items-center gap-1 text-[11px] text-[#0C3346] hover:underline cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Add Label
                  </button>
                </div>
                {nodeSelectors.map((ns, i) => (
                  <div key={i} className="flex items-center gap-1">
                    <input
                      type="text"
                      value={ns.key}
                      onChange={(e) =>
                        setNodeSelectors((p) => p.map((x, idx) => (idx === i ? { ...x, key: e.target.value } : x)))
                      }
                      placeholder="disktype"
                      className="flex-1 min-w-0 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                    />
                    <input
                      type="text"
                      value={ns.value}
                      onChange={(e) =>
                        setNodeSelectors((p) => p.map((x, idx) => (idx === i ? { ...x, value: e.target.value } : x)))
                      }
                      placeholder="ssd"
                      className="w-24 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs font-mono text-[#0C3346]"
                    />
                    <button
                      type="button"
                      onClick={() => setNodeSelectors((p) => p.filter((_, idx) => idx !== i))}
                      className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              {/* Tolerations */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#0C3346]">Tolerations</span>
                  <button
                    type="button"
                    onClick={() =>
                      setTolerations((p) => [
                        ...p,
                        { key: 'dedicated', operator: 'Equal', value: 'backend', effect: 'NoSchedule' },
                      ])
                    }
                    className="inline-flex items-center gap-1 text-[11px] text-[#0C3346] hover:underline cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Add Toleration
                  </button>
                </div>
                {tolerations.map((tol, i) => (
                  <div key={i} className="grid grid-cols-12 gap-1 items-center">
                    <input
                      type="text"
                      value={tol.key}
                      onChange={(e) =>
                        setTolerations((p) => p.map((x, idx) => (idx === i ? { ...x, key: e.target.value } : x)))
                      }
                      placeholder="taint-key"
                      className="col-span-4 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-1.5 py-1 text-[11px] font-mono text-[#0C3346]"
                    />
                    <select
                      value={tol.operator}
                      onChange={(e) =>
                        setTolerations((p) =>
                          p.map((x, idx) =>
                            idx === i ? { ...x, operator: e.target.value as 'Equal' | 'Exists' } : x
                          )
                        )
                      }
                      className="col-span-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-1 py-1 text-[11px] text-[#0C3346]"
                    >
                      <option value="Equal">=</option>
                      <option value="Exists">Exists</option>
                    </select>
                    <input
                      type="text"
                      disabled={tol.operator === 'Exists'}
                      value={tol.value}
                      onChange={(e) =>
                        setTolerations((p) => p.map((x, idx) => (idx === i ? { ...x, value: e.target.value } : x)))
                      }
                      placeholder="val"
                      className="col-span-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-1.5 py-1 text-[11px] font-mono text-[#0C3346] disabled:opacity-40"
                    />
                    <select
                      value={tol.effect}
                      onChange={(e) =>
                        setTolerations((p) =>
                          p.map((x, idx) =>
                            idx === i
                              ? { ...x, effect: e.target.value as TolerationItem['effect'] }
                              : x
                          )
                        )
                      }
                      className="col-span-3 rounded border border-[#CBD5E1] bg-[#F8FAFC] px-1 py-1 text-[11px] text-[#0C3346]"
                    >
                      <option value="NoSchedule">NoSchedule</option>
                      <option value="PreferNoSchedule">PreferNoSched</option>
                      <option value="NoExecute">NoExecute</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => setTolerations((p) => p.filter((_, idx) => idx !== i))}
                      className="col-span-1 p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              {/* Affinity */}
              <div className="space-y-2">
                <span className="block text-[11px] font-semibold text-[#0C3346]">Pod / Node Affinity</span>
                <select
                  value={affinityPreset}
                  onChange={(e) => setAffinityPreset(e.target.value as AffinityPreset)}
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-xs text-[#0C3346]"
                >
                  <option value="none">Default Scheduler Affinity (None)</option>
                  <option value="podAntiAffinity">Spread Pods Across Nodes (Anti-Affinity)</option>
                  <option value="topologySpread">Spread Pods Across Availability Zones</option>
                  <option value="custom">Custom Affinity JSON</option>
                </select>
                {affinityPreset === 'custom' && (
                  <textarea
                    rows={3}
                    value={customAffinityJson}
                    onChange={(e) => setCustomAffinityJson(e.target.value)}
                    placeholder='{"nodeAffinity": {"requiredDuringSchedulingIgnoredDuringExecution": ...}}'
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 text-[11px] font-mono text-[#0C3346]"
                  />
                )}
              </div>
            </div>
          )}
        </div>

        {/* Git Target & Actions */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2 border-t border-[#CBD5E1]">
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">Target Git Repository</label>
            <select
              value={repoId}
              onChange={(e) => setRepoId(e.target.value)}
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs text-[#0C3346]"
            >
              {gitRepos.length === 0 && <option value="">No Git repository registered</option>}
              {gitRepos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">Branch</label>
            <input
              type="text"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">Directory Path</label>
            <input
              type="text"
              value={basePath}
              onChange={(e) => setBasePath(e.target.value)}
              placeholder={`apps/${appName || 'service'}`}
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#64748B] mb-1">Commit Mode</label>
            <select
              value={commitMode}
              onChange={(e) => setCommitMode(e.target.value as 'DirectCommit' | 'PullRequest')}
              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs text-[#0C3346]"
            >
              <option value="PullRequest">Open Pull Request</option>
              <option value="DirectCommit">Direct Commit to Branch</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleGeneratePreview()}
              disabled={generating}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0C3346] cursor-pointer disabled:opacity-50"
            >
              {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileCode2 className="w-3.5 h-3.5" />}
              <span>Generate & Preview Manifests</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCommitToGit()}
              disabled={committing || !repoId}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
            >
              {committing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GitPullRequest className="w-3.5 h-3.5" />}
              <span>{commitMode === 'PullRequest' ? 'Commit & Open PR' : 'Commit to Git Repo'}</span>
            </button>
          </div>

          {commitResult && (
            <div className="inline-flex items-center gap-1.5 text-xs text-emerald-700">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                {commitResult.pr_url
                  ? `PR created: ${commitResult.pr_url}`
                  : `Committed (${commitResult.commit_sha?.slice(0, 7) || 'ok'})`}
              </span>
            </div>
          )}
        </div>

        {errorMsg && (
          <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {warnings.length > 0 && (
          <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700 space-y-0.5">
            {warnings.map((w, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}

        {generatedFiles.length > 0 && (
          <div className="max-h-72 overflow-y-auto rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 space-y-3">
            {generatedFiles.map((f) => (
              <div key={f.path}>
                <div className="text-[11px] font-mono text-[#0C3346] mb-1">{f.path}</div>
                <pre className="text-[11px] font-mono text-[#0F2433] overflow-x-auto leading-4">
                  {f.content}
                </pre>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
