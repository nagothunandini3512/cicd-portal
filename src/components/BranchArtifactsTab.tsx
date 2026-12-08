import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FolderTree,
  Package,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { ArtifactItem, BranchPublishedArtifact, PipelineExecution } from '../types/cicd';
import { AIAnalysisRecord } from '../types/ai';
import { aiService } from '../services/aiService';
import { apiDownload, apiRequest } from '../services/apiClient';
import { EmbeddedAIAnalysisPanel } from './ai/EmbeddedAIAnalysisPanel';
import { NexusRepositoryBrowser } from './NexusRepositoryBrowser';
import { formatRelativeTime } from '../utils/formatters';

export interface NexusRelatedFile {
  id?: string;
  path: string;
  name: string;
  repository?: string;
  packaging?: string;
  file_size_bytes?: number;
  download_url?: string;
  last_modified?: string | null;
  checksum?: { sha1?: string; sha256?: string; md5?: string };
}

export interface NexusArtifactItem {
  id: string;
  artifact_name: string;
  group_id: string;
  artifact_id: string;
  version: string;
  resolved_version?: string;
  is_snapshot?: boolean;
  packaging: string;
  repository: string;
  pipeline_id: string;
  pipeline_name: string;
  branch: string;
  build_number: number;
  file_size_bytes: number;
  checksums?: { sha256?: string; sha1?: string };
  related_files?: NexusRelatedFile[];
  primary_asset_id: string;
  download_url?: string;
  nexus_ui_url?: string;
  in_nexus?: boolean;
  published_at: string;
}

interface PipelineArtifactsApiResponse {
  pipeline_id: string;
  pipeline_name: string;
  branch: string;
  publishing_state: string;
  has_publishing_stage: boolean;
  nexus: {
    provisioned: boolean;
    available: boolean;
    status: string;
    service_url: string;
    ui_url: string;
    error?: string | null;
    repositories?: Array<{ name: string; format: string; type: string }>;
  };
  builds: Array<{ number: number; result?: string | null; building?: boolean }>;
  selected_build?: { number: number; result?: string | null; building?: boolean } | null;
  artifacts: NexusArtifactItem[];
}

interface MergedArtifactRow {
  id: string;
  name: string;
  groupId: string;
  artifactId: string;
  version: string;
  type: string;
  repository: string;
  buildNumber: number;
  executionId?: string;
  sizeLabel: string;
  digest?: string;
  pullCommand?: string;
  downloadUrl?: string;
  nexusUiUrl?: string;
  primaryAssetId?: string;
  createdAt: string;
  relatedFiles: NexusRelatedFile[];
}

