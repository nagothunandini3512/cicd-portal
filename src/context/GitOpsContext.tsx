import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  CiToCdLink,
  GitOpsAppProject,
  GitOpsApplication,
  GitOpsApplicationSet,
  GitOpsAuditCategory,
  GitOpsAuditLog,
  GitOpsCluster,
  GitOpsContainerRegistry,
  GitOpsDeploymentRecord,
  GitOpsEnvironment,
  GitOpsRepository,
  GitOpsState,
} from '../types/gitops';
import {
  argoCdApiService,
  credentialVaultService,
  gitopsStorageService,
  projectAuthService,
} from '../services/gitops/gitopsServices';
import { cdApi } from '../services/gitops/cdApi';
import { useApp } from './AppContext';
import { useAuth } from './AuthContext';
import { apiRequest } from '../services/apiClient';
import { createId } from '../utils/formatters';

interface GitOpsContextValue {
  gitops: GitOpsState;
  refreshGitOpsData: () => Promise<void>;
  // Repositories
  upsertRepository: (
    repo: Omit<GitOpsRepository, 'createdAt' | 'updatedAt'> & {
      rawSecretInput?: string;
      username?: string;
    }
  ) => GitOpsRepository;
  testRepositoryConnection: typeof argoCdApiService.testRepositoryConnection;
  refreshRepository: (repoId: string) => void;
  deleteRepository: (repoId: string) => void;

  // Clusters
  upsertCluster: (
    cluster: Omit<GitOpsCluster, 'createdAt' | 'updatedAt'> & {
      bearerToken?: string;
      kubeconfigYaml?: string;
      caCertificate?: string;
    }
  ) => GitOpsCluster;
  validateClusterChecks: typeof argoCdApiService.validateClusterEndpoint;
  recheckCluster: (clusterId: string) => void;
  deleteCluster: (clusterId: string) => void;

  // Environments
  upsertEnvironment: (
    env: Omit<GitOpsEnvironment, 'createdAt' | 'updatedAt'>
  ) => GitOpsEnvironment;
  deleteEnvironment: (envId: string) => void;

  // Applications
  createApplications: (apps: GitOpsApplication[]) => { created: GitOpsApplication[]; blockedReasons: string[] };
  updateApplication: (app: GitOpsApplication) => void;
  syncApplication: (
    appId: string,
    opts?: { prune?: boolean; dryRun?: boolean; revision?: string }
  ) => void;
  refreshApplication: (appId: string, hard?: boolean) => void;
  rollbackApplication: (appId: string, historyId: string) => void;
  deleteApplication: (appId: string, cascade: boolean) => void;

  // ApplicationSets
  upsertApplicationSet: (appSet: GitOpsApplicationSet, generateChildApps?: boolean) => void;
  deleteApplicationSet: (appSetId: string, cascadeApps?: boolean) => void;

  // Projects & Tenant Isolation
  upsertProject: (project: GitOpsAppProject) => void;
  deleteProject: (projectId: string) => void;

  // Container Registries (separate from Git/Helm/Cluster creds)
  upsertContainerRegistry: (
    reg: GitOpsContainerRegistry & { rawSecretInput?: string }
  ) => void;
  deleteContainerRegistry: (regId: string) => void;

  // Additive CI-to-CD Linking
  upsertCiToCdLink: (link: CiToCdLink) => void;
  deleteCiToCdLink: (linkId: string) => void;
  triggerCiToCdPromotion: (linkId: string, newTag?: string) => void;

  // Audit & Reset
  recordBlockedSecurityAudit: (action: string, target: string, details: string, projectId?: string) => void;
  resetGitOpsState: () => void;
}

const GitOpsContext = createContext<GitOpsContextValue | null>(null);

