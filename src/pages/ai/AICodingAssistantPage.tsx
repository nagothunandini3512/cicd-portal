import React, { useEffect } from 'react';
import {
  AlertTriangle,
  Check,
  Code2,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  History,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { SafeMarkdown } from '../../components/ai/SafeMarkdown';
import { DiffPatchViewer } from '../../components/ai/DiffPatchViewer';
import { aiService } from '../../services/aiService';
import { useApp } from '../../context/AppContext';
import { useAI } from '../../context/AIContext';

const QUICK_TASKS: Array<{ label: string; taskType: string; prompt: string }> = [
  {
    label: 'Explain Selected Files',
    taskType: 'explain_code',
    prompt: 'Explain the architecture, entrypoints, dependencies, and runtime behavior of the selected files.',
  },
  {
    label: 'Find Bugs & Edge Cases',
    taskType: 'debug_code',
    prompt: 'Inspect the selected files for potential bugs, race conditions, null/error handling flaws, and edge cases.',
  },
  {
    label: 'Generate Production Dockerfile',
    taskType: 'dockerfile',
    prompt: 'Generate a multi-stage, non-root, cache-optimized Dockerfile tailored to this repository.',
  },
  {
    label: 'Upgrade Java 11 → Java 21',
    taskType: 'code_patch',
    prompt: 'Upgrade this Java/Maven or Gradle project safely from Java 11 to Java 21 with minimal compatible changes.',
  },
  {
    label: 'Add Missing Unit Tests',
    taskType: 'unit_tests',
    prompt: 'Generate focused unit tests covering core business logic and error paths for the selected files.',
  },
  {
    label: 'Fix pom.xml / package.json',
    taskType: 'fix_build_config',
    prompt: 'Inspect the build manifest and identify dependency, plugin, or publishing configuration issues.',
  },
  {
    label: 'Generate K8s / Helm Manifests',
    taskType: 'kubernetes',
    prompt: 'Generate production Kubernetes Deployment, Service, HPA, and Ingress YAML with probes and resource limits.',
  },
  {
    label: 'Generate Terraform / Ansible',
    taskType: 'terraform',
    prompt: 'Generate modular Terraform HCL (variables, main, outputs) or Ansible playbook tailored to this service.',
  },
];

export const AICodingAssistantPage: React.FC = () => {
  const { addToast } = useApp();
  const {
    contextOptions: options,
    refreshContextOptions,
    codingState,
    updateCodingState,
    loadCodingRepoTreeAndCommits,
    askCodingAssistant,
    proposeCodingPatch,
    refreshCodingHistory,
    restoreCodingHistoryItem,
  } = useAI();

  const {
    selectedRepoUrl,
    githubConnId,
    branch,
    commitSha,
    treeLoading,
    files,
    commits,
    selectedFiles,
    inspectedFile,
    instruction,
    running,
    proposing,
    answer,
    proposal,
    error,
    history,
    historyLoading,
  } = codingState;

  useEffect(() => {
    if (!options) {
      refreshContextOptions();
    }
    refreshCodingHistory();
  }, [options, refreshContextOptions, refreshCodingHistory]);

  useEffect(() => {
    if (selectedRepoUrl && files.length === 0 && !treeLoading) {
      loadCodingRepoTreeAndCommits(selectedRepoUrl, branch, githubConnId);
    }
  }, [selectedRepoUrl, branch, githubConnId, files.length, treeLoading, loadCodingRepoTreeAndCommits]);

  const toggleFileSelection = async (fp: string) => {
    const exists = selectedFiles.includes(fp);
    const next = exists ? selectedFiles.filter((x) => x !== fp) : [...selectedFiles, fp].slice(0, 6);
    updateCodingState({ selectedFiles: next });
    if (!exists && selectedRepoUrl) {
      try {
        const res = await aiService.getGitFile({
          repository_url: selectedRepoUrl,
          file_path: fp,
          ref: commitSha || branch || 'main',
          github_connection_id: githubConnId,
        });
        updateCodingState({ inspectedFile: { path: res.path, content: res.content } });
      } catch {
        // ignore preview fetch error
      }
    }
  };

  return (
    <Layout
      breadcrumbs={[{ label: 'AI Copilot', to: '/ai/chat' }, { label: 'Coding Assistant' }]}
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold text-[#0C3346] flex items-center gap-2">
              <Code2 className="w-5 h-5 text-[#0C3346]" />
              Repository-Aware Coding Assistant
            </h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              Inspect connected GitHub files & commits, generate IaC/app code, and propose reviewed Pull Request patches.
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-[#DCE4EC] bg-white p-4 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
          <div className="md:col-span-2">
            <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
              Connected Repository
            </label>
            <select
              value={selectedRepoUrl}
              onChange={(e) => {
                const url = e.target.value;
                const match = options?.repositories.find((r) => (r.html_url || r.clone_url) === url);
                const nextConn = match?.github_connection_id || null;
                const nextBranch = match?.default_branch || 'main';
                updateCodingState({
                  selectedRepoUrl: url,
                  githubConnId: nextConn,
                  branch: nextBranch,
                  selectedFiles: [],
                  commitSha: '',
                  files: [],
                  inspectedFile: null,
                });
                if (url) {
                  loadCodingRepoTreeAndCommits(url, nextBranch, nextConn);
                }
              }}
              className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346]"
            >
              <option value="">Select repository...</option>
              {(options?.repositories || []).map((r) => {
                const url = r.html_url || r.clone_url || '';
                return (
                  <option key={url || r.full_name} value={url}>
                    {r.full_name}
                  </option>
                );
              })}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#64748B] mb-1">Branch</label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={branch}
                onChange={(e) => updateCodingState({ branch: e.target.value })}
                className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346] font-mono"
              />
              <button
                type="button"
                onClick={() => loadCodingRepoTreeAndCommits(selectedRepoUrl, branch, githubConnId)}
                className="px-2.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] text-[#64748B] hover:text-[#0C3346] cursor-pointer"
                title="Refresh files"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${treeLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
              Commit Pin (Optional)
            </label>
            <select
              value={commitSha}
              onChange={(e) => updateCodingState({ commitSha: e.target.value })}
              className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346] font-mono"
            >
              <option value="">Branch HEAD</option>
              {commits.map((c) => (
                <option key={c.sha} value={c.sha}>
                  {c.short_sha} · {c.message.slice(0, 26)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 rounded-xl border border-[#DCE4EC] bg-white flex flex-col max-h-[640px]">
            <div className="px-4 py-3 border-b border-[#DCE4EC] flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-[#0C3346]">
                <FolderGit2 className="w-4 h-4 text-[#0C3346]" />
                <span>Repository Files ({selectedFiles.length}/6)</span>
              </div>
              {selectedFiles.length > 0 && (
                <button
                  type="button"
                  onClick={() => updateCodingState({ selectedFiles: [] })}
                  className="text-[11px] text-[#64748B] hover:text-[#0C3346] cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-0.5 text-xs">
              {treeLoading ? (
                <div className="py-10 flex items-center justify-center gap-2 text-[#64748B]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#0C3346]" />
                  <span>Loading file tree...</span>
                </div>
              ) : files.length === 0 ? (
                <div className="py-10 px-4 text-center text-[#64748B]">
                  Connect a GitHub account and select a repository to browse source files.
                </div>
              ) : (
                files.map((fp) => {
                  const checked = selectedFiles.includes(fp);
                  return (
                    <button
                      key={fp}
                      type="button"
                      onClick={() => toggleFileSelection(fp)}
                      className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left font-mono text-[11px] cursor-pointer transition-colors ${
                        checked
                          ? 'bg-[#EBF2F7] text-[#0C3346] border border-[#0C3346]/40'
                          : 'text-[#475569] hover:bg-[#EDF2F7] border border-transparent'
                      }`}
                    >
                      <Check className={`w-3.5 h-3.5 shrink-0 ${checked ? 'opacity-100' : 'opacity-0'}`} />
                      <span className="truncate">{fp}</span>
                    </button>
                  );
                })
              )}
            </div>

            {inspectedFile && (
              <div className="border-t border-[#DCE4EC] p-3 bg-[#F4F7FA]">
                <div className="text-[11px] font-mono font-semibold text-[#0C3346] truncate mb-1.5">
                  Preview: {inspectedFile.path}
                </div>
                <pre className="max-h-36 overflow-auto text-[10.5px] font-mono text-[#475569] whitespace-pre">
                  {inspectedFile.content.slice(0, 2000)}
                </pre>
              </div>
            )}
          </div>

          <div className="lg:col-span-8 space-y-4">
            <div className="rounded-xl border border-[#DCE4EC] bg-white p-3">
              <div className="text-[11px] font-semibold text-[#64748B] mb-2">
                Quick DevOps & Code Actions
              </div>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_TASKS.map((qt) => (
                  <button
                    key={qt.label}
                    type="button"
                    onClick={() => {
                      updateCodingState({ instruction: qt.prompt });
                      askCodingAssistant(qt.prompt, qt.taskType);
                    }}
                    className="px-2.5 py-1 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346]/40 hover:text-[#0C3346] text-[11px] text-[#0F2433] cursor-pointer"
                  >
                    {qt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[#DCE4EC] bg-white p-4 space-y-3">
              <textarea
                rows={4}
                value={instruction}
                onChange={(e) => updateCodingState({ instruction: e.target.value })}
                placeholder="Ask AI Copilot to explain code, upgrade Java 11→21, generate Dockerfile/K8s/Terraform, or describe a concrete code patch to review and open as a Pull Request..."
                className="w-full rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] p-3 text-xs text-[#0C3346] placeholder-[#94A3B8] focus:outline-none focus:border-[#0C3346]"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] text-[#64748B] flex items-center gap-1.5">
                  <GitBranch className="w-3.5 h-3.5 text-[#0C3346]" />
                  <span>
                    {selectedFiles.length > 0
                      ? `${selectedFiles.length} file(s) attached`
                      : 'Tip: Select files on the left to attach exact source lines'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={running || proposing || !instruction.trim()}
                    onClick={() => askCodingAssistant()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                  >
                    {running ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    <span>Generate / Explain</span>
                  </button>
                  <button
                    type="button"
                    disabled={proposing || running || !selectedRepoUrl || selectedFiles.length === 0 || !instruction.trim()}
                    onClick={proposeCodingPatch}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-emerald-200 bg-emerald-50 hover:bg-emerald-50 disabled:opacity-40 text-emerald-700 text-xs font-semibold cursor-pointer"
                  >
                    {proposing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <GitPullRequest className="w-3.5 h-3.5" />
                    )}
                    <span>Propose Patch & PR</span>
                  </button>
                </div>
              </div>
            </div>

            {(history.length > 0 || historyLoading) && (
              <div className="rounded-xl border border-[#DCE4EC] bg-white p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between text-[11px] font-semibold text-[#64748B]">
                  <span className="flex items-center gap-1.5">
                    <History className="w-3.5 h-3.5 text-[#0C3346]" />
                    Previous Coding Q&amp;A History ({history.length})
                  </span>
                  {historyLoading && <Loader2 className="w-3 h-3 animate-spin text-[#0C3346]" />}
                </div>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {history.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => restoreCodingHistoryItem(item)}
                      className="shrink-0 max-w-[260px] text-left rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0C3346]/40 px-3 py-2 cursor-pointer"
                    >
                      <div className="font-semibold text-[#0C3346] truncate">
                        {item.result?.question || item.summary}
                      </div>
                      <div className="text-[10px] text-[#64748B] mt-1">
                        {item.analysis_type === 'code_patch' ? 'Patch' : 'Q&A'} ·{' '}
                        {new Date(item.created_at).toLocaleString()}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {error && (
              <div className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-700 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {proposal && (
              <DiffPatchViewer
                proposal={proposal}
                githubConnectionId={githubConnId}
                onDiscard={() => updateCodingState({ proposal: null })}
                onPullRequestCreated={(res) => {
                  addToast({
                    type: 'success',
                    title: 'Pull Request Created',
                    description: `${res.pr_branch} -> ${res.base_branch}`,
                  });
                }}
              />
            )}

            {answer && (
              <div className="rounded-xl border border-[#DCE4EC] bg-white p-5 space-y-3">
                <div className="flex items-center gap-2 text-xs font-bold text-[#0C3346] border-b border-[#DCE4EC] pb-2">
                  <Sparkles className="w-4 h-4 text-[#0C3346]" />
                  <span>AI Assistant Response</span>
                </div>
                <SafeMarkdown content={answer} />
              </div>
            )}
          </div>
        </div>
      </div>
    </Layout>
  );
};
