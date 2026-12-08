import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';
import { cdApi } from '../../services/gitops/cdApi';
import { CDApprovalRequest } from '../../types/gitops';
import { formatRelativeTime, formatTimestamp } from '../../utils/formatters';

const STATUS_TABS: { id: string; label: string }[] = [
  { id: '', label: 'All' },
  { id: 'Pending', label: 'Pending' },
  { id: 'Approved', label: 'Approved' },
  { id: 'Rejected', label: 'Rejected' },
  { id: 'Invalidated', label: 'Invalidated' },
  { id: 'Cancelled', label: 'Cancelled' },
];

export const GitOpsApprovalsPage: React.FC = () => {
  const navigate = useNavigate();
  const { addToast } = useApp();
  const { gitops } = useGitOps();

  const [statusFilter, setStatusFilter] = useState<string>('Pending');
  const [approvals, setApprovals] = useState<CDApprovalRequest[]>([]);
  const [loading, setLoading] = useState(true);

  const [decisionModal, setDecisionModal] = useState<{
    req: CDApprovalRequest;
    decision: 'Approved' | 'Rejected';
  } | null>(null);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadApprovals = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await cdApi.listApprovals(statusFilter || undefined);
      setApprovals(rows || []);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Failed to Load Approvals',
        description: err?.message || 'Unable to fetch approval requests.',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast, statusFilter]);

  useEffect(() => {
    void loadApprovals();
  }, [loadApprovals]);

  const handleSubmitDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!decisionModal) return;
    setSubmitting(true);
    setActionError(null);
    try {
      await cdApi.decideApproval(decisionModal.req.id, decisionModal.decision, comment.trim());
      addToast({
        type: decisionModal.decision === 'Approved' ? 'success' : 'warning',
        title: `Approval ${decisionModal.decision}`,
        description: `Recorded decision for ${decisionModal.req.actionType}.`,
      });
      setDecisionModal(null);
      setComment('');
      await loadApprovals();
    } catch (err: any) {
      const msg = err?.message || 'Approval decision rejected by policy.';
      setActionError(msg);
      addToast({
        type: 'error',
        title: 'Decision Blocked',
        description: msg,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (req: CDApprovalRequest) => {
    try {
      await cdApi.cancelApproval(req.id);
      addToast({ type: 'info', title: 'Approval Request Cancelled', description: req.id });
      await loadApprovals();
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Cancel Failed',
        description: err?.message || 'Unable to cancel approval request.',
      });
    }
  };

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'Deployment Approvals' }]}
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
            onClick={() => void loadApprovals()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="rounded-lg border border-[#CBD5E1] bg-white p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-bold text-[#0C3346] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#0C3346]" />
              <span>Environment Approval Gates & Separation of Duties</span>
            </h1>
            <p className="text-xs text-[#475569] mt-0.5">
              Enforces quorum counts, authorized approver roles, self-approval blocks, and automatic invalidation if target image digests change.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_TABS.map((t) => (
              <button
                key={t.id || 'all'}
                type="button"
                onClick={() => setStatusFilter(t.id)}
                className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors ${
                  statusFilter === t.id
                    ? 'bg-[#0C3346] text-white'
                    : 'bg-[#F8FAFC] text-[#475569] hover:text-[#0C3346] border border-[#CBD5E1]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-[#64748B]">
            <Loader2 className="w-4 h-4 animate-spin text-[#0C3346]" />
            <span>Loading approval queue...</span>
          </div>
        ) : approvals.length === 0 ? (
          <div className="rounded-lg border border-[#CBD5E1] bg-white py-14 text-center space-y-2">
            <CheckCircle2 className="w-7 h-7 text-emerald-700 mx-auto" />
            <div className="text-sm font-semibold text-[#0C3346]">
              No {statusFilter ? statusFilter.toLowerCase() : ''} approval requests
            </div>
            <p className="text-xs text-[#64748B]">
              Syncs or release promotions targeting approval-gated environments will appear here for review.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {approvals.map((req) => {
              const env = gitops.environments.find((e) => e.id === req.environmentId);
              const app = gitops.applications.find((a) => a.id === req.applicationId);
              const proj = gitops.projects.find((p) => p.id === req.projectId);
              const snap = req.policySnapshot || {};
              const preventSelf = Boolean(snap.preventSelfApproval ?? true);
              const roles = Array.isArray(snap.authorizedApproverRoles)
                ? (snap.authorizedApproverRoles as string[])
                : [];

              return (
                <div
                  key={req.id}
                  className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold ${
                            req.status === 'Approved'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : req.status === 'Pending'
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : req.status === 'Invalidated'
                              ? 'bg-purple-50 text-purple-700 border border-purple-200'
                              : 'bg-rose-50 text-rose-700 border border-rose-200'
                          }`}
                        >
                          {req.status === 'Pending' && <Clock className="w-3 h-3" />}
                          {req.status === 'Approved' && <CheckCircle2 className="w-3 h-3" />}
                          {(req.status === 'Rejected' || req.status === 'Invalidated') && (
                            <XCircle className="w-3 h-3" />
                          )}
                          <span>{req.status}</span>
                        </span>
                        <span className="text-sm font-bold text-[#0C3346]">{req.actionType}</span>
                        {app && (
                          <button
                            type="button"
                            onClick={() => navigate(`/cd/applications/${app.id}`)}
                            className="text-xs font-mono text-[#0C3346] hover:underline cursor-pointer"
                          >
                            {app.name}
                          </button>
                        )}
                      </div>
                      <div className="text-xs text-[#475569] mt-1">
                        Environment: <span className="text-[#0C3346] font-medium">{env?.name || req.environmentId}</span> ·
                        Project: <span className="text-[#0C3346]">{proj?.name || req.projectId}</span> ·
                        Requested by <span className="text-[#0C3346]">{req.requestedByUsername || req.requestedBy || req.requestedByUserId}</span> ({formatRelativeTime(req.createdAt)})
                      </div>
                      {req.reason && (
                        <p className="text-xs text-[#0F2433] mt-1.5">{req.reason}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="text-right mr-2">
                        <div className="text-[11px] text-[#64748B]">Quorum</div>
                        <div className="text-sm font-bold text-[#0C3346] tabular-nums">
                          {req.approvedCount ?? req.currentApprovals ?? 0} / {req.minApprovals ?? req.requiredApprovals ?? 1}
                        </div>
                      </div>
                      {req.status === 'Pending' && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setActionError(null);
                              setComment('');
                              setDecisionModal({ req, decision: 'Approved' });
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Approve</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setActionError(null);
                              setComment('');
                              setDecisionModal({ req, decision: 'Rejected' });
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Reject</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCancel(req)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs text-[#0F2433] cursor-pointer"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            <span>Cancel</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Digest & Policy Snapshot */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3 text-[11px]">
                    <div>
                      <span className="text-[#64748B] block">Target Digest / Revision</span>
                      <span className="font-mono text-[#0F2433] break-all">
                        {req.targetDigest || 'Not specified'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#64748B] block">Manifest Hash</span>
                      <span className="font-mono text-[#0F2433] break-all">
                        {req.manifestHash || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#64748B] block">Policy Guardrails</span>
                      <span className="text-[#0F2433]">
                        SoD: {preventSelf ? 'Self-approval blocked' : 'Allowed'} · Roles:{' '}
                        {roles.length > 0 ? roles.join(', ') : 'Any approver'}
                      </span>
                    </div>
                  </div>

                  {/* Recorded Decisions */}
                  {req.decisions && req.decisions.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-[#64748B]">
                        Recorded Decisions ({req.decisions.length})
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {req.decisions.map((d) => (
                          <div
                            key={d.id}
                            className="rounded border border-[#CBD5E1] bg-[#F4F7FA] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                          >
                            <div>
                              <span
                                className={`font-semibold ${
                                  d.decision === 'Approved' ? 'text-emerald-700' : 'text-rose-700'
                                }`}
                              >
                                {d.decision}
                              </span>{' '}
                              by <span className="text-[#0C3346]">{d.reviewerUsername}</span>{' '}
                              {d.reviewerRole && (
                                <span className="text-[11px] text-[#64748B]">({d.reviewerRole})</span>
                              )}
                              {d.comment && (
                                <div className="text-[11px] text-[#475569] mt-0.5">“{d.comment}”</div>
                              )}
                            </div>
                            <span className="text-[11px] text-[#64748B] shrink-0">
                              {formatTimestamp(d.createdAt || d.decidedAt || req.createdAt)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Decision Modal */}
      {decisionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0C3346]">
                {decisionModal.decision === 'Approved' ? 'Approve Deployment' : 'Reject Deployment'}
              </h3>
              <button
                type="button"
                onClick={() => setDecisionModal(null)}
                className="p-1 text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {actionError && (
              <div className="rounded border border-rose-200 bg-rose-50 p-3 flex items-start gap-2 text-rose-700">
                <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                <span>{actionError}</span>
              </div>
            )}

            <form onSubmit={(e) => void handleSubmitDecision(e)} className="space-y-3">
              <div>
                <label className="block text-[#0F2433] mb-1">Review Comment</label>
                <textarea
                  rows={3}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Provide change ticket, verification note, or rejection reason..."
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDecisionModal(null)}
                  className="px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className={`px-4 py-1.5 rounded font-semibold text-white cursor-pointer disabled:opacity-50 ${
                    decisionModal.decision === 'Approved'
                      ? 'bg-emerald-600 hover:bg-emerald-500'
                      : 'bg-rose-600 hover:bg-rose-500'
                  }`}
                >
                  {submitting ? 'Submitting...' : `Confirm ${decisionModal.decision}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Layout>
  );
};