interface BranchArtifactsTabProps {
  branchName: string;
  pipelineId: string;
  executions: PipelineExecution[];
  globalArtifacts: ArtifactItem[];
  onNavigateToExecution: (execId: string) => void;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(idx === 0 ? 0 : 1) : val.toFixed(2)} ${units[idx]}`;
}

export const BranchArtifactsTab: React.FC<BranchArtifactsTabProps> = ({
  branchName,
  pipelineId,
  executions,
  globalArtifacts,
  onNavigateToExecution,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'artifacts' | 'nexus_html'>('artifacts');
  const [selectedBuildNum, setSelectedBuildNum] = useState<number | ''>('');
  const [backendData, setBackendData] = useState<PipelineArtifactsApiResponse | null>(null);
  const [backendLoading, setBackendLoading] = useState(false);
  const [backendError, setBackendError] = useState<string | null>(null);

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiAnalysis, setAiAnalysis] = useState<AIAnalysisRecord | null>(null);
  const [lastTarget, setLastTarget] = useState<MergedArtifactRow | null>(null);
  const [browserTarget, setBrowserTarget] = useState<{ repo: string; path: string }>({
    repo: '',
    path: '',
  });

  const loadBackendArtifacts = useCallback(async () => {
    if (!pipelineId) return;
    setBackendLoading(true);
    setBackendError(null);
    try {
      const params = new URLSearchParams();
      if (branchName) params.set('branch', branchName);
      if (selectedBuildNum !== '') params.set('build_number', String(selectedBuildNum));
      const res = await apiRequest<PipelineArtifactsApiResponse>(
        `/api/pipelines/${encodeURIComponent(pipelineId)}/artifacts?${params.toString()}`
      );
      setBackendData(res);
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : 'Unable to query pipeline Nexus artifacts.');
    } finally {
      setBackendLoading(false);
    }
  }, [pipelineId, branchName, selectedBuildNum]);

  useEffect(() => {
    void loadBackendArtifacts();
  }, [loadBackendArtifacts]);

  const scopedLocalArtifacts = useMemo<BranchPublishedArtifact[]>(() => {
    const map = new Map<string, BranchPublishedArtifact>();

    for (const exec of executions) {
      if (exec.pipelineId !== pipelineId || exec.branch !== branchName) continue;
      for (const art of exec.publishedArtifacts || []) {
        map.set(art.id, art);
      }
    }

    for (const item of globalArtifacts) {
      if (item.pipelineId && item.pipelineId !== pipelineId) continue;
      if (item.branch && item.branch !== branchName) continue;
      if (!item.pipelineId && !item.branch) continue;
      const key = `${item.name}:${item.version}:${item.executionId}`;
      const exists = Array.from(map.values()).some(
        (existing) => `${existing.name}:${existing.version}:${existing.executionId}` === key
      );
      if (!exists) {
        map.set(item.id, {
          id: item.id,
          name: item.name,
          version: item.version,
          type: item.artifactType || item.registryType,
          repository: item.repository || item.registryType,
          buildNumber: item.buildNumber || 0,
          executionId: item.executionId,
          branch: item.branch || branchName,
          size: item.size,
          digest: item.digest,
          pullCommand: item.pullCommand,
          createdAt: item.createdAt,
        });
      }
    }

    return Array.from(map.values());
  }, [executions, globalArtifacts, pipelineId, branchName]);

  const mergedRows = useMemo<MergedArtifactRow[]>(() => {
    const byKey = new Map<string, MergedArtifactRow>();

    for (const art of backendData?.artifacts || []) {
      const key = `${art.repository}:${art.artifact_name}:${art.resolved_version || art.version}:${art.build_number}`;
      byKey.set(key, {
        id: art.id,
        name: art.artifact_name,
        groupId: art.group_id || '',
        artifactId: art.artifact_id || art.artifact_name,
        version: art.resolved_version || art.version,
        type: art.packaging || 'FILE',
        repository: art.repository || 'maven-releases',
        buildNumber: art.build_number || 0,
        sizeLabel: formatBytes(art.file_size_bytes),
        digest: art.checksums?.sha256 || art.checksums?.sha1,
        downloadUrl: art.download_url,
        nexusUiUrl: art.nexus_ui_url,
        primaryAssetId: art.primary_asset_id,
        createdAt: art.published_at,
        relatedFiles: art.related_files || [],
      });
    }

    for (const local of scopedLocalArtifacts) {
      const key = `${local.repository}:${local.name}:${local.version}:${local.buildNumber}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          id: local.id,
          name: local.name,
          groupId: '',
          artifactId: local.name,
          version: local.version,
          type: local.type,
          repository: local.repository,
          buildNumber: local.buildNumber || 0,
          executionId: local.executionId,
          sizeLabel: local.size || '—',
          digest: local.digest,
          pullCommand: local.pullCommand,
          createdAt: local.createdAt,
          relatedFiles: [],
        });
      }
    }

    return Array.from(byKey.values()).sort((a, b) => b.buildNumber - a.buildNumber);
  }, [backendData?.artifacts, scopedLocalArtifacts]);

  const handleCopy = (id: string, cmd?: string) => {
    if (!cmd) return;
    navigator.clipboard.writeText(cmd);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleDownload = async (
    filename: string,
    opts: { assetId?: string; repository?: string; path?: string }
  ) => {
    try {
      const params = new URLSearchParams();
      if (opts.assetId) {
        params.set('asset_id', opts.assetId);
      } else if (opts.repository && opts.path) {
        params.set('repository', opts.repository);
        params.set('path', opts.path);
      }
      params.set('pipeline_id', pipelineId);
      await apiDownload(`/api/artifacts/nexus/download?${params.toString()}`, filename);
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : 'Unable to download artifact from Nexus.');
    }
  };

  const openInHtmlStructure = (row: MergedArtifactRow) => {
    const firstFilePath = row.relatedFiles[0]?.path || '';
    const folderPath = firstFilePath
      ? firstFilePath.split('/').slice(0, -1).join('/')
      : row.groupId
        ? `${row.groupId.replace(/\./g, '/')}/${row.artifactId}/${row.version}`.replace(/\/+/g, '/')
        : '';
    setBrowserTarget({ repo: row.repository, path: folderPath });
    setActiveSubTab('nexus_html');
  };

  const runArtifactAI = async (art?: MergedArtifactRow | null, question?: string) => {
    setAiLoading(true);
    setAiError(null);
    if (art) setLastTarget(art);
    try {
      const target = art ?? lastTarget ?? mergedRows[0] ?? null;
      const isContainer =
        target &&
        /docker|harbor|oci|container|image/i.test(`${target.type} ${target.repository}`);
      const res = isContainer
        ? await aiService.analyzeHarbor({
            pipeline_id: pipelineId,
            branch: branchName,
            build_number: target?.buildNumber || undefined,
            repository_path: target?.repository || target?.name,
            image_tag: target?.version,
            question,
          })
        : await aiService.analyzeNexus({
            pipeline_id: pipelineId,
            branch: branchName,
            build_number: target?.buildNumber || undefined,
            repository_name: target?.repository,
            artifact_id: target?.artifactId || target?.name,
            question,
          });
      setAiAnalysis(res.analysis);
    } catch (err: any) {
      setAiError(err?.detail || err?.message || 'Failed to analyze artifact publishing.');
    } finally {
      setAiLoading(false);
    }
  };

  const defaultBrowserRepo =
    browserTarget.repo ||
    mergedRows[0]?.repository ||
    backendData?.nexus?.repositories?.[0]?.name ||
    '';

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-6xl mx-auto space-y-4">
        {/* Top Header + Sub-tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="inline-flex rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] p-0.5">
              <button
                type="button"
                onClick={() => setActiveSubTab('artifacts')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  activeSubTab === 'artifacts'
                    ? 'bg-[#EBF2F7] text-[#0C3346]'
                    : 'text-[#64748B] hover:text-[#0C3346]'
                }`}
              >
                <Package className="w-3.5 h-3.5" />
                <span>Published Artifacts ({mergedRows.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveSubTab('nexus_html')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  activeSubTab === 'nexus_html'
                    ? 'bg-[#EBF2F7] text-[#0C3346]'
                    : 'text-[#64748B] hover:text-[#0C3346]'
                }`}
              >
                <FolderTree className="w-3.5 h-3.5" />
                <span>Nexus HTML Structure</span>
              </button>
            </div>

            {backendData?.nexus && (
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-mono border ${
                  backendData.nexus.available
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-amber-50 text-amber-700 border-amber-200'
                }`}
              >
                Nexus: {backendData.nexus.status}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeSubTab === 'artifacts' && (backendData?.builds?.length || 0) > 0 && (
              <select
                value={selectedBuildNum}
                onChange={(e) =>
                  setSelectedBuildNum(e.target.value ? Number(e.target.value) : '')
                }
                aria-label="Filter artifacts by build"
                className="px-2.5 py-1.5 rounded-md bg-white border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] font-mono"
              >
                <option value="">Latest Build</option>
                {backendData?.builds.map((b) => (
                  <option key={b.number} value={b.number}>
                    Build #{b.number} {b.result ? `(${b.result})` : ''}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => void loadBackendArtifacts()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs text-[#0F2433] cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${backendLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={() => void runArtifactAI(mergedRows[0] || null)}
              disabled={aiLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-xs font-semibold text-[#0C3346] cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Analyze Artifacts with AI</span>
            </button>
          </div>
        </div>

        <EmbeddedAIAnalysisPanel
          title={`Artifact & Registry AI Diagnostics — ${branchName}`}
          loading={aiLoading}
          error={aiError}
          analysis={aiAnalysis}
          contextRefs={{
            pipeline_id: pipelineId,
            branch: branchName,
            include_nexus: true,
            include_harbor: true,
            include_trivy: true,
          }}
          onFollowUp={(q) => void runArtifactAI(lastTarget, q)}
          onClose={() => {
            setAiAnalysis(null);
            setAiError(null);
          }}
        />

        {activeSubTab === 'nexus_html' ? (
          <NexusRepositoryBrowser
            compact
            initialRepository={defaultBrowserRepo}
            initialPath={browserTarget.path}
          />
        ) : (
          <>
            {(backendError || backendData?.nexus?.error) && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 flex items-center justify-between gap-2 text-xs text-amber-700">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>{backendError || backendData?.nexus?.error}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveSubTab('nexus_html')}
                  className="px-2.5 py-1 rounded bg-[#F8FAFC] hover:bg-[#EDF2F7] border border-[#CBD5E1] text-[#0C3346] cursor-pointer shrink-0"
                >
                  Open Nexus HTML Structure
                </button>
              </div>
            )}

            {mergedRows.length === 0 && !backendLoading ? (
              <div className="rounded-xl border border-[#CBD5E1] bg-white p-10 text-center space-y-3">
                <div className="w-11 h-11 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center mx-auto">
                  <Package className="w-5 h-5 text-[#0C3346]" />
                </div>
                <h3 className="text-sm font-semibold text-[#0C3346]">
                  No Artifacts Captured Yet for Branch "{branchName}"
                </h3>
                <p className="text-xs text-[#64748B] max-w-lg mx-auto leading-relaxed">
                  No build-scoped artifacts matched branch{' '}
                  <span className="font-mono text-[#0C3346]">{branchName}</span> yet. You can still
                  browse the full repository directory and HTML index directly in Nexus.
                </p>
                <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveSubTab('nexus_html')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-xs font-semibold text-[#0C3346] cursor-pointer"
                  >
                    <FolderTree className="w-3.5 h-3.5" />
                    <span>Browse Nexus HTML Structure</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void runArtifactAI(
                        null,
                        `Check why no Nexus artifacts or Harbor images have been published yet for branch "${branchName}".`
                      )
                    }
                    disabled={aiLoading}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-semibold text-[#0F2433] cursor-pointer disabled:opacity-50"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#0C3346]" />
                    <span>Troubleshoot Publishing with AI</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-[#CBD5E1] bg-white overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#DCE4EC] bg-[#F8FAFC] text-[11px] uppercase tracking-wider text-[#64748B]">
                      <th className="px-4 py-3 font-semibold">Artifact</th>
                      <th className="px-4 py-3 font-semibold">Version / Tag</th>
                      <th className="px-4 py-3 font-semibold">Type</th>
                      <th className="px-4 py-3 font-semibold">Repository</th>
                      <th className="px-4 py-3 font-semibold">Build</th>
                      <th className="px-4 py-3 font-semibold">Size</th>
                      <th className="px-4 py-3 font-semibold">Published</th>
                      <th className="px-4 py-3 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DCE4EC] text-xs">
                    {mergedRows.map((art) => {
                      const hasFiles = art.relatedFiles.length > 0;
                      const isExpanded = Boolean(expandedIds[art.id]);
                      return (
                        <React.Fragment key={art.id}>
                          <tr className="hover:bg-[#EDF2F7] transition-colors">
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-1.5">
                                {hasFiles && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedIds((prev) => ({
                                        ...prev,
                                        [art.id]: !prev[art.id],
                                      }))
                                    }
                                    aria-label="Toggle related files"
                                    className="p-0.5 rounded hover:bg-[#EDF2F7] text-[#64748B] cursor-pointer"
                                  >
                                    {isExpanded ? (
                                      <ChevronDown className="w-3.5 h-3.5" />
                                    ) : (
                                      <ChevronRight className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                )}
                                <Box className="w-3.5 h-3.5 text-[#0C3346] shrink-0" />
                                <span className="font-medium text-[#0C3346] font-mono">{art.name}</span>
                              </div>
                              {art.groupId && (
                                <div className="text-[11px] font-mono text-[#64748B] mt-0.5 pl-5">
                                  {art.groupId}:{art.artifactId}
                                </div>
                              )}
                              {art.digest && (
                                <div className="text-[11px] font-mono text-emerald-700 mt-0.5 flex items-center gap-1 truncate max-w-[240px]">
                                  <ShieldCheck className="w-3 h-3 shrink-0" />
                                  <span>{art.digest.slice(0, 18)}</span>
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 font-mono text-[#0C3346] whitespace-nowrap">
                              {art.version}
                            </td>
                            <td className="px-4 py-3 text-[#0F2433] whitespace-nowrap">{art.type}</td>
                            <td className="px-4 py-3 font-mono text-[#475569] whitespace-nowrap">
                              {art.repository}
                            </td>
                            <td className="px-4 py-3 font-mono text-[#0F2433] tabular-nums whitespace-nowrap">
                              {art.buildNumber > 0 ? `#${art.buildNumber}` : '—'}
                            </td>
                            <td className="px-4 py-3 font-mono text-[#475569] tabular-nums whitespace-nowrap">
                              {art.sizeLabel}
                            </td>
                            <td className="px-4 py-3 text-[#64748B] whitespace-nowrap">
                              {formatRelativeTime(art.createdAt)}
                            </td>
                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openInHtmlStructure(art)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0C3346] cursor-pointer"
                                  title="Open folder in Nexus HTML Structure"
                                >
                                  <FolderTree className="w-3 h-3" />
                                  <span>HTML</span>
                                </button>
                                {(art.primaryAssetId || art.relatedFiles[0]?.path) && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleDownload(art.name, {
                                        assetId: art.primaryAssetId,
                                        repository: art.repository,
                                        path: art.relatedFiles[0]?.path,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0C3346] cursor-pointer"
                                  >
                                    <Download className="w-3 h-3" />
                                    <span>Download</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void runArtifactAI(art)}
                                  disabled={aiLoading}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-[11px] text-[#0C3346] cursor-pointer disabled:opacity-50"
                                >
                                  <Sparkles className="w-3 h-3" />
                                  <span>Ask AI</span>
                                </button>
                                {(art.pullCommand || art.downloadUrl) && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleCopy(art.id, art.pullCommand || art.downloadUrl)
                                    }
                                    title={art.pullCommand || art.downloadUrl}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
                                  >
                                    {copiedId === art.id ? (
                                      <>
                                        <Check className="w-3 h-3 text-emerald-700" />
                                        <span>Copied</span>
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="w-3 h-3" />
                                        <span>{art.pullCommand ? 'Pull' : 'URL'}</span>
                                      </>
                                    )}
                                  </button>
                                )}
                                {art.executionId && (
                                  <button
                                    type="button"
                                    onClick={() => onNavigateToExecution(art.executionId!)}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0C3346] cursor-pointer"
                                  >
                                    <span>Build</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                          {isExpanded && hasFiles && (
                            <tr className="bg-[#F4F7FA]">
                              <td colSpan={8} className="px-6 py-3">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-2">
                                  Nexus Repository Files ({art.relatedFiles.length})
                                </div>
                                <div className="space-y-1.5">
                                  {art.relatedFiles.map((rf, idx) => (
                                    <div
                                      key={rf.id || `${rf.path}-${idx}`}
                                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[11px] font-mono"
                                    >
                                      <span className="text-[#0F2433] truncate max-w-[460px]">
                                        {rf.path || rf.name}
                                      </span>
                                      <div className="flex items-center gap-3 text-[#64748B]">
                                        <span>{formatBytes(rf.file_size_bytes)}</span>
                                        {rf.checksum?.sha1 && (
                                          <span className="text-emerald-700">
                                            sha1:{rf.checksum.sha1.slice(0, 12)}
                                          </span>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void handleDownload(rf.name, {
                                              assetId: rf.id,
                                              repository: rf.repository || art.repository,
                                              path: rf.path,
                                            })
                                          }
                                          className="text-[#0C3346] hover:underline cursor-pointer"
                                        >
                                          Download
                                        </button>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

