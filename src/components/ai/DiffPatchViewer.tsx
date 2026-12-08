import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  GitPullRequest,
  Loader2,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { AICodePatchProposal } from '../../types/ai';
import { aiService } from '../../services/aiService';

interface DiffPatchViewerProps {
  proposal: AICodePatchProposal;
  githubConnectionId?: string | null;
  onDiscard: () => void;
  onPullRequestCreated?: (result: { pr_url?: string; pr_branch: string; base_branch: string }) => void;
}

const PROTECTED_BRANCHES = new Set(['main', 'master', 'production', 'prod']);

export const DiffPatchViewer: React.FC<DiffPatchViewerProps> = ({
  proposal,
  githubConnectionId,
  onDiscard,
  onPullRequestCreated,
}) => {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [viewMode, setViewMode] = useState<'side-by-side' | 'unified'>('side-by-side');
  const [copied, setCopied] = useState(false);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [prTitle, setPrTitle] = useState(`AI Copilot: ${proposal.summary || 'Proposed code patch'}`);
  const [featureBranch, setFeatureBranch] = useState(
    `ai-copilot/patch-${Date.now().toString(36).slice(-6)}`
  );
  const [submitting, setSubmitting] = useState(false);
  const [prError, setPrError] = useState<string | null>(null);
  const [createdPr, setCreatedPr] = useState<{
    pr_url?: string;
    pr_branch: string;
    base_branch: string;
    pr_number?: number;
  } | null>(null);

  const patches = proposal.patches || [];
  const activePatch = patches[selectedIdx] || patches[0];

  if (!activePatch) return null;

  const handleCopy = () => {
    navigator.clipboard.writeText(activePatch.proposed_content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    const filename = activePatch.file_path.split('/').pop() || 'patched_file.txt';
    const blob = new Blob([activePatch.proposed_content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCreatePr = async () => {
    const cleanFeature = featureBranch.trim();
    if (!cleanFeature || PROTECTED_BRANCHES.has(cleanFeature.toLowerCase())) {
      setPrError('Feature branch cannot be main, master, production, or prod.');
      return;
    }
    setSubmitting(true);
    setPrError(null);
    try {
      const expectedShas: Record<string, string> = {};
      for (const p of patches) {
        if (p.original_sha) expectedShas[p.file_path] = p.original_sha;
      }
      const res = await aiService.applyCodePatch({
        repository_url: proposal.repository_url,
        base_branch: proposal.branch || 'main',
        github_connection_id: githubConnectionId,
        patches: patches.map((p) => ({
          file_path: p.file_path,
          proposed_content: p.proposed_content,
          change_summary: p.change_summary,
        })),
        title: prTitle.trim() || proposal.summary,
        explanation: proposal.explanation,
        expected_shas: expectedShas,
        feature_branch: cleanFeature,
        approved: true,
      });
      setCreatedPr(res);
      setConfirmOpen(false);
      onPullRequestCreated?.(res);
    } catch (err: any) {
      setPrError(err?.message || 'Failed creating Pull Request.');
    } finally {
      setSubmitting(false);
    }
  };

  const origLines = (activePatch.original_content || '').split('\n');
  const propLines = (activePatch.proposed_content || '').split('\n');

  return (
    <div className="rounded-xl border border-[#CBD5E1] bg-[#F4F7FA] overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#DCE4EC] bg-white flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <FileCode2 className="w-4 h-4 text-[#0C3346] shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-bold text-[#0C3346] truncate">{proposal.summary}</div>
            <div className="text-[11px] text-[#64748B] truncate">
              Target branch: <span className="font-mono text-[#0F2433]">{proposal.branch}</span> ·{' '}
              {patches.length} file(s) modified
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-md border border-[#CBD5E1] bg-[#F4F7FA] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setViewMode('side-by-side')}
              className={`px-2 py-1 rounded cursor-pointer ${
                viewMode === 'side-by-side' ? 'bg-[#0C3346] text-white' : 'text-[#64748B]'
              }`}
            >
              Side-by-Side
            </button>
            <button
              type="button"
              onClick={() => setViewMode('unified')}
              className={`px-2 py-1 rounded cursor-pointer ${
                viewMode === 'unified' ? 'bg-[#0C3346] text-white' : 'text-[#64748B]'
              }`}
            >
              Unified Diff
            </button>
          </div>

          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Copied' : 'Copy Changes'}</span>
          </button>

          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
          >
            <Download className="w-3 h-3" />
            <span>Download File</span>
          </button>

          <button
            type="button"
            onClick={onDiscard}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-rose-200 bg-rose-50 hover:bg-rose-50 text-[11px] text-rose-700 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            <span>Discard</span>
          </button>

          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            disabled={Boolean(createdPr)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer"
          >
            <GitPullRequest className="w-3.5 h-3.5" />
            <span>{createdPr ? 'PR Created' : 'Create Pull Request'}</span>
          </button>
        </div>
      </div>

      {/* Explanation & PR banner */}
      {proposal.explanation && (
        <div className="px-4 py-2.5 border-b border-[#DCE4EC] bg-white text-xs text-[#0F2433]">
          <span className="font-semibold text-[#0C3346]">Explanation: </span>
          {proposal.explanation}
        </div>
      )}

      {createdPr && (
        <div className="px-4 py-2.5 border-b border-emerald-200 bg-emerald-50 flex items-center justify-between text-xs text-emerald-700">
          <span>
            Pull Request created on branch <strong className="font-mono">{createdPr.pr_branch}</strong>{' '}
            targeting <strong className="font-mono">{createdPr.base_branch}</strong>.
          </span>
          {createdPr.pr_url && (
            <a
              href={createdPr.pr_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-semibold"
            >
              <span>Open Pull Request #{createdPr.pr_number}</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      )}

      {/* File Tabs */}
      {patches.length > 0 && (
        <div className="px-3 py-2 border-b border-[#DCE4EC] bg-[#F4F7FA] flex items-center gap-2 overflow-x-auto">
          {patches.map((p, idx) => (
            <button
              key={p.file_path}
              type="button"
              onClick={() => setSelectedIdx(idx)}
              className={`inline-flex items-center gap-2 px-2.5 py-1 rounded text-[11px] font-mono cursor-pointer shrink-0 ${
                idx === selectedIdx
                  ? 'bg-[#EBF2F7] text-[#0C3346] border border-[#0C3346]/40'
                  : 'text-[#64748B] hover:text-[#0C3346] border border-transparent'
              }`}
            >
              <span>{p.file_path}</span>
              <span className="text-emerald-700">+{p.added_lines}</span>
              <span className="text-rose-700">-{p.removed_lines}</span>
            </button>
          ))}
        </div>
      )}

      {/* Diff Content */}
      {viewMode === 'unified' ? (
        <pre className="p-4 overflow-x-auto max-h-[420px] font-mono text-[11.5px] leading-relaxed bg-[#082433]">
          {(activePatch.unified_diff || '').split('\n').map((ln, idx) => {
            const cls = ln.startsWith('+')
              ? 'text-emerald-700 bg-emerald-50'
              : ln.startsWith('-')
              ? 'text-rose-700 bg-rose-50'
              : ln.startsWith('@@')
              ? 'text-[#0C3346]'
              : 'text-[#475569]';
            return (
              <div key={idx} className={`px-2 whitespace-pre ${cls}`}>
                {ln}
              </div>
            );
          })}
        </pre>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#DCE4EC] max-h-[420px] overflow-auto bg-[#F4F7FA]">
          <div className="p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-rose-700 mb-2">
              Original ({activePatch.file_path})
            </div>
            <pre className="font-mono text-[11px] leading-relaxed text-[#475569] overflow-x-auto">
              {origLines.map((ln, i) => (
                <div key={i} className="whitespace-pre">
                  <span className="inline-block w-8 select-none text-[#64748B]">{i + 1}</span>
                  {ln}
                </div>
              ))}
            </pre>
          </div>
          <div className="p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 mb-2">
              Proposed ({activePatch.file_path})
            </div>
            <pre className="font-mono text-[11px] leading-relaxed text-[#0F2433] overflow-x-auto">
              {propLines.map((ln, i) => (
                <div key={i} className="whitespace-pre">
                  <span className="inline-block w-8 select-none text-[#64748B]">{i + 1}</span>
                  {ln}
                </div>
              ))}
            </pre>
          </div>
        </div>
      )}

      {/* Explicit Customer Approval Modal before creating PR */}
      {confirmOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl border border-[#CBD5E1] bg-white p-5 space-y-4">
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-bold text-[#0C3346]">Confirm Pull Request Creation</h3>
                <p className="text-xs text-[#475569] mt-1">
                  Changes will be committed to a dedicated feature branch and opened as a Pull Request
                  against <span className="font-mono text-[#0C3346]">{proposal.branch}</span>. Protected
                  branches are never modified directly.
                </p>
              </div>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                  Pull Request Title
                </label>
                <input
                  type="text"
                  value={prTitle}
                  onChange={(e) => setPrTitle(e.target.value)}
                  className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                  Feature Branch Name
                </label>
                <input
                  type="text"
                  value={featureBranch}
                  onChange={(e) => setFeatureBranch(e.target.value)}
                  className="w-full px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#0C3346] font-mono"
                />
              </div>
            </div>

            {prError && (
              <div className="p-2.5 rounded border border-rose-200 bg-rose-50 text-xs text-rose-700">
                {prError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="px-3.5 py-1.5 rounded-md border border-[#CBD5E1] text-xs text-[#0F2433] hover:bg-[#EDF2F7] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleCreatePr}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Approve & Create PR</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
