import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Flame,
  Info,
  Loader2,
  Lock,
  Search,
} from 'lucide-react';
import { apiRequest } from '../../services/apiClient';
import { SonarBuildReport, SonarHotspotItem, SonarHotspotsResponse } from './types';
import { getRatingBadgeClasses, renderSafeSonarRichText } from './utils';

interface SonarHotspotsViewProps {
  pipelineId: string;
  branchName: string;
  buildNumber: number;
  report: SonarBuildReport;
}

export const SonarHotspotsView: React.FC<SonarHotspotsViewProps> = ({
  pipelineId,
  branchName,
  buildNumber,
  report,
}) => {
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<SonarHotspotsResponse | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const fetchHotspots = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        branch: branchName,
        page: '1',
        page_size: '50',
      });
      if (report.step_key) params.set('step_key', report.step_key);
      if (statusFilter) params.set('status', statusFilter);
      if (categoryFilter) params.set('category', categoryFilter);
      if (search.trim()) params.set('q', search.trim());

      const res = await apiRequest<SonarHotspotsResponse>(
        `/api/pipelines/${pipelineId}/builds/${buildNumber}/sonarqube/hotspots?${params.toString()}`
      );
      setData(res);
    } finally {
      setLoading(false);
    }
  }, [pipelineId, buildNumber, branchName, report.step_key, statusFilter, categoryFilter, search]);

  useEffect(() => {
    void fetchHotspots();
  }, [fetchHotspots]);

  const total = data?.total ?? report.hotspots?.total ?? null;
  const reviewed = data?.reviewed ?? report.hotspots?.reviewed ?? null;
  const toReview = data?.to_review ?? report.hotspots?.to_review ?? null;
  const reviewRating =
    data?.security_review_rating ??
    report.hotspots?.security_review_rating ??
    report.overall_metrics?.security_review_rating ??
    null;

  return (
    <div className="space-y-4">
      {/* Distinction Banner */}
      <div className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-2.5 flex items-start gap-2.5 text-xs text-[#0F2433]">
        <Info className="w-4 h-4 text-[#0C3346] shrink-0 mt-0.5" />
        <div>
          <span className="font-semibold text-[#0C3346]">Security Hotspots vs Vulnerabilities:</span>{' '}
          Security Hotspots highlight security-sensitive code patterns requiring human review to determine whether an actual vulnerability exists.
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-4">
          <div className="text-xs text-[#64748B]">Total Security Hotspots</div>
          <div className="text-2xl font-bold font-mono text-[#0C3346] mt-1 tabular-nums">
            {total !== null && total !== undefined ? total.toLocaleString() : 'N/A'}
          </div>
        </div>
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-4">
          <div className="text-xs text-[#64748B]">Hotspots Requiring Review</div>
          <div className="text-2xl font-bold font-mono text-amber-700 mt-1 tabular-nums">
            {toReview !== null && toReview !== undefined ? toReview.toLocaleString() : 'N/A'}
          </div>
        </div>
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-4">
          <div className="text-xs text-[#64748B]">Reviewed Hotspots</div>
          <div className="text-2xl font-bold font-mono text-emerald-700 mt-1 tabular-nums">
            {reviewed !== null && reviewed !== undefined ? reviewed.toLocaleString() : 'N/A'}
          </div>
        </div>
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-[#64748B]">Security Review Rating</div>
            <div className="text-[11px] text-[#64748B] mt-1">Based on reviewed ratio</div>
          </div>
          <span
            className={`px-3 py-1 rounded border text-sm font-mono font-bold ${getRatingBadgeClasses(
              reviewRating
            )}`}
          >
            {reviewRating || 'N/A'}
          </span>
        </div>
      </div>

      {data && data.available === false ? (
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-8 text-center space-y-2">
          <AlertCircle className="w-6 h-6 text-amber-700 mx-auto" />
          <p className="text-xs text-[#0F2433]">
            {data.unavailable_reason || 'Security Hotspots details are unavailable for this build.'}
          </p>
        </div>
      ) : (
        <>
          {/* Filters */}
          <div className="rounded-xl border border-[#CBD5E1] bg-white p-3.5 flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search hotspots by message, category, or file..."
                className="w-full pl-8 pr-3 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
            >
              <option value="">All Review Statuses</option>
              <option value="TO_REVIEW">TO_REVIEW</option>
              <option value="REVIEWED">REVIEWED</option>
            </select>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
            >
              <option value="">All Security Categories</option>
              {(data?.categories || []).map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          {/* Hotspots List */}
          <div className="space-y-2.5">
            {loading ? (
              <div className="rounded-xl border border-[#CBD5E1] bg-white p-8 flex items-center justify-center gap-2 text-xs text-[#64748B]">
                <Loader2 className="w-4 h-4 animate-spin text-[#0C3346]" />
                <span>Loading security hotspots...</span>
              </div>
            ) : (data?.items || []).length === 0 ? (
              <div className="rounded-xl border border-[#CBD5E1] bg-white p-8 text-center text-xs text-[#64748B]">
                No security hotspots matched the selected filters for build #{buildNumber}.
              </div>
            ) : (
              (data?.items || []).map((hs: SonarHotspotItem) => {
                const isExpanded = expandedKey === hs.key;
                const isReviewed = hs.status === 'REVIEWED';
                return (
                  <div
                    key={hs.key}
                    className="rounded-xl border border-[#CBD5E1] bg-white overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedKey(isExpanded ? null : hs.key)}
                      className="w-full px-4 py-3 flex items-start justify-between gap-3 text-left hover:bg-[#EDF2F7] cursor-pointer"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4 text-[#0C3346] mt-0.5 shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-[#64748B] mt-0.5 shrink-0" />
                        )}
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold ${
                                isReviewed
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-amber-50 text-amber-700 border-amber-200'
                              }`}
                            >
                              {isReviewed ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : (
                                <Flame className="w-3 h-3" />
                              )}
                              <span>{hs.status}</span>
                            </span>
                            {hs.security_category && (
                              <span className="px-2 py-0.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[11px] text-[#0C3346] font-mono">
                                {hs.security_category}
                              </span>
                            )}
                            {hs.vulnerability_probability && (
                              <span className="text-[11px] font-mono text-[#475569]">
                                Priority: {hs.vulnerability_probability}
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-medium text-[#0C3346]">{hs.message}</div>
                          <div className="text-[11px] font-mono text-[#64748B]">
                            {hs.file_path || 'N/A'}
                            {hs.line ? `:${hs.line}` : ''}
                          </div>
                        </div>
                      </div>

                      {hs.sonarqube_url && (
                        <a
                          href={hs.sonarqube_url}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 text-xs text-[#0C3346] hover:underline shrink-0"
                        >
                          <span>Review</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </button>

                    {isExpanded && (
                      <div className="px-5 py-4 border-t border-[#DCE4EC] bg-[#F4F7FA] space-y-3 text-xs">
                        {hs.risk_description && (
                          <div className="space-y-1">
                            <div className="font-semibold text-amber-700 flex items-center gap-1.5">
                              <Lock className="w-3.5 h-3.5" />
                              <span>What is the risk?</span>
                            </div>
                            {renderSafeSonarRichText(hs.risk_description)}
                          </div>
                        )}
                        {hs.vulnerability_description && (
                          <div className="space-y-1">
                            <div className="font-semibold text-[#0C3346]">Assessment Guidance</div>
                            {renderSafeSonarRichText(hs.vulnerability_description)}
                          </div>
                        )}
                        {hs.fix_recommendations && (
                          <div className="space-y-1">
                            <div className="font-semibold text-emerald-700">
                              Recommended Remediation
                            </div>
                            {renderSafeSonarRichText(hs.fix_recommendations)}
                          </div>
                        )}
                        {!hs.risk_description && !hs.vulnerability_description && !hs.fix_recommendations && (
                          <p className="text-[#64748B]">
                            Open this hotspot in SonarQube to inspect the full security review guidance.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </div>
  );
};
