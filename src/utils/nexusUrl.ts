export const PLACEHOLDER_NEXUS_BASES = [
  'https://nexus.acme-internal.io',
  'http://nexus.acme-internal.io',
  'https://nexus.company.com',
  'http://nexus.company.com',
  'https://nexus.acme-cloud.io',
  'http://nexus.acme-cloud.io',
] as const;

const DEFAULT_FALLBACK_NEXUS_BASE = 'http://nexus.nexus.svc:8081';

let activeTenantNexusBaseUrl = '';

export function computeTenantNexusBaseUrl(
  namespace?: string | null,
  tools?: Array<{
    tool_type: string;
    service_url?: string | null;
    internal_service_url?: string | null;
  }>
): string {
  const nexusTool = tools?.find((t) => t.tool_type === 'nexus');
  if (nexusTool?.internal_service_url) {
    return nexusTool.internal_service_url.replace(/\/+$/, '');
  }
  if (nexusTool?.service_url && nexusTool.service_url.includes('.svc')) {
    return nexusTool.service_url.replace(/\/+$/, '');
  }
  if (namespace && namespace.trim()) {
    const tenantNs = namespace.trim().toLowerCase().replace(/_/g, '-');
    return `http://nexus.${tenantNs}-nexus.svc:8081`;
  }
  if (
    nexusTool?.service_url &&
    !nexusTool.service_url.includes('127.0.0.1') &&
    !nexusTool.service_url.includes('localhost')
  ) {
    return nexusTool.service_url.replace(/\/+$/, '');
  }
  return DEFAULT_FALLBACK_NEXUS_BASE;
}

export function setTenantNexusBaseUrl(url: string): void {
  activeTenantNexusBaseUrl = (url || '').trim().replace(/\/+$/, '');
}

export function getTenantNexusBaseUrl(): string {
  return activeTenantNexusBaseUrl || DEFAULT_FALLBACK_NEXUS_BASE;
}

export function isPlaceholderNexusUrl(url?: string | null): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed) return false;
  return PLACEHOLDER_NEXUS_BASES.some((base) => trimmed.startsWith(base));
}

export function rewritePlaceholderNexusUrl(url?: string | null, overrideBase?: string): string {
  const trimmed = (url || '').trim();
  if (!trimmed) return '';
  const targetBase = (overrideBase || getTenantNexusBaseUrl()).replace(/\/+$/, '');
  for (const placeholder of PLACEHOLDER_NEXUS_BASES) {
    if (trimmed.startsWith(placeholder)) {
      return `${targetBase}${trimmed.slice(placeholder.length)}`;
    }
  }
  return trimmed;
}

export function resolveNexusRepoUrl(
  configuredUrl: string | undefined,
  repoName: string,
  overrideBase?: string,
  withRepoSuffix = true
): string {
  const base = (overrideBase || getTenantNexusBaseUrl()).replace(/\/+$/, '');
  const trimmed = (configuredUrl || '').trim();
  if (trimmed) {
    return rewritePlaceholderNexusUrl(trimmed, base);
  }
  const cleanRepo = (repoName || 'maven-releases').trim();
  return withRepoSuffix ? `${base}/repository/${cleanRepo}/` : `${base}/repository`;
}

