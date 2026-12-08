export type SonarUiState =
  | 'NO_STEP_CONFIGURED'
  | 'NOT_EXECUTED'
  | 'PROCESSING'
  | 'FAILED'
  | 'ABORTED_BEFORE_SCAN'
  | 'HISTORICAL_UNAVAILABLE'
  | 'PARTIAL_DATA'
  | 'UNREACHABLE'
  | 'READY';

export type SonarInternalTab =
  | 'overview'
  | 'quality_gate'
  | 'issues'
  | 'hotspots'
  | 'measures'
  | 'history';

export interface JenkinsBuildCause {
  shortDescription?: string;
  userName?: string;
}

export interface JenkinsBuildSummary {
  number: number;
  result: string | null;
  building: boolean;
  timestamp: number;
  duration: number;
  url?: string;
  commit_id?: string | null;
  actions?: Array<{ causes?: JenkinsBuildCause[] }>;
}

export interface SonarOverallMetrics {
  bugs?: number | null;
  vulnerabilities?: number | null;
  code_smells?: number | null;
  violations?: number | null;
  security_hotspots?: number | null;
  security_hotspots_reviewed_pct?: number | null;
  security_review_rating?: string | null;
  coverage?: number | null;
  line_coverage?: number | null;
  branch_coverage?: number | null;
  uncovered_lines?: number | null;
  uncovered_conditions?: number | null;
  lines_to_cover?: number | null;
  tests?: number | null;
  test_errors?: number | null;
  test_failures?: number | null;
  skipped_tests?: number | null;
  test_success_density?: number | null;
  test_execution_time_ms?: number | null;
  duplicated_lines_density?: number | null;
  duplicated_lines?: number | null;
  duplicated_blocks?: number | null;
  duplicated_files?: number | null;
  technical_debt_minutes?: number | null;
  technical_debt_formatted?: string | null;
  sqale_debt_ratio?: number | null;
  reliability_remediation_effort_min?: number | null;
  security_remediation_effort_min?: number | null;
  lines_of_code?: number | null;
  total_lines?: number | null;
  files?: number | null;
  functions?: number | null;
  classes?: number | null;
  statements?: number | null;
  complexity?: number | null;
  cognitive_complexity?: number | null;
  reliability_rating?: string | null;
  security_rating?: string | null;
  maintainability_rating?: string | null;
}

export interface SonarNewCodeMetrics {
  new_violations?: number | null;
  new_bugs?: number | null;
  new_vulnerabilities?: number | null;
  new_code_smells?: number | null;
  new_security_hotspots?: number | null;
  new_security_hotspots_reviewed_pct?: number | null;
  new_security_review_rating?: string | null;
  new_coverage?: number | null;
  new_line_coverage?: number | null;
  new_branch_coverage?: number | null;
  new_uncovered_lines?: number | null;
  new_uncovered_conditions?: number | null;
  new_lines_to_cover?: number | null;
  new_duplicated_lines_density?: number | null;
  new_duplicated_lines?: number | null;
  new_duplicated_blocks?: number | null;
  new_technical_debt_minutes?: number | null;
  new_technical_debt_formatted?: string | null;
  new_sqale_debt_ratio?: number | null;
  new_lines?: number | null;
  new_reliability_rating?: string | null;
  new_security_rating?: string | null;
  new_maintainability_rating?: string | null;
}

export interface SonarIssueSummary {
  total?: number | null;
  by_severity?: Record<string, number>;
  by_type?: Record<string, number>;
  by_status?: Record<string, number>;
  by_software_quality?: Record<string, number>;
}

export interface SonarQualityGateCondition {
  metric_key: string;
  metric_name: string;
  scope: 'Overall Code' | 'New Code' | string;
  actual_value?: string | number | null;
  threshold?: string | number | null;
  comparator?: string | null;
  status: string;
  passed: boolean;
}

export interface SonarMeasureGroupRow {
  metric_key: string;
  label: string;
  type: string;
  overall_value: string | number | null;
  new_code_value: string | number | null;
}

export interface SonarMeasureGroup {
  group: string;
  metrics: SonarMeasureGroupRow[];
}

export interface SonarCodeTreeFile {
  key: string;
  path: string;
  language?: string;
  measures: Record<string, number | null>;
}

export interface SonarRuleDescriptionSection {
  key?: string;
  content?: string;
  context?: { displayName?: string; key?: string };
}

export interface SonarRuleDetail {
  key: string;
  name?: string;
  severity?: string;
  type?: string;
  langName?: string;
  htmlDesc?: string;
  mdDesc?: string;
  descriptionSections?: SonarRuleDescriptionSection[];
  remediationFuncDescription?: string;
  sysTags?: string[];
  tags?: string[];
}

