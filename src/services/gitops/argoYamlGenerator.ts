import * as yaml from 'js-yaml';
import {
  GeneratedDeploymentSpec,
  GitOpsAppProject,
  GitOpsApplication,
  GitOpsApplicationSet,
  GitOpsApplicationSourceItem,
  GitOpsCluster,
  GitOpsRepository,
  GitOpsSyncPolicyConfig,
} from '../../types/gitops';

function buildSyncOptionsList(policy: GitOpsSyncPolicyConfig): string[] {
  const opts: string[] = [];
  if (policy.syncOptions.createNamespace) opts.push('CreateNamespace=true');
  if (policy.syncOptions.serverSideApply) opts.push('ServerSideApply=true');
  if (policy.syncOptions.applyOutOfSyncOnly) opts.push('ApplyOutOfSyncOnly=true');
  if (policy.syncOptions.pruneLast) opts.push('PruneLast=true');
  if (policy.syncOptions.respectIgnoreDifferences) opts.push('RespectIgnoreDifferences=true');
  if (policy.syncOptions.skipDryRunOnMissingResource) opts.push('SkipDryRunOnMissingResource=true');
  if (policy.syncOptions.force) opts.push('Force=true');
  if (policy.syncOptions.replace) opts.push('Replace=true');
  opts.push(`PrunePropagationPolicy=${policy.syncOptions.prunePropagationPolicy || 'foreground'}`);
  return opts;
}

function buildArgoSourceObject(src: GitOpsApplicationSourceItem): Record<string, unknown> {
  const obj: Record<string, unknown> = {
    repoURL: src.repoUrl,
    targetRevision: src.targetRevision || 'HEAD',
  };

  if (src.ref) {
    obj.ref = src.ref;
  }

  if (src.sourceKind === 'KubernetesYAML') {
    obj.path = src.path || '.';
    if (src.directoryRecurse) {
      obj.directory = { recurse: true };
    }
  } else if (src.sourceKind === 'HelmGit') {
    obj.path = src.path || '.';
    const helm: Record<string, unknown> = {};
    if (src.releaseName) helm.releaseName = src.releaseName;
    if (src.valueFiles && src.valueFiles.length > 0) helm.valueFiles = src.valueFiles;
    if (src.ignoreMissingValueFiles) helm.ignoreMissingValueFiles = true;
    if (src.helmValuesYaml?.trim()) helm.values = src.helmValuesYaml.trim();
    if (src.helmParameters && src.helmParameters.length > 0) {
      helm.parameters = src.helmParameters.map((p) => ({ name: p.name, value: p.value }));
    }
    if (Object.keys(helm).length > 0) obj.helm = helm;
  } else if (src.sourceKind === 'HelmRepo' || src.sourceKind === 'OciHelm') {
    obj.chart = src.chart || '';
    const helm: Record<string, unknown> = {};
    if (src.releaseName) helm.releaseName = src.releaseName;
    if (src.valueFiles && src.valueFiles.length > 0) helm.valueFiles = src.valueFiles;
    if (src.helmValuesYaml?.trim()) helm.values = src.helmValuesYaml.trim();
    if (src.helmParameters && src.helmParameters.length > 0) {
      helm.parameters = src.helmParameters.map((p) => ({ name: p.name, value: p.value }));
    }
    if (Object.keys(helm).length > 0) obj.helm = helm;
  } else if (src.sourceKind === 'Kustomize') {
    obj.path = src.path || '.';
    const kustomize: Record<string, unknown> = {};
    if (src.kustomizeNamePrefix) kustomize.namePrefix = src.kustomizeNamePrefix;
    if (src.kustomizeNameSuffix) kustomize.nameSuffix = src.kustomizeNameSuffix;
    if (src.kustomizeImages && src.kustomizeImages.length > 0) {
      kustomize.images = src.kustomizeImages;
    }
    if (src.kustomizeCommonLabels && src.kustomizeCommonLabels.length > 0) {
      kustomize.commonLabels = Object.fromEntries(
        src.kustomizeCommonLabels.filter((l) => l.key).map((l) => [l.key, l.value])
      );
    }
    if (src.kustomizeCommonAnnotations && src.kustomizeCommonAnnotations.length > 0) {
      kustomize.commonAnnotations = Object.fromEntries(
        src.kustomizeCommonAnnotations.filter((a) => a.key).map((a) => [a.key, a.value])
      );
    }
    if (Object.keys(kustomize).length > 0) obj.kustomize = kustomize;
  }

  return obj;
}

