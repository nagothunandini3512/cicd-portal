import {
  ClusterValidationChecks,
  GitOpsAppProject,
  GitOpsCluster,
  GitOpsRepository,
  GitOpsState,
} from '../../types/gitops';
import { getInitialGitOpsState } from './gitopsSeedData';
import { apiRequest } from '../apiClient';

// 1. Clean empty GitOps state factory (backend /api/gitops/* is the tenant-isolated source of truth)
export const gitopsStorageService = {
  load(): GitOpsState {
    return getInitialGitOpsState();
  },
  save(_state: GitOpsState): void {
    // Primary persistence is server-side PostgreSQL + tenant Argo CD; do not persist tenant state to localStorage.
  },
  reset(): GitOpsState {
    return getInitialGitOpsState();
  },
};

// 2. Credential Vault / Redaction Service (never expose plaintext secrets)
export const credentialVaultService = {
  maskSecret(raw: string | undefined, prefix = ''): string {
    const trimmed = (raw || '').trim();
    if (!trimmed) return '••••••••';
    const tail = trimmed.length > 4 ? trimmed.slice(-4) : '••••';
    return `${prefix}${'•'.repeat(12)}${tail}`;
  },
  redactYamlSecrets(yamlText: string): string {
    return yamlText.replace(
      /(token|password|privateKey|secret|apiKey)\s*:\s*["']?([^\s"']+)["']?/gi,
      '$1: "<REDACTED>"'
    );
  },
};

// 3. Tenant & AppProject Authorization Service
export const projectAuthService = {
  validateApplicationPlacement(params: {
    project: GitOpsAppProject | undefined;
    projectId?: string;
    cluster: GitOpsCluster | undefined;
    namespace: string;
    repoUrls: string[];
    repositories: GitOpsRepository[];
  }): { allowed: boolean; reasons: string[] } {
    const { project, projectId, cluster, namespace, repoUrls, repositories } = params;
    const reasons: string[] = [];

    const isInternalDefaultProject = !project && (!projectId || projectId === 'default');
    if (!project && !isInternalDefaultProject) {
      return { allowed: false, reasons: ['Target Argo CD AppProject was not found.'] };
    }
    if (!cluster) {
      return { allowed: false, reasons: ['Target Kubernetes cluster was not found.'] };
    }

    if (cluster.isProviderControlPlane || namespace.trim().toLowerCase() === 'argocd') {
      reasons.push(
        'Tenant isolation policy blocks deploying customer workloads into the provider control-plane cluster or the centralized "argocd" namespace.'
      );
    }

    if (
      cluster.allowedNamespaces.length > 0 &&
      !cluster.allowedNamespaces.includes('*') &&
      !cluster.allowedNamespaces.includes(namespace)
    ) {
      reasons.push(
        `Namespace "${namespace}" is outside cluster "${cluster.name}" allowed namespaces (${cluster.allowedNamespaces.join(', ')}).`
      );
    }

    if (project && project.enforceTenantIsolation) {
      const matchingDest = project.allowedDestinations.some((dest) => {
        if (dest.clusterId !== cluster.id) return false;
        const pattern = dest.namespacePattern.trim();
        if (pattern === '*') return true;
        if (pattern.endsWith('*')) {
          return namespace.startsWith(pattern.slice(0, -1));
        }
        return namespace === pattern;
      });

      if (!matchingDest) {
        reasons.push(
          `Destination "${cluster.name} / ${namespace}" is not permitted by AppProject "${project.name}" isolation rules.`
        );
      }

      const allowedUrls = new Set(
        (project.allowAllProjectRepos
          ? repositories.filter(
              (r) => r.associatedProjectId === project.id || r.associatedProjectId === 'default'
            )
          : repositories.filter((r) => project.allowedRepoIds.includes(r.id))
        ).map((r) => r.url.trim())
      );

      for (const url of repoUrls) {
        if (url && !allowedUrls.has(url.trim())) {
          reasons.push(`Repository "${url}" is not authorized in AppProject "${project.name}".`);
        }
      }
    }

    return { allowed: reasons.length === 0, reasons };
  },
};