export const GitOpsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, hasActiveSubscription } = useAuth();
  const [gitops, setGitops] = useState<GitOpsState>(() => gitopsStorageService.load());
  const { addToast } = useApp();

  const actorName = user?.full_name || user?.username || 'Tenant User';

  const makeAudit = useCallback(
    (
      category: GitOpsAuditCategory,
      action: string,
      target: string,
      details: string,
      outcome: GitOpsAuditLog['outcome'] = 'Allowed',
      projectId?: string
    ): GitOpsAuditLog => ({
      id: createId('aud'),
      timestamp: new Date().toISOString(),
      actor: actorName,
      category,
      action,
      target,
      projectId,
      outcome,
      details,
    }),
    [actorName]
  );

  const refreshGitOpsData = useCallback(async () => {
    if (!hasActiveSubscription || !user) {
      setGitops(gitopsStorageService.load());
      return;
    }

    try {
      const [
        repositories,
        clusters,
        environments,
        projects,
        applications,
        applicationSets,
        deployments,
        ciToCdLinks,
        auditLogs,
        registries,
      ] = await Promise.all([
        apiRequest<GitOpsRepository[]>('/api/gitops/repositories'),
        apiRequest<GitOpsCluster[]>('/api/gitops/clusters'),
        apiRequest<GitOpsEnvironment[]>('/api/gitops/environments'),
        apiRequest<GitOpsAppProject[]>('/api/gitops/projects'),
        apiRequest<GitOpsApplication[]>('/api/gitops/applications'),
        apiRequest<GitOpsApplicationSet[]>('/api/gitops/applicationsets'),
        apiRequest<GitOpsDeploymentRecord[]>('/api/gitops/history'),
        apiRequest<CiToCdLink[]>('/api/gitops/ci-cd-links'),
        apiRequest<GitOpsAuditLog[]>('/api/gitops/audit-logs'),
        cdApi.listRegistries().catch(() => []),
      ]);

      setGitops((prev) => ({
        ...prev,
        mode: 'argo-cd-control-plane',
        controlPlaneClusterName: 'tenant-argocd-namespace',
        projects: projects || [],
        repositories: (repositories || []).map((r) => ({
          ...r,
          updatedAt: r.updatedAt || r.createdAt || new Date().toISOString(),
          lastCheckedAt: r.lastCheckedAt || r.createdAt || new Date().toISOString(),
        })),
        clusters: (clusters || []).map((c) => ({
          ...c,
          allowedNamespaces: c.allowedNamespaces || [],
          updatedAt: c.updatedAt || c.createdAt || new Date().toISOString(),
          lastCheckedAt: c.lastCheckedAt || c.createdAt || new Date().toISOString(),
          kubernetesVersion: c.kubernetesVersion || 'v1.30',
          authModeLabel: c.authModeLabel || 'Encrypted Vault Credential',
          leastPrivilegeServiceAccount:
            c.leastPrivilegeServiceAccount || 'argocd-central-deployer',
          connectionMethod: c.connectionMethod || 'ApiCredentials',
          tlsVerify: c.tlsVerify ?? true,
          hasCaCertificate: c.hasCaCertificate ?? false,
          validationChecks: c.validationChecks || {
            connectivity: c.connectionStatus === 'Connected' ? 'Passed' : 'Pending',
            authentication: c.connectionStatus === 'Connected' ? 'Passed' : 'Pending',
            permissions: c.connectionStatus === 'Connected' ? 'Passed' : 'Pending',
            checkedAt: c.createdAt || new Date().toISOString(),
            message: c.lastError || 'Registered in tenant Argo CD',
          },
        })),
        environments: (environments || []).map((e) => ({
          ...e,
          description: e.description || '',
          clusterBindings: e.clusterBindings || [],
          createdAt: e.createdAt || new Date().toISOString(),
          updatedAt: e.updatedAt || new Date().toISOString(),
        })),
        applications: (applications || []).map((a) => ({
          ...a,
          microserviceGroup: a.microserviceGroup || a.name,
          description: a.description || '',
          labels: a.labels || [],
          annotations: a.annotations || [],
          sources: a.sources || [],
          resources: a.resources || [],
          events: a.events || [],
          podLogs: a.podLogs || {},
          history: a.history || [],
          currentRevision: a.currentRevision || a.targetRevision || 'HEAD',
          targetRevision: a.targetRevision || 'HEAD',
          createdAt: a.createdAt || new Date().toISOString(),
          updatedAt: a.updatedAt || a.createdAt || new Date().toISOString(),
        })),
        applicationSets: applicationSets || [],
        containerRegistries: (registries || []).map((reg: any) => ({
          id: reg.id,
          name: reg.name,
          registryUrl: reg.registryUrl,
          projectId: reg.projectId || 'default',
          imagePullSecretName: reg.imagePullSecretName || 'registry-pull-secret',
          authType:
            reg.reusedFromPlatform
              ? 'ReusedCIConnector'
              : reg.authType === 'Token'
              ? 'Token'
              : 'UsernamePassword',
          reusedConnectorId: reg.toolInstanceId,
          maskedSecretPreview: reg.reusedFromPlatform ? 'Platform Connector' : '••••••••',
          status: reg.status === 'Connected' || reg.status === 'ACTIVE' || reg.status === 'Configured' ? 'Connected' : 'Unverified',
          lastVerifiedAt: reg.lastVerifiedAt || reg.createdAt || new Date().toISOString(),
        })),
        ciToCdLinks: ciToCdLinks || [],
        deployments: deployments || [],
        auditLogs: auditLogs || [],
      }));
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'GitOps State Sync Failed',
        description: err?.message || 'Unable to load GitOps resources from tenant Argo CD API.',
      });
    }
  }, [addToast, hasActiveSubscription, user]);

  useEffect(() => {
    void refreshGitOpsData();
  }, [refreshGitOpsData]);

  const recordBlockedSecurityAudit = useCallback(
    (action: string, target: string, details: string, projectId?: string) => {
      const entry = makeAudit('Security', action, target, details, 'Blocked', projectId);
      setGitops((prev) => ({
        ...prev,
        auditLogs: [entry, ...prev.auditLogs].slice(0, 100),
      }));
    },
    [makeAudit]
  );

  // Repositories
  const upsertRepository = useCallback(
    (
      repoInput: Omit<GitOpsRepository, 'createdAt' | 'updatedAt'> & {
        rawSecretInput?: string;
        username?: string;
      }
    ): GitOpsRepository => {
      const nowIso = new Date().toISOString();
      const { rawSecretInput, username, ...rest } = repoInput;
      const existing = gitops.repositories.find((r) => r.id === rest.id);
      const masked =
        rest.authMethod === 'Public'
          ? undefined
          : rawSecretInput?.trim()
          ? credentialVaultService.maskSecret(
              rawSecretInput,
              rest.authMethod === 'GitHubApp'
                ? `App #${rest.githubAppMeta?.appId || 'app'} · `
                : rest.authMethod === 'SSHKey'
                ? 'ssh-key '
                : ''
            )
          : rest.maskedSecretPreview || existing?.maskedSecretPreview || '••••••••';

      const saved: GitOpsRepository = {
        ...rest,
        maskedSecretPreview: masked,
        createdAt: existing?.createdAt || nowIso,
        updatedAt: nowIso,
      };

      setGitops((prev) => ({
        ...prev,
        repositories: existing
          ? prev.repositories.map((r) => (r.id === saved.id ? saved : r))
          : [saved, ...prev.repositories],
      }));

      void apiRequest<GitOpsRepository>('/api/gitops/repositories', {
        method: 'POST',
        body: JSON.stringify({
          id: existing ? existing.id : undefined,
          name: saved.name,
          type: saved.type,
          url: saved.url,
          authMethod: saved.authMethod,
          associatedProjectId: saved.associatedProjectId || 'default',
          username: username || undefined,
          rawSecretInput: rawSecretInput || undefined,
          githubAppMeta: saved.githubAppMeta || undefined,
          credentialRefId: saved.credentialRefId || undefined,
          tlsSkipVerify: false,
        }),
      })
        .then((backendRepo) => {
          setGitops((prev) => ({
            ...prev,
            repositories: prev.repositories.map((r) =>
              r.id === saved.id
                ? {
                    ...saved,
                    ...backendRepo,
                    maskedSecretPreview: saved.maskedSecretPreview,
                    updatedAt: backendRepo.createdAt || nowIso,
                  }
                : r
            ),
          }));
          addToast({
            type: 'success',
            title: existing ? 'Repository Updated' : 'Repository Connected',
            description: `${backendRepo.name} (${backendRepo.type}) registered with tenant Argo CD.`,
          });
        })
        .catch((err: any) => {
          setGitops((prev) => ({
            ...prev,
            repositories: existing
              ? prev.repositories
              : prev.repositories.filter((r) => r.id !== saved.id),
          }));
          addToast({
            type: 'error',
            title: 'Repository Registration Failed',
            description: err?.message || 'Failed to register repository in tenant Argo CD.',
          });
        });

      return saved;
    },
    [addToast, gitops.repositories]
  );

  const refreshRepository = useCallback(
    (repoId: string) => {
      const repo = gitops.repositories.find((r) => r.id === repoId);
      if (!repo) return;
      void argoCdApiService
        .testRepositoryConnection({
          url: repo.url,
          type: repo.type,
          authMethod: repo.authMethod,
          githubAppId: repo.githubAppMeta?.appId,
          githubInstallationId: repo.githubAppMeta?.installationId,
          reusedCredentialId: repo.credentialRefId,
        })
        .then((check) => {
          const nowIso = new Date().toISOString();
          setGitops((prev) => ({
            ...prev,
            repositories: prev.repositories.map((r) =>
              r.id === repoId
                ? {
                    ...r,
                    connectionStatus: check.ok ? 'Connected' : 'Failed',
                    lastCheckedAt: nowIso,
                    lastCheckMessage: check.message,
                    updatedAt: nowIso,
                  }
                : r
            ),
          }));
          addToast({
            type: check.ok ? 'info' : 'error',
            title: check.ok ? 'Repository Refreshed' : 'Repository Check Failed',
            description: `${repo.name}: ${check.message}`,
          });
        });
    },
    [addToast, gitops.repositories]
  );

  const deleteRepository = useCallback(
    (repoId: string) => {
      const target = gitops.repositories.find((r) => r.id === repoId);
      if (!target) return;
      const inUse = gitops.applications.filter((a) =>
        a.sources.some((s) => s.repoId === repoId)
      );
      if (inUse.length > 0) {
        addToast({
          type: 'warning',
          title: 'Repository In Use',
          description: `${target.name} is referenced by ${inUse.length} active application(s). Update or remove them first.`,
        });
        return;
      }

      void apiRequest(`/api/gitops/repositories/${repoId}`, { method: 'DELETE' })
        .then(() => {
          setGitops((prev) => ({
            ...prev,
            repositories: prev.repositories.filter((r) => r.id !== repoId),
          }));
          addToast({ type: 'info', title: 'Repository Removed', description: target.name });
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Repository Delete Failed',
            description: err?.message || 'Unable to remove repository from tenant Argo CD.',
          });
        });
    },
    [addToast, gitops.applications, gitops.repositories]
  );

  // Clusters
  const upsertCluster = useCallback(
    (
      clusterInput: Omit<GitOpsCluster, 'createdAt' | 'updatedAt'> & {
        bearerToken?: string;
        kubeconfigYaml?: string;
        caCertificate?: string;
      }
    ): GitOpsCluster => {
      const nowIso = new Date().toISOString();
      const { bearerToken, kubeconfigYaml, caCertificate, ...rest } = clusterInput;
      const existing = gitops.clusters.find((c) => c.id === rest.id);
      const saved: GitOpsCluster = {
        ...rest,
        createdAt: existing?.createdAt || nowIso,
        updatedAt: nowIso,
      };

      setGitops((prev) => ({
        ...prev,
        clusters: existing
          ? prev.clusters.map((c) => (c.id === saved.id ? saved : c))
          : [saved, ...prev.clusters],
      }));

      void apiRequest<GitOpsCluster>('/api/gitops/clusters', {
        method: 'POST',
        body: JSON.stringify({
          id: existing ? existing.id : undefined,
          name: saved.name,
          distribution: saved.distribution,
          description: saved.description || '',
          apiEndpoint: saved.apiEndpoint,
          connectionMethod: saved.connectionMethod,
          selectedContext: saved.selectedContext || undefined,
          allowedNamespaces: saved.allowedNamespaces,
          tlsVerify: saved.tlsVerify,
          caCertificate: caCertificate || undefined,
          bearerToken: bearerToken || undefined,
          kubeconfigYaml: kubeconfigYaml || undefined,
          leastPrivilegeServiceAccount:
            saved.leastPrivilegeServiceAccount || 'argocd-central-deployer',
          config: {
            kubernetesVersion: saved.kubernetesVersion,
            hasCaCertificate: saved.hasCaCertificate,
            caFingerprint: saved.caFingerprint,
            authModeLabel: saved.authModeLabel,
          },
        }),
      })
        .then((backendCluster) => {
          setGitops((prev) => ({
            ...prev,
            clusters: prev.clusters.map((c) =>
              c.id === saved.id ? { ...saved, ...backendCluster } : c
            ),
          }));
          addToast({
            type: backendCluster.connectionStatus === 'Connected' ? 'success' : 'warning',
            title: existing ? 'Cluster Updated' : 'Cluster Registered',
            description: `${backendCluster.name} (${backendCluster.distribution}) registered in tenant Argo CD.`,
          });
        })
        .catch((err: any) => {
          setGitops((prev) => ({
            ...prev,
            clusters: existing
              ? prev.clusters
              : prev.clusters.filter((c) => c.id !== saved.id),
          }));
          addToast({
            type: 'error',
            title: 'Cluster Registration Failed',
            description: err?.message || 'Unable to register cluster with tenant Argo CD.',
          });
        });

      return saved;
    },
    [addToast, gitops.clusters]
  );

  const recheckCluster = useCallback(
    (clusterId: string) => {
      const cl = gitops.clusters.find((c) => c.id === clusterId);
      if (!cl) return;
      void refreshGitOpsData().then(() => {
        addToast({
          type: 'info',
          title: 'Cluster Status Refreshed',
          description: `Fetched latest status for ${cl.name} from tenant Argo CD.`,
        });
      });
    },
    [addToast, gitops.clusters, refreshGitOpsData]
  );

  const deleteCluster = useCallback(
    (clusterId: string) => {
      const target = gitops.clusters.find((c) => c.id === clusterId);
      if (!target) return;
      const inUse = gitops.applications.filter((a) => a.clusterId === clusterId);
      if (inUse.length > 0) {
        addToast({
          type: 'warning',
          title: 'Cluster Has Active Applications',
          description: `${target.name} hosts ${inUse.length} GitOps application(s). Remove applications before deregistering.`,
        });
        return;
      }

      void apiRequest(`/api/gitops/clusters/${clusterId}`, { method: 'DELETE' })
        .then(() => {
          setGitops((prev) => ({
            ...prev,
            clusters: prev.clusters.filter((c) => c.id !== clusterId),
            environments: prev.environments.map((env) => ({
              ...env,
              clusterBindings: env.clusterBindings.filter((b) => b.clusterId !== clusterId),
            })),
          }));
          addToast({ type: 'info', title: 'Cluster Deregistered', description: target.name });
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Cluster Deregistration Failed',
            description: err?.message || 'Failed to remove cluster from tenant Argo CD.',
          });
        });
    },
    [addToast, gitops.applications, gitops.clusters]
  );

  // Environments
  const upsertEnvironment = useCallback(
    (envInput: Omit<GitOpsEnvironment, 'createdAt' | 'updatedAt'>): GitOpsEnvironment => {
      const nowIso = new Date().toISOString();
      const existing = gitops.environments.find((e) => e.id === envInput.id);
      const saved: GitOpsEnvironment = {
        ...envInput,
        createdAt: existing?.createdAt || nowIso,
        updatedAt: nowIso,
      };
      setGitops((prev) => ({
        ...prev,
        environments: existing
          ? prev.environments.map((e) => (e.id === saved.id ? saved : e))
          : [...prev.environments, saved],
      }));

      void apiRequest<GitOpsEnvironment>('/api/gitops/environments', {
        method: 'POST',
        body: JSON.stringify({
          id: existing ? existing.id : undefined,
          name: saved.name,
          type: saved.type,
          customTypeName: saved.customTypeName || undefined,
          description: saved.description || '',
          projectId: saved.projectId || 'default',
          clusterBindings: saved.clusterBindings,
          defaultNamespace: saved.defaultNamespace || undefined,
          defaultSyncPolicy: saved.defaultSyncPolicy || undefined,
        }),
      })
        .then((backendEnv) => {
          setGitops((prev) => ({
            ...prev,
            environments: prev.environments.map((e) =>
              e.id === saved.id ? { ...saved, ...backendEnv } : e
            ),
          }));
          addToast({
            type: 'success',
            title: existing ? 'Environment Updated' : 'Environment Created',
            description: `${saved.name} (${saved.clusterBindings.length} cluster binding${saved.clusterBindings.length === 1 ? '' : 's'})`,
          });
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Environment Save Failed',
            description: err?.message || 'Unable to save GitOps environment.',
          });
        });

      return saved;
    },
    [addToast, gitops.environments]
  );

  const deleteEnvironment = useCallback(
    (envId: string) => {
      const target = gitops.environments.find((e) => e.id === envId);
      if (!target) return;
      const inUse = gitops.applications.filter((a) => a.environmentId === envId);
      if (inUse.length > 0) {
        addToast({
          type: 'warning',
          title: 'Environment Has Applications',
          description: `Delete or reassign the ${inUse.length} application(s) in ${target.name} first.`,
        });
        return;
      }
      void cdApi
        .deleteEnvironment(envId)
        .then(() => {
          setGitops((prev) => ({
            ...prev,
            environments: prev.environments.filter((e) => e.id !== envId),
          }));
          addToast({ type: 'info', title: 'Environment Deleted', description: target.name });
          void refreshGitOpsData();
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Environment Delete Failed',
            description: err?.message || 'Unable to remove environment.',
          });
        });
    },
    [addToast, gitops.applications, gitops.environments, refreshGitOpsData]
  );

  // Applications
  const createApplications = useCallback(
    (apps: GitOpsApplication[]) => {
      const blockedReasons: string[] = [];
      for (const app of apps) {
        const proj = gitops.projects.find((p) => p.id === app.projectId);
        const cluster = gitops.clusters.find((c) => c.id === app.clusterId);
        const check = projectAuthService.validateApplicationPlacement({
          project: proj,
          projectId: app.projectId,
          cluster,
          namespace: app.namespace,
          repoUrls: app.sources.map((s) => s.repoUrl),
          repositories: gitops.repositories,
        });
        if (!check.allowed) {
          blockedReasons.push(...check.reasons);
        }
      }

      if (blockedReasons.length > 0) {
        recordBlockedSecurityAudit(
          'Blocked GitOps Application creation',
          apps.map((a) => a.name).join(', '),
          blockedReasons.join(' '),
          apps[0]?.projectId
        );
        addToast({
          type: 'error',
          title: 'Tenant Isolation / AppProject Policy Violation',
          description: blockedReasons[0],
        });
        return { created: [], blockedReasons };
      }

      setGitops((prev) => ({
        ...prev,
        applications: [...apps, ...prev.applications],
      }));

      for (const app of apps) {
        void apiRequest<GitOpsApplication>('/api/gitops/applications', {
          method: 'POST',
          body: JSON.stringify({
            name: app.name,
            microserviceGroup: app.microserviceGroup || app.name,
            description: app.description || '',
            projectId: app.projectId || 'default',
            environmentId: app.environmentId,
            clusterId: app.clusterId,
            namespace: app.namespace,
            labels: app.labels || [],
            annotations: app.annotations || [],
            sourceType: app.sourceType,
            sources: app.sources || [],
            generatedSpec: app.generatedSpec || undefined,
            syncPolicy: app.syncPolicy || {},
            targetRevision: app.targetRevision || 'HEAD',
          }),
        })
          .then((backendApp) => {
            setGitops((prev) => ({
              ...prev,
              applications: prev.applications.map((a) =>
                a.id === app.id ? { ...app, ...backendApp } : a
              ),
            }));
            addToast({
              type: 'success',
              title: 'GitOps Application Created',
              description: `${backendApp.name} deployed to tenant Argo CD.`,
            });
          })
          .catch((err: any) => {
            setGitops((prev) => ({
              ...prev,
              applications: prev.applications.filter((a) => a.id !== app.id),
            }));
            addToast({
              type: 'error',
              title: `Failed to Create ${app.name}`,
              description: err?.message || 'Tenant Argo CD rejected Application creation.',
            });
          });
      }

      return { created: apps, blockedReasons: [] };
    },
    [addToast, gitops.clusters, gitops.projects, gitops.repositories, recordBlockedSecurityAudit]
  );

  const updateApplication = useCallback(
    (updated: GitOpsApplication) => {
      const nowIso = new Date().toISOString();
      setGitops((prev) => ({
        ...prev,
        applications: prev.applications.map((a) =>
          a.id === updated.id ? { ...updated, updatedAt: nowIso } : a
        ),
      }));
      void cdApi
        .updateApplication(updated.id, {
          projectId: updated.projectId,
          environmentId: updated.environmentId,
          clusterId: updated.clusterId,
          namespace: updated.namespace,
          sourceType: updated.sourceType,
          sources: updated.sources,
          syncPolicy: updated.syncPolicy,
          targetRevision: updated.targetRevision,
          labels: updated.labels,
          annotations: updated.annotations,
          description: updated.description,
        })
        .then((backendApp) => {
          setGitops((prev) => ({
            ...prev,
            applications: prev.applications.map((a) =>
              a.id === updated.id ? { ...updated, ...backendApp } : a
            ),
          }));
          addToast({ type: 'success', title: 'Application Updated', description: updated.name });
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Application Update Failed',
            description: err?.message || `Unable to update ${updated.name} in tenant Argo CD.`,
          });
          void refreshGitOpsData();
        });
    },
    [addToast, refreshGitOpsData]
  );

  const syncApplication = useCallback(
    (appId: string, opts?: { prune?: boolean; dryRun?: boolean; revision?: string }) => {
      const app = gitops.applications.find((a) => a.id === appId);
      if (!app) return;

      void apiRequest<{ status: string; application?: any }>(`/api/gitops/applications/${appId}/sync`, {
        method: 'POST',
        body: JSON.stringify({
          prune: Boolean(opts?.prune),
          dryRun: Boolean(opts?.dryRun),
          revision: opts?.revision || undefined,
        }),
      })
        .then(() => {
          void refreshGitOpsData();
          addToast({
            type: 'success',
            title: opts?.dryRun ? 'Argo CD Dry-Run Completed' : 'Argo CD Sync Triggered',
            description: `${app.name} reconciliation submitted to tenant Argo CD.`,
          });
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Argo CD Sync Failed',
            description: err?.message || `Failed to sync ${app.name}.`,
          });
        });
    },
    [addToast, gitops.applications, refreshGitOpsData]
  );

  const refreshApplication = useCallback(
    (appId: string, hard = false) => {
      const app = gitops.applications.find((a) => a.id === appId);
      if (!app) return;
      void apiRequest<{ healthStatus: string; syncStatus: string }>(
        `/api/gitops/applications/${appId}/refresh?hard=${hard ? 'true' : 'false'}`,
        { method: 'POST' }
      )
        .then((res) => {
          const nowIso = new Date().toISOString();
          setGitops((prev) => ({
            ...prev,
            applications: prev.applications.map((a) =>
              a.id === appId
                ? {
                    ...a,
                    healthStatus: (res.healthStatus as GitOpsApplication['healthStatus']) || a.healthStatus,
                    syncStatus: (res.syncStatus as GitOpsApplication['syncStatus']) || a.syncStatus,
                    lastRefreshedAt: nowIso,
                  }
                : a
            ),
          }));
          addToast({
            type: 'info',
            title: hard ? 'Hard Refresh Completed' : 'Application Refreshed',
            description: `Re-compared ${app.name} Git revision against live cluster state.`,
          });
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Refresh Failed',
            description: err?.message || `Unable to refresh ${app.name}.`,
          });
        });
    },
    [addToast, gitops.applications]
  );

  const rollbackApplication = useCallback(
    (appId: string, historyId: string) => {
      const app = gitops.applications.find((a) => a.id === appId);
      if (!app) return;
      const rev = app.history.find((h) => h.id === historyId);

      void apiRequest(`/api/gitops/applications/${appId}/rollback`, {
        method: 'POST',
        body: JSON.stringify({ revision_id: rev?.revision || historyId }),
      })
        .then(() => {
          void refreshGitOpsData();
          addToast({
            type: 'warning',
            title: `Rolled Back ${app.name}`,
            description: `Triggered Argo CD rollback to ${rev?.shortRevision || historyId}.`,
          });
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Rollback Failed',
            description: err?.message || `Unable to roll back ${app.name}.`,
          });
        });
    },
    [addToast, gitops.applications, refreshGitOpsData]
  );

  const deleteApplication = useCallback(
    (appId: string, cascade: boolean) => {
      const target = gitops.applications.find((a) => a.id === appId);
      if (!target) return;
      void apiRequest(`/api/gitops/applications/${appId}`, { method: 'DELETE' })
        .then(() => {
          setGitops((prev) => ({
            ...prev,
            applications: prev.applications.filter((a) => a.id !== appId),
            applicationSets: prev.applicationSets.map((as) => ({
              ...as,
              generatedApplicationIds: as.generatedApplicationIds.filter((id) => id !== appId),
            })),
          }));
          addToast({
            type: 'info',
            title: 'Application Deleted',
            description: cascade
              ? `${target.name} and its managed Kubernetes resources were removed.`
              : `${target.name} removed from Argo CD; live Kubernetes workloads were retained.`,
          });
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Application Delete Failed',
            description: err?.message || `Unable to delete ${target.name}.`,
          });
        });
    },
    [addToast, gitops.applications]
  );

  // ApplicationSets
  const upsertApplicationSet = useCallback(
    (appSet: GitOpsApplicationSet, generateChildApps = true) => {
      const nowIso = new Date().toISOString();
      const existing = gitops.applicationSets.find((s) => s.id === appSet.id);
      const finalAppSet: GitOpsApplicationSet = {
        ...appSet,
        createdAt: existing?.createdAt || nowIso,
        updatedAt: nowIso,
      };

      void cdApi
        .createApplicationSet({
          id: existing ? existing.id : undefined,
          name: finalAppSet.name,
          description: finalAppSet.description || '',
          projectId: finalAppSet.projectId || 'default',
          generatorType: finalAppSet.generatorType,
          listElements: finalAppSet.listElements || [],
          clusterSelectorLabels: finalAppSet.clusterSelectorLabels,
          gitGeneratorConfig: finalAppSet.gitGeneratorConfig,
          matrixConfig: finalAppSet.matrixConfig,
          templateSourceType: finalAppSet.templateSourceType,
          templateRepoId: finalAppSet.templateRepoId,
          templateRevision: finalAppSet.templateRevision,
          templatePathOrChart: finalAppSet.templatePathOrChart,
          syncPolicy: finalAppSet.syncPolicy,
          generateChildApps,
        })
        .then(() => {
          addToast({
            type: 'success',
            title: existing ? 'ApplicationSet Updated' : 'ApplicationSet Created',
            description: `${finalAppSet.name} synced with tenant Argo CD.`,
          });
          void refreshGitOpsData();
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'ApplicationSet Save Failed',
            description: err?.message || 'Unable to save ApplicationSet.',
          });
        });
    },
    [addToast, gitops.applicationSets, refreshGitOpsData]
  );

  const deleteApplicationSet = useCallback(
    (appSetId: string, cascadeApps = true) => {
      const target = gitops.applicationSets.find((s) => s.id === appSetId);
      if (!target) return;
      void cdApi
        .deleteApplicationSet(appSetId, cascadeApps)
        .then(() => {
          addToast({
            type: 'info',
            title: 'ApplicationSet Deleted',
            description: `${target.name} (cascade=${cascadeApps})`,
          });
          void refreshGitOpsData();
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'ApplicationSet Delete Failed',
            description: err?.message || 'Unable to delete ApplicationSet.',
          });
        });
    },
    [addToast, gitops.applicationSets, refreshGitOpsData]
  );

  // Projects
  const upsertProject = useCallback(
    (project: GitOpsAppProject) => {
      const nowIso = new Date().toISOString();
      const existing = gitops.projects.find((p) => p.id === project.id);
      const saved: GitOpsAppProject = {
        ...project,
        createdAt: existing?.createdAt || nowIso,
        updatedAt: nowIso,
      };
      setGitops((prev) => ({
        ...prev,
        projects: existing
          ? prev.projects.map((p) => (p.id === saved.id ? saved : p))
          : [...prev.projects, saved],
      }));

      void apiRequest<GitOpsAppProject>('/api/gitops/projects', {
        method: 'POST',
        body: JSON.stringify({
          id: existing ? existing.id : undefined,
          name: saved.name,
          tenantOrg: saved.tenantOrg || user?.organization || '',
          description: saved.description || '',
          allowedRepoIds: saved.allowedRepoIds || [],
          allowAllProjectRepos: saved.allowAllProjectRepos,
          allowedDestinations: saved.allowedDestinations || [],
          clusterResourceWhitelist: saved.clusterResourceWhitelist || [],
          clusterResourceBlacklist: saved.clusterResourceBlacklist || [],
          namespaceResourceBlacklist: saved.namespaceResourceBlacklist || [],
          roles: saved.roles || [],
          enforceTenantIsolation: saved.enforceTenantIsolation,
        }),
      })
        .then((backendProj) => {
          setGitops((prev) => ({
            ...prev,
            projects: prev.projects.map((p) =>
              p.id === saved.id ? { ...saved, ...backendProj } : p
            ),
          }));
          addToast({
            type: 'success',
            title: existing ? 'AppProject Saved' : 'AppProject Created',
            description: saved.name,
          });
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'AppProject Save Failed',
            description: err?.message || 'Unable to save AppProject in tenant Argo CD.',
          });
        });
    },
    [addToast, gitops.projects, user?.organization]
  );

  const deleteProject = useCallback(
    (projectId: string) => {
      const target = gitops.projects.find((p) => p.id === projectId);
      if (!target) return;
      const inUse = gitops.applications.filter((a) => a.projectId === projectId);
      if (inUse.length > 0) {
        addToast({
          type: 'warning',
          title: 'Project Contains Active Applications',
          description: `${target.name} still contains ${inUse.length} application(s).`,
        });
        return;
      }
      void cdApi
        .deleteProject(projectId)
        .then(() => {
          setGitops((prev) => ({
            ...prev,
            projects: prev.projects.filter((p) => p.id !== projectId),
          }));
          addToast({ type: 'info', title: 'AppProject Deleted', description: target.name });
          void refreshGitOpsData();
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'AppProject Delete Failed',
            description: err?.message || 'Unable to delete AppProject.',
          });
        });
    },
    [addToast, gitops.applications, gitops.projects, refreshGitOpsData]
  );

  // Container Registries
  const upsertContainerRegistry = useCallback(
    (regInput: GitOpsContainerRegistry & { rawSecretInput?: string }) => {
      const { rawSecretInput, ...reg } = regInput;
      void cdApi
        .upsertRegistry({
          id: gitops.containerRegistries.some((r) => r.id === reg.id && !reg.id.startsWith('platform-'))
            ? reg.id
            : undefined,
          name: reg.name,
          registryType: reg.registryUrl.toLowerCase().includes('harbor') ? 'harbor' : 'oci',
          registryUrl: reg.registryUrl,
          projectId: reg.projectId || 'default',
          imagePullSecretName: reg.imagePullSecretName || 'registry-pull-secret',
          authType: reg.authType,
          username: reg.usernamePreview,
          passwordOrToken: rawSecretInput,
          reusedConnectorId: reg.reusedConnectorId,
        })
        .then(() => {
          addToast({
            type: 'success',
            title: 'Container Registry Saved',
            description: `${reg.name} (${reg.imagePullSecretName})`,
          });
          void refreshGitOpsData();
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Registry Save Failed',
            description: err?.message || 'Unable to save container registry.',
          });
        });
    },
    [addToast, gitops.containerRegistries, refreshGitOpsData]
  );

  const deleteContainerRegistry = useCallback(
    (regId: string) => {
      const target = gitops.containerRegistries.find((r) => r.id === regId);
      if (!target) return;
      void cdApi
        .deleteRegistry(regId)
        .then(() => {
          addToast({ type: 'info', title: 'Container Registry Removed', description: target.name });
          void refreshGitOpsData();
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Registry Remove Failed',
            description: err?.message || 'Unable to remove container registry.',
          });
        });
    },
    [addToast, gitops.containerRegistries, refreshGitOpsData]
  );

  // Additive CI-to-CD Linking
  const upsertCiToCdLink = useCallback(
    (link: CiToCdLink) => {
      const existing = gitops.ciToCdLinks.find((l) => l.id === link.id);
      setGitops((prev) => ({
        ...prev,
        ciToCdLinks: existing
          ? prev.ciToCdLinks.map((l) => (l.id === link.id ? link : l))
          : [link, ...prev.ciToCdLinks],
        applications: prev.applications.map((a) =>
          a.id === link.gitopsApplicationId ? { ...a, ciToCdLinkId: link.id } : a
        ),
      }));

      void apiRequest<CiToCdLink>('/api/gitops/ci-cd-links', {
        method: 'POST',
        body: JSON.stringify({
          id: existing ? existing.id : undefined,
          name: link.name,
          ciPipelineId: link.ciPipelineId,
          ciPipelineName: link.ciPipelineName,
          gitopsApplicationId: link.gitopsApplicationId,
          gitopsApplicationName: link.gitopsApplicationName,
          environmentId: link.environmentId,
          imageRepository: link.imageRepository,
          tagStrategy: link.tagStrategy,
          gitopsRepoId: link.gitopsRepoId,
          gitopsBranch: link.gitopsBranch,
          targetFilePath: link.targetFilePath,
          manifestOrValuesKey: link.manifestOrValuesKey,
          updateMethod: link.updateMethod,
          requireApproval: link.requireApproval,
          enabled: link.enabled,
        }),
      })
        .then(() => {
          addToast({
            type: 'success',
            title: 'CI-to-CD Integration Saved',
            description: `${link.ciPipelineName} -> ${link.gitopsApplicationName} (${link.updateMethod})`,
          });
          void refreshGitOpsData();
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'CI-to-CD Save Failed',
            description: err?.message || 'Unable to save CI-to-CD link.',
          });
        });
    },
    [addToast, gitops.ciToCdLinks, refreshGitOpsData]
  );

  const deleteCiToCdLink = useCallback(
    (linkId: string) => {
      void cdApi
        .deleteCiCdLink(linkId)
        .then(() => {
          setGitops((prev) => ({
            ...prev,
            ciToCdLinks: prev.ciToCdLinks.filter((l) => l.id !== linkId),
          }));
          addToast({ type: 'info', title: 'CI-to-CD Link Removed' });
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'Delete Link Failed',
            description: err?.message || 'Unable to delete CI-to-CD link.',
          });
        });
    },
    [addToast]
  );

  const triggerCiToCdPromotion = useCallback(
    (linkId: string, newTag?: string) => {
      const link = gitops.ciToCdLinks.find((l) => l.id === linkId);
      if (!link) return;
      void apiRequest(`/api/gitops/applications/${link.gitopsApplicationId}/sync`, {
        method: 'POST',
        body: JSON.stringify({
          prune: false,
          dryRun: false,
          revision: newTag?.trim() || undefined,
        }),
      })
        .then(() => {
          void refreshGitOpsData();
          addToast({
            type: 'success',
            title: 'CI-to-CD Sync Triggered',
            description: `Triggered Argo CD reconciliation for ${link.gitopsApplicationName}.`,
          });
        })
        .catch((err: any) => {
          addToast({
            type: 'error',
            title: 'CI-to-CD Promotion Failed',
            description: err?.message || 'Unable to trigger promotion in tenant Argo CD.',
          });
        });
    },
    [addToast, gitops.ciToCdLinks, refreshGitOpsData]
  );

  const resetGitOpsState = useCallback(() => {
    void refreshGitOpsData();
    addToast({
      type: 'info',
      title: 'GitOps CD Refreshed',
      description: 'Reloaded GitOps state from tenant Argo CD.',
    });
  }, [addToast, refreshGitOpsData]);

  return (
    <GitOpsContext.Provider
      value={{
        gitops,
        refreshGitOpsData,
        upsertRepository,
        testRepositoryConnection: argoCdApiService.testRepositoryConnection,
        refreshRepository,
        deleteRepository,
        upsertCluster,
        validateClusterChecks: argoCdApiService.validateClusterEndpoint,
        recheckCluster,
        deleteCluster,
        upsertEnvironment,
        deleteEnvironment,
        createApplications,
        updateApplication,
        syncApplication,
        refreshApplication,
        rollbackApplication,
        deleteApplication,
        upsertApplicationSet,
        deleteApplicationSet,
        upsertProject,
        deleteProject,
        upsertContainerRegistry,
        deleteContainerRegistry,
        upsertCiToCdLink,
        deleteCiToCdLink,
        triggerCiToCdPromotion,
        recordBlockedSecurityAudit,
        resetGitOpsState,
      }}
    >
      {children}
    </GitOpsContext.Provider>
  );
};

export function useGitOps(): GitOpsContextValue {
  const ctx = useContext(GitOpsContext);
  if (!ctx) throw new Error('useGitOps must be used within GitOpsProvider');
  return ctx;
}
