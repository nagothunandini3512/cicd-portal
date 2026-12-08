import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  LogOut,
  RotateCcw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest, streamSseEvents } from '../services/apiClient';
import { SifyLogo } from '../components/SifyLogo';

interface ProvisioningStep {
  key: string;
  label: string;
  status: 'Pending' | 'Running' | 'Completed' | 'Failed' | string;
  started_at?: string | null;
  completed_at?: string | null;
  message?: string | null;
}

interface ProvisioningTaskData {
  id: string;
  subscription_id: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | string;
  current_step: string;
  steps: ProvisioningStep[];
  sanitized_logs: string;
  sanitized_error?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

export const ProvisioningProgressPage: React.FC = () => {
  const { taskId } = useParams<{ taskId: string }>();
  const navigate = useNavigate();
  const { user, logout, refreshSession } = useAuth();

  const [task, setTask] = useState<ProvisioningTaskData | null>(null);
  const [error, setError] = useState('');
  const [logsExpanded, setLogsExpanded] = useState(true);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    if (!taskId) return;
    let active = true;
    let terminal = false;

    const fetchLatest = async () => {
      try {
        const snap = await apiRequest<ProvisioningTaskData>(`/api/provisioning/${taskId}`);
        if (!active) return;
        setTask(snap);
        if (snap.status === 'COMPLETED' || snap.status === 'FAILED') {
          terminal = true;
          if (snap.status === 'COMPLETED') {
            refreshSession();
          }
        }
      } catch (err: any) {
        if (active) {
          setError(err?.detail || err?.message || 'Unable to load provisioning status.');
        }
      }
    };

    void fetchLatest();

    const pollTimer = window.setInterval(() => {
      if (!terminal) {
        void fetchLatest();
      }
    }, 3000);

    const stopSse = streamSseEvents(
      `/api/provisioning/${taskId}/events`,
      (ev) => {
        if (!active) return;
        if (ev?.type === 'snapshot' && ev?.task) {
          setTask(ev.task);
          if (ev.task.status === 'COMPLETED' || ev.task.status === 'FAILED') {
            terminal = true;
            if (ev.task.status === 'COMPLETED') {
              refreshSession();
            }
          }
        }
      },
      (sseErr) => {
        if (active && !terminal) setError(sseErr.message);
      }
    );

    return () => {
      active = false;
      window.clearInterval(pollTimer);
      stopSse();
    };
  }, [taskId, refreshSession]);

  const handleRetry = async () => {
    if (!taskId) return;
    setRetrying(true);
    setError('');
    try {
      const next = await apiRequest<ProvisioningTaskData>(`/api/provisioning/${taskId}/retry`, {
        method: 'POST',
      });
      setTask(next);
      navigate(`/provisioning/${next.id}`, { replace: true });
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Retry failed.');
    } finally {
      setRetrying(false);
    }
  };

  const handleOpenWorkspace = async () => {
    await refreshSession();
    navigate('/pipelines', { replace: true });
  };

  const completedCount = (task?.steps || []).filter((s) => s.status === 'Completed').length;
  const totalCount = (task?.steps || []).length || 12;

  return (
    <div className="min-h-screen bg-[#F4F7FA] text-[#0F2433] flex flex-col">
      <header className="h-14 border-b border-[#DCE4EC] bg-white px-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <SifyLogo variant="light-bg" />
          <span className="text-xs font-semibold text-[#64748B] border-l border-[#DCE4EC] pl-3">
            Provisioning
          </span>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <span className="text-[#475569] font-medium">{user?.username}</span>
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F4F7FA] text-[#0C3346] font-medium cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-6 py-10 space-y-6">
        <div className="rounded-xl border border-[#DCE4EC] bg-white p-6 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-xs uppercase tracking-wider font-semibold text-[#5A9E0C]">
                Dedicated Workspace Provisioning
              </p>
              <h1 className="text-xl font-bold text-[#0C3346] mt-1">
                {task?.status === 'COMPLETED'
                  ? 'Your CI/CD Environment Is Ready'
                  : task?.status === 'FAILED'
                  ? 'Provisioning Encountered an Error'
                  : 'Provisioning Dedicated CI/CD Toolchain...'}
              </h1>
              <p className="text-xs text-[#64748B] mt-0.5 font-mono">
                Task {taskId} · Step {completedCount}/{totalCount} completed
              </p>
            </div>

            <div className="flex items-center gap-3">
              {task?.status === 'FAILED' && (
                <button
                  type="button"
                  onClick={handleRetry}
                  disabled={retrying}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{retrying ? 'Retrying...' : 'Retry Provisioning'}</span>
                </button>
              )}
              {task?.status === 'COMPLETED' && (
                <button
                  type="button"
                  onClick={handleOpenWorkspace}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
                >
                  <span>Open Workspace</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {(error || task?.sanitized_error) && (
            <div className="p-3.5 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="whitespace-pre-wrap">{task?.sanitized_error || error}</div>
            </div>
          )}

          {/* Progress Bar */}
          <div className="h-2 rounded-full bg-[#E2E8F0] overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                task?.status === 'FAILED'
                  ? 'bg-rose-500'
                  : task?.status === 'COMPLETED'
                  ? 'bg-[#64A70B]'
                  : 'bg-[#0C3346]'
              }`}
              style={{ width: `${Math.round((completedCount / totalCount) * 100)}%` }}
            />
          </div>

          {/* Step Checklist */}
          <div className="divide-y divide-[#E2E8F0] border border-[#DCE4EC] rounded-lg overflow-hidden bg-[#F8FAFC]">
            {(task?.steps || []).map((st) => (
              <div key={st.key} className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
                <div className="flex items-center gap-3 min-w-0">
                  {st.status === 'Completed' ? (
                    <CheckCircle2 className="w-4 h-4 text-[#5A9E0C] shrink-0" />
                  ) : st.status === 'Running' ? (
                    <Loader2 className="w-4 h-4 text-[#0C3346] animate-spin shrink-0" />
                  ) : st.status === 'Failed' ? (
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  ) : (
                    <Clock className="w-4 h-4 text-[#94A3B8] shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="font-semibold text-[#0C3346] truncate">{st.label}</div>
                    {st.message && (
                      <div className="text-[11px] text-[#64748B] truncate">{st.message}</div>
                    )}
                  </div>
                </div>
                <span
                  className={`font-mono text-[11px] shrink-0 ${
                    st.status === 'Completed'
                      ? 'text-[#5A9E0C] font-semibold'
                      : st.status === 'Running'
                      ? 'text-[#0C3346] font-semibold'
                      : st.status === 'Failed'
                      ? 'text-rose-600 font-semibold'
                      : 'text-[#64748B]'
                  }`}
                >
                  {st.status}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Expandable Sanitized Ansible Logs */}
        <div className="rounded-xl border border-[#DCE4EC] bg-white overflow-hidden shadow-sm">
          <button
            type="button"
            onClick={() => setLogsExpanded((v) => !v)}
            className="w-full px-5 py-3.5 border-b border-[#DCE4EC] flex items-center justify-between text-xs font-semibold text-[#0C3346] hover:bg-[#F8FAFC] cursor-pointer"
          >
            <span>Sanitized Ansible Provisioning Logs</span>
            {logsExpanded ? (
              <ChevronDown className="w-4 h-4 text-[#64748B]" />
            ) : (
              <ChevronRight className="w-4 h-4 text-[#64748B]" />
            )}
          </button>
          {logsExpanded && (
            <pre className="p-4 bg-[#082433] text-[11px] font-mono text-[#D8E6EE] overflow-x-auto max-h-80 leading-relaxed whitespace-pre-wrap">
              {task?.sanitized_logs || 'Waiting for Ansible output...'}
            </pre>
          )}
        </div>
      </main>
    </div>
  );
};

