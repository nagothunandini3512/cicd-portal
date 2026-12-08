import {
  ArgoHealthStatus,
  ArgoSyncStatus,
  GitOpsEventRecord,
  GitOpsResourceNode,
  GitOpsState,
  GitOpsSyncPolicyConfig,
} from '../../types/gitops';

export const DEFAULT_MANUAL_SYNC_POLICY: GitOpsSyncPolicyConfig = {
  mode: 'Manual',
  autoPrune: false,
  selfHeal: false,
  allowEmpty: false,
  syncOptions: {
    createNamespace: true,
    serverSideApply: false,
    applyOutOfSyncOnly: true,
    pruneLast: true,
    respectIgnoreDifferences: true,
    skipDryRunOnMissingResource: false,
    force: false,
    replace: false,
    prunePropagationPolicy: 'foreground',
  },
  retry: {
    enabled: true,
    limit: 5,
    backoffDuration: '5s',
    backoffFactor: 2,
    maxDuration: '3m',
  },
};

export const DEFAULT_AUTO_SYNC_POLICY: GitOpsSyncPolicyConfig = {
  mode: 'Automatic',
  autoPrune: true,
  selfHeal: true,
  allowEmpty: false,
  syncOptions: {
    createNamespace: true,
    serverSideApply: false,
    applyOutOfSyncOnly: true,
    pruneLast: true,
    respectIgnoreDifferences: true,
    skipDryRunOnMissingResource: false,
    force: false,
    replace: false,
    prunePropagationPolicy: 'foreground',
  },
  retry: {
    enabled: true,
    limit: 5,
    backoffDuration: '5s',
    backoffFactor: 2,
    maxDuration: '3m',
  },
};