export function generateArgoApplicationYaml(
  app: Pick<
    GitOpsApplication,
    | 'name'
    | 'projectId'
    | 'namespace'
    | 'labels'
    | 'annotations'
    | 'sources'
    | 'syncPolicy'
  >,
  projectName: string,
  clusterEndpoint: string
): string {
  const labelsObj = Object.fromEntries(
    (app.labels || []).filter((l) => l.key.trim()).map((l) => [l.key.trim(), l.value.trim()])
  );
  const annotationsObj = Object.fromEntries(
    (app.annotations || []).filter((a) => a.key.trim()).map((a) => [a.key.trim(), a.value.trim()])
  );

  const syncPolicyObj: Record<string, unknown> = {
    syncOptions: buildSyncOptionsList(app.syncPolicy),
  };

  if (app.syncPolicy.mode === 'Automatic') {
    syncPolicyObj.automated = {
      prune: app.syncPolicy.autoPrune,
      selfHeal: app.syncPolicy.selfHeal,
      allowEmpty: app.syncPolicy.allowEmpty,
    };
  }

  if (app.syncPolicy.retry?.enabled) {
    syncPolicyObj.retry = {
      limit: app.syncPolicy.retry.limit,
      backoff: {
        duration: app.syncPolicy.retry.backoffDuration,
        factor: app.syncPolicy.retry.backoffFactor,
        maxDuration: app.syncPolicy.retry.maxDuration,
      },
    };
  }

  const spec: Record<string, unknown> = {
    project: projectName,
    destination: {
      server: clusterEndpoint,
      namespace: app.namespace || 'default',
    },
    syncPolicy: syncPolicyObj,
  };

  if (app.sources.length > 1) {
    spec.sources = app.sources.map(buildArgoSourceObject);
  } else if (app.sources.length === 1) {
    spec.source = buildArgoSourceObject(app.sources[0]);
  }

  const manifest: Record<string, unknown> = {
    apiVersion: 'argoproj.io/v1alpha1',
    kind: 'Application',
    metadata: {
      name: app.name,
      namespace: 'argocd',
      ...(Object.keys(labelsObj).length > 0 ? { labels: labelsObj } : {}),
      ...(Object.keys(annotationsObj).length > 0 ? { annotations: annotationsObj } : {}),
      finalizers: ['resources-finalizer.argocd.argoproj.io'],
    },
    spec,
  };

  return yaml.dump(manifest, { noRefs: true, lineWidth: 110 });
}

export function generateArgoApplicationSetYaml(
  appSet: GitOpsApplicationSet,
  projectName: string,
  repos: GitOpsRepository[],
  clusters: GitOpsCluster[]
): string {
  const repoUrl = repos.find((r) => r.id === appSet.templateRepoId)?.url || 'https://github.com/org/gitops-repo.git';

  let generators: unknown[] = [];
  if (appSet.generatorType === 'List') {
    generators = [
      {
        list: {
          elements: appSet.listElements.map((el) => {
            const cluster = clusters.find((c) => c.id === el.clusterId);
            return {
              env: el.envName,
              cluster: cluster?.apiEndpoint || 'https://kubernetes.default.svc',
              namespace: el.namespace,
              ...(el.valuesFile ? { valuesFile: el.valuesFile } : {}),
            };
          }),
        },
      },
    ];
  } else if (appSet.generatorType === 'Cluster') {
    const matchLabels = Object.fromEntries(
      (appSet.clusterSelectorLabels || []).filter((l) => l.key).map((l) => [l.key, l.value])
    );
    generators = [
      {
        clusters: {
          selector: Object.keys(matchLabels).length > 0 ? { matchLabels } : {},
        },
      },
    ];
  } else if (appSet.generatorType === 'Git') {
    const gitRepoUrl =
      repos.find((r) => r.id === appSet.gitGeneratorConfig?.repoId)?.url || repoUrl;
    generators = [
      {
        git: {
          repoURL: gitRepoUrl,
          revision: appSet.gitGeneratorConfig?.revision || 'main',
          directories: (appSet.gitGeneratorConfig?.directoryPaths || ['apps/*']).map((p) => ({
            path: p,
          })),
        },
      },
    ];
  } else {
    const gitRepoUrl = repos.find((r) => r.id === appSet.matrixConfig?.gitRepoId)?.url || repoUrl;
    generators = [
      {
        matrix: {
          generators: [
            {
              git: {
                repoURL: gitRepoUrl,
                revision: appSet.matrixConfig?.gitRevision || 'main',
                directories: (appSet.matrixConfig?.directoryPaths || ['services/*']).map((p) => ({
                  path: p,
                })),
              },
            },
            {
              clusters: {
                selector: {
                  matchLabels: {
                    [appSet.matrixConfig?.clusterLabelKey || 'tier']:
                      appSet.matrixConfig?.clusterLabelValue || 'customer',
                  },
                },
              },
            },
          ],
        },
      },
    ];
  }

  const templateSource: Record<string, unknown> = {
    repoURL: repoUrl,
    targetRevision: appSet.templateRevision || 'main',
  };
  if (appSet.templateSourceType === 'HelmRepo') {
    templateSource.chart = appSet.templatePathOrChart;
  } else {
    templateSource.path = appSet.templatePathOrChart || 'charts/{{path.basename}}';
    if (appSet.templateSourceType === 'HelmGit') {
      templateSource.helm = { valueFiles: ['{{valuesFile}}'] };
    }
  }

  const syncPolicy: Record<string, unknown> = {
    syncOptions: buildSyncOptionsList(appSet.syncPolicy),
  };
  if (appSet.syncPolicy.mode === 'Automatic') {
    syncPolicy.automated = {
      prune: appSet.syncPolicy.autoPrune,
      selfHeal: appSet.syncPolicy.selfHeal,
      allowEmpty: appSet.syncPolicy.allowEmpty,
    };
  }

  const namePattern =
    appSet.generatorType === 'List'
      ? `${appSet.name}-{{env}}`
      : appSet.generatorType === 'Cluster'
      ? `${appSet.name}-{{name}}`
      : `${appSet.name}-{{path.basename}}`;

  const manifest = {
    apiVersion: 'argoproj.io/v1alpha1',
    kind: 'ApplicationSet',
    metadata: {
      name: appSet.name,
      namespace: 'argocd',
    },
    spec: {
      generators,
      template: {
        metadata: {
          name: namePattern,
        },
        spec: {
          project: projectName,
          source: templateSource,
          destination: {
            server: appSet.generatorType === 'List' ? '{{cluster}}' : '{{server}}',
            namespace: appSet.generatorType === 'List' ? '{{namespace}}' : appSet.name,
          },
          syncPolicy,
        },
      },
    },
  };

  return yaml.dump(manifest, { noRefs: true, lineWidth: 110 });
}

