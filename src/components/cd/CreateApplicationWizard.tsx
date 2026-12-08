import React, { useEffect, useMemo, useState } from 'react';
import * as yaml from 'js-yaml';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  FileCode2,
  FolderSearch,
  GitBranch,
  Layers,
  LayoutTemplate,
  Package,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useGitOps } from '../../context/GitOpsContext';
import {
  CDDeploymentTemplate,
  CDEnvironmentPolicy,
  DeploymentSourceType,
  GitOpsApplication,
  GitOpsApplicationSourceItem,
  GitOpsSyncPolicyConfig,
} from '../../types/gitops';
import {
  DEFAULT_AUTO_SYNC_POLICY,
  DEFAULT_MANUAL_SYNC_POLICY,
} from '../../services/gitops/gitopsSeedData';
import { generateArgoApplicationYaml } from '../../services/gitops/argoYamlGenerator';
import { projectAuthService } from '../../services/gitops/gitopsServices';
import { cdApi } from '../../services/gitops/cdApi';
import { createId, downloadTextFile } from '../../utils/formatters';
import { RepoDiscoveryDrawer } from './RepoDiscoveryDrawer';
import { VisualManifestBuilder } from './VisualManifestBuilder';

export type WizardEntryMethod = 'repo' | 'template' | 'builder' | 'yaml';

interface CreateApplicationWizardProps {
  open: boolean;
  onClose: () => void;
  onCreated?: (apps: GitOpsApplication[]) => void;
  initialEntryMethod?: WizardEntryMethod;
  initialTemplateId?: string;
}

const SOURCE_OPTIONS: {
  id: DeploymentSourceType;
  title: string;
  subtitle: string;
  Icon: React.ElementType;
}[] = [
  {
    id: 'KubernetesYAML',
    title: 'Kubernetes YAML',
    subtitle: 'Raw YAML manifests from a registered Git repository path',
    Icon: FileCode2,
  },
  {
    id: 'HelmGit',
    title: 'Helm Chart (Git)',
    subtitle: 'Helm chart directory stored inside Git with values files',
    Icon: Package,
  },
  {
    id: 'HelmRepo',
    title: 'Helm Repository',
    subtitle: 'Traditional Helm repository (Nexus, ChartMuseum, Bitnami)',
    Icon: Package,
  },
  {
    id: 'OciHelm',
    title: 'OCI Helm Chart',
    subtitle: 'OCI-compliant container registry Helm chart (oci://...)',
    Icon: Layers,
  },
  {
    id: 'Kustomize',
    title: 'Kustomize',
    subtitle: 'Kustomize base or overlay directory with overrides',
    Icon: GitBranch,
  },
  {
    id: 'MultiSource',
    title: 'Multi-Source',
    subtitle: 'Combine Helm chart + Git values repo via $values refs',
    Icon: Layers,
  },
];