export function buildApplicationResourceGraph(params: {
  appName: string;
  namespace: string;
  imageRepo: string;
  desiredTag: string;
  liveTag: string;
  replicas: number;
  health: ArgoHealthStatus;
  sync: ArgoSyncStatus;
}): {
  resources: GitOpsResourceNode[];
  events: GitOpsEventRecord[];
  podLogs: Record<string, string[]>;
} {
  const { appName, namespace, imageRepo, desiredTag, liveTag, replicas, health, sync } = params;
  const nowIso = new Date().toISOString();
  const deployId = `res-${appName}-deploy`;
  const rsId = `res-${appName}-rs`;
  const pod1Id = `res-${appName}-pod-1`;
  const svcId = `res-${appName}-svc`;
  const cmId = `res-${appName}-cm`;

  const desiredDeploy = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${appName}
  namespace: ${namespace}
  labels:
    app.kubernetes.io/name: ${appName}
spec:
  replicas: ${replicas}
  selector:
    matchLabels:
      app.kubernetes.io/name: ${appName}
  template:
    metadata:
      labels:
        app.kubernetes.io/name: ${appName}
    spec:
      containers:
        - name: ${appName}
          image: ${imageRepo}:${desiredTag}
          ports:
            - containerPort: 8080`;

  const liveDeploy =
    sync === 'Synced'
      ? desiredDeploy
      : `apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${appName}
  namespace: ${namespace}
  labels:
    app.kubernetes.io/name: ${appName}
spec:
  replicas: 0
  selector:
    matchLabels:
      app.kubernetes.io/name: ${appName}
  template:
    metadata:
      labels:
        app.kubernetes.io/name: ${appName}
    spec:
      containers:
        - name: ${appName}
          image: ${imageRepo}:${liveTag}
          ports:
            - containerPort: 8080`;

  const events: GitOpsEventRecord[] = [
    {
      id: `evt-${appName}-init`,
      type: 'Normal',
      reason: sync === 'Synced' ? 'SyncSucceeded' : 'ApplicationCreated',
      objectKind: 'Application',
      objectName: appName,
      message:
        sync === 'Synced'
          ? `Application ${appName} synchronized to target revision.`
          : `Application ${appName} registered in Argo CD; awaiting initial synchronization.`,
      count: 1,
      firstSeen: nowIso,
      lastSeen: nowIso,
    },
  ];

  const resources: GitOpsResourceNode[] = [
    {
      id: deployId,
      uid: `uid-${appName}-deploy`,
      group: 'apps',
      version: 'v1',
      kind: 'Deployment',
      name: appName,
      namespace,
      healthStatus: health,
      syncStatus: sync,
      parentIds: [],
      createdAt: nowIso,
      summary:
        sync === 'Synced'
          ? `Replicas ${replicas}/${replicas} ready · ${imageRepo}:${liveTag}`
          : `Desired replicas ${replicas} · Pending initial sync`,
      images: [`${imageRepo}:${liveTag}`],
      readyReplicas: sync === 'Synced' ? `${replicas}/${replicas}` : `0/${replicas}`,
      desiredManifest: desiredDeploy,
      liveManifest: liveDeploy,
      events,
    },
    {
      id: rsId,
      uid: `uid-${appName}-rs`,
      group: 'apps',
      version: 'v1',
      kind: 'ReplicaSet',
      name: `${appName}-rs`,
      namespace,
      healthStatus: health,
      syncStatus: sync,
      parentIds: [deployId],
      createdAt: nowIso,
      summary: sync === 'Synced' ? `Active · ${replicas}/${replicas} ready` : 'Pending sync',
      readyReplicas: sync === 'Synced' ? `${replicas}/${replicas}` : `0/${replicas}`,
      desiredManifest: `apiVersion: apps/v1\nkind: ReplicaSet\nmetadata:\n  name: ${appName}-rs\n  namespace: ${namespace}\nspec:\n  replicas: ${replicas}`,
      liveManifest: `apiVersion: apps/v1\nkind: ReplicaSet\nmetadata:\n  name: ${appName}-rs\n  namespace: ${namespace}\nspec:\n  replicas: ${sync === 'Synced' ? replicas : 0}`,
      events: [],
    },
    {
      id: pod1Id,
      uid: `uid-${appName}-pod1`,
      group: '',
      version: 'v1',
      kind: 'Pod',
      name: `${appName}-pod-0`,
      namespace,
      healthStatus: health,
      syncStatus: sync,
      parentIds: [rsId],
      createdAt: nowIso,
      summary: sync === 'Synced' ? 'Running · Ready 1/1' : 'Pending initial sync',
      podPhase: sync === 'Synced' ? 'Running' : 'Pending',
      images: [`${imageRepo}:${liveTag}`],
      desiredManifest: `apiVersion: v1\nkind: Pod\nmetadata:\n  name: ${appName}-pod-0\n  namespace: ${namespace}`,
      liveManifest: `apiVersion: v1\nkind: Pod\nmetadata:\n  name: ${appName}-pod-0\n  namespace: ${namespace}\nstatus:\n  phase: ${sync === 'Synced' ? 'Running' : 'Pending'}`,
      events: [],
    },
    {
      id: svcId,
      uid: `uid-${appName}-svc`,
      group: '',
      version: 'v1',
      kind: 'Service',
      name: `${appName}-svc`,
      namespace,
      healthStatus: health,
      syncStatus: sync,
      parentIds: [],
      createdAt: nowIso,
      summary: 'ClusterIP :80 -> 8080',
      desiredManifest: `apiVersion: v1\nkind: Service\nmetadata:\n  name: ${appName}-svc\n  namespace: ${namespace}\nspec:\n  type: ClusterIP\n  ports:\n    - port: 80\n      targetPort: 8080`,
      liveManifest: `apiVersion: v1\nkind: Service\nmetadata:\n  name: ${appName}-svc\n  namespace: ${namespace}\nspec:\n  type: ClusterIP\n  ports:\n    - port: 80\n      targetPort: 8080`,
      events: [],
    },
    {
      id: cmId,
      uid: `uid-${appName}-cm`,
      group: '',
      version: 'v1',
      kind: 'ConfigMap',
      name: `${appName}-config`,
      namespace,
      healthStatus: health,
      syncStatus: sync,
      parentIds: [],
      createdAt: nowIso,
      summary: 'Application configuration',
      desiredManifest: `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ${appName}-config\n  namespace: ${namespace}\ndata:\n  APP_NAME: ${appName}`,
      liveManifest: `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ${appName}-config\n  namespace: ${namespace}\ndata:\n  APP_NAME: ${appName}`,
      events: [],
    },
  ];

  const podLogs: Record<string, string[]> = {
    [`${appName}-pod-0`]: [
      `[${nowIso}] INFO  Registered workload ${appName} in namespace ${namespace}`,
      sync === 'Synced'
        ? `[${nowIso}] INFO  Container ${appName} (${imageRepo}:${liveTag}) ready`
        : `[${nowIso}] INFO  Waiting for initial Argo CD sync before starting container`,
    ],
  };

  return { resources, events, podLogs };
}

/**
 * Exact IDs of previously seeded demo records so localStorage cleanup removes
 * only identifiable demo records while preserving genuine user-created data.
 */
export const DEMO_RECORD_IDS = {
  projects: new Set(['gproj-fintech', 'gproj-analytics']),
  repositories: new Set([
    'grepo-gitops-platform',
    'grepo-helm-internal',
    'grepo-oci-charts',
    'grepo-kustomize-orders',
  ]),
  clusters: new Set([
    'gcl-eks-dev',
    'gcl-rke2-qa',
    'gcl-gke-preprod',
    'gcl-eks-prod',
  ]),
  environments: new Set(['genv-dev', 'genv-qa', 'genv-preprod', 'genv-prod']),
  applications: new Set([
    'app-payment-dev',
    'app-payment-qa',
    'app-payment-prod',
    'app-orders-preprod',
    'app-checkout-dev',
  ]),
  applicationSets: new Set(['appset-payment-envs', 'appset-platform-matrix']),
  containerRegistries: new Set(['greg-ghcr', 'greg-nexus']),
  ciToCdLinks: new Set(['cicd-link-payment-dev', 'cicd-link-orders-preprod']),
  deployments: new Set(['dep-1', 'dep-2', 'dep-3', 'dep-4', 'dep-5']),
  auditLogs: new Set(['aud-1', 'aud-2', 'aud-3', 'aud-4', 'aud-5']),
};

export function getInitialGitOpsState(): GitOpsState {
  return {
    mode: 'simulated-control-plane',
    controlPlaneClusterName: 'paas-control-plane',
    argoCdControlPlaneVersion: 'v2.13.2',
    projects: [],
    repositories: [],
    clusters: [],
    environments: [],
    applications: [],
    applicationSets: [],
    containerRegistries: [],
    ciToCdLinks: [],
    deployments: [],
    auditLogs: [],
  };
}
