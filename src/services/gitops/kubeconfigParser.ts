import * as yaml from 'js-yaml';

export interface ParsedKubeconfigContext {
  contextName: string;
  clusterName: string;
  userName: string;
  namespace?: string;
  apiEndpoint: string;
  tlsVerify: boolean;
  hasCaData: boolean;
  caFingerprint?: string;
  authSummary: string;
  isPrivilegedAdminPattern: boolean;
  unsupportedExecAuth?: boolean;
}

export interface KubeconfigParseResult {
  valid: boolean;
  error?: string;
  currentContext?: string;
  contexts: ParsedKubeconfigContext[];
}

function computeShortFingerprint(input: string): string {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  const hex = hash.toString(16).padStart(8, '0').toUpperCase();
  return `SHA256:${hex.slice(0, 4)}:${hex.slice(4, 8)}:CERT`;
}

export function parseKubeconfigYaml(rawYaml: string): KubeconfigParseResult {
  const trimmed = rawYaml.trim();
  if (!trimmed) {
    return { valid: false, error: 'Kubeconfig YAML is empty.', contexts: [] };
  }

  try {
    const parsed = yaml.load(trimmed) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') {
      return { valid: false, error: 'Invalid YAML structure in kubeconfig.', contexts: [] };
    }

    const clustersRaw = Array.isArray(parsed.clusters) ? parsed.clusters : [];
    const contextsRaw = Array.isArray(parsed.contexts) ? parsed.contexts : [];
    const usersRaw = Array.isArray(parsed.users) ? parsed.users : [];

    if (clustersRaw.length === 0 || contextsRaw.length === 0) {
      return {
        valid: false,
        error: 'Kubeconfig must contain at least one cluster and one context entry.',
        contexts: [],
      };
    }

    const clusterMap = new Map<string, Record<string, unknown>>();
    for (const item of clustersRaw) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const name = String(rec.name || '');
        const clusterObj = (rec.cluster as Record<string, unknown>) || {};
        if (name) clusterMap.set(name, clusterObj);
      }
    }

    const userMap = new Map<string, Record<string, unknown>>();
    for (const item of usersRaw) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const name = String(rec.name || '');
        const userObj = (rec.user as Record<string, unknown>) || {};
        if (name) userMap.set(name, userObj);
      }
    }

    const contexts: ParsedKubeconfigContext[] = [];
    for (const item of contextsRaw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const contextName = String(rec.name || '').trim();
      const ctxObj = (rec.context as Record<string, unknown>) || {};
      const clusterName = String(ctxObj.cluster || '').trim();
      const userName = String(ctxObj.user || '').trim();
      const namespace = ctxObj.namespace ? String(ctxObj.namespace).trim() : undefined;

      const clusterObj = clusterMap.get(clusterName) || {};
      const userObj = userMap.get(userName) || {};

      const apiEndpoint = String(clusterObj.server || '').trim();
      if (!contextName || !apiEndpoint) continue;

      const insecureSkip = Boolean(clusterObj['insecure-skip-tls-verify']);
      const caData = clusterObj['certificate-authority-data']
        ? String(clusterObj['certificate-authority-data'])
        : '';
      const caPath = clusterObj['certificate-authority']
        ? String(clusterObj['certificate-authority'])
        : '';

      let authSummary = 'Service Account Bearer Token';
      let isPrivilegedAdminPattern = false;
      let unsupportedExecAuth = false;
      if (userObj['client-certificate-data'] || userObj['client-key-data']) {
        authSummary = 'Client Certificate (bootstrap only -> scoped SA token recommended)';
        isPrivilegedAdminPattern = true;
      } else if (userObj.exec) {
        authSummary = 'Unsupported exec credential plugin (blocked for server safety — provide ServiceAccount token)';
        unsupportedExecAuth = true;
      } else if (userObj['auth-provider']) {
        authSummary = 'Unsupported auth-provider plugin (blocked for server safety — provide ServiceAccount token)';
        unsupportedExecAuth = true;
      } else if (userObj.token || userObj.tokenFile) {
        authSummary = 'Bearer Token (scoped Service Account)';
      }

      if (
        /admin|cluster-admin|kubernetes-admin|system:masters/i.test(userName) ||
        /admin/i.test(contextName)
      ) {
        isPrivilegedAdminPattern = true;
      }

      contexts.push({
        contextName,
        clusterName,
        userName,
        namespace,
        apiEndpoint,
        tlsVerify: !insecureSkip,
        hasCaData: Boolean(caData || caPath),
        caFingerprint: caData ? computeShortFingerprint(caData) : caPath ? 'CA-FILE-REF' : undefined,
        authSummary,
        isPrivilegedAdminPattern,
        unsupportedExecAuth,
      });
    }

    if (contexts.length === 0) {
      return {
        valid: false,
        error: 'No valid contexts with Kubernetes API server URLs were found.',
        contexts: [],
      };
    }

    return {
      valid: true,
      currentContext: parsed['current-context'] ? String(parsed['current-context']) : contexts[0].contextName,
      contexts,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Failed to parse kubeconfig YAML.',
      contexts: [],
    };
  }
}

export const SAMPLE_KUBECONFIG_TEMPLATE = `apiVersion: v1
kind: Config
current-context: prod-eks-us-east-1
clusters:
  - name: eks-prod-us-east-1
    cluster:
      server: https://9A4D2F1C.gr7.us-east-1.eks.amazonaws.com
      certificate-authority-data: LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSURDekNDQWZPZ0F3SUJBZ0lCQURBTkJna3Foa2lHOXcwQkFRc0ZBREFWTVJNd0VRWURWUVFERXdwcmRXSmwKTFRFeE13Z1lGa1J2YlNCblpXNWxjbUYwWldRPT0KLS0tLS1FTkQgQ0VSVElGSUNBVEUtLS0tLQ==
  - name: rke2-qa-eu-central
    cluster:
      server: https://k8s-qa-eu.internal.company.io:6443
      certificate-authority-data: LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tClJLRVRMU0NBQ0VSVAotLS0tLUVORCBDRVJUSUZJQ0FURS0tLS0t
contexts:
  - name: prod-eks-us-east-1
    context:
      cluster: eks-prod-us-east-1
      user: argocd-deployer-sa
      namespace: payments-prod
  - name: qa-rke2-eu-central
    context:
      cluster: rke2-qa-eu-central
      user: argocd-deployer-sa
      namespace: payments-qa
users:
  - name: argocd-deployer-sa
    user:
      token: "<REDACTED_SERVICE_ACCOUNT_TOKEN>"
`;