export const CreateApplicationWizard: React.FC<CreateApplicationWizardProps> = ({
  open,
  onClose,
  onCreated,
  initialEntryMethod = 'repo',
  initialTemplateId,
}) => {
  const { gitops, createApplications } = useGitOps();
  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [entryMethod, setEntryMethod] = useState<WizardEntryMethod>(initialEntryMethod);

  const firstGitRepo = useMemo(
    () => gitops.repositories.find((r) => r.type === 'Git') || gitops.repositories[0],
    [gitops.repositories]
  );
  const firstHelmRepo = useMemo(
    () => gitops.repositories.find((r) => r.type === 'Helm') || gitops.repositories[0],
    [gitops.repositories]
  );
  const firstOciRepo = useMemo(
    () => gitops.repositories.find((r) => r.type === 'OCI') || gitops.repositories[0],
    [gitops.repositories]
  );

  // Step 2: General & Isolation
  const [appName, setAppName] = useState('');
  const [microserviceGroup, setMicroserviceGroup] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState(gitops.projects[0]?.id || 'default');
  const [labels, setLabels] = useState<{ key: string; value: string }[]>([]);
  const [annotations, setAnnotations] = useState<{ key: string; value: string }[]>([]);

  // Step 3: Deployment Source
  const [sourceType, setSourceType] = useState<DeploymentSourceType>('KubernetesYAML');
  const [singleRepoId, setSingleRepoId] = useState(firstGitRepo?.id || '');
  const [revision, setRevision] = useState('main');
  const [pathOrChart, setPathOrChart] = useState('');
  const [directoryRecurse, setDirectoryRecurse] = useState(true);
  const [releaseName, setReleaseName] = useState('');
  const [valueFilesText, setValueFilesText] = useState('');
  const [helmValuesYaml, setHelmValuesYaml] = useState('');
  const [ignoreMissingValues, setIgnoreMissingValues] = useState(false);
  const [kustomizePrefix, setKustomizePrefix] = useState('');
  const [kustomizeSuffix, setKustomizeSuffix] = useState('');
  const [kustomizeImagesText, setKustomizeImagesText] = useState('');
  const [multiSources, setMultiSources] = useState<GitOpsApplicationSourceItem[]>([]);

  // Template selector state
  const [templates, setTemplates] = useState<CDDeploymentTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [templateRenderedYaml, setTemplateRenderedYaml] = useState<string>('');

  // Raw Argo YAML Import state
  const [rawArgoYamlInput, setRawArgoYamlInput] = useState('');
  const [rawYamlParseError, setRawYamlParseError] = useState('');

  // Repo Discovery Drawer
  const [discoverOpen, setDiscoverOpen] = useState(false);

  // Step 4: Destination & Sync Policy
  const [multiEnvEnabled, setMultiEnvEnabled] = useState(false);
  const [selectedEnvId, setSelectedEnvId] = useState(gitops.environments[0]?.id || '');
  const [selectedClusterId, setSelectedClusterId] = useState(gitops.clusters[0]?.id || '');
  const [namespace, setNamespace] = useState('');
  const [envPolicy, setEnvPolicy] = useState<CDEnvironmentPolicy | null>(null);
  const [multiEnvTargets, setMultiEnvTargets] = useState<
    { environmentId: string; clusterId: string; namespace: string; enabled: boolean }[]
  >([]);
  const [containerRegistryId, setContainerRegistryId] = useState(
    gitops.containerRegistries[0]?.id || ''
  );
  const [syncPolicy, setSyncPolicy] = useState<GitOpsSyncPolicyConfig>(() =>
    JSON.parse(JSON.stringify(DEFAULT_MANUAL_SYNC_POLICY))
  );
  const [showAdvancedSync, setShowAdvancedSync] = useState(false);
  const [builderCommittedNote, setBuilderCommittedNote] = useState('');

  const [validationMessage, setValidationMessage] = useState<{
    ok: boolean;
    lines: string[];
  } | null>(null);
  const [copiedYaml, setCopiedYaml] = useState(false);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setEntryMethod(initialTemplateId ? 'template' : initialEntryMethod);
    setAppName('');
    setMicroserviceGroup('');
    setDescription('');
    setProjectId(gitops.projects[0]?.id || 'default');
    setLabels([]);
    setAnnotations([]);
    setValidationMessage(null);
    setRawYamlParseError('');
    setTemplateRenderedYaml('');
    setBuilderCommittedNote('');

    const defaultSource: DeploymentSourceType =
      gitops.repositories.some((r) => r.type === 'Git')
        ? 'KubernetesYAML'
        : gitops.repositories[0]?.type === 'Helm'
        ? 'HelmRepo'
        : gitops.repositories[0]?.type === 'OCI'
        ? 'OciHelm'
        : 'KubernetesYAML';

    setSourceType(defaultSource);
    setSingleRepoId(
      defaultSource === 'HelmRepo'
        ? firstHelmRepo?.id || ''
        : defaultSource === 'OciHelm'
        ? firstOciRepo?.id || ''
        : firstGitRepo?.id || ''
    );
    setRevision(defaultSource === 'HelmRepo' || defaultSource === 'OciHelm' ? '1.0.0' : 'main');
    setPathOrChart('');
    setReleaseName('');
    setValueFilesText('');
    setHelmValuesYaml('');

    setMultiSources(
      gitops.repositories[0]
        ? [
            {
              id: createId('ms'),
              sourceKind:
                gitops.repositories[0].type === 'OCI'
                  ? 'OciHelm'
                  : gitops.repositories[0].type === 'Helm'
                  ? 'HelmRepo'
                  : 'KubernetesYAML',
              repoId: gitops.repositories[0].id,
              repoUrl: gitops.repositories[0].url,
              targetRevision: gitops.repositories[0].type === 'Git' ? 'main' : '1.0.0',
              path: gitops.repositories[0].type === 'Git' ? '.' : undefined,
              ref: 'source1',
            },
          ]
        : []
    );

    const defaultEnv = gitops.environments[0];
    const defaultCluster =
      gitops.clusters.find((c) => c.id === defaultEnv?.clusterBindings[0]?.clusterId) ||
      gitops.clusters[0];
    const defaultNs =
      defaultEnv?.clusterBindings[0]?.namespace ||
      defaultEnv?.defaultNamespace ||
      defaultCluster?.allowedNamespaces[0] ||
      'default';

    setMultiEnvEnabled(false);
    setSelectedEnvId(defaultEnv?.id || '');
    setSelectedClusterId(defaultCluster?.id || '');
    setNamespace(defaultNs);
    setMultiEnvTargets(
      gitops.environments.map((env, idx) => ({
        environmentId: env.id,
        clusterId: env.clusterBindings[0]?.clusterId || gitops.clusters[0]?.id || '',
        namespace:
          env.clusterBindings[0]?.namespace ||
          env.defaultNamespace ||
          gitops.clusters[0]?.allowedNamespaces[0] ||
          'default',
        enabled: idx === 0,
      }))
    );
    setContainerRegistryId(gitops.containerRegistries[0]?.id || '');
    setSyncPolicy(JSON.parse(JSON.stringify(DEFAULT_MANUAL_SYNC_POLICY)));

    void cdApi
      .listTemplates()
      .then((tpls) => {
        setTemplates(tpls);
        if (initialTemplateId) {
          setSelectedTemplateId(initialTemplateId);
        } else if (tpls[0]) {
          setSelectedTemplateId(tpls[0].id);
        }
      })
      .catch(() => {});
  }, [
    open,
    initialEntryMethod,
    initialTemplateId,
    firstGitRepo,
    firstHelmRepo,
    firstOciRepo,
    gitops.clusters,
    gitops.containerRegistries,
    gitops.environments,
    gitops.projects,
    gitops.repositories,
  ]);

  useEffect(() => {
    if (!open || !selectedEnvId) {
      setEnvPolicy(null);
      return;
    }
    void cdApi
      .getEnvironmentPolicy(selectedEnvId)
      .then((pol) => setEnvPolicy(pol))
      .catch(() => setEnvPolicy(null));
  }, [open, selectedEnvId]);

  const activeProject = gitops.projects.find((p) => p.id === projectId);
  const activeProjectLabel = activeProject?.name || 'default';
  const activeTemplate = templates.find((t) => t.id === selectedTemplateId);
  const discoveryRepo =
    gitops.repositories.find((r) => r.id === singleRepoId) || firstGitRepo || null;

  const resolvedSources = useMemo<GitOpsApplicationSourceItem[]>(() => {
    if (sourceType === 'MultiSource') return multiSources;

    const repo = gitops.repositories.find((r) => r.id === singleRepoId);
    const kind =
      sourceType === 'KubernetesYAML' ||
      sourceType === 'HelmGit' ||
      sourceType === 'HelmRepo' ||
      sourceType === 'OciHelm' ||
      sourceType === 'Kustomize'
        ? sourceType
        : 'KubernetesYAML';

    return [
      {
        id: 'src-primary',
        sourceKind: kind,
        repoId: singleRepoId,
        repoUrl: repo?.url || '',
        targetRevision: revision || 'main',
        path: kind !== 'HelmRepo' && kind !== 'OciHelm' ? pathOrChart || '.' : undefined,
        chart: kind === 'HelmRepo' || kind === 'OciHelm' ? pathOrChart : undefined,
        directoryRecurse: kind === 'KubernetesYAML' ? directoryRecurse : undefined,
        releaseName:
          kind === 'HelmGit' || kind === 'HelmRepo' || kind === 'OciHelm'
            ? releaseName || appName || undefined
            : undefined,
        valueFiles:
          kind === 'HelmGit' || kind === 'HelmRepo' || kind === 'OciHelm'
            ? valueFilesText
                .split(',')
                .map((v) => v.trim())
                .filter(Boolean)
            : undefined,
        helmValuesYaml: helmValuesYaml.trim() || undefined,
        ignoreMissingValueFiles: ignoreMissingValues,
        kustomizeNamePrefix: kind === 'Kustomize' ? kustomizePrefix || undefined : undefined,
        kustomizeNameSuffix: kind === 'Kustomize' ? kustomizeSuffix || undefined : undefined,
        kustomizeImages:
          kind === 'Kustomize'
            ? kustomizeImagesText
                .split('\n')
                .map((i) => i.trim())
                .filter(Boolean)
            : undefined,
      },
    ];
  }, [
    appName,
    directoryRecurse,
    gitops.repositories,
    helmValuesYaml,
    ignoreMissingValues,
    kustomizeImagesText,
    kustomizePrefix,
    kustomizeSuffix,
    multiSources,
    pathOrChart,
    releaseName,
    revision,
    singleRepoId,
    sourceType,
    valueFilesText,
  ]);

  // Multi-source $values & ref alias conflict detection
  const multiSourceConflicts = useMemo(() => {
    if (sourceType !== 'MultiSource') return [];
    const errs: string[] = [];
    const seenRefs = new Set<string>();
    const definedRefs = new Set<string>();
    for (const s of multiSources) {
      const r = (s.ref || '').trim();
      if (r) {
        if (seenRefs.has(r)) errs.push(`Duplicate source ref alias "$${r}".`);
        seenRefs.add(r);
        definedRefs.add(r);
      }
    }
    for (const s of multiSources) {
      for (const vf of s.valueFiles || []) {
        const m = vf.match(/^\$([a-zA-Z0-9_-]+)\//);
        if (m && !definedRefs.has(m[1])) {
          errs.push(`Value file "${vf}" references undefined ref "$${m[1]}".`);
        }
      }
    }
    return errs;
  }, [multiSources, sourceType]);

  const previewTargetCluster = useMemo(() => {
    const firstMulti = multiEnvTargets.find((m) => m.enabled);
    const cid = multiEnvEnabled ? firstMulti?.clusterId : selectedClusterId;
    return gitops.clusters.find((c) => c.id === cid) || gitops.clusters[0];
  }, [gitops.clusters, multiEnvEnabled, multiEnvTargets, selectedClusterId]);

  const previewNamespace = useMemo(() => {
    const firstMulti = multiEnvTargets.find((m) => m.enabled);
    return multiEnvEnabled ? firstMulti?.namespace || 'default' : namespace || 'default';
  }, [multiEnvEnabled, multiEnvTargets, namespace]);

  const generatedArgoYaml = useMemo(
    () =>
      generateArgoApplicationYaml(
        {
          name: multiEnvEnabled ? `${appName || 'my-app'}-env` : appName || 'my-app',
          projectId,
          namespace: previewNamespace,
          labels,
          annotations,
          sources: resolvedSources,
          syncPolicy,
        },
        activeProjectLabel,
        previewTargetCluster?.apiEndpoint || 'https://kubernetes.default.svc'
      ),
    [
      activeProjectLabel,
      annotations,
      appName,
      labels,
      multiEnvEnabled,
      previewNamespace,
      previewTargetCluster?.apiEndpoint,
      projectId,
      resolvedSources,
      syncPolicy,
    ]
  );

  if (!open) return null;

  const matchingReposForSource = gitops.repositories.filter((r) =>
    sourceType === 'HelmRepo'
      ? r.type === 'Helm'
      : sourceType === 'OciHelm'
      ? r.type === 'OCI'
      : r.type === 'Git'
  );

  const handleSelectSourceType = (next: DeploymentSourceType) => {
    setSourceType(next);
    if (next === 'HelmRepo' && firstHelmRepo) setSingleRepoId(firstHelmRepo.id);
    else if (next === 'OciHelm' && firstOciRepo) setSingleRepoId(firstOciRepo.id);
    else if (firstGitRepo) setSingleRepoId(firstGitRepo.id);

    if (next === 'HelmRepo' || next === 'OciHelm') {
      setPathOrChart(appName);
      setRevision('1.0.0');
    } else if (next === 'Kustomize') {
      setPathOrChart('overlays/dev');
      setRevision('main');
    } else {
      setPathOrChart(appName ? (next === 'KubernetesYAML' ? `apps/${appName}` : `charts/${appName}`) : '');
      setRevision('main');
    }
  };

  const handleImportRawArgoYaml = () => {
    setRawYamlParseError('');
    try {
      const doc = yaml.load(rawArgoYamlInput) as any;
      if (!doc || typeof doc !== 'object' || doc.kind !== 'Application' || !doc.spec) {
        setRawYamlParseError('YAML must define an Argo CD kind: Application with a spec block.');
        return;
      }
      const parsedName = String(doc.metadata?.name || '').trim();
      if (parsedName) {
        setAppName(parsedName);
        setMicroserviceGroup(parsedName);
      }
      const ns = String(doc.spec?.destination?.namespace || '').trim();
      if (ns) setNamespace(ns);

      const clMatch = gitops.clusters.find(
        (c) =>
          c.apiEndpoint === doc.spec?.destination?.server ||
          c.name === doc.spec?.destination?.name
      );
      if (clMatch) setSelectedClusterId(clMatch.id);

      const src = doc.spec.source || (Array.isArray(doc.spec.sources) ? doc.spec.sources[0] : null);
      if (src?.repoURL) {
        const repoMatch = gitops.repositories.find((r) => r.url === src.repoURL);
        if (repoMatch) setSingleRepoId(repoMatch.id);
        setRevision(String(src.targetRevision || 'main'));
        if (src.chart) {
          setSourceType(String(src.repoURL).startsWith('oci://') ? 'OciHelm' : 'HelmRepo');
          setPathOrChart(String(src.chart));
        } else if (src.helm) {
          setSourceType('HelmGit');
          setPathOrChart(String(src.path || '.'));
          if (Array.isArray(src.helm.valueFiles)) setValueFilesText(src.helm.valueFiles.join(', '));
        } else if (src.kustomize) {
          setSourceType('Kustomize');
          setPathOrChart(String(src.path || '.'));
        } else {
          setSourceType('KubernetesYAML');
          setPathOrChart(String(src.path || '.'));
        }
      }
      if (doc.spec?.syncPolicy?.automated) {
        setSyncPolicy({
          ...DEFAULT_AUTO_SYNC_POLICY,
          autoPrune: Boolean(doc.spec.syncPolicy.automated.prune),
          selfHeal: Boolean(doc.spec.syncPolicy.automated.selfHeal),
        });
      }
      setStep(2);
    } catch (err: any) {
      setRawYamlParseError(err?.message || 'Invalid YAML syntax.');
    }
  };

  const handleRenderTemplatePreview = async () => {
    if (!activeTemplate) return;
    try {
      const res = await cdApi.renderTemplate(activeTemplate.id, {
        appName: appName.trim() || 'sample-app',
        namespace: namespace.trim() || 'default',
        outputFormat: 'k8s',
      });
      setTemplateRenderedYaml((res.files || []).map((f) => `# ${f.path}\n${f.content}`).join('\n---\n'));
    } catch (err: any) {
      setTemplateRenderedYaml(`# Error rendering template: ${err?.message || 'failed'}`);
    }
  };

  const handleValidateConfig = () => {
    const errors: string[] = [];
    if (!appName.trim() || !/^[a-z0-9-]+$/.test(appName.trim())) {
      errors.push('Application name must be lowercase alphanumeric with hyphens only.');
    }
    if (resolvedSources.length === 0 || resolvedSources.some((s) => !s.repoUrl.trim())) {
      errors.push('Select a registered repository for the deployment source.');
    }
    errors.push(...multiSourceConflicts);

    const targets = multiEnvEnabled
      ? multiEnvTargets.filter((t) => t.enabled)
      : [{ environmentId: selectedEnvId, clusterId: selectedClusterId, namespace, enabled: true }];
    if (targets.length === 0 || targets.some((t) => !t.environmentId || !t.clusterId)) {
      errors.push('Select at least one valid target environment and cluster.');
    }
    for (const t of targets) {
      const cl = gitops.clusters.find((c) => c.id === t.clusterId);
      const check = projectAuthService.validateApplicationPlacement({
        project: activeProject,
        projectId,
        cluster: cl,
        namespace: t.namespace,
        repoUrls: resolvedSources.map((s) => s.repoUrl),
        repositories: gitops.repositories,
      });
      if (!check.allowed) errors.push(...check.reasons);
    }
    if (errors.length > 0) {
      setValidationMessage({ ok: false, lines: errors });
    } else {
      setValidationMessage({
        ok: true,
        lines: [
          `Validated ${targets.length} deployment target(s) in project "${activeProjectLabel}". Ready to deploy to tenant Argo CD.`,
        ],
      });
    }
  };

  const handleCreate = () => {
    if (!appName.trim() || !/^[a-z0-9-]+$/.test(appName.trim())) {
      setValidationMessage({
        ok: false,
        lines: ['Application name is required and must be lowercase alphanumeric with hyphens only.'],
      });
      return;
    }
    if (resolvedSources.length === 0 || resolvedSources.some((s) => !s.repoUrl.trim())) {
      setValidationMessage({
        ok: false,
        lines: ['Select a valid deployment source repository before creating the application.'],
      });
      return;
    }
    if (multiSourceConflicts.length > 0) {
      setValidationMessage({ ok: false, lines: multiSourceConflicts });
      return;
    }

    const targets = multiEnvEnabled
      ? multiEnvTargets.filter((t) => t.enabled)
      : [{ environmentId: selectedEnvId, clusterId: selectedClusterId, namespace, enabled: true }];

    if (targets.length === 0 || targets.some((t) => !t.environmentId || !t.clusterId)) {
      setValidationMessage({
        ok: false,
        lines: ['Select a valid target environment and Kubernetes cluster.'],
      });
      return;
    }

    const reg = gitops.containerRegistries.find((r) => r.id === containerRegistryId);
    const nowIso = new Date().toISOString();

    const newApps: GitOpsApplication[] = targets.map((t) => {
      const envObj = gitops.environments.find((e) => e.id === t.environmentId);
      const envSuffix = envObj
        ? envObj.type === 'Pre-Production'
          ? 'preprod'
          : envObj.type === 'Production'
          ? 'prod'
          : envObj.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
        : 'env';
      const finalName = multiEnvEnabled ? `${appName.trim()}-${envSuffix}` : appName.trim();

      return {
        id: createId('app'),
        name: finalName,
        microserviceGroup: microserviceGroup.trim() || appName.trim(),
        description: description.trim(),
        projectId: projectId || 'default',
        environmentId: t.environmentId,
        clusterId: t.clusterId,
        namespace: t.namespace.trim() || 'default',
        labels,
        annotations,
        sourceType,
        sources: JSON.parse(JSON.stringify(resolvedSources)),
        syncPolicy: JSON.parse(JSON.stringify(syncPolicy)),
        healthStatus: 'Progressing',
        syncStatus: 'OutOfSync',
        currentRevision: revision || 'main',
        targetRevision: revision || 'main',
        lastSyncedAt: nowIso,
        lastRefreshedAt: nowIso,
        containerRegistryId: containerRegistryId || undefined,
        imagePullSecretName: reg?.imagePullSecretName,
        resources: [],
        events: [],
        podLogs: {},
        history: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    });

    const res = createApplications(newApps);
    if (res.blockedReasons.length > 0) {
      setValidationMessage({ ok: false, lines: res.blockedReasons });
      return;
    }

    onCreated?.(res.created);
    onClose();
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
        <div className="w-full max-w-5xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto flex flex-col max-h-[92vh]">
          <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between gap-4 shrink-0">
            <div>
              <h2 className="text-base font-bold text-[#0C3346]">Create GitOps Application</h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                Deploy to your tenant Argo CD control plane from Git/Helm/OCI, a built-in CD template, Visual Manifest Builder, or raw Application YAML.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* 5-step bar */}
          <div className="px-6 py-3 bg-[#F4F7FA] border-b border-[#CBD5E1] grid grid-cols-5 gap-2 shrink-0">
            {[
              { num: 1, title: 'Entry Method' },
              { num: 2, title: 'App & Isolation' },
              { num: 3, title: 'Source / Builder' },
              { num: 4, title: 'Target & Sync' },
              { num: 5, title: 'Review & Deploy' },
            ].map((item) => {
              const active = step === item.num;
              const done = step > item.num;
              return (
                <button
                  key={item.num}
                  type="button"
                  onClick={() => setStep(item.num as 1 | 2 | 3 | 4 | 5)}
                  className={`flex items-center gap-2 px-2.5 py-2 rounded-md border text-left text-xs transition-colors cursor-pointer ${
                    active
                      ? 'border-[#0C3346] bg-[#EBF2F7] text-[#0C3346] font-semibold'
                      : done
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-[#CBD5E1] bg-white text-[#64748B]'
                  }`}
                >
                  <span className="w-5 h-5 rounded-full bg-[#F8FAFC] flex items-center justify-center text-[11px] font-bold tabular-nums shrink-0">
                    {done ? '✓' : item.num}
                  </span>
                  <span className="truncate">{item.title}</span>
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-6 space-y-5">
            {/* Step 1: 4 Entry Methods */}
            {step === 1 && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    {
                      id: 'repo' as const,
                      title: '1. Deploy from Connected Git / Helm / OCI Repo',
                      desc: 'Point Argo CD to Kubernetes YAML, Helm Chart, Kustomize overlay, or Multi-source refs.',
                      Icon: GitBranch,
                    },
                    {
                      id: 'template' as const,
                      title: '2. Deploy from Built-in or Custom CD Template',
                      desc: 'Use one of 14 production-hardened CD templates (REST API, Stateful DB, Rollout, GPU AI, etc.).',
                      Icon: LayoutTemplate,
                    },
                    {
                      id: 'builder' as const,
                      title: '3. Visual Manifest Builder + Commit/PR to Git',
                      desc: 'No manifests yet? Visually configure Workload, HPA, Ingress, Probes, SecretRefs & push PR to Git.',
                      Icon: Sparkles,
                    },
                    {
                      id: 'yaml' as const,
                      title: '4. Paste or Import Raw Argo CD Application YAML',
                      desc: 'Import an existing argoproj.io/v1alpha1 Application manifest and populate fields automatically.',
                      Icon: Upload,
                    },
                  ].map((m) => {
                    const Icon = m.Icon;
                    const active = entryMethod === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setEntryMethod(m.id)}
                        className={`rounded-lg border p-4 text-left transition-colors cursor-pointer ${
                          active
                            ? 'border-[#0C3346] bg-white'
                            : 'border-[#CBD5E1] bg-white hover:border-[#9EB5C9]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <Icon className={`w-4 h-4 ${active ? 'text-[#0C3346]' : 'text-[#64748B]'}`} />
                          <span className="text-xs font-semibold text-[#0C3346]">{m.title}</span>
                        </div>
                        <p className="text-[11px] text-[#64748B] mt-2 leading-relaxed">{m.desc}</p>
                      </button>
                    );
                  })}
                </div>

                {entryMethod === 'yaml' && (
                  <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
                    <div className="text-xs font-semibold text-[#0C3346]">Paste Argo CD Application YAML</div>
                    <textarea
                      rows={8}
                      value={rawArgoYamlInput}
                      onChange={(e) => setRawArgoYamlInput(e.target.value)}
                      placeholder={'apiVersion: argoproj.io/v1alpha1\nkind: Application\nmetadata:\n  name: my-service\nspec:\n  ...'}
                      className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 text-xs font-mono text-[#0C3346]"
                    />
                    {rawYamlParseError && (
                      <div className="text-xs text-rose-700">{rawYamlParseError}</div>
                    )}
                    <button
                      type="button"
                      onClick={handleImportRawArgoYaml}
                      className="px-3 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
                    >
                      Parse YAML & Populate Wizard
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Step 2: General & Isolation */}
            {step === 2 && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">
                      Application Name *
                    </label>
                    <input
                      type="text"
                      value={appName}
                      onChange={(e) => {
                        setAppName(e.target.value);
                        setMicroserviceGroup(e.target.value);
                      }}
                      placeholder="e.g. orders-api"
                      className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
                    />
                    <p className="text-[11px] text-[#64748B] mt-1">
                      Lowercase alphanumeric and hyphens only (RFC 1123 DNS label).
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">
                      Argo CD AppProject *
                    </label>
                    <select
                      value={projectId}
                      onChange={(e) => setProjectId(e.target.value)}
                      className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
                    >
                      {gitops.projects.length === 0 && (
                        <option value="default">default (Argo CD system project)</option>
                      )}
                      {gitops.projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.tenantOrg})
                        </option>
                      ))}
                      {gitops.projects.length > 0 && (
                        <option value="default">default (Argo CD system project)</option>
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">
                      Microservice Group
                    </label>
                    <input
                      type="text"
                      value={microserviceGroup}
                      onChange={(e) => setMicroserviceGroup(e.target.value)}
                      placeholder="e.g. orders-api"
                      className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">
                      Description
                    </label>
                    <input
                      type="text"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Optional application summary"
                      className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
                    />
                  </div>
                </div>

                {/* Labels & Annotations */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                  <div className="rounded-lg border border-[#CBD5E1] bg-white p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#0C3346]">Labels (Optional)</span>
                      <button
                        type="button"
                        onClick={() => setLabels((l) => [...l, { key: '', value: '' }])}
                        className="inline-flex items-center gap-1 text-[11px] text-[#0C3346] hover:underline cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> Add Label
                      </button>
                    </div>
                    {labels.map((lbl, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={lbl.key}
                          onChange={(e) =>
                            setLabels((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item))
                            )
                          }
                          placeholder="key"
                          className="flex-1 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
                        />
                        <input
                          type="text"
                          value={lbl.value}
                          onChange={(e) =>
                            setLabels((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item))
                            )
                          }
                          placeholder="value"
                          className="flex-1 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
                        />
                        <button
                          type="button"
                          onClick={() => setLabels((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="rounded-lg border border-[#CBD5E1] bg-white p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#0C3346]">Annotations (Optional)</span>
                      <button
                        type="button"
                        onClick={() => setAnnotations((a) => [...a, { key: '', value: '' }])}
                        className="inline-flex items-center gap-1 text-[11px] text-[#0C3346] hover:underline cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> Add Annotation
                      </button>
                    </div>
                    {annotations.map((ann, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={ann.key}
                          onChange={(e) =>
                            setAnnotations((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item))
                            )
                          }
                          placeholder="annotation key"
                          className="flex-1 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
                        />
                        <input
                          type="text"
                          value={ann.value}
                          onChange={(e) =>
                            setAnnotations((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item))
                            )
                          }
                          placeholder="value"
                          className="flex-1 rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
                        />
                        <button
                          type="button"
                          onClick={() => setAnnotations((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Step 3: Deployment Source / Template / Visual Builder */}
            {step === 3 && (
              <div className="space-y-5">
                {entryMethod === 'template' && (
                  <div className="space-y-4">
                    <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold text-[#0C3346]">
                            Select Deployment Template ({templates.length} available)
                          </div>
                          <div className="text-[11px] text-[#64748B]">
                            Preview rendered Kubernetes YAML or customize below before committing to your GitOps repo.
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleRenderTemplatePreview()}
                          disabled={!activeTemplate}
                          className="px-3 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] text-xs font-medium text-white cursor-pointer"
                        >
                          Render YAML Preview
                        </button>
                      </div>
                      <select
                        value={selectedTemplateId}
                        onChange={(e) => setSelectedTemplateId(e.target.value)}
                        className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs text-[#0C3346]"
                      >
                        {templates.map((t) => (
                          <option key={t.id} value={t.id}>
                            [{t.category}] {t.name} ({t.workloadType}) · v{t.version}
                          </option>
                        ))}
                      </select>
                      {activeTemplate && (
                        <p className="text-xs text-[#475569]">{activeTemplate.description}</p>
                      )}
                      {templateRenderedYaml && (
                        <pre className="max-h-56 overflow-auto rounded border border-[#16445B] bg-[#082433] p-3 text-[11px] font-mono text-[#D8E6EE]">
                          {templateRenderedYaml}
                        </pre>
                      )}
                    </div>

                    {activeTemplate && (
                      <VisualManifestBuilder
                        key={activeTemplate.id}
                        initialSpec={{
                          ...activeTemplate.spec,
                          name: appName || activeTemplate.spec.name || 'my-app',
                          namespace: namespace || 'default',
                        }}
                        defaultRepoId={singleRepoId}
                        defaultBranch={revision || 'main'}
                        defaultBasePath={pathOrChart || `apps/${appName || 'my-app'}`}
                        onCommitted={(res) => {
                          setSingleRepoId(res.repositoryId);
                          setRevision(res.branch);
                          setPathOrChart(res.basePath);
                          setSourceType(res.outputFormat === 'helm' ? 'HelmGit' : res.outputFormat === 'kustomize' ? 'Kustomize' : 'KubernetesYAML');
                          if (!appName) setAppName(res.appName);
                          setBuilderCommittedNote(
                            `Committed ${res.outputFormat.toUpperCase()} manifests to ${res.branch}:${res.basePath}${res.prUrl ? ` (PR opened)` : ''}. Proceed to Target & Sync.`
                          );
                        }}
                      />
                    )}
                  </div>
                )}

                {entryMethod === 'builder' && (
                  <VisualManifestBuilder
                    initialSpec={{
                      name: appName || 'my-service',
                      namespace: namespace || 'default',
                    }}
                    defaultRepoId={singleRepoId}
                    defaultBranch={revision || 'main'}
                    defaultBasePath={pathOrChart}
                    onCommitted={(res) => {
                      setSingleRepoId(res.repositoryId);
                      setRevision(res.branch);
                      setPathOrChart(res.basePath);
                      setSourceType(res.outputFormat === 'helm' ? 'HelmGit' : res.outputFormat === 'kustomize' ? 'Kustomize' : 'KubernetesYAML');
                      if (!appName) setAppName(res.appName);
                      setBuilderCommittedNote(
                        `Committed ${res.outputFormat.toUpperCase()} manifests to ${res.branch}:${res.basePath}${res.prUrl ? ` (PR opened)` : ''}. Proceed to Target & Sync.`
                      );
                    }}
                  />
                )}

                {(entryMethod === 'template' || entryMethod === 'builder') && builderCommittedNote && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-700 flex items-center justify-between gap-2">
                    <span>{builderCommittedNote}</span>
                    <button
                      type="button"
                      onClick={() => setStep(4)}
                      className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer shrink-0"
                    >
                      Configure Target & Sync →
                    </button>
                  </div>
                )}

                {(entryMethod === 'repo' || entryMethod === 'yaml') && (
                  <>
                    <div>
                      <div className="flex items-center justify-between mb-2.5">
                        <span className="text-xs font-semibold text-[#0C3346]">Select Argo CD Source Type</span>
                        {discoveryRepo && (
                          <button
                            type="button"
                            onClick={() => setDiscoverOpen(true)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346] text-xs font-medium text-[#0C3346] cursor-pointer"
                          >
                            <FolderSearch className="w-3.5 h-3.5" />
                            <span>Auto-Discover Branches & Paths</span>
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                        {SOURCE_OPTIONS.map((opt) => {
                          const Icon = opt.Icon;
                          const active = sourceType === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => handleSelectSourceType(opt.id)}
                              className={`rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                                active
                                  ? 'border-[#0C3346] bg-white'
                                  : 'border-[#CBD5E1] bg-white hover:border-[#9EB5C9]'
                              }`}
                            >
                              <div className="flex items-center gap-2">
                                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#0C3346]' : 'text-[#64748B]'}`} />
                                <span className="text-xs font-semibold text-[#0C3346]">{opt.title}</span>
                              </div>
                              <p className="text-[11px] text-[#64748B] mt-1 leading-relaxed">{opt.subtitle}</p>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {sourceType !== 'MultiSource' ? (
                      <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-4">
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                          <div>
                            <label className="block text-xs font-medium text-[#0F2433] mb-1">
                              Registered Repository *
                            </label>
                            <select
                              value={singleRepoId}
                              onChange={(e) => setSingleRepoId(e.target.value)}
                              className="w-full rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs text-[#0C3346]"
                            >
                              {matchingReposForSource.length === 0 ? (
                                <option value="">
                                  No matching {sourceType === 'HelmRepo' ? 'Helm' : sourceType === 'OciHelm' ? 'OCI' : 'Git'} repo registered
                                </option>
                              ) : (
                                matchingReposForSource.map((r) => (
                                  <option key={r.id} value={r.id}>
                                    {r.name} ({r.type})
                                  </option>
                                ))
                              )}
                            </select>
                          </div>

                          <div>
                            <label className="block text-xs font-medium text-[#0F2433] mb-1">
                              {sourceType === 'HelmRepo' || sourceType === 'OciHelm'
                                ? 'Chart Version / Tag *'
                                : 'Branch, Tag, or Commit *'}
                            </label>
                            <input
                              type="text"
                              value={revision}
                              onChange={(e) => setRevision(e.target.value)}
                              className="w-full rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                            />
                          </div>

                          <div>
                            <label className="block text-xs font-medium text-[#0F2433] mb-1">
                              {sourceType === 'HelmRepo' || sourceType === 'OciHelm'
                                ? 'Chart Name *'
                                : sourceType === 'Kustomize'
                                ? 'Kustomize Overlay Path *'
                                : 'Repository Path *'}
                            </label>
                            <input
                              type="text"
                              value={pathOrChart}
                              onChange={(e) => setPathOrChart(e.target.value)}
                              placeholder={
                                sourceType === 'HelmRepo' || sourceType === 'OciHelm'
                                  ? 'e.g. my-chart'
                                  : 'e.g. manifests/dev'
                              }
                              className="w-full rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                            />
                          </div>
                        </div>

                        {sourceType === 'KubernetesYAML' && (
                          <label className="flex items-center gap-2 text-xs text-[#0F2433] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={directoryRecurse}
                              onChange={(e) => setDirectoryRecurse(e.target.checked)}
                            />
                            <span>Enable directory recursion (scan nested YAML subdirectories)</span>
                          </label>
                        )}

                        {(sourceType === 'HelmGit' || sourceType === 'HelmRepo' || sourceType === 'OciHelm') && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                                Helm Release Name
                              </label>
                              <input
                                type="text"
                                value={releaseName}
                                onChange={(e) => setReleaseName(e.target.value)}
                                placeholder={appName || 'release-name'}
                                className="w-full rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                                Values Files (comma-separated)
                              </label>
                              <input
                                type="text"
                                value={valueFilesText}
                                onChange={(e) => setValueFilesText(e.target.value)}
                                placeholder="values.yaml, values-dev.yaml"
                                className="w-full rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                              />
                            </div>
                            <div className="md:col-span-2">
                              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                                Inline Helm Values Override (YAML, Optional)
                              </label>
                              <textarea
                                rows={3}
                                value={helmValuesYaml}
                                onChange={(e) => setHelmValuesYaml(e.target.value)}
                                placeholder={'replicaCount: 2\nimage:\n  tag: v1.0.1'}
                                className="w-full rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                              />
                            </div>
                            {sourceType === 'HelmGit' && (
                              <label className="flex items-center gap-2 text-xs text-[#0F2433] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={ignoreMissingValues}
                                  onChange={(e) => setIgnoreMissingValues(e.target.checked)}
                                />
                                <span>Ignore missing value files</span>
                              </label>
                            )}
                          </div>
                        )}

                        {sourceType === 'Kustomize' && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                              <label className="block text-xs font-medium text-[#0F2433] mb-1">Name Prefix</label>
                              <input
                                type="text"
                                value={kustomizePrefix}
                                onChange={(e) => setKustomizePrefix(e.target.value)}
                                placeholder="dev-"
                                className="w-full rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-medium text-[#0F2433] mb-1">Name Suffix</label>
                              <input
                                type="text"
                                value={kustomizeSuffix}
                                onChange={(e) => setKustomizeSuffix(e.target.value)}
                                placeholder="-v1"
                                className="w-full rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                              />
                            </div>
                            <div className="md:col-span-2">
                              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                                Image Overrides (one per line: repo=repo:tag)
                              </label>
                              <textarea
                                rows={2}
                                value={kustomizeImagesText}
                                onChange={(e) => setKustomizeImagesText(e.target.value)}
                                placeholder="ghcr.io/org/service=ghcr.io/org/service:v1.0.0"
                                className="w-full rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-3">
                        <div className="flex items-center justify-between">
                          <div>
                            <div className="text-xs font-semibold text-[#0C3346]">
                              Multi-Source Configuration ({multiSources.length} sources)
                            </div>
                            <div className="text-[11px] text-[#64748B]">
                              Define ref alias (e.g. "values") and reference from Helm sources with $values/path/values.yaml.
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setMultiSources((prev) => [
                                ...prev,
                                {
                                  id: createId('ms'),
                                  sourceKind: 'KubernetesYAML',
                                  repoId: firstGitRepo?.id || '',
                                  repoUrl: firstGitRepo?.url || '',
                                  targetRevision: 'main',
                                  path: 'environments/dev',
                                  ref: `src${prev.length + 1}`,
                                },
                              ])
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#0C3346] text-white text-xs font-medium cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" /> Add Source
                          </button>
                        </div>

                        {multiSourceConflicts.length > 0 && (
                          <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 space-y-0.5">
                            {multiSourceConflicts.map((err, i) => (
                              <div key={i}>• {err}</div>
                            ))}
                          </div>
                        )}

                        <div className="space-y-3">
                          {multiSources.map((src, idx) => (
                            <div
                              key={src.id}
                              className="rounded-md border border-[#CBD5E1] bg-[#F4F7FA] p-3.5 space-y-3"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-[#0C3346] tabular-nums">
                                  Source #{idx + 1}
                                </span>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={idx === 0}
                                    onClick={() =>
                                      setMultiSources((prev) => {
                                        const next = [...prev];
                                        [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                        return next;
                                      })
                                    }
                                    className="p-1 text-[#64748B] hover:text-[#0C3346] disabled:opacity-30 cursor-pointer"
                                  >
                                    <ArrowUp className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={idx === multiSources.length - 1}
                                    onClick={() =>
                                      setMultiSources((prev) => {
                                        const next = [...prev];
                                        [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                                        return next;
                                      })
                                    }
                                    className="p-1 text-[#64748B] hover:text-[#0C3346] disabled:opacity-30 cursor-pointer"
                                  >
                                    <ArrowDown className="w-3.5 h-3.5" />
                                  </button>
                                  {multiSources.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setMultiSources((prev) => prev.filter((_, i) => i !== idx))
                                      }
                                      className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              </div>

                              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                                <div>
                                  <label className="block text-[11px] text-[#64748B] mb-1">Source Kind</label>
                                  <select
                                    value={src.sourceKind}
                                    onChange={(e) => {
                                      const kind = e.target.value as GitOpsApplicationSourceItem['sourceKind'];
                                      setMultiSources((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, sourceKind: kind } : item))
                                      );
                                    }}
                                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0C3346]"
                                  >
                                    <option value="KubernetesYAML">Kubernetes YAML</option>
                                    <option value="HelmGit">Helm from Git</option>
                                    <option value="HelmRepo">Helm Repo</option>
                                    <option value="OciHelm">OCI Helm</option>
                                    <option value="Kustomize">Kustomize</option>
                                  </select>
                                </div>
                                <div>
                                  <label className="block text-[11px] text-[#64748B] mb-1">Repository</label>
                                  <select
                                    value={src.repoId}
                                    onChange={(e) => {
                                      const r = gitops.repositories.find((repo) => repo.id === e.target.value);
                                      setMultiSources((prev) =>
                                        prev.map((item, i) =>
                                          i === idx ? { ...item, repoId: e.target.value, repoUrl: r?.url || '' } : item
                                        )
                                      );
                                    }}
                                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0C3346]"
                                  >
                                    {gitops.repositories.map((r) => (
                                      <option key={r.id} value={r.id}>
                                        {r.name} ({r.type})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div>
                                  <label className="block text-[11px] text-[#64748B] mb-1">Revision / Version</label>
                                  <input
                                    type="text"
                                    value={src.targetRevision}
                                    onChange={(e) =>
                                      setMultiSources((prev) =>
                                        prev.map((item, i) =>
                                          i === idx ? { ...item, targetRevision: e.target.value } : item
                                        )
                                      )
                                    }
                                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[11px] text-[#64748B] mb-1">Ref Alias</label>
                                  <input
                                    type="text"
                                    value={src.ref || ''}
                                    onChange={(e) =>
                                      setMultiSources((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, ref: e.target.value } : item))
                                      )
                                    }
                                    placeholder="values"
                                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
                                  />
                                </div>
                                <div className="md:col-span-2">
                                  <label className="block text-[11px] text-[#64748B] mb-1">
                                    {src.sourceKind === 'HelmRepo' || src.sourceKind === 'OciHelm'
                                      ? 'Chart Name'
                                      : 'Repository Path'}
                                  </label>
                                  <input
                                    type="text"
                                    value={
                                      src.sourceKind === 'HelmRepo' || src.sourceKind === 'OciHelm'
                                        ? src.chart || ''
                                        : src.path || ''
                                    }
                                    onChange={(e) =>
                                      setMultiSources((prev) =>
                                        prev.map((item, i) =>
                                          i === idx
                                            ? src.sourceKind === 'HelmRepo' || src.sourceKind === 'OciHelm'
                                              ? { ...item, chart: e.target.value }
                                              : { ...item, path: e.target.value }
                                            : item
                                        )
                                      )
                                    }
                                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
                                  />
                                </div>
                                <div className="md:col-span-2">
                                  <label className="block text-[11px] text-[#64748B] mb-1">
                                    Values Files (supports $values/...)
                                  </label>
                                  <input
                                    type="text"
                                    value={(src.valueFiles || []).join(', ')}
                                    onChange={(e) =>
                                      setMultiSources((prev) =>
                                        prev.map((item, i) =>
                                          i === idx
                                            ? {
                                                ...item,
                                                valueFiles: e.target.value
                                                  .split(',')
                                                  .map((v) => v.trim())
                                                  .filter(Boolean),
                                              }
                                            : item
                                        )
                                      )
                                    }
                                    placeholder="$values/environments/dev/values.yaml"
                                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
                                  />
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Step 4: Target & Sync Policy */}
            {step === 4 && (
              <div className="space-y-5">
                <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-[#0C3346]">Target Environment & Cluster</div>
                      <div className="text-[11px] text-[#64748B]">
                        Deploy to a single environment or fan out across multiple configured environments.
                      </div>
                    </div>
                    {gitops.environments.length > 1 && (
                      <label className="flex items-center gap-2 text-xs font-medium text-[#0C3346] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={multiEnvEnabled}
                          onChange={(e) => setMultiEnvEnabled(e.target.checked)}
                        />
                        <span>Multi-Environment Creation</span>
                      </label>
                    )}
                  </div>

                  {!multiEnvEnabled ? (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div>
                        <label className="block text-xs font-medium text-[#0F2433] mb-1">
                          Logical Environment
                        </label>
                        <select
                          value={selectedEnvId}
                          onChange={(e) => {
                            const env = gitops.environments.find((ev) => ev.id === e.target.value);
                            setSelectedEnvId(e.target.value);
                            if (env?.clusterBindings[0]) {
                              setSelectedClusterId(env.clusterBindings[0].clusterId);
                              setNamespace(
                                env.clusterBindings[0].namespace || env.defaultNamespace || 'default'
                              );
                            }
                          }}
                          className="w-full rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs text-[#0C3346]"
                        >
                          {gitops.environments.map((e) => (
                            <option key={e.id} value={e.id}>
                              {e.name} ({e.type})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-[#0F2433] mb-1">
                          Kubernetes Cluster
                        </label>
                        <select
                          value={selectedClusterId}
                          onChange={(e) => setSelectedClusterId(e.target.value)}
                          className="w-full rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs text-[#0C3346]"
                        >
                          {gitops.clusters.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} ({c.distribution})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-[#0F2433] mb-1">
                          Target Namespace
                        </label>
                        <input
                          type="text"
                          value={namespace}
                          onChange={(e) => setNamespace(e.target.value)}
                          placeholder="default"
                          className="w-full rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs font-mono text-[#0C3346]"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {multiEnvTargets.map((row, idx) => {
                        const envObj = gitops.environments.find((e) => e.id === row.environmentId);
                        return (
                          <div
                            key={row.environmentId}
                            className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center rounded border border-[#CBD5E1] bg-[#F4F7FA] p-2.5"
                          >
                            <label className="md:col-span-3 flex items-center gap-2 text-xs font-medium text-[#0C3346] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={row.enabled}
                                onChange={(e) =>
                                  setMultiEnvTargets((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, enabled: e.target.checked } : item
                                    )
                                  )
                                }
                              />
                              <span>{envObj?.name}</span>
                            </label>
                            <div className="md:col-span-5">
                              <select
                                disabled={!row.enabled}
                                value={row.clusterId}
                                onChange={(e) =>
                                  setMultiEnvTargets((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, clusterId: e.target.value } : item
                                    )
                                  )
                                }
                                className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0C3346] disabled:opacity-50"
                              >
                                {gitops.clusters.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name} ({c.distribution})
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="md:col-span-4">
                              <input
                                type="text"
                                disabled={!row.enabled}
                                value={row.namespace}
                                onChange={(e) =>
                                  setMultiEnvTargets((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, namespace: e.target.value } : item
                                    )
                                  )
                                }
                                placeholder="namespace"
                                className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-xs font-mono text-[#0C3346] disabled:opacity-50"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {envPolicy && !multiEnvEnabled && (
                    <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3.5 py-2.5 text-[11px] text-[#475569] flex flex-wrap items-center gap-3">
                      <span className="font-semibold text-[#0C3346]">Active Environment Policy:</span>
                      <span>Sync: {envPolicy.syncMode}</span>
                      {envPolicy.requireManualApproval && (
                        <span className="text-amber-700">
                          Manual Approval Required ({envPolicy.minApprovals} approver)
                        </span>
                      )}
                      {envPolicy.requireSonarQubeQG && <span>SonarQube QG Enforced</span>}
                      {envPolicy.requireImmutableDigests && <span>Immutable @sha256 Digest Required</span>}
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">
                      Container Registry ImagePullSecret (Optional)
                    </label>
                    <select
                      value={containerRegistryId}
                      onChange={(e) => setContainerRegistryId(e.target.value)}
                      className="w-full md:w-1/2 rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 text-xs text-[#0C3346]"
                    >
                      <option value="">None (Public Images)</option>
                      {gitops.containerRegistries.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} · Secret: {r.imagePullSecretName}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Sync Policy */}
                <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-4">
                  <div className="text-xs font-semibold text-[#0C3346]">Sync Policy & Reconciliation Strategy</div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <label
                      className={`flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer ${
                        syncPolicy.mode === 'Manual'
                          ? 'border-[#0C3346] bg-white'
                          : 'border-[#CBD5E1] bg-[#F4F7FA]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="syncMode"
                        checked={syncPolicy.mode === 'Manual'}
                        onChange={() =>
                          setSyncPolicy((prev) => ({
                            ...prev,
                            mode: 'Manual',
                            autoPrune: false,
                            selfHeal: false,
                          }))
                        }
                        className="mt-0.5"
                      />
                      <div>
                        <div className="text-xs font-semibold text-[#0C3346]">Manual Sync</div>
                        <div className="text-[11px] text-[#64748B] mt-0.5">
                          Argo CD flags OutOfSync drift; operator or promotion triggers sync explicitly.
                        </div>
                      </div>
                    </label>

                    <label
                      className={`flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer ${
                        syncPolicy.mode === 'Automatic'
                          ? 'border-[#0C3346] bg-white'
                          : 'border-[#CBD5E1] bg-[#F4F7FA]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="syncMode"
                        checked={syncPolicy.mode === 'Automatic'}
                        onChange={() =>
                          setSyncPolicy((prev) => ({
                            ...DEFAULT_AUTO_SYNC_POLICY,
                            syncOptions: prev.syncOptions,
                          }))
                        }
                        className="mt-0.5"
                      />
                      <div>
                        <div className="text-xs font-semibold text-[#0C3346]">Automatic Sync</div>
                        <div className="text-[11px] text-[#64748B] mt-0.5">
                          Continuously reconciles Git changes into the target Kubernetes cluster.
                        </div>
                      </div>
                    </label>
                  </div>

                  {syncPolicy.mode === 'Automatic' && (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
                      <label className="flex items-center gap-2 text-xs text-[#0F2433] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={syncPolicy.autoPrune}
                          onChange={(e) => setSyncPolicy((p) => ({ ...p, autoPrune: e.target.checked }))}
                        />
                        <span>Auto Prune (delete removed resources)</span>
                      </label>
                      <label className="flex items-center gap-2 text-xs text-[#0F2433] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={syncPolicy.selfHeal}
                          onChange={(e) => setSyncPolicy((p) => ({ ...p, selfHeal: e.target.checked }))}
                        />
                        <span>Self Heal (revert out-of-band drift)</span>
                      </label>
                      <label className="flex items-center gap-2 text-xs text-amber-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={syncPolicy.allowEmpty}
                          onChange={(e) => setSyncPolicy((p) => ({ ...p, allowEmpty: e.target.checked }))}
                        />
                        <span>Allow Empty (destructive risk)</span>
                      </label>
                    </div>
                  )}

                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setShowAdvancedSync((v) => !v)}
                        className="text-xs font-medium text-[#0C3346] hover:underline cursor-pointer"
                      >
                        {showAdvancedSync ? 'Hide Advanced Sync Options' : 'Configure Advanced Sync Options (CreateNamespace, PruneLast, Retry...)'}
                      </button>
                      <span className="text-[11px] font-mono text-[#64748B]">
                        {[
                          syncPolicy.syncOptions.createNamespace && 'CreateNamespace',
                          syncPolicy.syncOptions.pruneLast && 'PruneLast',
                          syncPolicy.syncOptions.serverSideApply && 'ServerSideApply',
                          syncPolicy.syncOptions.applyOutOfSyncOnly && 'ApplyOutOfSyncOnly',
                        ]
                          .filter(Boolean)
                          .join(' · ') || 'No extra syncOptions'}
                      </span>
                    </div>

                    {showAdvancedSync && (
                      <div className="mt-3 pt-3 border-t border-[#CBD5E1] space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs text-[#0F2433]">
                          {[
                            { key: 'createNamespace', label: 'Create Namespace (CreateNamespace=true)' },
                            { key: 'serverSideApply', label: 'Server-Side Apply' },
                            { key: 'applyOutOfSyncOnly', label: 'Apply Out of Sync Only' },
                            { key: 'pruneLast', label: 'Prune Last (PruneLast=true)' },
                            { key: 'respectIgnoreDifferences', label: 'Respect Ignore Differences' },
                            { key: 'skipDryRunOnMissingResource', label: 'Skip Dry Run on Missing Resource' },
                            { key: 'force', label: 'Force (--force)' },
                            { key: 'replace', label: 'Replace (kubectl replace)' },
                          ].map((opt) => (
                            <label key={opt.key} className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={
                                  syncPolicy.syncOptions[
                                    opt.key as keyof typeof syncPolicy.syncOptions
                                  ] as boolean
                                }
                                onChange={(e) =>
                                  setSyncPolicy((prev) => ({
                                    ...prev,
                                    syncOptions: {
                                      ...prev.syncOptions,
                                      [opt.key]: e.target.checked,
                                    },
                                  }))
                                }
                              />
                              <span>{opt.label}</span>
                            </label>
                          ))}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-[#DCE4EC] text-xs text-[#0F2433]">
                          <div>
                            <label className="block text-[11px] text-[#64748B] mb-1">
                              Prune Propagation Policy
                            </label>
                            <select
                              value={syncPolicy.syncOptions.prunePropagationPolicy || 'foreground'}
                              onChange={(e) =>
                                setSyncPolicy((prev) => ({
                                  ...prev,
                                  syncOptions: {
                                    ...prev.syncOptions,
                                    prunePropagationPolicy: e.target.value as
                                      | 'foreground'
                                      | 'background'
                                      | 'orphan',
                                  },
                                }))
                              }
                              className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs text-[#0C3346]"
                            >
                              <option value="foreground">foreground</option>
                              <option value="background">background</option>
                              <option value="orphan">orphan</option>
                            </select>
                          </div>

                          <label className="flex items-center gap-2 cursor-pointer pt-4">
                            <input
                              type="checkbox"
                              checked={Boolean(syncPolicy.retry?.enabled)}
                              onChange={(e) =>
                                setSyncPolicy((prev) => ({
                                  ...prev,
                                  retry: {
                                    enabled: e.target.checked,
                                    limit: prev.retry?.limit || 5,
                                    backoffDuration: prev.retry?.backoffDuration || '5s',
                                    backoffFactor: prev.retry?.backoffFactor || 2,
                                    maxDuration: prev.retry?.maxDuration || '3m',
                                  },
                                }))
                              }
                            />
                            <span>Enable Retry on Sync Failure</span>
                          </label>

                          {syncPolicy.retry?.enabled && (
                            <div>
                              <label className="block text-[11px] text-[#64748B] mb-1">Retry Limit</label>
                              <input
                                type="number"
                                min={1}
                                max={20}
                                value={syncPolicy.retry.limit}
                                onChange={(e) =>
                                  setSyncPolicy((prev) => ({
                                    ...prev,
                                    retry: {
                                      enabled: true,
                                      limit: Number(e.target.value) || 5,
                                      backoffDuration: prev.retry?.backoffDuration || '5s',
                                      backoffFactor: prev.retry?.backoffFactor || 2,
                                      maxDuration: prev.retry?.maxDuration || '3m',
                                    },
                                  }))
                                }
                                className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-xs font-mono text-[#0C3346]"
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Step 5: Dry-Run Review & YAML */}
            {step === 5 && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3 rounded-lg border border-[#CBD5E1] bg-white p-4 text-xs">
                  <div>
                    <div className="text-[#64748B]">Application</div>
                    <div className="font-semibold text-[#0C3346] mt-0.5">
                      {multiEnvEnabled ? `${appName || 'app'}-<env>` : appName || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#64748B]">AppProject</div>
                    <div className="font-semibold text-[#0C3346] mt-0.5">{activeProjectLabel}</div>
                  </div>
                  <div>
                    <div className="text-[#64748B]">Deployment Source</div>
                    <div className="font-semibold text-[#0C3346] mt-0.5">{sourceType}</div>
                  </div>
                  <div>
                    <div className="text-[#64748B]">Sync Policy</div>
                    <div className="font-semibold text-[#0C3346] mt-0.5">
                      {syncPolicy.mode}
                      {syncPolicy.mode === 'Automatic' && syncPolicy.selfHeal ? ' · Self-Heal' : ''}
                    </div>
                  </div>
                </div>

                {validationMessage && (
                  <div
                    className={`rounded-lg border px-4 py-3 text-xs flex items-start gap-2.5 ${
                      validationMessage.ok
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        : 'border-rose-200 bg-rose-50 text-rose-700'
                    }`}
                  >
                    {validationMessage.ok ? (
                      <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                    )}
                    <div className="space-y-1">
                      {validationMessage.lines.map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[#CBD5E1] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-mono text-[#0F2433]">
                      argocd-application.yaml (argoproj.io/v1alpha1)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleValidateConfig}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0C3346] cursor-pointer"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>Validate Dry Run</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(generatedArgoYaml);
                          setCopiedYaml(true);
                          setTimeout(() => setCopiedYaml(false), 1600);
                        }}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>{copiedYaml ? 'Copied' : 'Copy YAML'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          downloadTextFile(`${appName || 'application'}-argocd.yaml`, generatedArgoYaml, 'text/yaml')
                        }
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download</span>
                      </button>
                    </div>
                  </div>
                  <pre className="p-4 text-xs font-mono text-[#0F2433] overflow-x-auto max-h-72 leading-5">
                    {generatedArgoYaml}
                  </pre>
                </div>
              </div>
            )}
          </div>

          <div className="px-6 py-4 border-t border-[#CBD5E1] bg-white flex items-center justify-between gap-3 shrink-0">
            <button
              type="button"
              onClick={() => (step > 1 ? setStep((step - 1) as 1 | 2 | 3 | 4 | 5) : onClose())}
              className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] text-xs font-medium text-[#0F2433] hover:text-[#0C3346] cursor-pointer"
            >
              {step > 1 ? 'Back' : 'Cancel'}
            </button>

            <div className="flex items-center gap-2.5">
              {step < 5 ? (
                <button
                  type="button"
                  onClick={() => setStep((step + 1) as 1 | 2 | 3 | 4 | 5)}
                  className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
                >
                  Continue
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleCreate}
                  className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
                >
                  {multiEnvEnabled ? 'Deploy Multi-Env Applications' : 'Deploy to Tenant Argo CD'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <RepoDiscoveryDrawer
        open={discoverOpen}
        repository={discoveryRepo}
        onClose={() => setDiscoverOpen(false)}
        onSelectPath={(sel) => {
          setSingleRepoId(sel.repoId);
          setRevision(sel.ref);
          setPathOrChart(sel.path);
          setSourceType(sel.sourceKind);
          setDiscoverOpen(false);
        }}
      />
    </>
  );
};
