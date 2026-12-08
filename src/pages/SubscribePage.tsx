import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Check, LogOut, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../services/apiClient';

import { SifyLogo } from '../components/SifyLogo';

interface SubscribeResponse {
  subscription_id: string;
  provisioning_task_id: string;
  status: string;
  namespace: string;
}

export const SubscribePage: React.FC = () => {
  const { user, subscription, logout, refreshSession } = useAuth();
  const navigate = useNavigate();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  const idempotencyKey = useMemo(() => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `sub-${crypto.randomUUID()}`;
    }
    return `sub-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }, []);

  const handleSubscribe = async () => {
    setError('');
    setSubmitting(true);
    try {
      const res = await apiRequest<SubscribeResponse>('/api/subscriptions', {
        method: 'POST',
        body: JSON.stringify({
          plan: 'dedicated-cicd-saas',
          idempotency_key: idempotencyKey,
        }),
      });
      await refreshSession();
      if (res.status === 'ACTIVE') {
        navigate('/pipelines', { replace: true });
      } else if (res.provisioning_task_id) {
        navigate(`/provisioning/${res.provisioning_task_id}`, { replace: true });
      }
    } catch (err: any) {
      if (err?.status === 409) {
        const me = await refreshSession();
        const existing = me?.subscription;
        if (existing?.status === 'ACTIVE') {
          navigate('/pipelines', { replace: true });
          return;
        }
        if (existing?.latest_task_id && existing.status !== 'FAILED') {
          navigate(`/provisioning/${existing.latest_task_id}`, { replace: true });
          return;
        }
      }
      setError(
        err?.detail ||
          err?.message ||
          'Failed to trigger infrastructure provisioning. Ensure the backend API and Celery workers are running.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F7FA] text-[#0F2433] flex flex-col">
      <header className="h-14 border-b border-[#DCE4EC] bg-white px-6 flex items-center justify-between">
        <SifyLogo variant="light-bg" showTagline />
        <div className="flex items-center gap-4 text-xs">
          <span className="text-[#64748B]">
            Signed in as <strong className="text-[#0C3346]">{user?.full_name || user?.username}</strong> ({user?.organization})
          </span>
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F4F7FA] text-[#0C3346] font-medium cursor-pointer whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-2xl rounded-xl border border-[#DCE4EC] bg-white p-8 space-y-6 shadow-sm">
          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#5A9E0C]">
              Step 2 of 3 · Activate Subscription
            </div>
            <h1 className="text-2xl font-bold text-[#0C3346] tracking-tight">
              Dedicated CI/CD &amp; GitOps Workspace Plan
            </h1>
            <p className="text-xs text-[#64748B] leading-relaxed">
              Activating your subscription triggers automated Ansible infrastructure provisioning on the provider infrastructure for <span className="text-[#0C3346] font-semibold">{user?.organization}</span>. Zero server IPs or tool credentials are needed from you.
            </p>
          </div>

          {subscription?.status === 'ACTIVE' && (
            <div className="p-4 rounded-lg border border-emerald-200 bg-emerald-50 flex items-center justify-between gap-4">
              <div className="text-xs text-emerald-800">
                Workspace <span className="font-mono">{subscription.id}</span> is already <strong>ACTIVE</strong>.
              </div>
              <button
                type="button"
                onClick={() => navigate('/pipelines', { replace: true })}
                className="px-3.5 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
              >
                Open Workspace
              </button>
            </div>
          )}

          {subscription?.latest_task_id && subscription.status !== 'ACTIVE' && (
            <div className="p-4 rounded-lg border border-amber-200 bg-amber-50 flex items-center justify-between gap-4">
              <div className="text-xs text-amber-800">
                Existing subscription <span className="font-mono">{subscription.id}</span> is currently{' '}
                <strong>{subscription.status}</strong>.
              </div>
              <button
                type="button"
                onClick={() => navigate(`/provisioning/${subscription.latest_task_id}`)}
                className="px-3.5 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
              >
                View Provisioning
              </button>
            </div>
          )}

          {error && (
            <div className="px-4 py-3 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-5 space-y-3">
            <div className="text-xs font-semibold text-[#0C3346]">Included Dedicated Services</div>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-[#334155]">
              {[
                'Dedicated Jenkins Controller & Plugins',
                'Dedicated Argo CD GitOps Instance',
                'Isolated Kubernetes Namespace / Host',
                'SonarQube Code Quality & Security Gates',
                'Nexus Artifact Repository Integration',
                'Automated GitHub Webhooks & PR Onboarding',
              ].map((item) => (
                <li key={item} className="flex items-center gap-2">
                  <Check className="w-3.5 h-3.5 text-[#64A70B] shrink-0" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2 border-t border-[#E2E8F0]">
            <div className="flex items-center gap-2 text-xs text-[#64748B]">
              <ShieldCheck className="w-4 h-4 text-[#64A70B] shrink-0" />
              <span>Real Ansible playbook provisioning &amp; live connectivity checks</span>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={handleSubscribe}
              className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-60 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>{submitting ? 'Provisioning Requesting...' : 'Subscribe & Provision Workspace'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </main>
    </div>
  );
};
