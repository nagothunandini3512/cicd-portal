import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  GitCommitHorizontal,
  HeartPulse,
  HelpCircle,
  Loader2,
  PauseCircle,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {
  ArgoHealthStatus,
  ArgoSyncStatus,
  GitOpsCluster,
  GitOpsConnectionStatus,
} from '../../types/gitops';

export const HealthStatusIndicator: React.FC<{ status: ArgoHealthStatus }> = ({ status }) => {
  const cfg: Record<
    ArgoHealthStatus,
    { color: string; Icon: React.ElementType; spin?: boolean; label: string }
  > = {
    Healthy: { color: 'text-emerald-700', Icon: HeartPulse, label: 'Healthy' },
    Progressing: { color: 'text-[#0C3346]', Icon: Loader2, spin: true, label: 'Progressing' },
    Degraded: { color: 'text-rose-700', Icon: XCircle, label: 'Degraded' },
    Suspended: { color: 'text-amber-700', Icon: PauseCircle, label: 'Suspended' },
    Missing: { color: 'text-amber-700', Icon: AlertTriangle, label: 'Missing' },
    Unknown: { color: 'text-slate-500', Icon: HelpCircle, label: 'Unknown' },
  };
  const item = cfg[status] || cfg.Unknown;
  const Icon = item.Icon;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${item.color}`}>
      <Icon className={`w-3.5 h-3.5 shrink-0 ${item.spin ? 'animate-spin' : ''}`} />
      <span>{item.label}</span>
    </span>
  );
};

export const SyncStatusIndicator: React.FC<{ status: ArgoSyncStatus }> = ({ status }) => {
  const cfg: Record<ArgoSyncStatus, { color: string; Icon: React.ElementType; label: string }> = {
    Synced: { color: 'text-emerald-700', Icon: CheckCircle2, label: 'Synced' },
    OutOfSync: { color: 'text-amber-700', Icon: RefreshCw, label: 'OutOfSync' },
    Unknown: { color: 'text-slate-500', Icon: HelpCircle, label: 'Unknown' },
  };
  const item = cfg[status] || cfg.Unknown;
  const Icon = item.Icon;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${item.color}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span>{item.label}</span>
    </span>
  );
};

export const ClusterConnectionIndicator: React.FC<{
  status: GitOpsCluster['connectionStatus'] | GitOpsConnectionStatus;
}> = ({ status }) => {
  const cfg: Record<string, { color: string; Icon: React.ElementType; label: string }> = {
    Connected: { color: 'text-emerald-700', Icon: CheckCircle2, label: 'Connected' },
    Unreachable: { color: 'text-rose-700', Icon: XCircle, label: 'Unreachable' },
    AuthFailed: { color: 'text-rose-700', Icon: ShieldAlert, label: 'Auth Failed' },
    PermissionDenied: { color: 'text-amber-700', Icon: ShieldAlert, label: 'Permission Denied' },
    Failed: { color: 'text-rose-700', Icon: XCircle, label: 'Failed' },
    Unverified: { color: 'text-amber-700', Icon: AlertTriangle, label: 'Unverified' },
    Pending: { color: 'text-slate-500', Icon: Clock, label: 'Pending' },
  };
  const item = cfg[status] || cfg.Pending;
  const Icon = item.Icon;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${item.color}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span>{item.label}</span>
    </span>
  );
};

export const DeploymentOutcomeIndicator: React.FC<{
  status: 'Succeeded' | 'Failed' | 'InProgress' | 'Running';
}> = ({ status }) => {
  if (status === 'Succeeded') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>Succeeded</span>
      </span>
    );
  }
  if (status === 'Failed') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 whitespace-nowrap">
        <XCircle className="w-3.5 h-3.5 shrink-0" />
        <span>Failed</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0C3346] whitespace-nowrap">
      <GitCommitHorizontal className="w-3.5 h-3.5 shrink-0" />
      <span>Reconciling</span>
    </span>
  );
};
