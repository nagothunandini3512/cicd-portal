import React, { useEffect, useState } from 'react';
import {
  FileCode2,
  FolderGit2,
  GitBranch,
  GitCommit,
  Layers,
  Loader2,
  Package,
  RefreshCw,
  Tag,
  X,
} from 'lucide-react';
import { cdApi } from '../../services/gitops/cdApi';
import { CDRepoDiscoveryResult, GitOpsRepository } from '../../types/gitops';

interface RepoDiscoveryDrawerProps {
  open: boolean;
  repository: GitOpsRepository | null;
  onClose: () => void;
  onSelectPath?: (selection: {
    repoId: string;
    ref: string;
    path: string;
    sourceKind: 'KubernetesYAML' | 'HelmGit' | 'Kustomize' | 'HelmRepo' | 'OciHelm';
  }) => void;
}

export const RepoDiscoveryDrawer: React.FC<RepoDiscoveryDrawerProps> = ({
  open,
  repository,
  onClose,
  onSelectPath,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedRef, setSelectedRef] = useState('');
  const [discovery, setDiscovery] = useState<CDRepoDiscoveryResult | null>(null);
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [previewContent, setPreviewContent] = useState('');
  const [loadingFile, setLoadingFile] = useState(false);

  const runDiscover = async (refOverride?: string) => {
    if (!repository) return;
    setLoading(true);
    setError('');
    try {
      const res = await cdApi.discoverRepository(repository.id, {
        ref: refOverride || undefined,
      });
      setDiscovery(res);
      if (!refOverride && res.default_branch) {
        setSelectedRef(res.default_branch);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to discover repository contents.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && repository) {
      setDiscovery(null);
      setPreviewPath(null);
      setPreviewContent('');
      setSelectedRef('');
      void runDiscover();
    }
  }, [open, repository?.id]);

  const handlePreviewFile = async (filePath: string) => {
    if (!repository) return;
    setPreviewPath(filePath);
    setLoadingFile(true);
    try {
      const res = await cdApi.fetchRepositoryFile(
        repository.id,
        filePath,
        selectedRef || discovery?.default_branch || 'main'
      );
      setPreviewContent(res.content || '');
    } catch (err: any) {
      setPreviewContent(`Unable to load file: ${err?.message || 'Error'}`);
    } finally {
      setLoadingFile(false);
    }
  };

  if (!open || !repository) return null;

  const activeRef = selectedRef || discovery?.default_branch || 'main';
  const helmCharts = discovery?.detected?.helm_charts || [];
  const kustomizeDirs = discovery?.detected?.kustomize_dirs || [];
  const yamlDirs = discovery?.detected?.yaml_dirs || [];
  const valuesFiles = discovery?.detected?.values_files || [];

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/70">
      <div className="w-full max-w-3xl bg-[#F4F7FA] border-l border-[#CBD5E1] h-full flex flex-col shadow-2xl">
        <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FolderGit2 className="w-4 h-4 text-[#0C3346] shrink-0" />
              <h3 className="text-sm font-bold text-[#0C3346] truncate">
                Repository Discovery · {repository.name}
              </h3>
            </div>
            <p className="text-[11px] font-mono text-[#64748B] truncate mt-0.5">{repository.url}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Controls bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-3">
            <div className="flex items-center gap-2">
              <GitBranch className="w-3.5 h-3.5 text-[#0C3346]" />
              <span className="text-xs text-[#0F2433]">Branch / Tag:</span>
              <select
                value={activeRef}
                onChange={(e) => {
                  setSelectedRef(e.target.value);
                  void runDiscover(e.target.value);
                }}
                disabled={loading}
                className="rounded border border-[#CBD5E1] bg-[#F4F7FA] px-2.5 py-1 text-xs font-mono text-[#0C3346]"
              >
                {(discovery?.branches || []).map((b) => (
                  <option key={b} value={b}>
                    branch: {b}
                  </option>
                ))}
                {(discovery?.tags || []).slice(0, 15).map((t) => (
                  <option key={t} value={t}>
                    tag: {t}
                  </option>
                ))}
                {!discovery?.branches?.length && <option value={activeRef}>{activeRef}</option>}
              </select>
            </div>
            <button
              type="button"
              onClick={() => void runDiscover(activeRef)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] hover:text-[#0C3346] cursor-pointer disabled:opacity-50"
            >
              {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              <span>Scan Repository</span>
            </button>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
              {error}
            </div>
          )}

          {discovery?.warning && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-700">
              {discovery.warning}
            </div>
          )}

          {loading && !discovery ? (
            <div className="py-12 flex flex-col items-center justify-center text-xs text-[#64748B] gap-2">
              <Loader2 className="w-5 h-5 animate-spin text-[#0C3346]" />
              <span>Scanning branches, Helm charts, Kustomize overlays, and YAML directories...</span>
            </div>
          ) : (
            discovery && (
              <>
                {/* Auto-detected deployable paths */}
                <div className="space-y-3">
                  <div className="text-xs font-semibold text-[#0C3346]">
                    Detected Deployable Paths ({helmCharts.length + kustomizeDirs.length + yamlDirs.length})
                  </div>

                  {helmCharts.length === 0 && kustomizeDirs.length === 0 && yamlDirs.length === 0 && (
                    <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 text-xs text-[#64748B]">
                      No Helm, Kustomize, or Kubernetes YAML paths were auto-detected on ref <span className="font-mono text-[#0C3346]">{activeRef}</span>.
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {helmCharts.map((p) => (
                      <div
                        key={`helm-${p}`}
                        className="rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-3 flex flex-col justify-between gap-2"
                      >
                        <div>
                          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
                            <Package className="w-3.5 h-3.5" />
                            <span>Helm Chart</span>
                          </div>
                          <div className="text-xs font-mono text-[#0C3346] mt-1 break-all">{p}</div>
                        </div>
                        {onSelectPath && (
                          <button
                            type="button"
                            onClick={() =>
                              onSelectPath({
                                repoId: repository.id,
                                ref: activeRef,
                                path: p,
                                sourceKind: 'HelmGit',
                              })
                            }
                            className="w-full py-1 rounded bg-[#0C3346] hover:bg-[#134760] text-[11px] font-medium text-white cursor-pointer"
                          >
                            Use in App Wizard
                          </button>
                        )}
                      </div>
                    ))}

                    {kustomizeDirs.map((p) => (
                      <div
                        key={`kust-${p}`}
                        className="rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-3 flex flex-col justify-between gap-2"
                      >
                        <div>
                          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#0C3346]">
                            <Layers className="w-3.5 h-3.5" />
                            <span>Kustomize Overlay</span>
                          </div>
                          <div className="text-xs font-mono text-[#0C3346] mt-1 break-all">{p}</div>
                        </div>
                        {onSelectPath && (
                          <button
                            type="button"
                            onClick={() =>
                              onSelectPath({
                                repoId: repository.id,
                                ref: activeRef,
                                path: p,
                                sourceKind: 'Kustomize',
                              })
                            }
                            className="w-full py-1 rounded bg-[#0C3346] hover:bg-[#134760] text-[11px] font-medium text-white cursor-pointer"
                          >
                            Use in App Wizard
                          </button>
                        )}
                      </div>
                    ))}

                    {yamlDirs.map((p) => (
                      <div
                        key={`yaml-${p}`}
                        className="rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-3 flex flex-col justify-between gap-2"
                      >
                        <div>
                          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-indigo-700">
                            <FileCode2 className="w-3.5 h-3.5" />
                            <span>Kubernetes YAML</span>
                          </div>
                          <div className="text-xs font-mono text-[#0C3346] mt-1 break-all">{p}</div>
                        </div>
                        {onSelectPath && (
                          <button
                            type="button"
                            onClick={() =>
                              onSelectPath({
                                repoId: repository.id,
                                ref: activeRef,
                                path: p,
                                sourceKind: 'KubernetesYAML',
                              })
                            }
                            className="w-full py-1 rounded bg-[#0C3346] hover:bg-[#134760] text-[11px] font-medium text-white cursor-pointer"
                          >
                            Use in App Wizard
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Helm repo charts if Helm type */}
                {discovery.charts && discovery.charts.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-[#0C3346]">
                      Helm Repository Charts ({discovery.charts.length})
                    </div>
                    <div className="rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] divide-y divide-[#CBD5E1]">
                      {discovery.charts.slice(0, 20).map((ch, idx) => (
                        <div key={idx} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                          <div className="min-w-0">
                            <span className="font-mono font-semibold text-[#0C3346]">{ch.name}</span>
                            <span className="ml-2 text-[#0C3346] font-mono">v{ch.version}</span>
                            {ch.description && (
                              <p className="text-[11px] text-[#64748B] mt-0.5 truncate">{ch.description}</p>
                            )}
                          </div>
                          {onSelectPath && (
                            <button
                              type="button"
                              onClick={() =>
                                onSelectPath({
                                  repoId: repository.id,
                                  ref: ch.version || 'latest',
                                  path: ch.name,
                                  sourceKind: repository.type === 'OCI' ? 'OciHelm' : 'HelmRepo',
                                })
                              }
                              className="px-2.5 py-1 rounded bg-[#0C3346] hover:bg-[#134760] text-[11px] font-medium text-white shrink-0 cursor-pointer"
                            >
                              Use in App Wizard
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Values files */}
                {valuesFiles.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-[#0C3346]">Detected Helm Values Files</div>
                    <div className="flex flex-wrap gap-2">
                      {valuesFiles.map((vf) => (
                        <button
                          key={vf}
                          type="button"
                          onClick={() => void handlePreviewFile(vf)}
                          className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346] text-[11px] font-mono text-[#0F2433] cursor-pointer"
                        >
                          {vf}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Recent Commits */}
                {discovery.recent_commits && discovery.recent_commits.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-[#0C3346] flex items-center gap-1.5">
                      <GitCommit className="w-3.5 h-3.5 text-[#0C3346]" />
                      <span>Recent Commits</span>
                    </div>
                    <div className="rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] divide-y divide-[#CBD5E1]">
                      {discovery.recent_commits.slice(0, 6).map((c) => (
                        <div key={c.sha} className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs">
                          <div className="min-w-0">
                            <div className="text-[#0F2433] truncate">{c.message}</div>
                            <div className="text-[11px] text-[#64748B]">
                              {c.author || 'git'} {c.date ? `· ${new Date(c.date).toLocaleString()}` : ''}
                            </div>
                          </div>
                          <span className="font-mono text-[11px] text-[#0C3346] shrink-0">
                            {c.sha.slice(0, 7)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Repository Files Tree & Preview */}
                {discovery.files && discovery.files.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-[#0C3346] flex items-center gap-1.5">
                      <Tag className="w-3.5 h-3.5 text-[#0C3346]" />
                      <span>Files Preview ({discovery.files.length} shown)</span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                      <div className="md:col-span-5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] max-h-64 overflow-y-auto divide-y divide-[#DCE4EC]">
                        {discovery.files.slice(0, 60).map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => void handlePreviewFile(f)}
                            className={`w-full text-left px-3 py-1.5 text-[11px] font-mono truncate cursor-pointer ${
                              previewPath === f
                                ? 'bg-[#EBF2F7] text-[#0C3346]'
                                : 'text-[#0F2433] hover:bg-[#EDF2F7]'
                            }`}
                          >
                            {f}
                          </button>
                        ))}
                      </div>
                      <div className="md:col-span-7 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] p-3 max-h-64 overflow-auto">
                        {previewPath ? (
                          loadingFile ? (
                            <div className="flex items-center gap-2 text-xs text-[#64748B]">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading {previewPath}...
                            </div>
                          ) : (
                            <>
                              <div className="text-[11px] font-mono text-[#0C3346] mb-2 border-b border-[#DCE4EC] pb-1">
                                {previewPath}
                              </div>
                              <pre className="text-[11px] font-mono text-[#0F2433] whitespace-pre-wrap">
                                {previewContent}
                              </pre>
                            </>
                          )
                        ) : (
                          <div className="text-xs text-[#64748B] py-8 text-center">
                            Select any file on the left to inspect its contents (Secret values automatically redacted).
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )
          )}
        </div>
      </div>
    </div>
  );
};