export function generateArgoAppProjectYaml(
  project: GitOpsAppProject,
  repos: GitOpsRepository[],
  clusters: GitOpsCluster[]
): string {
  const sourceRepos = project.allowAllProjectRepos
    ? repos.filter((r) => r.associatedProjectId === project.id).map((r) => r.url)
    : repos.filter((r) => project.allowedRepoIds.includes(r.id)).map((r) => r.url);

  const manifest = {
    apiVersion: 'argoproj.io/v1alpha1',
    kind: 'AppProject',
    metadata: {
      name: project.name,
      namespace: 'argocd',
    },
    spec: {
      description: project.description,
      sourceRepos: sourceRepos.length > 0 ? sourceRepos : ['https://github.com/org/*'],
      destinations: project.allowedDestinations.map((d) => {
        const cl = clusters.find((c) => c.id === d.clusterId);
        return {
          server: cl?.apiEndpoint || 'https://unknown-cluster',
          namespace: d.namespacePattern,
        };
      }),
      clusterResourceWhitelist: project.clusterResourceWhitelist,
      clusterResourceBlacklist: project.clusterResourceBlacklist,
      namespaceResourceBlacklist: project.namespaceResourceBlacklist,
      roles: project.roles.map((role) => ({
        name: role.name,
        description: role.description,
        groups: role.groups,
        policies: [
          role.canCreateApps ? `p, proj:${project.name}:${role.name}, applications, create, ${project.name}/*, allow` : null,
          role.canUpdateApps ? `p, proj:${project.name}:${role.name}, applications, update, ${project.name}/*, allow` : null,
          role.canDeleteApps ? `p, proj:${project.name}:${role.name}, applications, delete, ${project.name}/*, allow` : null,
          role.canSyncApps ? `p, proj:${project.name}:${role.name}, applications, sync, ${project.name}/*, allow` : null,
        ].filter(Boolean),
      })),
    },
  };

  return yaml.dump(manifest, { noRefs: true, lineWidth: 110 });
}

export interface GeneratedBundleFile {
  path: string;
  content: string;
}

