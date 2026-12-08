import React from 'react';
import {
  AlertTriangle,
  Bug,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  FileCode2,
  HelpCircle,
  Lock,
  ShieldAlert,
  ShieldCheck,
  TestTube2,
  XCircle,
} from 'lucide-react';
import { formatDuration } from '../../utils/formatters';
import { SonarBuildReport, SonarBuildResponse } from './types';
import {
  formatIsoDateTime,
  formatMetricValue,
  formatQualityGateLabel,
  formatTechnicalDebt,
  getRatingBadgeClasses,
  getSeverityBadgeClasses,
} from './utils';

interface SonarOverviewViewProps {
  buildReport: SonarBuildResponse;
  report: SonarBuildReport;
  onNavigateTab: (tab: 'quality_gate' | 'issues' | 'hotspots' | 'measures') => void;
}

export const SonarOverviewView: React.FC<SonarOverviewViewProps> = ({
  buildReport,
  report,
  onNavigateTab,
}) => {
  const qg = formatQualityGateLabel(report.qg_status);
  const ov = report.overall_metrics || {};
  const nc = report.new_code_metrics || {};
  const issueSum = report.issue_summary || {};
  const bySeverity = issueSum.by_severity || {};

  const jenkinsStatus = String(buildReport.jenkins_build?.status || '').toUpperCase();
  const jenkinsSucceeded = jenkinsStatus === 'SUCCESS';
  const qgFailed = String(report.qg_status || '').toUpperCase() === 'FAILED';

  const severityEntries = Object.entries(bySeverity).sort((a, b) => b[1] - a[1]);
  const totalSeverityCount = severityEntries.reduce((acc, [, v]) => acc + v, 0);

  const primaryCards = [
    {
      label: 'Bugs / Reliability',
      value: formatMetricValue(ov.bugs),
      rating: ov.reliability_rating,
      icon: Bug,
      accent: 'text-amber-700',
      sub: 'Overall Code',
      onClick: () => onNavigateTab('issues'),
    },
    {
      label: 'Vulnerabilities / Security',
      value: formatMetricValue(ov.vulnerabilities),
      rating: ov.security_rating,
      icon: ShieldAlert,
      accent: 'text-rose-700',
      sub: 'Confirmed security issues',
      onClick: () => onNavigateTab('issues'),
    },
    {
      label: 'Code Smells / Maintainability',
      value: formatMetricValue(ov.code_smells),
      rating: ov.maintainability_rating,
      icon: AlertTriangle,
      accent: 'text-[#0C3346]',
      sub: 'Maintainability findings',
      onClick: () => onNavigateTab('issues'),
    },
    {
      label: 'Security Hotspots',
      value: formatMetricValue(ov.security_hotspots),
      rating: ov.security_review_rating,
      icon: Lock,
      accent: 'text-orange-700',
      sub:
        ov.security_hotspots_reviewed_pct !== null && ov.security_hotspots_reviewed_pct !== undefined
          ? `${ov.security_hotspots_reviewed_pct.toFixed(0)}% reviewed`
          : 'Security review items',
      onClick: () => onNavigateTab('hotspots'),
    },
    {
      label: 'Test Coverage',
      value: formatMetricValue(ov.coverage, '%', 1),
      rating: null,
      icon: TestTube2,
      accent: 'text-emerald-700',
      sub:
        ov.lines_to_cover !== null && ov.lines_to_cover !== undefined
          ? `${ov.lines_to_cover.toLocaleString()} lines to cover`
          : 'Unit & integration',
      onClick: () => onNavigateTab('measures'),
    },
    {
      label: 'Duplicated Lines',
      value: formatMetricValue(ov.duplicated_lines_density, '%', 1),
      rating: null,
      icon: Copy,
      accent: 'text-indigo-700',
      sub:
        ov.duplicated_blocks !== null && ov.duplicated_blocks !== undefined
          ? `${ov.duplicated_blocks.toLocaleString()} blocks`
          : 'Overall duplication density',
      onClick: () => onNavigateTab('measures'),
    },
    {
      label: 'Technical Debt',
      value: formatTechnicalDebt(ov.technical_debt_formatted, ov.technical_debt_minutes),
      rating: null,
      icon: Clock,
      accent: 'text-[#0C3346]',
      sub:
        ov.sqale_debt_ratio !== null && ov.sqale_debt_ratio !== undefined
          ? `Debt ratio ${ov.sqale_debt_ratio.toFixed(1)}%`
          : 'Remediation effort',
      onClick: () => onNavigateTab('measures'),
    },
    {
      label: 'Lines of Code',
      value: formatMetricValue(ov.lines_of_code ?? (ov as Record<string, any>).ncloc),
      rating: null,
      icon: FileCode2,
      accent: 'text-[#0F2433]',
      sub:
        ov.files !== null && ov.files !== undefined
          ? `${ov.files.toLocaleString()} analyzed files`
          : 'Non-comment lines',
      onClick: () => onNavigateTab('measures'),
    },
  ];

  const ratingCards = [
    { label: 'Reliability Rating', value: ov.reliability_rating },
    { label: 'Security Rating', value: ov.security_rating },
    { label: 'Maintainability Rating', value: ov.maintainability_rating },
    { label: 'Security Review Rating', value: ov.security_review_rating },
  ];

  return (
    <div className="space-y-5">
      {/* Quality Gate Summary Card */}
      <div className="rounded-xl border border-[#CBD5E1] bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-4">
            <div
              className={`w-12 h-12 rounded-xl border flex items-center justify-center shrink-0 ${
                qg.tone === 'emerald'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  : qg.tone === 'rose'
                  ? 'bg-rose-50 border-rose-200 text-rose-700'
                  : qg.tone === 'amber'
                  ? 'bg-amber-50 border-amber-200 text-amber-700'
                  : 'bg-[#F8FAFC] border-[#CBD5E1] text-[#64748B]'
              }`}
            >
              {qg.tone === 'emerald' ? (
                <CheckCircle2 className="w-6 h-6" />
              ) : qg.tone === 'rose' ? (
                <XCircle className="w-6 h-6" />
              ) : (
                <HelpCircle className="w-6 h-6" />
              )}
            </div>

            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-xs uppercase tracking-wider text-[#64748B] font-semibold">
                  Quality Gate
                </span>
                <span
                  className={`px-2.5 py-0.5 rounded text-xs font-bold border ${
                    qg.tone === 'emerald'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : qg.tone === 'rose'
                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                      : qg.tone === 'amber'
                      ? 'bg-amber-50 text-amber-700 border-amber-200'
                      : 'bg-[#F8FAFC] text-[#475569] border-[#CBD5E1]'
                  }`}
                >
                  {qg.label}
                </span>
                {report.qg_name && (
                  <span className="text-xs text-[#0F2433] font-medium">
                    Profile: <span className="text-[#0C3346]">{report.qg_name}</span>
                  </span>
                )}
              </div>

              <div className="text-xs text-[#475569]">
                Project: <span className="text-[#0C3346] font-medium">{report.project_name || report.project_key}</span>
                {' · '}
                <span className="font-mono text-[#64748B]">{report.project_key}</span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigateTab('quality_gate')}
            className="px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            Inspect Quality Gate Conditions ({report.qg_conditions?.length || 0})
          </button>
        </div>

        {/* Distinct Jenkins vs Quality Gate Alert */}
        {jenkinsSucceeded && qgFailed && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 flex items-start gap-2.5 text-xs text-amber-700">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold">Jenkins build #{report.build_number} succeeded while Quality Gate failed:</span>{' '}
              The pipeline Quality Gate step is configured with{' '}
              <code className="px-1 py-0.5 rounded bg-black/30 font-mono">abortPipeline: false</code>, so Jenkins continued and marked the build successful.
            </div>
          </div>
        )}

        {/* Quality Gate / Analysis Metadata Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-1">
          <div className="p-2.5 rounded-lg bg-[#F4F7FA] border border-[#DCE4EC]">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">Analysis Status</div>
            <div className="text-xs font-mono font-semibold text-[#0C3346] mt-0.5">
              {report.scanner_status || report.collection_status}
            </div>
          </div>
          <div className="p-2.5 rounded-lg bg-[#F4F7FA] border border-[#DCE4EC]">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">Analysis Duration</div>
            <div className="text-xs font-mono font-semibold text-[#0C3346] mt-0.5">
              {report.duration_ms ? formatDuration(report.duration_ms) : 'N/A'}
            </div>
          </div>
          <div className="p-2.5 rounded-lg bg-[#F4F7FA] border border-[#DCE4EC]">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">Analysis ID</div>
            <div className="text-xs font-mono text-[#0F2433] mt-0.5 truncate" title={report.analysis_id || ''}>
              {report.analysis_id || 'N/A'}
            </div>
          </div>
          <div className="p-2.5 rounded-lg bg-[#F4F7FA] border border-[#DCE4EC]">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">Git Commit SHA</div>
            <div className="text-xs font-mono text-[#0F2433] mt-0.5 truncate" title={report.commit_id || ''}>
              {report.commit_id ? report.commit_id.slice(0, 12) : 'N/A'}
            </div>
          </div>
          <div className="p-2.5 rounded-lg bg-[#F4F7FA] border border-[#DCE4EC]">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">Analysis Timestamp</div>
            <div className="text-xs font-mono text-[#0F2433] mt-0.5 truncate">
              {formatIsoDateTime(report.analyzed_at)}
            </div>
          </div>
          <div className="p-2.5 rounded-lg bg-[#F4F7FA] border border-[#DCE4EC]">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">QG Failure Policy</div>
            <div className="text-xs font-medium mt-0.5">
              {report.abort_pipeline_on_qg_fail ? (
                <span className="text-rose-700">Fails Jenkins build</span>
              ) : (
                <span className="text-amber-700">Warn only (no abort)</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Ratings Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {ratingCards.map((rc) => (
          <div
            key={rc.label}
            className="rounded-xl border border-[#CBD5E1] bg-white px-4 py-3 flex items-center justify-between"
          >
            <span className="text-xs text-[#475569] font-medium">{rc.label}</span>
            <span
              className={`px-2.5 py-0.5 rounded border text-xs font-mono font-bold ${getRatingBadgeClasses(
                rc.value
              )}`}
            >
              {rc.value || 'N/A'}
            </span>
          </div>
        ))}
      </div>

      {/* Primary Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {primaryCards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.label}
              type="button"
              onClick={card.onClick}
              className="text-left rounded-xl border border-[#CBD5E1] bg-white hover:border-[#9EB5C9] transition-colors p-4 space-y-2 cursor-pointer"
            >
              <div className="flex items-center justify-between text-xs text-[#64748B]">
                <span className="flex items-center gap-1.5 font-medium">
                  <Icon className={`w-4 h-4 ${card.accent}`} />
                  <span>{card.label}</span>
                </span>
                {card.rating !== null && card.rating !== undefined ? (
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[11px] font-mono font-bold ${getRatingBadgeClasses(
                      card.rating
                    )}`}
                  >
                    {card.rating}
                  </span>
                ) : card.rating === undefined ? null : (
                  <span className="px-1.5 py-0.5 rounded border text-[11px] font-mono text-[#64748B] border-[#CBD5E1] bg-[#F8FAFC]">
                    N/A
                  </span>
                )}
              </div>
              <div className="text-2xl font-bold text-[#0C3346] font-mono tabular-nums">
                {card.value}
              </div>
              <div className="text-[11px] text-[#64748B]">{card.sub}</div>
            </button>
          );
        })}
      </div>

      {/* Overall Code vs New Code Split */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Overall Code */}
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-5 space-y-3">
          <div className="flex items-center justify-between border-b border-[#DCE4EC] pb-2.5">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#0C3346] flex items-center gap-2">
              <Code2 className="w-4 h-4 text-[#0C3346]" />
              <span>Overall Code</span>
            </h4>
            <span className="text-[11px] text-[#64748B]">Full codebase baseline</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            {[
              ['Bugs', formatMetricValue(ov.bugs)],
              ['Vulnerabilities', formatMetricValue(ov.vulnerabilities)],
              ['Code Smells', formatMetricValue(ov.code_smells)],
              ['Security Hotspots', formatMetricValue(ov.security_hotspots)],
              ['Coverage', formatMetricValue(ov.coverage, '%', 1)],
              ['Duplicated Lines', formatMetricValue(ov.duplicated_lines_density, '%', 1)],
              ['Technical Debt', formatTechnicalDebt(ov.technical_debt_formatted, ov.technical_debt_minutes)],
              ['Lines of Code', formatMetricValue(ov.lines_of_code ?? (ov as Record<string, any>).ncloc)],
              ['Unit Tests', formatMetricValue(ov.tests)],
            ].map(([lbl, val]) => (
              <div key={lbl} className="p-2.5 rounded-lg bg-[#F4F7FA] border border-[#DCE4EC]">
                <div className="text-[11px] text-[#64748B]">{lbl}</div>
                <div className="font-mono font-semibold text-[#0C3346] mt-0.5 tabular-nums">
                  {val}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* New Code */}
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-5 space-y-3">
          <div className="flex items-center justify-between border-b border-[#DCE4EC] pb-2.5">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#0C3346] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-700" />
              <span>New Code</span>
            </h4>
            <span className="text-[11px] text-[#64748B]">Since New Code baseline</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            {[
              ['New Bugs', formatMetricValue(nc.new_bugs)],
              ['New Vulnerabilities', formatMetricValue(nc.new_vulnerabilities)],
              ['New Code Smells', formatMetricValue(nc.new_code_smells)],
              ['New Hotspots', formatMetricValue(nc.new_security_hotspots)],
              ['Coverage on New Code', formatMetricValue(nc.new_coverage, '%', 1)],
              ['New Duplicated Lines', formatMetricValue(nc.new_duplicated_lines_density, '%', 1)],
              ['New Technical Debt', formatTechnicalDebt(nc.new_technical_debt_formatted, nc.new_technical_debt_minutes)],
              ['New Lines', formatMetricValue(nc.new_lines)],
              [
                'New Reliability / Security',
                `${nc.new_reliability_rating || 'N/A'} / ${nc.new_security_rating || 'N/A'}`,
              ],
            ].map(([lbl, val]) => (
              <div key={lbl} className="p-2.5 rounded-lg bg-[#F4F7FA] border border-[#DCE4EC]">
                <div className="text-[11px] text-[#64748B]">{lbl}</div>
                <div className="font-mono font-semibold text-[#0C3346] mt-0.5 tabular-nums">
                  {val}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Issue Severity Distribution */}
      <div className="rounded-xl border border-[#CBD5E1] bg-white p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-[#0C3346]">
            Issue Severity Distribution
          </h4>
          <span className="text-xs font-mono text-[#64748B]">
            Total Issues: {issueSum.total !== null && issueSum.total !== undefined ? issueSum.total.toLocaleString() : 'N/A'}
          </span>
        </div>

        {severityEntries.length === 0 ? (
          <div className="text-xs text-[#64748B] py-3">
            {report.issues_meta?.available === false
              ? 'Issue severity breakdown is unavailable for this historical build.'
              : 'No issues recorded for this analysis.'}
          </div>
        ) : (
          <div className="space-y-2.5">
            {severityEntries.map(([sev, count]) => {
              const pct = totalSeverityCount > 0 ? Math.round((count / totalSeverityCount) * 100) : 0;
              return (
                <div key={sev} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className={`px-2 py-0.5 rounded border text-[11px] font-mono font-semibold ${getSeverityBadgeClasses(sev)}`}>
                      {sev}
                    </span>
                    <span className="font-mono text-[#0F2433] tabular-nums">
                      {count} ({pct}%)
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[#F8FAFC] overflow-hidden">
                    <div
                      className="h-full bg-[#64A70B] rounded-full"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
