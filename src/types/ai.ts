export interface AIHealthStatus {
  enabled: boolean;
  available: boolean;
  status: string;
  configured_model: string;
  active_model: string | null;
  served_models: string[];
  latency_ms: number;
  queue_depth: number;
  max_concurrent_requests: number;
  detail: string;
}

export interface AIContextRefs {
  pipeline_id?: string | null;
  pipeline_name?: string | null;
  branch?: string | null;
  build_number?: number | null;
  stage_name?: string | null;
  commit_id?: string | null;
  repository_url?: string | null;
  github_connection_id?: string | null;
  selected_files?: string[];
  argocd_application_id?: string | null;
  argocd_application_name?: string | null;
  include_git?: boolean;
  include_jenkins_logs?: boolean;
  include_sonarqube?: boolean;
  include_nexus?: boolean;
  include_trivy?: boolean;
  include_harbor?: boolean;
  extra_notes?: string;
}

export interface AISourceUsed {
  source: string;
  label: string;
  available: boolean;
  detail?: string | null;
}

export interface AIAttachment {
  filename: string;
  size?: number;
  content: string;
}

export interface AIMessageItem {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  context_refs: AIContextRefs;
  sources_used: AISourceUsed[];
  attachments: Array<{ filename: string; size?: number }>;
  model_name?: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  usage_source: 'actual' | 'estimated' | string;
  latency_ms: number;
  status: string;
  created_at: string;
}

export interface AIConversationItem {
  id: string;
  subscription_id: string;
  user_id: string;
  title: string;
  mode: string;
  model_name: string;
  context_refs: AIContextRefs;
  created_at: string;
  updated_at: string;
  messages?: AIMessageItem[];
}

export interface AIAnalysisRecord {
  id: string;
  analysis_type: 'build' | 'sonarqube' | 'nexus' | 'trivy' | 'harbor' | 'argocd' | 'code_patch' | string;
  pipeline_id?: string | null;
  branch?: string | null;
  build_number?: number | null;
  target_ref?: string | null;
  commit_id?: string | null;
  status: string;
  summary: string;
  result: {
    markdown?: string;
    plain_text?: string;
    context_summary?: Record<string, any>;
    patches?: AICodePatchItem[];
    [key: string]: any;
  };
  sources_used: AISourceUsed[];
  model_name: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  usage_source: 'actual' | 'estimated' | string;
  latency_ms: number;
  created_at: string;
}

export interface AIPipelineStepDraft {
  name: string;
  type: string;
  config: Record<string, any>;
}

export interface AIPipelineStageDraft {
  name: string;
  type: string;
  steps: AIPipelineStepDraft[];
}

export interface AIPipelineGeneratedConfig {
  pipeline_name: string;
  identifier: string;
  pipeline_type: 'SingleBranch' | 'Multibranch';
  application_type?: string;
  detected_language: string;
  detected_build_tool: string;
  runtime_version: string;
  branches: string[];
  repository_url: string;
  github_connection_id?: string | null;
  jenkinsfile_path?: string;
  stages: AIPipelineStageDraft[];
  required_tools: string[];
  missing_inputs: string[];
  explanation: string;
  jenkinsfile_previews?: Record<string, string>;
  sources_used?: AISourceUsed[];
  usage?: Record<string, any>;
}

export interface AICodePatchItem {
  file_path: string;
  original_sha: string;
  original_content: string;
  proposed_content: string;
  change_summary: string;
  added_lines: number;
  removed_lines: number;
  modified_lines: number;
  unified_diff: string;
}

export interface AICodePatchProposal {
  patch_id: string;
  repository_url: string;
  branch: string;
  summary: string;
  explanation: string;
  patches: AICodePatchItem[];
  sources_used: AISourceUsed[];
  usage?: Record<string, any>;
}

export interface AIContextOptions {
  repositories: Array<{
    id?: number | string;
    name: string;
    full_name: string;
    html_url?: string;
    clone_url?: string;
    default_branch?: string;
    github_connection_id?: string;
  }>;
  pipelines: Array<{
    id: string;
    name: string;
    identifier: string;
    pipeline_type: string;
    repository_url: string;
    github_connection_id?: string | null;
    branches: string[];
    builds: Array<{
      id: string;
      build_number: number;
      branch: string;
      status: string;
      started_at?: string | null;
    }>;
  }>;
  argocd_applications: Array<{
    id: string;
    name: string;
    sync_status: string;
    health_status: string;
    namespace: string;
    repo_url: string;
  }>;
}

export interface AIUsageSummary {
  subscription_id: string | null;
  window_days: number;
  total_requests: number;
  successful_requests: number;
  failed_requests: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  actual_tokens: number;
  estimated_tokens: number;
  average_response_time_ms: number;
  usage_by_feature: Record<
    string,
    { requests: number; successful: number; failed: number; total_tokens: number }
  >;
  entitlement?: {
    ai_enabled: boolean;
    features: Record<string, boolean>;
    monthly_token_limit: number;
    daily_request_limit: number;
  } | null;
}

export interface AIEntitlementItem {
  subscription_id: string;
  user_id: string;
  status: string;
  plan: string;
  ai_enabled: boolean;
  features: Record<string, boolean>;
  monthly_token_limit: number;
  daily_request_limit: number;
}

export interface BuildTrivyReportItem {
  id: string;
  scan_type: 'fs' | 'image' | string;
  target: string;
  image_digest?: string | null;
  artifact_path?: string | null;
  summary: {
    critical?: number;
    high?: number;
    medium?: number;
    low?: number;
    total?: number;
  };
  vulnerabilities: Array<{
    cve_id?: string;
    VulnerabilityID?: string;
    package?: string;
    PkgName?: string;
    installed_version?: string;
    InstalledVersion?: string;
    fixed_version?: string;
    FixedVersion?: string;
    severity?: string;
    Severity?: string;
    title?: string;
    Title?: string;
  }>;
  misconfigurations: Array<Record<string, any>>;
  secrets_redacted: Array<{
    rule_id?: string;
    category?: string;
    title?: string;
    severity?: string;
    target?: string;
    match_preview?: string;
  }>;
  collected_at?: string | null;
}

export type AIStreamEvent =
  | {
      type: 'meta';
      request_id: string;
      conversation: AIConversationItem;
      user_message_id: string;
    }
  | {
      type: 'status';
      status: string;
      request_id?: string;
      position?: number;
      model?: string;
    }
  | {
      type: 'progress';
      source: string;
      message: string;
    }
  | {
      type: 'sources';
      sources_used: AISourceUsed[];
    }
  | {
      type: 'delta';
      content: string;
    }
  | {
      type: 'done';
      request_id: string;
      message_id: string;
      conversation_id: string;
      content: string;
      model: string;
      sources_used: AISourceUsed[];
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      usage_source: string;
      latency_ms: number;
    }
  | {
      type: 'cancelled';
      request_id: string;
      status: string;
      content: string;
      message_id?: string;
      conversation_id?: string;
    }
  | {
      type: 'error';
      code?: string;
      status?: string;
      detail: string;
    };