export function generateDeploymentFilesFromSpec(spec: GeneratedDeploymentSpec): GeneratedBundleFile[] {
  const safeName = spec.appName || 'sample-service';

  if (spec.outputFormat === 'HelmChart') {
    const chartYaml = yaml.dump({
      apiVersion: 'v2',
      name: safeName,
      description: `Generated Helm chart for ${safeName}`,
      type: 'application',
      version: '0.1.0',
      appVersion: spec.imageTag || 'latest',
    });

    const valuesObj: Record<string, unknown> = {
      replicaCount: spec.replicas,
      image: {
        repository: spec.imageRepository,
        tag: spec.imageTag,
        pullPolicy: 'IfNotPresent',
      },
      ...(spec.imagePullSecretName ? { imagePullSecrets: [{ name: spec.imagePullSecretName }] } : {}),
      service: {
        type: spec.serviceType,
        port: spec.servicePort,
        targetPort: spec.containerPort,
      },
      resources: {
        requests: { cpu: spec.cpuRequest, memory: spec.memoryRequest },
        limits: { cpu: spec.cpuLimit, memory: spec.memoryLimit },
      },
      configMap: Object.fromEntries(spec.configMapVars.filter((v) => v.key).map((v) => [v.key, v.value])),
      secretEnvRefs: spec.secretRefs.filter((s) => s.envKey && s.secretName),
      probes: {
        enabled: spec.enableProbes,
        livenessPath: spec.livenessPath,
        readinessPath: spec.readinessPath,
      },
      ingress: {
        enabled: spec.enableIngress,
        host: spec.ingressHost || `${safeName}.apps.internal`,
        tlsSecretName: spec.ingressTlsSecret || '',
      },
      persistence: {
        enabled: spec.enablePvc,
        size: spec.pvcSize || '10Gi',
        mountPath: spec.pvcMountPath || '/var/lib/app/data',
      },
      autoscaling: {
        enabled: spec.enableHpa,
        minReplicas: spec.hpaMinReplicas || 2,
        maxReplicas: spec.hpaMaxReplicas || 8,
        targetCPUUtilizationPercentage: spec.hpaTargetCpu || 75,
      },
    };

    const deploymentTpl = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "${safeName}.fullname" . }}
  labels:
    app.kubernetes.io/name: ${safeName}
spec:
  replicas: {{ .Values.replicaCount }}
  selector:
    matchLabels:
      app.kubernetes.io/name: ${safeName}
  template:
    metadata:
      labels:
        app.kubernetes.io/name: ${safeName}
    spec:
      {{- with .Values.imagePullSecrets }}
      imagePullSecrets:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      containers:
        - name: ${safeName}
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          ports:
            - containerPort: {{ .Values.service.targetPort }}
          {{- if .Values.probes.enabled }}
          livenessProbe:
            httpGet:
              path: {{ .Values.probes.livenessPath }}
              port: {{ .Values.service.targetPort }}
          readinessProbe:
            httpGet:
              path: {{ .Values.probes.readinessPath }}
              port: {{ .Values.service.targetPort }}
          {{- end }}
          resources:
            {{- toYaml .Values.resources | nindent 12 }}
