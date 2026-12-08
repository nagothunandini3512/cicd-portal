import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Box,
  Copy,
  Download,
  ExternalLink,
  FolderTree,
  Package,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { DataTable, DataTableColumn } from '../components/DataTable';
import { EmbeddedAIAnalysisPanel } from '../components/ai/EmbeddedAIAnalysisPanel';
import { NexusArtifactItem } from '../components/BranchArtifactsTab';
import { NexusRepositoryBrowser } from '../components/NexusRepositoryBrowser';
import { useApp } from '../context/AppContext';
import { apiDownload, apiRequest } from '../services/apiClient';
import { aiService } from '../services/aiService';
import { AIAnalysisRecord } from '../types/ai';
import { formatRelativeTime } from '../utils/formatters';

interface SubscriptionArtifactsResponse {
  nexus: {
    provisioned: boolean;
    available?: boolean;
    service_url: string;
    ui_url: string;
    repositories?: Array<{ name: string; format: string; type: string }>;
    error?: string | null;
  };
  artifacts: NexusArtifactItem[];
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(idx === 0 ? 0 : 1) : val.toFixed(2)} ${units[idx]}`;
}

export const ArtifactsPage: React.FC = () => {
  const { activeProject, addToast } = useApp();
  const [activeTab, setActiveTab] = useState<'list' | 'nexus_html'>('list');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [artifacts, setArtifacts] = useState<NexusArtifactItem[]>([]);
  const [nexusInfo, setNexusInfo] = useState<SubscriptionArtifactsResponse['nexus'] | null>(null);
  const [nexusUiUrl, setNexusUiUrl] = useState('');
  const [browserTarget, setBrowserTarget] = useState<{ repo: string; path: string }>({
    repo: '',
    path: '',
  });
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiAnalysis, setAiAnalysis] = useState<AIAnalysisRecord | null>(null);
  const [targetArtifact, setTargetArtifact] = useState<NexusArtifactItem | null>(null);

  const loadArtifacts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<SubscriptionArtifactsResponse>('/api/artifacts');
      setArtifacts(res.artifacts || []);
      setNexusInfo(res.nexus || null);
      setNexusUiUrl(res.nexus?.ui_url || res.nexus?.service_url || '');
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to Load Nexus Artifacts',
        description: err instanceof Error ? err.message : 'Unable to fetch published artifacts.',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadArtifacts();
  }, [loadArtifacts]);

  const runNexusAI = async (art?: NexusArtifactItem | null, question?: string) => {
    setAiLoading(true);
    setAiError(null);
    const chosen = art ?? targetArtifact ?? artifacts[0] ?? null;
    if (chosen) setTargetArtifact(chosen);
    try {
      const res = await aiService.analyzeNexus({
        pipeline_id: chosen?.pipeline_id,
        branch: chosen?.branch,
        build_number: chosen?.build_number,
        repository_name: chosen?.repository,
        artifact_id: chosen?.artifact_id || chosen?.artifact_name,
        question,
      });
      setAiAnalysis(res.analysis);
    } catch (err: any) {
      setAiError(err?.detail || err?.message || 'Unable to analyze Nexus artifacts with AI.');
    } finally {
      setAiLoading(false);
    }
  };

  const filtered = artifacts.filter((a) => {
    const q = search.trim().toLowerCase();
    return (
      !q ||
      a.artifact_name.toLowerCase().includes(q) ||
      a.group_id.toLowerCase().includes(q) ||
      a.artifact_id.toLowerCase().includes(q) ||
      a.version.toLowerCase().includes(q) ||
      (a.resolved_version || '').toLowerCase().includes(q) ||
      a.pipeline_name.toLowerCase().includes(q) ||
      a.repository.toLowerCase().includes(q)
    );
  });

  const handleDownload = async (art: NexusArtifactItem) => {
    try {
      const params = new URLSearchParams();
      if (art.primary_asset_id) {
        params.set('asset_id', art.primary_asset_id);
      } else {
        const filePath =
          art.related_files?.[0]?.path ||
          [
            art.group_id ? art.group_id.replace(/\./g, '/') : '',
            art.artifact_id || '',
            art.version || '',
            art.artifact_name,
          ]
            .filter(Boolean)
            .join('/');
        params.set('repository', art.repository);
        params.set('path', filePath);
      }
      if (art.pipeline_id) params.set('pipeline_id', art.pipeline_id);
      await apiDownload(`/api/artifacts/nexus/download?${params.toString()}`, art.artifact_name);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Download Failed',
        description: err instanceof Error ? err.message : 'Artifact is unavailable in Nexus.',
      });
    }
  };

  const openInHtmlStructure = (art: NexusArtifactItem) => {
    const firstFilePath = art.related_files?.[0]?.path || '';
    const folderPath = firstFilePath
      ? firstFilePath.split('/').slice(0, -1).join('/')
      : art.group_id
        ? `${art.group_id.replace(/\./g, '/')}/${art.artifact_id}/${art.version}`.replace(/\/+/g, '/')
        : '';
    setBrowserTarget({ repo: art.repository || '', path: folderPath });
    setActiveTab('nexus_html');
  };

  const columns: DataTableColumn<NexusArtifactItem>[] = [
    {
      key: 'name',
      header: 'Artifact Coordinates',
      render: (a) => (
        <div>
          <div className="font-semibold text-[#0C3346] flex items-center gap-1.5 font-mono">
            <Box className="w-3.5 h-3.5 text-[#0C3346]" />
            {a.artifact_name}
          </div>
          <div className="text-[11px] font-mono text-[#64748B] mt-0.5">
            {a.group_id ? `${a.group_id}:${a.artifact_id}` : a.artifact_id}
          </div>
        </div>
      ),
    },
    {
      key: 'version',
      header: 'Version & Repo',
      render: (a) => (
        <div className="space-y-0.5">
          <div className="font-mono text-xs text-[#0C3346]">{a.resolved_version || a.version}</div>
          <div className="text-[11px] font-mono text-[#64748B]">{a.repository}</div>
        </div>
      ),
    },
    {
      key: 'pipeline',
      header: 'Pipeline / Build',
      render: (a) => (
        <div>
          <div className="text-xs text-[#0F2433]">{a.pipeline_name}</div>
          <div className="text-[11px] font-mono text-[#64748B]">
            {a.branch} {a.build_number ? `· #${a.build_number}` : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'size',
      header: 'Type & Size',
      render: (a) => (
        <div className="font-mono text-xs text-[#0F2433]">
          {a.packaging} · {formatBytes(a.file_size_bytes)}
        </div>
      ),
    },
    {
      key: 'checksum',
      header: 'Checksum',
      render: (a) => (
        <span className="font-mono text-[11px] text-emerald-700 flex items-center gap-1">
          <ShieldCheck className="w-3 h-3" />
          {(a.checksums?.sha256 || a.checksums?.sha1 || '—').slice(0, 16)}
        </span>
      ),
    },
    {
      key: 'created',
      header: 'Published',
      render: (a) => (
        <span className="text-xs text-[#64748B]">{formatRelativeTime(a.published_at)}</span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (a) => (
        <div className="inline-flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => openInHtmlStructure(a)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0C3346] border border-[#CBD5E1] cursor-pointer"
            title="Inspect folder in Nexus HTML Structure"
          >
            <FolderTree className="w-3 h-3" />
            HTML Structure
          </button>
          <button
            type="button"
            disabled={aiLoading}
            onClick={() => void runNexusAI(a)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#EBF2F7] hover:bg-[#EBF2F7] text-[11px] text-[#0C3346] border border-[#0C3346]/40 cursor-pointer disabled:opacity-40"
          >
            <Sparkles className="w-3 h-3" />
            Troubleshoot
          </button>
          <button
            type="button"
            disabled={!a.primary_asset_id && !a.repository}
            onClick={() => void handleDownload(a)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0C3346] border border-[#CBD5E1] cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3 h-3" />
            Download
          </button>
          <button
            type="button"
            onClick={() => {
              if (a.download_url) {
                navigator.clipboard.writeText(a.download_url);
                addToast({ type: 'success', title: 'Artifact URL Copied' });
              }
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] border border-[#CBD5E1] cursor-pointer"
          >
            <Copy className="w-3 h-3" />
            URL
          </button>
          {a.nexus_ui_url && (
            <a
              href={a.nexus_ui_url}
              target="_blank"
              rel="noopener noreferrer"
              className="p-1 rounded bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[#0F2433] border border-[#CBD5E1]"
              title="Open in Nexus"
            >
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      ),
    },
  ];

  const defaultRepo =
    browserTarget.repo ||
    artifacts[0]?.repository ||
    nexusInfo?.repositories?.[0]?.name ||
    '';

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject?.name || 'Project' },
        { label: 'Artifacts & Nexus Registry' },
      ]}
      headerActions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={aiLoading}
            onClick={() => void runNexusAI(artifacts[0] || null)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#EBF2F7] hover:bg-[#EBF2F7] border border-[#0C3346]/40 text-xs font-semibold text-[#0C3346] cursor-pointer disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Analyze Nexus with AI</span>
          </button>
          <button
            type="button"
            onClick={() => void loadArtifacts()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#F8FAFC] hover:bg-[#EDF2F7] border border-[#CBD5E1] text-xs text-[#0F2433] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {nexusUiUrl && (
            <a
              href={nexusUiUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#EBF2F7] hover:bg-[#EBF2F7] border border-[#0C3346]/40 text-xs font-semibold text-[#0C3346]"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open in Nexus
            </a>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        {/* Sub-Navigation Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] p-0.5">
            <button
              type="button"
              onClick={() => setActiveTab('list')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                activeTab === 'list'
                  ? 'bg-[#EBF2F7] text-[#0C3346]'
                  : 'text-[#64748B] hover:text-[#0C3346]'
              }`}
            >
              <Package className="w-3.5 h-3.5" />
              <span>Published Artifacts ({artifacts.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('nexus_html')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                activeTab === 'nexus_html'
                  ? 'bg-[#EBF2F7] text-[#0C3346]'
                  : 'text-[#64748B] hover:text-[#0C3346]'
              }`}
            >
              <FolderTree className="w-3.5 h-3.5" />
              <span>Nexus HTML Structure</span>
            </button>
          </div>

          {nexusInfo && (
            <div className="text-xs font-mono text-[#64748B]">
              {nexusInfo.service_url ? (
                <span>Registry: {nexusInfo.service_url}</span>
              ) : (
                <span>No Nexus server connected</span>
              )}
            </div>
          )}
        </div>

        <EmbeddedAIAnalysisPanel
          title={
            targetArtifact
              ? `Nexus Artifact Analysis — ${targetArtifact.artifact_name}`
              : 'Nexus Registry AI Troubleshooting'
          }
          loading={aiLoading}
          error={aiError}
          analysis={aiAnalysis}
          contextRefs={{
            pipeline_id: targetArtifact?.pipeline_id,
            branch: targetArtifact?.branch,
            build_number: targetArtifact?.build_number,
            include_nexus: true,
          }}
          onFollowUp={(q) => void runNexusAI(targetArtifact, q)}
          onClose={() => {
            setAiAnalysis(null);
            setAiError(null);
          }}
        />

        {activeTab === 'nexus_html' ? (
          <NexusRepositoryBrowser
            initialRepository={defaultRepo}
            initialPath={browserTarget.path}
          />
        ) : (
          <div className="space-y-4">
            {nexusInfo && (!nexusInfo.provisioned || nexusInfo.error) && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-700">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>
                    {nexusInfo.error ||
                      'Configure a Nexus connector (or NEXUS_URL) to stream live repository HTML indexes and binary downloads.'}
                  </span>
                </div>
                <Link
                  to="/connectors"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#F8FAFC] hover:bg-[#EDF2F7] border border-[#CBD5E1] text-[#0C3346]"
                >
                  <Settings className="w-3 h-3" />
                  Configure Nexus Connector
                </Link>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative w-80">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter Nexus artifacts, versions, repos..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-md bg-white border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346]"
                />
              </div>

              <button
                type="button"
                onClick={() => setActiveTab('nexus_html')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#F8FAFC] hover:bg-[#EDF2F7] border border-[#CBD5E1] text-xs text-[#0C3346] cursor-pointer"
              >
                <FolderTree className="w-3.5 h-3.5" />
                <span>Browse Nexus HTML Directory Index</span>
              </button>
            </div>

            <DataTable<NexusArtifactItem>
              columns={columns}
              data={filtered}
              rowKey={(a) => a.id}
              emptyTitle={loading ? 'Loading Nexus artifacts...' : 'No published Nexus artifacts'}
              emptyDescription="Run a pipeline with a Nexus publishing stage or configure a Nexus connector to inspect published artifacts and repository HTML structure."
            />
          </div>
        )}
      </div>
    </Layout>
  );
};