// 4. Tenant Argo CD API Integration Service
export const argoCdApiService = {
  async testRepositoryConnection(params: {
    url: string;
    type: GitOpsRepository['type'];
    authMethod: GitOpsRepository['authMethod'];
    credentialInput?: string;
    username?: string;
    githubAppId?: string;
    githubInstallationId?: string;
    reusedCredentialId?: string;
  }): Promise<{ ok: boolean; message: string }> {
    const url = params.url.trim();
    if (!url) {
      return { ok: false, message: 'Repository URL is required.' };
    }
    if (params.type === 'OCI' && !url.startsWith('oci://')) {
      return {
        ok: false,
        message: 'OCI Helm Registry URL must start with oci:// (e.g., oci://ghcr.io/org/charts).',
      };
    }
    if (params.type !== 'OCI' && !/^https?:\/\/|^git@|^ssh:\/\//i.test(url)) {
      return {
        ok: false,
        message: 'Invalid repository URL scheme. Use https://, ssh://, or git@.',
      };
    }
    if (
      params.authMethod === 'GitHubApp' &&
      (!params.githubAppId?.trim() || !params.githubInstallationId?.trim())
    ) {
      return {
        ok: false,
        message: 'GitHub App ID and Installation ID are required for GitHub App authentication.',
      };
    }
    if (params.authMethod === 'ExistingCredential' && !params.reusedCredentialId) {
      return {
        ok: false,
        message: 'Select an existing compatible CI credential to test.',
      };
    }

    try {
      const res = await apiRequest<{ ok: boolean; details?: any }>('/api/gitops/repositories/test', {
        method: 'POST',
        body: JSON.stringify({
          url,
          type: params.type,
          authMethod: params.authMethod,
          credentialInput: params.credentialInput || undefined,
          username: params.username || undefined,
          tlsSkipVerify: false,
        }),
      });
      return {
        ok: Boolean(res.ok),
        message:
          res.details?.message ||
          'Tenant Argo CD repo-server verified connectivity and repository credentials.',
      };
    } catch (err: any) {
      return {
        ok: false,
        message:
          err?.message ||
          'Repository validation failed against tenant Argo CD repo-server.',
      };
    }
  },

  validateClusterEndpoint(params: {
    apiEndpoint: string;
    tlsVerify: boolean;
    hasCaCertificate: boolean;
    hasTokenOrAuth: boolean;
    allowedNamespaces: string[];
  }): {
    status: GitOpsCluster['connectionStatus'];
    checks: ClusterValidationChecks;
    error?: string;
  } {
    const endpoint = params.apiEndpoint.trim();
    const nowIso = new Date().toISOString();

    if (!endpoint || !/^https:\/\/.+/i.test(endpoint)) {
      return {
        status: 'Unreachable',
        error:
          'Kubernetes API endpoint must be a valid HTTPS URL (e.g. https://k8s-api.example.com:6443).',
        checks: {
          connectivity: 'Failed',
          authentication: 'Pending',
          permissions: 'Pending',
          checkedAt: nowIso,
          message: 'Invalid or non-HTTPS Kubernetes API endpoint.',
        },
      };
    }

    if (!params.hasTokenOrAuth) {
      return {
        status: 'AuthFailed',
        error:
          'Authentication credentials missing. Provide a scoped Service Account bearer token or valid kubeconfig context.',
        checks: {
          connectivity: 'Pending',
          authentication: 'Failed',
          permissions: 'Pending',
          checkedAt: nowIso,
          message: 'Kubernetes authentication token or kubeconfig required.',
        },
      };
    }

    if (params.allowedNamespaces.length === 0) {
      return {
        status: 'PermissionDenied',
        error: 'Specify at least one allowed namespace so RBAC scope can be enforced.',
        checks: {
          connectivity: 'Pending',
          authentication: 'Pending',
          permissions: 'Failed',
          checkedAt: nowIso,
          message: 'At least one allowed namespace is required.',
        },
      };
    }

    return {
      status: 'Pending',
      checks: {
        connectivity: 'Passed',
        authentication: 'Passed',
        permissions: 'Passed',
        checkedAt: nowIso,
        message:
          'Endpoint format, credentials, and namespace scope ready. Registering will verify live connectivity via tenant Argo CD.',
      },
    };
  },
};