`;

    return [
      { path: `${spec.targetPath}/Chart.yaml`, content: chartYaml },
      { path: `${spec.targetPath}/values.yaml`, content: yaml.dump(valuesObj, { noRefs: true }) },
      { path: `${spec.targetPath}/templates/deployment.yaml`, content: deploymentTpl },
    ];
  }

  // Raw Kubernetes YAML Manifests
  const envEntries: Record<string, unknown>[] = [
    ...spec.configMapVars
      .filter((v) => v.key.trim())
      .map((v) => ({
        name: v.key.trim(),
        valueFrom: {
          configMapKeyRef: { name: `${safeName}-config`, key: v.key.trim() },
        },
      })),
    ...spec.secretRefs
      .filter((s) => s.envKey.trim() && s.secretName.trim())
      .map((s) => ({
        name: s.envKey.trim(),
        valueFrom: {
          secretKeyRef: { name: s.secretName.trim(), key: s.secretKey.trim() || s.envKey.trim() },
        },
      })),
  ];

  const containerSpec: Record<string, unknown> = {
    name: safeName,
    image: `${spec.imageRepository}:${spec.imageTag}`,
    ports: [{ containerPort: spec.containerPort }],
    resources: {
      requests: { cpu: spec.cpuRequest, memory: spec.memoryRequest },
      limits: { cpu: spec.cpuLimit, memory: spec.memoryLimit },
    },
    ...(envEntries.length > 0 ? { env: envEntries } : {}),
    ...(spec.enableProbes
      ? {
          livenessProbe: {
            httpGet: { path: spec.livenessPath || '/healthz', port: spec.containerPort },
            initialDelaySeconds: 15,
            periodSeconds: 20,
          },
          readinessProbe: {
            httpGet: { path: spec.readinessPath || '/ready', port: spec.containerPort },
            initialDelaySeconds: 5,
            periodSeconds: 10,
          },
        }
      : {}),
    ...(spec.enablePvc
      ? {
          volumeMounts: [{ name: 'app-data', mountPath: spec.pvcMountPath || '/var/lib/app/data' }],
        }
      : {}),
  };

  const deploymentManifest = {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: {
      name: safeName,
      labels: { app: safeName },
    },
    spec: {
      replicas: spec.replicas,
      selector: { matchLabels: { app: safeName } },
      template: {
        metadata: { labels: { app: safeName } },
        spec: {
          ...(spec.imagePullSecretName
            ? { imagePullSecrets: [{ name: spec.imagePullSecretName }] }
            : {}),
          containers: [containerSpec],
          ...(spec.enablePvc
            ? {
                volumes: [
                  {
                    name: 'app-data',
                    persistentVolumeClaim: { claimName: `${safeName}-pvc` },
                  },
                ],
              }
            : {}),
        },
      },
    },
  };

  const serviceManifest = {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name: safeName },
    spec: {
      type: spec.serviceType,
      selector: { app: safeName },
      ports: [{ port: spec.servicePort, targetPort: spec.containerPort, protocol: 'TCP' }],
    },
  };

  const files: GeneratedBundleFile[] = [
    { path: `${spec.targetPath}/deployment.yaml`, content: yaml.dump(deploymentManifest, { noRefs: true }) },
    { path: `${spec.targetPath}/service.yaml`, content: yaml.dump(serviceManifest, { noRefs: true }) },
  ];

  if (spec.configMapVars.some((v) => v.key.trim())) {
    files.push({
      path: `${spec.targetPath}/configmap.yaml`,
      content: yaml.dump({
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: { name: `${safeName}-config` },
        data: Object.fromEntries(spec.configMapVars.filter((v) => v.key.trim()).map((v) => [v.key.trim(), v.value])),
      }),
    });
  }

  if (spec.enableIngress && spec.ingressHost) {
    files.push({
      path: `${spec.targetPath}/ingress.yaml`,
      content: yaml.dump({
        apiVersion: 'networking.k8s.io/v1',
        kind: 'Ingress',
        metadata: { name: `${safeName}-ingress` },
        spec: {
          ...(spec.ingressTlsSecret
            ? { tls: [{ hosts: [spec.ingressHost], secretName: spec.ingressTlsSecret }] }
            : {}),
          rules: [
            {
              host: spec.ingressHost,
              http: {
                paths: [
                  {
                    path: '/',
                    pathType: 'Prefix',
                    backend: {
                      service: { name: safeName, port: { number: spec.servicePort } },
                    },
                  },
                ],
              },
            },
          ],
        },
      }),
    });
  }

  if (spec.enablePvc) {
    files.push({
      path: `${spec.targetPath}/pvc.yaml`,
      content: yaml.dump({
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        metadata: { name: `${safeName}-pvc` },
        spec: {
          accessModes: ['ReadWriteOnce'],
          resources: { requests: { storage: spec.pvcSize || '10Gi' } },
        },
      }),
    });
  }

  if (spec.enableHpa) {
    files.push({
      path: `${spec.targetPath}/hpa.yaml`,
      content: yaml.dump({
        apiVersion: 'autoscaling/v2',
        kind: 'HorizontalPodAutoscaler',
        metadata: { name: `${safeName}-hpa` },
        spec: {
          scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name: safeName },
          minReplicas: spec.hpaMinReplicas || 2,
          maxReplicas: spec.hpaMaxReplicas || 8,
          metrics: [
            {
              type: 'Resource',
              resource: {
                name: 'cpu',
                target: { type: 'Utilization', averageUtilization: spec.hpaTargetCpu || 75 },
              },
            },
          ],
        },
      }),
    });
  }

  return files;
}

export interface DiffLine {
  type: 'equal' | 'added' | 'removed';
  lineNumberLeft?: number;
  lineNumberRight?: number;
  text: string;
}

export function computeLineDiff(liveYaml: string, desiredYaml: string): DiffLine[] {
  const left = (liveYaml || '').split('\n');
  const right = (desiredYaml || '').split('\n');
  const result: DiffLine[] = [];

  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      result.push({ type: 'equal', lineNumberLeft: i + 1, lineNumberRight: j + 1, text: left[i] });
      i += 1;
      j += 1;
    } else if (j < right.length && (i >= left.length || !left.slice(i, i + 4).includes(right[j]))) {
      result.push({ type: 'added', lineNumberRight: j + 1, text: right[j] });
      j += 1;
    } else if (i < left.length) {
      result.push({ type: 'removed', lineNumberLeft: i + 1, text: left[i] });
      i += 1;
    }
  }
  return result;
}
