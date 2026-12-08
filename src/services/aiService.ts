import { apiRequest, getAccessToken } from './apiClient';
import {
  AIAnalysisRecord,
  AIAttachment,
  AICodePatchProposal,
  AIContextOptions,
  AIContextRefs,
  AIConversationItem,
  AIEntitlementItem,
  AIHealthStatus,
  AIPipelineGeneratedConfig,
  AIStreamEvent,
  AIUsageSummary,
  BuildTrivyReportItem,
} from '../types/ai';

const API_BASE_URL = String(import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

function resolveUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return API_BASE_URL ? `${API_BASE_URL}${path}` : path;
}

export const aiService = {
  getHealth(force = false): Promise<AIHealthStatus> {
    return apiRequest<AIHealthStatus>(`/api/ai/health${force ? '?force=true' : ''}`);
  },

  listConversations(search = ''): Promise<{ conversations: AIConversationItem[] }> {
    const q = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
    return apiRequest<{ conversations: AIConversationItem[] }>(`/api/ai/conversations${q}`);
  },

  createConversation(payload: {
    title?: string;
    mode?: string;
    context_refs?: AIContextRefs;
  }): Promise<{ conversation: AIConversationItem }> {
    return apiRequest<{ conversation: AIConversationItem }>('/api/ai/conversations', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getConversation(conversationId: string): Promise<{ conversation: AIConversationItem }> {
    return apiRequest<{ conversation: AIConversationItem }>(
      `/api/ai/conversations/${encodeURIComponent(conversationId)}`
    );
  },

  updateConversation(
    conversationId: string,
    payload: { title?: string; context_refs?: AIContextRefs }
  ): Promise<{ conversation: AIConversationItem }> {
    return apiRequest<{ conversation: AIConversationItem }>(
      `/api/ai/conversations/${encodeURIComponent(conversationId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  },

  deleteConversation(conversationId: string): Promise<{ deleted: boolean; id: string }> {
    return apiRequest<{ deleted: boolean; id: string }>(
      `/api/ai/conversations/${encodeURIComponent(conversationId)}`,
      { method: 'DELETE' }
    );
  },

  cancelRequest(requestId: string): Promise<{ cancelled: boolean; request_id: string; status: string }> {
    return apiRequest('/api/ai/chat/cancel', {
      method: 'POST',
      body: JSON.stringify({ request_id: requestId }),
    });
  },

  async uploadFile(file: File): Promise<AIAttachment> {
    const maxBytes = 262144;
    if (file.size > maxBytes) {
      throw new Error(`File '${file.name}' exceeds the 256 KB upload limit.`);
    }
    const textContent = await file.text();
    const token = getAccessToken();
    const form = new FormData();
    form.append('file', file);

    try {
      const resp = await fetch(resolveUrl('/api/ai/upload'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: form,
      });
      if (resp.ok) {
        return (await resp.json()) as AIAttachment;
      }
      // Express standalone preview accepts JSON body on /api/ai/upload
      const fallback = await apiRequest<AIAttachment>('/api/ai/upload', {
        method: 'POST',
        body: JSON.stringify({ filename: file.name, content: textContent }),
      });
      return fallback;
    } catch {
      return apiRequest<AIAttachment>('/api/ai/upload', {
        method: 'POST',
        body: JSON.stringify({ filename: file.name, content: textContent }),
      });
    }
  },

  streamChat(
    payload: {
      prompt: string;
      conversation_id?: string | null;
      mode?: string;
      context_refs?: AIContextRefs;
      attachments?: AIAttachment[];
      regenerate_from_message_id?: string;
      edit_message_id?: string;
      request_id?: string;
    },
    onEvent: (event: AIStreamEvent) => void,
    onError: (err: Error) => void
  ): { requestId: string; cancel: () => void } {
    const requestId =
      payload.request_id || `aireq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();

    (async () => {
      try {
        const token = getAccessToken();
        const resp = await fetch(resolveUrl('/api/ai/chat'), {
          method: 'POST',
          credentials: 'include',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            'X-Requested-With': 'XMLHttpRequest',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            ...payload,
            request_id: requestId,
            stream: true,
          }),
        });

        if (!resp.ok || !resp.body) {
          let detail = `AI chat failed (${resp.status})`;
          try {
            const errJson = await resp.json();
            detail = errJson?.detail || errJson?.message || detail;
          } catch {
            const txt = await resp.text().catch(() => '');
            if (txt) detail = txt.slice(0, 240);
          }
          throw new Error(detail);
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const lines = frame
              .split('\n')
              .filter((line) => line.startsWith('data:'))
              .map((line) => line.slice(5).trim());
            const payloadText = lines.join('');
            if (!payloadText || payloadText === '[DONE]') continue;
            try {
              const parsed = JSON.parse(payloadText) as AIStreamEvent;
              onEvent(parsed);
            } catch {
              // ignore malformed chunk
            }
          }
        }
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        onError(err instanceof Error ? err : new Error(String(err)));
      }
    })();

    return {
      requestId,
      cancel: () => {
        controller.abort();
        this.cancelRequest(requestId).catch(() => {});
      },
    };
  },

  getContextOptions(): Promise<AIContextOptions> {
    return apiRequest<AIContextOptions>('/api/ai/context/options');
  },

  resolveContext(payload: {
    prompt?: string;
    mode?: string;
    context_refs: AIContextRefs;
  }): Promise<{ sources_used: any[]; normalized?: any }> {
    return apiRequest('/api/ai/context/resolve', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getGitTree(params: {
    repository_url: string;
    ref?: string;
    path_prefix?: string;
    github_connection_id?: string | null;
  }): Promise<{
    repository: string;
    ref: string;
    tree: Array<{ path: string; type: string; sha?: string; size?: number }>;
  }> {
    const qs = new URLSearchParams({
      repository_url: params.repository_url,
      ref: params.ref || 'main',
    });
    if (params.path_prefix) qs.set('path_prefix', params.path_prefix);
    if (params.github_connection_id) qs.set('github_connection_id', params.github_connection_id);
    return apiRequest(`/api/ai/git/tree?${qs.toString()}`);
  },

  getGitFile(params: {
    repository_url: string;
    file_path: string;
    ref?: string;
    github_connection_id?: string | null;
  }): Promise<{ path: string; sha: string; size: number; ref: string; content: string }> {
    const qs = new URLSearchParams({
      repository_url: params.repository_url,
      file_path: params.file_path,
      ref: params.ref || 'main',
    });
    if (params.github_connection_id) qs.set('github_connection_id', params.github_connection_id);
    return apiRequest(`/api/ai/git/file?${qs.toString()}`);
  },

  getGitCommits(params: {
    repository_url: string;
    branch?: string;
    github_connection_id?: string | null;
  }): Promise<{
    commits: Array<{ sha: string; short_sha: string; message: string; author: string; date: string }>;
  }> {
    const qs = new URLSearchParams({
      repository_url: params.repository_url,
      branch: params.branch || 'main',
    });
    if (params.github_connection_id) qs.set('github_connection_id', params.github_connection_id);
    return apiRequest(`/api/ai/git/commits?${qs.toString()}`);
  },

  generatePipeline(payload: {
    prompt: string;
    repository_url?: string;
    github_connection_id?: string | null;
    branch?: string;
  }): Promise<AIPipelineGeneratedConfig> {
    return apiRequest<AIPipelineGeneratedConfig>('/api/ai/pipelines/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  refinePipeline(payload: {
    prompt: string;
    current_config: Record<string, any>;
    repository_url?: string;
    github_connection_id?: string | null;
    branch?: string;
  }): Promise<AIPipelineGeneratedConfig> {
    return apiRequest<AIPipelineGeneratedConfig>('/api/ai/pipelines/refine', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  analyzeBuild(
    pipelineOrBuildId: string,
    payload: { branch?: string; build_number?: number; stage_name?: string; question?: string }
  ): Promise<{ analysis: AIAnalysisRecord }> {
    return apiRequest<{ analysis: AIAnalysisRecord }>(
      `/api/ai/builds/${encodeURIComponent(pipelineOrBuildId)}/analyze`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  analyzeSonarQube(payload: {
    pipeline_id: string;
    branch?: string;
    build_number?: number;
    issue_key?: string;
    question?: string;
  }): Promise<{ analysis: AIAnalysisRecord }> {
    return apiRequest<{ analysis: AIAnalysisRecord }>('/api/ai/sonarqube/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  analyzeNexus(payload: {
    pipeline_id?: string;
    branch?: string;
    build_number?: number;
    repository_name?: string;
    artifact_id?: string;
    question?: string;
  }): Promise<{ analysis: AIAnalysisRecord }> {
    return apiRequest<{ analysis: AIAnalysisRecord }>('/api/ai/nexus/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  analyzeTrivy(payload: {
    pipeline_id: string;
    branch?: string;
    build_number?: number;
    cve_id?: string;
    question?: string;
  }): Promise<{ analysis: AIAnalysisRecord }> {
    return apiRequest<{ analysis: AIAnalysisRecord }>('/api/ai/trivy/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  analyzeHarbor(payload: {
    pipeline_id?: string;
    branch?: string;
    build_number?: number;
    repository_path?: string;
    image_tag?: string;
    question?: string;
  }): Promise<{ analysis: AIAnalysisRecord }> {
    return apiRequest<{ analysis: AIAnalysisRecord }>('/api/ai/harbor/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  analyzeArgoCd(payload: {
    application_id?: string;
    application_name?: string;
    question?: string;
  }): Promise<{ analysis: AIAnalysisRecord }> {
    return apiRequest<{ analysis: AIAnalysisRecord }>('/api/ai/argocd/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listAnalyses(params?: {
    analysis_type?: string;
    pipeline_id?: string;
  }): Promise<{ analyses: AIAnalysisRecord[] }> {
    const qs = new URLSearchParams();
    if (params?.analysis_type) qs.set('analysis_type', params.analysis_type);
    if (params?.pipeline_id) qs.set('pipeline_id', params.pipeline_id);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiRequest<{ analyses: AIAnalysisRecord[] }>(`/api/ai/analyses${suffix}`);
  },

  generateCode(payload: {
    prompt: string;
    task_type?: string;
    context_refs?: AIContextRefs;
    attachments?: AIAttachment[];
  }): Promise<{ content: string; model: string; sources_used: any[]; usage?: Record<string, any> }> {
    return apiRequest('/api/ai/code/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  proposeCodePatch(payload: {
    repository_url: string;
    branch: string;
    commit_id?: string | null;
    github_connection_id?: string | null;
    selected_files: string[];
    instruction: string;
  }): Promise<AICodePatchProposal> {
    return apiRequest<AICodePatchProposal>('/api/ai/code/propose', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  applyCodePatch(payload: {
    repository_url: string;
    base_branch: string;
    github_connection_id?: string | null;
    patches: Array<{ file_path: string; proposed_content: string; change_summary: string }>;
    title: string;
    explanation: string;
    expected_shas: Record<string, string>;
    feature_branch?: string;
    approved: boolean;
  }): Promise<{ pr_branch: string; base_branch: string; pr_url?: string; pr_number?: number }> {
    return apiRequest('/api/ai/code/apply', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getUsage(days = 30, subscriptionId?: string): Promise<AIUsageSummary> {
    const qs = new URLSearchParams({ days: String(days) });
    if (subscriptionId) qs.set('subscription_id', subscriptionId);
    return apiRequest<AIUsageSummary>(`/api/ai/usage?${qs.toString()}`);
  },

  listEntitlements(): Promise<{ entitlements: AIEntitlementItem[] }> {
    return apiRequest<{ entitlements: AIEntitlementItem[] }>('/api/ai/entitlements');
  },

  updateEntitlements(payload: {
    subscription_id: string;
    ai_enabled?: boolean;
    features?: Record<string, boolean>;
    monthly_token_limit?: number;
    daily_request_limit?: number;
  }): Promise<AIEntitlementItem> {
    return apiRequest<AIEntitlementItem>('/api/ai/entitlements', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  getBuildTrivyReports(
    pipelineId: string,
    buildNumber: number,
    branch?: string,
    refresh = false
  ): Promise<{
    pipeline_id: string;
    branch: string;
    build_number: number;
    reports: BuildTrivyReportItem[];
  }> {
    const qs = new URLSearchParams();
    if (branch) qs.set('branch', branch);
    if (refresh) qs.set('refresh', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiRequest(
      `/api/pipelines/${encodeURIComponent(pipelineId)}/builds/${buildNumber}/trivy${suffix}`
    );
  },
};