export interface SonarBuildReport {
  id: string;
  pipeline_id: string;
  pipeline_type: string;
  branch: string;
  sonar_branch?: string | null;
  build_number: number;
  commit_id?: string | null;
  jenkins_build_url?: string | null;
  step_key: string;
  scan_step_id?: string | null;
  step_index: number;
  step_name: string;
  collection_status: string;
  scanner_status?: string | null;
  qg_status?: string | null;
  qg_name?: string | null;
  abort_pipeline_on_qg_fail: boolean;
  project_key: string;
  project_name?: string | null;
  ce_task_id?: string | null;
  analysis_id?: string | null;
  dashboard_url?: string | null;
  native_ui_shows_latest_notice?: boolean;
  attribution_source?: string | null;
  is_snapshot_complete: boolean;
  sonarqube_version?: string | null;
  sonarqube_edition?: string | null;
  supports_branches: boolean;
  supports_new_code: boolean;
  analyzed_at?: string | null;
  duration_ms?: number | null;
  error_detail?: string | null;
  overall_metrics: SonarOverallMetrics;
  new_code_metrics: SonarNewCodeMetrics;
  issue_summary: SonarIssueSummary;
  qg_conditions: SonarQualityGateCondition[];
  measures: {
    groups?: SonarMeasureGroup[];
    raw?: Record<string, any>;
  };
  issues_meta: {
    available?: boolean;
    unavailable_reason?: string;
    total?: number | null;
  };
  hotspots: {
    available?: boolean;
    unavailable_reason?: string;
    total?: number | null;
    reviewed?: number | null;
    to_review?: number | null;
    security_review_rating?: string | null;
    items?: SonarHotspotItem[];
  };
  code_tree?: {
    total_files?: number;
    files?: SonarCodeTreeFile[];
  };
  rules_cache?: Record<string, SonarRuleDetail>;
}

export interface SonarBuildResponse {
  pipeline_id: string;
  pipeline_name: string;
  pipeline_type: string;
  branch: string;
  build_number: number;
  ui_state: SonarUiState;
  has_sonarqube: boolean;
  configured_scan_steps: Array<{
    step_key: string;
    step_name: string;
    project_key?: string;
  }>;
  jenkins_build: {
    number: number;
    status: string;
    duration_ms?: number | null;
    started_at?: string | null;
    ended_at?: string | null;
    commit_id?: string | null;
    commit_message?: string | null;
    triggered_by?: string | null;
    url?: string | null;
  };
  sonarqube_instance: {
    configured: boolean;
    service_url?: string;
    version?: string | null;
    edition?: string | null;
    supports_branches?: boolean;
    reachable?: boolean;
  };
  steps: SonarBuildReport[];
  selected_report: SonarBuildReport | null;
}

export interface SonarIssueItem {
  issue_key: string;
  rule: string;
  rule_details?: SonarRuleDetail | null;
  severity?: string | null;
  issue_type?: string | null;
  software_quality?: string | null;
  impact_severity?: string | null;
  status?: string | null;
  resolution?: string | null;
  component?: string | null;
  file_path?: string | null;
  line?: number | null;
  message: string;
  effort?: string | null;
  debt?: string | null;
  author?: string | null;
  creation_date?: string | null;
  tags?: string[];
  sonarqube_url?: string | null;
}

export interface SonarIssuesResponse {
  available: boolean;
  unavailable_reason?: string;
  total: number;
  page: number;
  page_size: number;
  items: SonarIssueItem[];
  facets: {
    severities: string[];
    types: string[];
    software_qualities: string[];
    statuses: string[];
    rules: string[];
  };
  rules_cache?: Record<string, SonarRuleDetail>;
}

export interface SonarHotspotItem {
  key: string;
  message: string;
  component?: string;
  file_path?: string;
  line?: number | null;
  status: string;
  resolution?: string | null;
  security_category?: string;
  vulnerability_probability?: string;
  author?: string | null;
  creation_date?: string | null;
  rule_key?: string | null;
  rule_name?: string | null;
  risk_description?: string | null;
  vulnerability_description?: string | null;
  fix_recommendations?: string | null;
  sonarqube_url?: string | null;
}

export interface SonarHotspotsResponse {
  available: boolean;
  unavailable_reason?: string;
  total: number | null;
  filtered_total?: number;
  reviewed: number | null;
  to_review: number | null;
  security_review_rating?: string | null;
  page: number;
  page_size: number;
  items: SonarHotspotItem[];
  categories?: string[];
}

export interface SonarSourceLine {
  line: number;
  code: string;
  isNew?: boolean;
  scmAuthor?: string;
  scmRevision?: string;
}

export interface SonarSourceResponse {
  available: boolean;
  component?: string;
  sources: Array<[number, string] | SonarSourceLine>;
  error?: string;
}

export interface SonarHistoryPoint {
  build_number: number;
  branch: string;
  step_key: string;
  analysis_id?: string | null;
  analyzed_at?: string | null;
  jenkins_status?: string | null;
  qg_status?: string | null;
  collection_status: string;
  commit_id?: string | null;
  bugs?: number | null;
  vulnerabilities?: number | null;
  code_smells?: number | null;
  security_hotspots?: number | null;
  coverage?: number | null;
  duplicated_lines_density?: number | null;
  technical_debt_minutes?: number | null;
  technical_debt_formatted?: string | null;
  lines_of_code?: number | null;
  reliability_rating?: string | null;
  security_rating?: string | null;
  maintainability_rating?: string | null;
}

export interface SonarHistoryResponse {
  pipeline_id: string;
  branch: string;
  step_key?: string | null;
  series: SonarHistoryPoint[];
  comparison: {
    current_build: number;
    previous_build: number;
    bugs_delta?: number | null;
    vulnerabilities_delta?: number | null;
    code_smells_delta?: number | null;
    coverage_delta?: number | null;
    duplications_delta?: number | null;
    technical_debt_delta_min?: number | null;
  } | null;
}
