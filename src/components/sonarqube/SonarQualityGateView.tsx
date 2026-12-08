import React from 'react';
import { CheckCircle2, ShieldCheck, XCircle } from 'lucide-react';
import { SonarBuildReport } from './types';
import { formatComparatorSymbol, formatQualityGateLabel } from './utils';

interface SonarQualityGateViewProps {
  report: SonarBuildReport;
}

export const SonarQualityGateView: React.FC<SonarQualityGateViewProps> = ({ report }) => {
  const conditions = report.qg_conditions || [];
  const qg = formatQualityGateLabel(report.qg_status);
  const failedCount = conditions.filter((c) => !c.passed).length;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#CBD5E1] bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <ShieldCheck className="w-5 h-5 text-[#0C3346]" />
          <div>
            <div className="text-xs font-semibold text-[#0C3346]">
              Quality Gate: {qg.label}
              {report.qg_name ? ` (${report.qg_name})` : ''}
            </div>
            <div className="text-[11px] text-[#64748B]">
              Evaluated for analysis{' '}
              <span className="font-mono text-[#0F2433]">{report.analysis_id || 'N/A'}</span>
              {' · '}
              {conditions.length} condition{conditions.length === 1 ? '' : 's'}
              {failedCount > 0 ? ` (${failedCount} failed)` : ''}
            </div>
          </div>
        </div>
        <span className="text-[11px] font-mono text-[#64748B]">
          abortPipeline: {report.abort_pipeline_on_qg_fail ? 'true' : 'false'}
        </span>
      </div>

      {conditions.length === 0 ? (
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-8 text-center text-xs text-[#64748B]">
          No Quality Gate conditions were returned by SonarQube for this analysis.
        </div>
      ) : (
        <div className="rounded-xl border border-[#CBD5E1] bg-white overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#DCE4EC] bg-[#F8FAFC] text-[11px] uppercase tracking-wider text-[#64748B]">
                <th className="px-4 py-3 font-semibold">Metric Name</th>
                <th className="px-4 py-3 font-semibold">Scope</th>
                <th className="px-4 py-3 font-semibold">Actual Value</th>
                <th className="px-4 py-3 font-semibold">Operator</th>
                <th className="px-4 py-3 font-semibold">Threshold</th>
                <th className="px-4 py-3 font-semibold">Condition Status</th>
                <th className="px-4 py-3 font-semibold text-right">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DCE4EC] text-xs">
              {conditions.map((cond, idx) => (
                <tr
                  key={`${cond.metric_key}-${idx}`}
                  className={
                    cond.passed
                      ? 'hover:bg-[#EDF2F7] transition-colors'
                      : 'bg-rose-50 hover:bg-rose-50 transition-colors'
                  }
                >
                  <td className="px-4 py-3">
                    <div className="font-medium text-[#0C3346]">{cond.metric_name}</div>
                    <div className="text-[11px] font-mono text-[#64748B]">{cond.metric_key}</div>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-medium border ${
                        cond.scope === 'New Code'
                          ? 'bg-[#EBF2F7] text-[#0C3346] border-[#CBD8E4]'
                          : 'bg-[#F8FAFC] text-[#0F2433] border-[#CBD5E1]'
                      }`}
                    >
                      {cond.scope}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono font-semibold text-[#0C3346] tabular-nums whitespace-nowrap">
                    {cond.actual_value !== null && cond.actual_value !== undefined && cond.actual_value !== ''
                      ? String(cond.actual_value)
                      : 'N/A'}
                  </td>
                  <td className="px-4 py-3 font-mono text-[#475569] whitespace-nowrap">
                    {formatComparatorSymbol(cond.comparator)}
                  </td>
                  <td className="px-4 py-3 font-mono text-[#0F2433] tabular-nums whitespace-nowrap">
                    {cond.threshold !== null && cond.threshold !== undefined && cond.threshold !== ''
                      ? String(cond.threshold)
                      : 'N/A'}
                  </td>
                  <td className="px-4 py-3 font-mono text-[#475569] whitespace-nowrap">
                    {cond.status}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    {cond.passed ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-semibold">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Passed</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[11px] font-semibold">
                        <XCircle className="w-3 h-3" />
                        <span>Failed</span>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
