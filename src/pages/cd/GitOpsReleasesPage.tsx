import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  GitBranch,
  GitCompare,
  GitPullRequest,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  Tag,
  X,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';
import { cdApi } from '../../services/gitops/cdApi';
import { CDRelease, CDReleasePromotion } from '../../types/gitops';
import { formatRelativeTime, formatTimestamp, shortCommit } from '../../utils/formatters';

interface CiPipelineSummary {
  id: string;
  name: string;
  pipelineType: string;
  repositoryUrl: string;
  status: string;
  latestBuild: {
    buildNumber?: number;
    branch?: string;
    status?: string;
    sonarqubeQG?: string;
    trivySummary?: Record<string, unknown>;
  };
}

function getTrivyCounts(summary?: Record<string, unknown>): {
  critical: number;
  high: number;
  secrets: number;
} {
  if (!summary) return { critical: 0, high: 0, secrets: 0 };
  const nested = (summary.severity_counts || {}) as Record<string, unknown>;
  const critical = Number(nested.CRITICAL ?? summary.CRITICAL ?? summary.critical ?? 0);
  const high = Number(nested.HIGH ?? summary.HIGH ?? summary.high ?? 0);
  const secrets = Number(summary.secrets_found ?? summary.secrets ?? 0);
  return { critical, high, secrets };
}

