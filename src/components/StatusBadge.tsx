import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  PauseCircle,
  SkipForward,
  XCircle,
} from 'lucide-react';
import { ExecutionStatus } from '../types/cicd';

type GenericStatus =
  | ExecutionStatus
  | 'Connected'
  | 'Disconnected'
  | 'Unverified'
  | 'Healthy'
  | 'Degraded'
  | 'Enabled'
  | 'Disabled';

interface StatusBadgeProps {
  status: GenericStatus;
  compact?: boolean;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({ status, compact = false }) => {
  const styles: Record<GenericStatus, { text: string; color: string; Icon: React.ElementType; spin?: boolean }> = {
    Success: { text: 'Success', color: 'text-[#5A9E0C]', Icon: CheckCircle2 },
    Connected: { text: 'Connected', color: 'text-[#5A9E0C]', Icon: CheckCircle2 },
    Healthy: { text: 'Healthy', color: 'text-[#5A9E0C]', Icon: CheckCircle2 },
    Enabled: { text: 'Enabled', color: 'text-[#5A9E0C]', Icon: CheckCircle2 },
    Failed: { text: 'Failed', color: 'text-rose-600', Icon: XCircle },
    Disconnected: { text: 'Disconnected', color: 'text-rose-600', Icon: XCircle },
    Degraded: { text: 'Degraded', color: 'text-amber-700', Icon: AlertCircle },
    Running: { text: 'Running', color: 'text-[#0C3346]', Icon: Loader2, spin: true },
    WaitingApproval: { text: 'Awaiting Approval', color: 'text-amber-700', Icon: PauseCircle },
    Pending: { text: 'Pending', color: 'text-slate-600', Icon: Clock },
    Unverified: { text: 'Unverified', color: 'text-amber-700', Icon: AlertCircle },
    Aborted: { text: 'Aborted', color: 'text-amber-700', Icon: AlertCircle },
    Skipped: { text: 'Skipped', color: 'text-slate-500', Icon: SkipForward },
    Disabled: { text: 'Disabled', color: 'text-slate-500', Icon: PauseCircle },
  };

  const cfg = styles[status] || styles.Pending;
  const Icon = cfg.Icon;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${cfg.color}`}>
      <Icon className={`w-3.5 h-3.5 shrink-0 ${cfg.spin ? 'animate-spin' : ''}`} />
      {!compact && <span>{cfg.text}</span>}
    </span>
  );
};
