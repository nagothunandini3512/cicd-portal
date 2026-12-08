import React, { useEffect, useState } from 'react';
import { Check, FolderGit2, GitBranch, Layers, Loader2, RefreshCw, X } from 'lucide-react';
import { aiService } from '../../services/aiService';
import { AIContextOptions, AIContextRefs } from '../../types/ai';

interface ContextSelectorModalProps {
  open: boolean;
  initialContext: AIContextRefs;
  onClose: () => void;
  onApply: (next: AIContextRefs) => void;
}

export const ContextSelectorModal: React.FC<ContextSelectorModalProps> = ({
  open,
  initialContext,
  onClose,
  onApply,
}) => {
  const [options, setOptions] = useState<AIContextOptions | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [draft, setDraft] = useState<AIContextRefs>(initialContext);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeFiles, setTreeFiles] = useState<string[]>([]);
  const [commits, setCommits] = useState<Array<{ sha: string; short_sha: string; message: string }>>([]);

  useEffect(() => {
    if (!open) return;
    setDraft(initialContext);
    setLoading(true);
    setError(null);
    aiService
      .getContextOptions()
      .then((res) => setOptions(res))
      .catch((err: any) => setError(err?.message || 'Unable to load tenant context options.'))
      .finally(() => setLoading(false));
  }, [open, initialContext]);

  const loadGitMetadata = async (repoUrl: string, branch: string, connId?: string | null) => {
    if (!repoUrl) return;
    setTreeLoading(true);
    try {
      const [treeRes, commitsRes] = await Promise.all([
        aiService.getGitTree({
          repository_url: repoUrl,
          ref: branch || 'main',
          github_connection_id: connId || undefined,
        }),
        aiService.getGitCommits({
          repository_url: repoUrl,
          branch: branch || 'main',
          github_connection_id: connId || undefined,
        }),
      ]);
      setTreeFiles((treeRes.tree || []).filter((t) => t.type === 'blob').map((t) => t.path));
      setCommits(commitsRes.commits || []);
    } catch {
      setTreeFiles([]);
      setCommits([]);
    } finally {
      setTreeLoading(false);
    }
  };

  useEffect(() => {
    if (open && draft.repository_url) {
      loadGitMetadata(
        draft.repository_url,
        draft.branch || 'main',
        draft.github_connection_id
      );
    }
  }, [open, draft.repository_url, draft.branch, draft.github_connection_id]);

  if (!open) return null;

  const selectedPipeline = options?.pipelines.find((p) => p.id === draft.pipeline_id);
  const selectedRepoObj = options?.repositories.find(
    (r) => (r.html_url || r.clone_url) === draft.repository_url
  );

  const toggleFile = (fp: string) => {
    const current = draft.selected_files || [];
    const next = current.includes(fp) ? current.filter((x) => x !== fp) : [...current, fp].slice(0, 8);
    setDraft((prev) => ({ ...prev, selected_files: next, include_git: true }));
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl flex flex-col max-h-[86vh]">
        <div className="px-5 py-3.5 border-b border-[#DCE4EC] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#0C3346]" />
            <h2 className="text-sm font-bold text-[#0C3346]">Attach Platform & Repository Context</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {loading ? (
            <div className="flex items-center gap-2 py-8 justify-center text-[#64748B]">
              <Loader2 className="w-4 h-4 animate-spin text-[#0C3346]" />
              <span>Loading repositories, pipelines, builds, and ArgoCD applications...</span>
            </div>
          ) : error ? (
            <div className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-rose-700">
              {error}
            </div>
          ) : (
            <>
              {/* Repository & Branch */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                    GitHub Repository
                  </label>
                  <select
                    value={draft.repository_url || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      const match = options?.repositories.find(
                        (r) => (r.html_url || r.clone_url) === val
                      );
                      setDraft((prev) => ({
                        ...prev,
                        repository_url: val || null,
                        github_connection_id: match?.github_connection_id || prev.github_connection_id,
                        branch: match?.default_branch || prev.branch || 'main',
                        commit_id: null,
                        selected_files: [],
                        include_git: Boolean(val),
                      }));
                    }}
                    className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346]"
                  >
                    <option value="">None selected</option>
                    {(options?.repositories || []).map((repo) => {
                      const url = repo.html_url || repo.clone_url || '';
                      return (
                        <option key={url || repo.full_name} value={url}>
                          {repo.full_name}
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                    Branch / Commit SHA
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={draft.branch || ''}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, branch: e.target.value || 'main' }))
                      }
                      placeholder={selectedRepoObj?.default_branch || 'main'}
                      className="flex-1 px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346]"
                    />
                    <select
                      value={draft.commit_id || ''}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, commit_id: e.target.value || null }))
                      }
                      className="w-36 px-2 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346] font-mono"
                    >
                      <option value="">Latest HEAD</option>
                      {commits.map((c) => (
                        <option key={c.sha} value={c.sha}>
                          {c.short_sha} - {c.message.slice(0, 20)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Repo Files */}
              {draft.repository_url && (
                <div className="rounded-lg border border-[#CBD5E1] bg-white p-3">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-1.5 font-semibold text-[#0F2433]">
                      <FolderGit2 className="w-3.5 h-3.5 text-[#0C3346]" />
                      <span>Select Repository Files ({(draft.selected_files || []).length}/8)</span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        loadGitMetadata(
                          draft.repository_url || '',
                          draft.branch || 'main',
                          draft.github_connection_id
                        )
                      }
                      className="inline-flex items-center gap-1 text-[11px] text-[#0C3346] hover:underline cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${treeLoading ? 'animate-spin' : ''}`} />
                      Refresh Tree
                    </button>
                  </div>
                  {treeLoading ? (
                    <div className="text-[11px] text-[#64748B] py-2">Loading repository tree...</div>
                  ) : treeFiles.length === 0 ? (
                    <div className="text-[11px] text-[#64748B] py-1">
                      No file tree loaded yet or branch not found.
                    </div>
                  ) : (
                    <div className="max-h-36 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1">
                      {treeFiles.slice(0, 100).map((fp) => {
                        const checked = (draft.selected_files || []).includes(fp);
                        return (
                          <button
                            key={fp}
                            type="button"
                            onClick={() => toggleFile(fp)}
                            className={`flex items-center gap-2 px-2 py-1 rounded text-left font-mono text-[11px] truncate cursor-pointer ${
                              checked
                                ? 'bg-[#EBF2F7] text-[#0C3346] border border-[#0C3346]/40'
                                : 'text-[#475569] hover:bg-[#EDF2F7] border border-transparent'
                            }`}
                          >
                            <Check className={`w-3 h-3 shrink-0 ${checked ? 'opacity-100' : 'opacity-0'}`} />
                            <span className="truncate">{fp}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Pipeline / Build / Stage */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                    Jenkins Pipeline
                  </label>
                  <select
                    value={draft.pipeline_id || ''}
                    onChange={(e) => {
                      const pId = e.target.value;
                      const pipe = options?.pipelines.find((p) => p.id === pId);
                      setDraft((prev) => ({
                        ...prev,
                        pipeline_id: pId || null,
                        pipeline_name: pipe?.name || null,
                        repository_url: prev.repository_url || pipe?.repository_url || null,
                        github_connection_id:
                          prev.github_connection_id || pipe?.github_connection_id || null,
                        branch: pipe?.branches?.[0] || prev.branch || 'main',
                        build_number: pipe?.builds?.[0]?.build_number ?? null,
                      }));
                    }}
                    className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346]"
                  >
                    <option value="">None selected</option>
                    {(options?.pipelines || []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                    Build Number
                  </label>
                  <select
                    value={draft.build_number ?? ''}
                    disabled={!selectedPipeline}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        build_number: e.target.value ? Number(e.target.value) : null,
                      }))
                    }
                    className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346] disabled:opacity-50"
                  >
                    <option value="">Latest build</option>
                    {(selectedPipeline?.builds || []).map((b) => (
                      <option key={b.id} value={b.build_number}>
                        #{b.build_number} ({b.branch} - {b.status})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                    Stage Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={draft.stage_name || ''}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, stage_name: e.target.value || null }))
                    }
                    placeholder="e.g. Build, Security, Docker Push"
                    className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346]"
                  />
                </div>
              </div>

              {/* ArgoCD Application */}
              <div>
                <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                  ArgoCD Application
                </label>
                <select
                  value={draft.argocd_application_id || ''}
                  onChange={(e) => {
                    const id = e.target.value;
                    const app = options?.argocd_applications.find((a) => a.id === id);
                    setDraft((prev) => ({
                      ...prev,
                      argocd_application_id: id || null,
                      argocd_application_name: app?.name || null,
                    }));
                  }}
                  className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346]"
                >
                  <option value="">None selected</option>
                  {(options?.argocd_applications || []).map((app) => (
                    <option key={app.id} value={app.id}>
                      {app.name} ({app.sync_status} / {app.health_status})
                    </option>
                  ))}
                </select>
              </div>

              {/* Tool Toggles */}
              <div>
                <label className="block text-[11px] font-semibold text-[#64748B] mb-1.5">
                  Included Platform Sources
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {[
                    { key: 'include_jenkins_logs', label: 'Jenkins Logs' },
                    { key: 'include_sonarqube', label: 'SonarQube Results' },
                    { key: 'include_nexus', label: 'Nexus Artifacts' },
                    { key: 'include_trivy', label: 'Trivy Reports' },
                    { key: 'include_harbor', label: 'Harbor Images' },
                    { key: 'include_git', label: 'Git Repository' },
                  ].map((item) => {
                    const checked = Boolean((draft as any)[item.key]);
                    return (
                      <label
                        key={item.key}
                        className={`flex items-center gap-2 px-2.5 py-2 rounded-md border cursor-pointer ${
                          checked
                            ? 'border-[#0C3346]/40 bg-[#EBF2F7] text-[#0C3346]'
                            : 'border-[#CBD5E1] bg-[#F8FAFC] text-[#475569]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, [item.key]: e.target.checked }))
                          }
                          className="accent-[#0C3346]"
                        />
                        <span>{item.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="px-5 py-3 border-t border-[#DCE4EC] flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              setDraft({});
              onApply({});
              onClose();
            }}
            className="px-3 py-1.5 rounded-md text-xs text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
          >
            Clear All
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-md border border-[#CBD5E1] text-xs text-[#0F2433] hover:bg-[#EDF2F7] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                onApply(draft);
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span>Attach Context</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