export const GitOpsReleasesPage: React.FC = () => {
  const navigate = useNavigate();
  const { addToast } = useApp();
  const { gitops } = useGitOps();

  const [releases, setReleases] = useState<CDRelease[]>([]);
  const [promotions, setPromotions] = useState<CDReleasePromotion[]>([]);
  const [ciPipelines, setCiPipelines] = useState<CiPipelineSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  // Create Release modal
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [relName, setRelName] = useState('');
  const [relVersionTag, setRelVersionTag] = useState('');
  const [relProjectId, setRelProjectId] = useState(gitops.projects[0]?.id || 'default');
  const [relApplicationId, setRelApplicationId] = useState('');
  const [relPipelineId, setRelPipelineId] = useState('');
  const [relBuildNumber, setRelBuildNumber] = useState('');
  const [relBranch, setRelBranch] = useState('main');
  const [relImageRepo, setRelImageRepo] = useState('');
  const [relImageTag, setRelImageTag] = useState('');
  const [relImageDigest, setRelImageDigest] = useState('');
  const [relGitRepoUrl, setRelGitRepoUrl] = useState('');
  const [relGitCommitSha, setRelGitCommitSha] = useState('');

  // Compare Releases modal
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareFromId, setCompareFromId] = useState('');
  const [compareToId, setCompareToId] = useState('');
  const [comparing, setComparing] = useState(false);
  const [compareResult, setCompareResult] = useState<{
    from: Record<string, unknown>;
    to: Record<string, unknown>;
    digestChanged: boolean;
    manifestHashChanged: boolean;
    configDiff: { from: Record<string, unknown>; to: Record<string, unknown> };
  } | null>(null);

  // Promote Release modal
  const [promoteRelease, setPromoteRelease] = useState<CDRelease | null>(null);
  const [promoteTargetEnvId, setPromoteTargetEnvId] = useState('');
  const [promoteSourceEnvId, setPromoteSourceEnvId] = useState('');
  const [promoteTargetAppId, setPromoteTargetAppId] = useState('');
  const [promoteUpdateGit, setPromoteUpdateGit] = useState(true);
  const [promoteRepoId, setPromoteRepoId] = useState('');
  const [promoteBranch, setPromoteBranch] = useState('main');
  const [promoteFilePath, setPromoteFilePath] = useState('values.yaml');
  const [promoteManifestKey, setPromoteManifestKey] = useState('image.tag');
  const [promoteCommitMode, setPromoteCommitMode] = useState<'DirectCommit' | 'PullRequest'>('PullRequest');
  const [promoting, setPromoting] = useState(false);
  const [promoteError, setPromoteError] = useState<string | null>(null);
  const [promoteApprovalNotice, setPromoteApprovalNotice] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [relList, promList, ciList] = await Promise.all([
        cdApi.listReleases(),
        cdApi.listPromotions(),
        cdApi.listCiPipelines().catch(() => []),
      ]);
      setReleases(relList || []);
      setPromotions(promList || []);
      setCiPipelines(ciList || []);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Failed to Load Releases',
        description: err?.message || 'Unable to load releases from CD control plane.',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredReleases = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return releases;
    return releases.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.versionTag.toLowerCase().includes(q) ||
        r.imageRepository.toLowerCase().includes(q) ||
        (r.pipelineName || '').toLowerCase().includes(q)
    );
  }, [releases, searchQuery]);

  const handleSelectPipeline = (pid: string) => {
    setRelPipelineId(pid);
    const found = ciPipelines.find((p) => p.id === pid);
    if (found) {
      if (!relName) setRelName(`${found.name}-release`);
      if (found.latestBuild?.buildNumber) {
        setRelBuildNumber(String(found.latestBuild.buildNumber));
        if (!relVersionTag) setRelVersionTag(`v0.1.${found.latestBuild.buildNumber}`);
      }
      if (found.latestBuild?.branch) setRelBranch(found.latestBuild.branch);
      if (found.repositoryUrl && !relGitRepoUrl) setRelGitRepoUrl(found.repositoryUrl);
    }
  };

  const handleCreateRelease = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const created = await cdApi.createRelease({
        name: relName.trim(),
        versionTag: relVersionTag.trim(),
        projectId: relProjectId || 'default',
        applicationId: relApplicationId || undefined,
        pipelineId: relPipelineId || undefined,
        buildNumber: relBuildNumber ? Number(relBuildNumber) : undefined,
        branch: relBranch.trim() || 'main',
        imageRepository: relImageRepo.trim() || undefined,
        imageTag: relImageTag.trim() || relVersionTag.trim(),
        imageDigest: relImageDigest.trim() || undefined,
        gitRepoUrl: relGitRepoUrl.trim() || undefined,
        gitCommitSha: relGitCommitSha.trim() || undefined,
      });
      setReleases((prev) => [created, ...prev]);
      setCreateOpen(false);
      setRelName('');
      setRelVersionTag('');
      setRelImageRepo('');
      setRelImageTag('');
      setRelImageDigest('');
      setRelGitCommitSha('');
      addToast({
        type: 'success',
        title: 'Release Snapshot Created',
        description: `${created.name} (${created.versionTag}) recorded with immutable hash.`,
      });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Create Release Failed',
        description: err?.message || 'Unable to create release snapshot.',
      });
    } finally {
      setCreating(false);
    }
  };

  const openCompareModal = (preselectId?: string) => {
    const first = preselectId || releases[0]?.id || '';
    const second = releases.find((r) => r.id !== first)?.id || first;
    setCompareFromId(second);
    setCompareToId(first);
    setCompareResult(null);
    setCompareOpen(true);
  };

  const handleRunCompare = async () => {
    if (!compareFromId || !compareToId) return;
    setComparing(true);
    try {
      const res = await cdApi.compareReleases(compareFromId, compareToId);
      setCompareResult(res);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Comparison Failed',
        description: err?.message || 'Unable to compare selected releases.',
      });
    } finally {
      setComparing(false);
    }
  };

  const openPromoteModal = (rel: CDRelease) => {
    const relPromotions = promotions.filter((p) => p.releaseId === rel.id);
    const completedEnvIds = relPromotions
      .filter((p) => p.status === 'Completed' || p.status === 'Succeeded' || p.status === 'promoted')
      .map((p) => p.targetEnvironmentId);
    const lastCompletedEnvId = completedEnvIds[0] || '';
    const nextEnv =
      gitops.environments.find((e) => !completedEnvIds.includes(e.id)) || gitops.environments[0];

    setPromoteRelease(rel);
    setPromoteSourceEnvId(lastCompletedEnvId);
    setPromoteTargetEnvId(nextEnv?.id || '');
    setPromoteTargetAppId(rel.applicationId || '');
    setPromoteUpdateGit(true);
    setPromoteRepoId(gitops.repositories[0]?.id || '');
    setPromoteBranch(rel.gitBranch || 'main');
    setPromoteFilePath('values.yaml');
    setPromoteManifestKey('image.tag');
    setPromoteCommitMode('PullRequest');
    setPromoteError(null);
    setPromoteApprovalNotice(null);
  };

  const handlePromote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promoteRelease || !promoteTargetEnvId) return;
    setPromoting(true);
    setPromoteError(null);
    setPromoteApprovalNotice(null);
    try {
      const res = await cdApi.promoteRelease(promoteRelease.id, {
        sourceEnvironmentId: promoteSourceEnvId || undefined,
        targetEnvironmentId: promoteTargetEnvId,
        targetApplicationId: promoteTargetAppId || undefined,
        updateGit: promoteUpdateGit,
        repositoryId: promoteUpdateGit ? promoteRepoId || undefined : undefined,
        targetBranch: promoteUpdateGit ? promoteBranch.trim() || 'main' : undefined,
        targetFilePath: promoteUpdateGit ? promoteFilePath.trim() || undefined : undefined,
        manifestOrValuesKey: promoteUpdateGit ? promoteManifestKey.trim() || undefined : undefined,
        commitMode: promoteCommitMode,
      });

      await loadData();

      if ((res.status === 'approval_required' || res.status === 'PendingApproval') && res.approvalRequest) {
        const curCount = res.approvalRequest.approvedCount ?? res.approvalRequest.currentApprovals ?? 0;
        const minCount = res.approvalRequest.minApprovals ?? res.approvalRequest.requiredApprovals ?? 1;
        setPromoteApprovalNotice(
          `Approval required (${curCount}/${minCount} approvals). Request ID: ${res.approvalRequest.id}`
        );
        addToast({
          type: 'warning',
          title: 'Approval Request Created',
          description: 'Promotion queued pending environment approval.',
        });
      } else {
        addToast({
          type: 'success',
          title: 'Release Promoted',
          description: res.prUrl
            ? `Opened GitOps PR: ${res.prUrl}`
            : res.commitSha
            ? `Committed promotion (${shortCommit(res.commitSha)})`
            : `Promotion status: ${res.status}`,
        });
        setPromoteRelease(null);
      }
    } catch (err: any) {
      setPromoteError(err?.message || 'Promotion blocked by environment security or policy gate.');
    } finally {
      setPromoting(false);
    }
  };

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'Releases & Promotions' }]}
      headerActions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/cd')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Overview</span>
          </button>
          <button
            type="button"
            onClick={() => openCompareModal()}
            disabled={releases.length < 2}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0C3346] cursor-pointer disabled:opacity-40"
          >
            <GitCompare className="w-3.5 h-3.5" />
            <span>Compare Releases</span>
          </button>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Release</span>
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {/* Header & Search */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#CBD5E1] bg-white p-4">
          <div>
            <h1 className="text-base font-bold text-[#0C3346] flex items-center gap-2">
              <Rocket className="w-4 h-4 text-[#0C3346]" />
              <span>Immutable Release Registry & Environment Promotions</span>
            </h1>
            <p className="text-xs text-[#475569] mt-0.5">
              Snapshot CI artifacts with SonarQube Quality Gate & Trivy scan provenance, compare revisions, and promote through gated environments.
            </p>
          </div>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter releases by name, tag, image..."
            className="w-64 rounded-md border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-1.5 text-xs text-[#0C3346]"
          />
        </div>

        {/* Releases Table */}
        <div className="rounded-lg border border-[#CBD5E1] bg-white overflow-hidden">
          <div className="px-4 py-3 border-b border-[#DCE4EC] flex items-center justify-between">
            <span className="text-xs font-semibold text-[#0C3346]">
              Releases ({filteredReleases.length})
            </span>
            <button
              type="button"
              onClick={() => navigate('/cd/approvals')}
              className="text-xs text-[#0C3346] hover:underline cursor-pointer"
            >
              View Approval Queue →
            </button>
          </div>

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-[#64748B]">
              <Loader2 className="w-4 h-4 animate-spin text-[#0C3346]" />
              <span>Loading release snapshots...</span>
            </div>
          ) : filteredReleases.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <Package className="w-7 h-7 text-[#0C3346] mx-auto" />
              <div className="text-sm font-semibold text-[#0C3346]">No releases recorded yet</div>
              <p className="text-xs text-[#64748B] max-w-md mx-auto">
                Create an immutable release from a CI pipeline build or GitOps application before promoting across environments.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#DCE4EC] bg-[#F4F7FA] text-[11px] uppercase tracking-wider text-[#64748B]">
                    <th className="py-2.5 px-4">Release / Version</th>
                    <th className="py-2.5 px-4">Artifact & Digest</th>
                    <th className="py-2.5 px-4">CI Provenance</th>
                    <th className="py-2.5 px-4">SonarQube QG</th>
                    <th className="py-2.5 px-4">Trivy Scan</th>
                    <th className="py-2.5 px-4">Promotions</th>
                    <th className="py-2.5 px-4">Created</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DCE4EC]">
                  {filteredReleases.map((rel) => {
                    const trivy = getTrivyCounts(rel.trivySummary);
                    const sqPass = (rel.sonarqubeStatus || '').toUpperCase() === 'OK' || (rel.sonarqubeStatus || '').toUpperCase() === 'PASSED';
                    const sqFail = (rel.sonarqubeStatus || '').toUpperCase() === 'ERROR' || (rel.sonarqubeStatus || '').toUpperCase() === 'FAILED';
                    const relProms = promotions.filter((p) => p.releaseId === rel.id);
                    return (
                      <tr key={rel.id} className="hover:bg-[#EDF2F7]">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#0C3346]">{rel.name}</div>
                          <div className="flex items-center gap-1.5 mt-0.5 text-[11px] font-mono text-[#0C3346]">
                            <Tag className="w-3 h-3" />
                            <span>{rel.versionTag}</span>
                            <span className="text-[#64748B]">· hash {rel.manifestHash.slice(0, 8)}</span>
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono text-[11px]">
                          <div className="text-[#0F2433]">
                            {rel.imageRepository || '—'}:{rel.imageTag}
                          </div>
                          <div className="text-[#64748B] truncate max-w-[220px]">
                            {rel.imageDigest || 'No digest pinned'}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-[11px]">
                          <div className="text-[#0C3346]">
                            {rel.pipelineName || (rel.applicationId ? 'App Snapshot' : 'Manual')}
                            {rel.buildNumber ? ` #${rel.buildNumber}` : ''}
                          </div>
                          <div className="text-[#64748B] flex items-center gap-1 mt-0.5 font-mono">
                            <GitBranch className="w-3 h-3" />
                            <span>{rel.gitBranch}</span>
                            {rel.gitCommitSha && <span>· {shortCommit(rel.gitCommitSha)}</span>}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          {rel.sonarqubeStatus ? (
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium ${
                                sqPass
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : sqFail
                                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                  : 'bg-slate-100 text-slate-700 border border-slate-200'
                              }`}
                            >
                              {sqPass ? <ShieldCheck className="w-3 h-3" /> : <ShieldAlert className="w-3 h-3" />}
                              <span>{rel.sonarqubeStatus}</span>
                            </span>
                          ) : (
                            <span className="text-[#64748B]">N/A</span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono text-[11px]">
                          <div className="flex items-center gap-2">
                            <span className={trivy.critical > 0 ? 'text-rose-700 font-semibold' : 'text-emerald-700'}>
                              CRIT: {trivy.critical}
                            </span>
                            <span className={trivy.high > 0 ? 'text-amber-700' : 'text-[#475569]'}>
                              HIGH: {trivy.high}
                            </span>
                            {trivy.secrets > 0 && (
                              <span className="text-rose-700 font-semibold">SEC: {trivy.secrets}</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-[11px]">
                          {relProms.length === 0 ? (
                            <span className="text-[#64748B]">Not promoted</span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-1">
                              {relProms.slice(0, 4).map((p) => {
                                const envName =
                                  gitops.environments.find((e) => e.id === p.targetEnvironmentId)?.name ||
                                  p.targetEnvironmentId;
                                const ok =
                                  p.status === 'Completed' || p.status === 'Succeeded' || p.status === 'promoted';
                                return (
                                  <span
                                    key={p.id}
                                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border ${
                                      ok
                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                        : p.status === 'PendingApproval'
                                        ? 'border-amber-200 bg-amber-50 text-amber-700'
                                        : 'border-rose-200 bg-rose-50 text-rose-700'
                                    }`}
                                  >
                                    {envName}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-[11px] text-[#64748B]">
                          <div>{rel.createdBy}</div>
                          <div>{formatRelativeTime(rel.createdAt)}</div>
                        </td>
                        <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openCompareModal(rel.id)}
                            className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
                          >
                            Compare
                          </button>
                          <button
                            type="button"
                            onClick={() => openPromoteModal(rel)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0C3346] hover:bg-[#134760] text-[11px] font-semibold text-white cursor-pointer"
                          >
                            <Rocket className="w-3 h-3" />
                            <span>Promote</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Promotion History */}
        <div className="rounded-lg border border-[#CBD5E1] bg-white overflow-hidden">
          <div className="px-4 py-3 border-b border-[#DCE4EC] flex items-center justify-between">
            <span className="text-xs font-semibold text-[#0C3346]">
              Promotion History ({promotions.length})
            </span>
          </div>
          {promotions.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#64748B]">
              No environment promotions triggered yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#DCE4EC] bg-[#F4F7FA] text-[11px] uppercase tracking-wider text-[#64748B]">
                    <th className="py-2.5 px-4">Release</th>
                    <th className="py-2.5 px-4">Promotion Path</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">GitOps Ref</th>
                    <th className="py-2.5 px-4">Triggered By</th>
                    <th className="py-2.5 px-4">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DCE4EC]">
                  {promotions.map((p) => {
                    const rel = releases.find((r) => r.id === p.releaseId);
                    const srcEnv = gitops.environments.find((e) => e.id === p.sourceEnvironmentId);
                    const dstEnv = gitops.environments.find((e) => e.id === p.targetEnvironmentId);
                    return (
                      <tr key={p.id} className="hover:bg-[#EDF2F7]">
                        <td className="py-2.5 px-4">
                          <span className="font-semibold text-[#0C3346]">{rel?.name || p.releaseId}</span>
                          {rel && <span className="ml-1.5 font-mono text-[11px] text-[#0C3346]">{rel.versionTag}</span>}
                        </td>
                        <td className="py-2.5 px-4 text-[#0F2433]">
                          <span className="inline-flex items-center gap-1.5">
                            <span>{srcEnv?.name || 'Release Artifact'}</span>
                            <ArrowRight className="w-3 h-3 text-[#0C3346]" />
                            <span className="font-semibold text-[#0C3346]">{dstEnv?.name || p.targetEnvironmentId}</span>
                          </span>
                        </td>
                        <td className="py-2.5 px-4">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium ${
                              p.status === 'Completed' || p.status === 'Succeeded'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : p.status === 'PendingApproval'
                                ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                : p.status === 'Blocked' || p.status === 'Failed'
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : 'bg-[#EBF2F7] text-[#0C3346] border border-[#CBD8E4]'
                            }`}
                          >
                            {p.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-[#475569]">
                          {p.prUrl ? (
                            <span className="inline-flex items-center gap-1 text-[#0C3346]">
                              <GitPullRequest className="w-3 h-3" />
                              <span className="truncate max-w-[200px]">{p.prUrl}</span>
                            </span>
                          ) : p.commitSha ? (
                            <span>commit {shortCommit(p.commitSha)}</span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-[#475569]">{p.triggeredBy}</td>
                        <td className="py-2.5 px-4 text-[11px] text-[#64748B]">{formatTimestamp(p.createdAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Create Release Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between">
              <h2 className="text-base font-bold text-[#0C3346]">Create Immutable Release</h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleCreateRelease(e)} className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#0F2433] mb-1 font-medium">Release Name *</label>
                  <input
                    type="text"
                    required
                    value={relName}
                    onChange={(e) => setRelName(e.target.value)}
                    placeholder="payments-api-release"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1 font-medium">Version Tag *</label>
                  <input
                    type="text"
                    required
                    value={relVersionTag}
                    onChange={(e) => setRelVersionTag(e.target.value)}
                    placeholder="v1.4.2"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1 font-medium">AppProject</label>
                  <select
                    value={relProjectId}
                    onChange={(e) => setRelProjectId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    {gitops.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                    <option value="default">default</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1 font-medium">Source CI Pipeline (Optional)</label>
                  <select
                    value={relPipelineId}
                    onChange={(e) => handleSelectPipeline(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    <option value="">-- Select CI Pipeline --</option>
                    {ciPipelines.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (build #{p.latestBuild?.buildNumber ?? 'latest'})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1 font-medium">Source Application (Optional)</label>
                  <select
                    value={relApplicationId}
                    onChange={(e) => setRelApplicationId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    <option value="">-- Optional CD Application --</option>
                    {gitops.applications.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.namespace})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1 font-medium">CI Build Number</label>
                  <input
                    type="number"
                    value={relBuildNumber}
                    onChange={(e) => setRelBuildNumber(e.target.value)}
                    placeholder="42"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1 font-medium">Container Image Repository</label>
                  <input
                    type="text"
                    value={relImageRepo}
                    onChange={(e) => setRelImageRepo(e.target.value)}
                    placeholder="harbor.internal/apps/payments"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1 font-medium">Image Tag</label>
                  <input
                    type="text"
                    value={relImageTag}
                    onChange={(e) => setRelImageTag(e.target.value)}
                    placeholder="v1.4.2"
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[#0F2433] mb-1 font-medium">
                    Immutable SHA256 Digest (required for strict environments)
                  </label>
                  <input
                    type="text"
                    value={relImageDigest}
                    onChange={(e) => setRelImageDigest(e.target.value)}
                    placeholder="sha256:..."
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1 font-medium">Git Branch</label>
                  <input
                    type="text"
                    value={relBranch}
                    onChange={(e) => setRelBranch(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1 font-medium">Git Commit SHA</label>
                  <input
                    type="text"
                    value={relGitCommitSha}
                    onChange={(e) => setRelGitCommitSha(e.target.value)}
                    placeholder="abc1234..."
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
              </div>
              <div className="pt-3 border-t border-[#CBD5E1] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="px-3.5 py-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#0C3346] hover:bg-[#134760] font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Create Release Snapshot</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Compare Releases Modal */}
      {compareOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-3xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between">
              <h2 className="text-base font-bold text-[#0C3346] flex items-center gap-2">
                <GitCompare className="w-4 h-4 text-[#0C3346]" />
                <span>Compare Releases</span>
              </h2>
              <button
                type="button"
                onClick={() => setCompareOpen(false)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
                <div className="md:col-span-2">
                  <label className="block text-[#64748B] mb-1">From Release</label>
                  <select
                    value={compareFromId}
                    onChange={(e) => setCompareFromId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    {releases.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.versionTag})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[#64748B] mb-1">To Release</label>
                  <select
                    value={compareToId}
                    onChange={(e) => setCompareToId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    {releases.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.versionTag})
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRunCompare()}
                  disabled={comparing || !compareFromId || !compareToId}
                  className="px-3.5 py-2 rounded bg-[#0C3346] hover:bg-[#134760] text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  {comparing ? 'Comparing...' : 'Diff Releases'}
                </button>
              </div>

              {compareResult && (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-3">
                    <span
                      className={`px-2.5 py-1 rounded text-[11px] font-medium border ${
                        compareResult.digestChanged
                          ? 'bg-amber-50 text-amber-700 border-amber-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      }`}
                    >
                      Image Digest {compareResult.digestChanged ? 'Changed' : 'Unchanged'}
                    </span>
                    <span
                      className={`px-2.5 py-1 rounded text-[11px] font-medium border ${
                        compareResult.manifestHashChanged
                          ? 'bg-amber-50 text-amber-700 border-amber-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      }`}
                    >
                      Manifest Hash {compareResult.manifestHashChanged ? 'Changed' : 'Unchanged'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3">
                      <div className="text-[11px] font-semibold text-[#64748B] mb-2">From Snapshot</div>
                      <pre className="text-[11px] font-mono text-[#0F2433] overflow-x-auto max-h-64">
                        {JSON.stringify(compareResult.from, null, 2)}
                      </pre>
                    </div>
                    <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3">
                      <div className="text-[11px] font-semibold text-[#0C3346] mb-2">To Snapshot</div>
                      <pre className="text-[11px] font-mono text-[#0F2433] overflow-x-auto max-h-64">
                        {JSON.stringify(compareResult.to, null, 2)}
                      </pre>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Promote Release Modal */}
      {promoteRelease && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-[#0C3346]">
                  Promote {promoteRelease.name} ({promoteRelease.versionTag})
                </h2>
                <p className="text-[11px] text-[#64748B]">
                  Evaluates environment policy gates (SonarQube QG, Trivy CVEs, digests, freeze windows, approvals) before updating GitOps state.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPromoteRelease(null)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handlePromote(e)} className="p-6 space-y-4 text-xs">
              {promoteError && (
                <div className="rounded border border-rose-200 bg-rose-50 p-3 flex items-start gap-2 text-rose-700">
                  <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">Policy / Security Gate Blocked Promotion</div>
                    <div className="mt-0.5 text-[11px]">{promoteError}</div>
                  </div>
                </div>
              )}
              {promoteApprovalNotice && (
                <div className="rounded border border-amber-200 bg-amber-50 p-3 flex items-start justify-between gap-2 text-amber-700">
                  <div className="flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold">Approval Request Queued</div>
                      <div className="mt-0.5 text-[11px]">{promoteApprovalNotice}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate('/cd/approvals')}
                    className="px-2.5 py-1 rounded bg-amber-600 text-white font-semibold whitespace-nowrap cursor-pointer"
                  >
                    Open Approvals
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#0F2433] mb-1 font-medium">Source Environment (Optional)</label>
                  <select
                    value={promoteSourceEnvId}
                    onChange={(e) => setPromoteSourceEnvId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    <option value="">-- Direct Artifact --</option>
                    {gitops.environments.map((env) => (
                      <option key={env.id} value={env.id}>
                        {env.name} ({env.type})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1 font-medium">Target Environment *</label>
                  <select
                    required
                    value={promoteTargetEnvId}
                    onChange={(e) => setPromoteTargetEnvId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    <option value="">-- Select Target Environment --</option>
                    {gitops.environments.map((env) => (
                      <option key={env.id} value={env.id}>
                        {env.name} ({env.type})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[#0F2433] mb-1 font-medium">Target Application (Optional)</label>
                  <select
                    value={promoteTargetAppId}
                    onChange={(e) => setPromoteTargetAppId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    <option value="">-- None / GitOps Repo Only --</option>
                    {gitops.applications.map((app) => (
                      <option key={app.id} value={app.id}>
                        {app.name} ({app.namespace})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="rounded border border-[#CBD5E1] bg-white p-4 space-y-3">
                <label className="flex items-center gap-2 text-[#0C3346] font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={promoteUpdateGit}
                    onChange={(e) => setPromoteUpdateGit(e.target.checked)}
                  />
                  <span>Update GitOps Repository (Git Commit or Pull Request)</span>
                </label>

                {promoteUpdateGit && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                    <div>
                      <label className="block text-[#64748B] mb-1">GitOps Repository</label>
                      <select
                        value={promoteRepoId}
                        onChange={(e) => setPromoteRepoId(e.target.value)}
                        className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-[#0C3346]"
                      >
                        <option value="">-- Select Repository --</option>
                        {gitops.repositories.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[#64748B] mb-1">Commit Mode</label>
                      <select
                        value={promoteCommitMode}
                        onChange={(e) =>
                          setPromoteCommitMode(e.target.value as 'DirectCommit' | 'PullRequest')
                        }
                        className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 text-[#0C3346]"
                      >
                        <option value="PullRequest">Open Pull Request</option>
                        <option value="DirectCommit">Direct Commit</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[#64748B] mb-1">Target Branch</label>
                      <input
                        type="text"
                        value={promoteBranch}
                        onChange={(e) => setPromoteBranch(e.target.value)}
                        className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 font-mono text-[#0C3346]"
                      />
                    </div>
                    <div>
                      <label className="block text-[#64748B] mb-1">Target File Path</label>
                      <input
                        type="text"
                        value={promoteFilePath}
                        onChange={(e) => setPromoteFilePath(e.target.value)}
                        className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 font-mono text-[#0C3346]"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[#64748B] mb-1">Manifest / Values Key</label>
                      <input
                        type="text"
                        value={promoteManifestKey}
                        onChange={(e) => setPromoteManifestKey(e.target.value)}
                        placeholder="image.tag"
                        className="w-full rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1.5 font-mono text-[#0C3346]"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-[#CBD5E1] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPromoteRelease(null)}
                  className="px-3.5 py-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={promoting || !promoteTargetEnvId}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#0C3346] hover:bg-[#134760] font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {promoting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Rocket className="w-3.5 h-3.5" />}
                  <span>Execute Promotion</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Layout>
  );
};
