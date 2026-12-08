import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { aiService } from '../services/aiService';
import {
  AIAnalysisRecord,
  AIAttachment,
  AICodePatchProposal,
  AIContextOptions,
  AIContextRefs,
  AIConversationItem,
  AIHealthStatus,
  AIMessageItem,
  AIPipelineGeneratedConfig,
  AISourceUsed,
  BuildTrivyReportItem,
} from '../types/ai';
import { useAuth } from './AuthContext';

export interface PipelineBuilderWorkspaceState {
  prompt: string;
  refinePrompt: string;
  repositoryUrl: string;
  githubConnId: string | null;
  branch: string;
  generating: boolean;
  saving: boolean;
  error: string | null;
  draft: AIPipelineGeneratedConfig | null;
  previewBranch: string;
  history: AIAnalysisRecord[];
  historyLoading: boolean;
}

export interface CodingAssistantWorkspaceState {
  selectedRepoUrl: string;
  githubConnId: string | null;
  branch: string;
  commitSha: string;
  treeLoading: boolean;
  files: string[];
  commits: Array<{ sha: string; short_sha: string; message: string }>;
  selectedFiles: string[];
  inspectedFile: { path: string; content: string } | null;
  instruction: string;
  running: boolean;
  proposing: boolean;
  answer: string | null;
  proposal: AICodePatchProposal | null;
  error: string | null;
  history: AIAnalysisRecord[];
  historyLoading: boolean;
}

export interface BuildTroubleshootWorkspaceState {
  targetType: 'build' | 'nexus' | 'harbor' | 'argocd';
  pipelineId: string;
  branch: string;
  buildNumber: string;
  stageName: string;
  argoAppId: string;
  question: string;
  running: boolean;
  error: string | null;
  analysis: AIAnalysisRecord | null;
  history: AIAnalysisRecord[];
  historyLoading: boolean;
}

export interface SecurityAnalysisWorkspaceState {
  pipelineId: string;
  branch: string;
  buildNumber: number;
  question: string;
  trivyReports: BuildTrivyReportItem[];
  loadingReports: boolean;
  analyzing: boolean;
  analysis: AIAnalysisRecord | null;
  error: string | null;
  history: AIAnalysisRecord[];
  historyLoading: boolean;
}

export interface ChatWorkspaceState {
  messages: AIMessageItem[];
  loadingMessages: boolean;
  prompt: string;
  mode: string;
  attachments: AIAttachment[];
  streaming: boolean;
  streamStatus: string | null;
  streamProgress: string[];
  streamDraft: string;
  streamSources: AISourceUsed[];
  errorBanner: string | null;
  editingMessageId: string | null;
  userStartedNewChat: boolean;
}

const DEFAULT_PIPELINE_PROMPT =
  'Create a multibranch CI/CD pipeline for Java Maven with SonarQube scan, Quality Gate, Nexus artifact publishing, Trivy filesystem scan, Docker build & push to Harbor, and ArgoCD sync for dev and main branches.';

const initialPipelineBuilderState = (): PipelineBuilderWorkspaceState => ({
  prompt: DEFAULT_PIPELINE_PROMPT,
  refinePrompt: '',
  repositoryUrl: '',
  githubConnId: null,
  branch: 'main',
  generating: false,
  saving: false,
  error: null,
  draft: null,
  previewBranch: 'main',
  history: [],
  historyLoading: false,
});

const initialCodingAssistantState = (): CodingAssistantWorkspaceState => ({
  selectedRepoUrl: '',
  githubConnId: null,
  branch: 'main',
  commitSha: '',
  treeLoading: false,
  files: [],
  commits: [],
  selectedFiles: [],
  inspectedFile: null,
  instruction: '',
  running: false,
  proposing: false,
  answer: null,
  proposal: null,
  error: null,
  history: [],
  historyLoading: false,
});

const initialBuildTroubleshootState = (): BuildTroubleshootWorkspaceState => ({
  targetType: 'build',
  pipelineId: '',
  branch: 'main',
  buildNumber: '',
  stageName: '',
  argoAppId: '',
  question: '',
  running: false,
  error: null,
  analysis: null,
  history: [],
  historyLoading: false,
});

const initialSecurityState = (): SecurityAnalysisWorkspaceState => ({
  pipelineId: '',
  branch: 'main',
  buildNumber: 1,
  question: '',
  trivyReports: [],
  loadingReports: false,
  analyzing: false,
  analysis: null,
  error: null,
  history: [],
  historyLoading: false,
});

const initialChatState = (): ChatWorkspaceState => ({
  messages: [],
  loadingMessages: false,
  prompt: '',
  mode: 'general',
  attachments: [],
  streaming: false,
  streamStatus: null,
  streamProgress: [],
  streamDraft: '',
  streamSources: [],
  errorBanner: null,
  editingMessageId: null,
  userStartedNewChat: false,
});

interface AIContextValue {
  health: AIHealthStatus | null;
  healthLoading: boolean;
  refreshHealth: (force?: boolean) => Promise<void>;

  contextOptions: AIContextOptions | null;
  refreshContextOptions: () => Promise<AIContextOptions | null>;

  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  toggleDrawer: () => void;
  openCopilotDrawer: (opts?: {
    context?: AIContextRefs;
    prompt?: string;
    mode?: string;
    autoSend?: boolean;
  }) => void;
  closeCopilotDrawer: () => void;

  pageContext: AIContextRefs;
  setPageContext: (ctx: AIContextRefs) => void;
  mergePageContext: (patch: Partial<AIContextRefs>) => void;
  clearPageContext: () => void;

  drawerSeed: { prompt?: string; mode?: string; autoSend?: boolean; nonce: number } | null;
  consumeDrawerSeed: () => void;

  activeConversationId: string | null;
  setActiveConversationId: (id: string | null) => void;
  conversations: AIConversationItem[];
  conversationsLoading: boolean;
  refreshConversations: (search?: string) => Promise<AIConversationItem[]>;

  chatState: ChatWorkspaceState;
  setChatPrompt: (prompt: string) => void;
  setChatMode: (mode: string) => void;
  setChatAttachments: React.Dispatch<React.SetStateAction<AIAttachment[]>>;
  setChatErrorBanner: (err: string | null) => void;
  setChatEditingMessageId: (id: string | null) => void;
  sendChatMessage: (overridePrompt?: string, regenerateMsgId?: string) => void;
  stopChatStream: () => void;
  startNewChat: () => void;

  pipelineBuilderState: PipelineBuilderWorkspaceState;
  updatePipelineBuilderState: (patch: Partial<PipelineBuilderWorkspaceState>) => void;
  generatePipelineDraft: () => Promise<void>;
  refinePipelineDraft: () => Promise<void>;
  refreshPipelineHistory: () => Promise<void>;
  restorePipelineHistoryItem: (item: AIAnalysisRecord) => void;

  codingState: CodingAssistantWorkspaceState;
  updateCodingState: (patch: Partial<CodingAssistantWorkspaceState>) => void;
  loadCodingRepoTreeAndCommits: (repoUrl: string, refBranch: string, connId: string | null) => Promise<void>;
  askCodingAssistant: (overridePrompt?: string, taskType?: string) => Promise<void>;
  proposeCodingPatch: () => Promise<void>;
  refreshCodingHistory: () => Promise<void>;
  restoreCodingHistoryItem: (item: AIAnalysisRecord) => void;

  buildTroubleshootState: BuildTroubleshootWorkspaceState;
  updateBuildTroubleshootState: (patch: Partial<BuildTroubleshootWorkspaceState>) => void;
  runBuildTroubleshooting: () => Promise<void>;
  refreshBuildHistory: () => Promise<void>;
  restoreBuildHistoryItem: (item: AIAnalysisRecord) => void;

  securityState: SecurityAnalysisWorkspaceState;
  updateSecurityState: (patch: Partial<SecurityAnalysisWorkspaceState>) => void;
  fetchSecurityTrivyReports: (pId: string, bNum: number, br: string) => Promise<void>;
  runTrivySecurityAnalysis: (cveId?: string) => Promise<void>;
  runSonarSecurityAnalysis: () => Promise<void>;
  refreshSecurityHistory: () => Promise<void>;
  restoreSecurityHistoryItem: (item: AIAnalysisRecord) => void;
}

const AIContext = createContext<AIContextValue | null>(null);

export const AIProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, subscription, isAuthenticated, hasActiveSubscription } = useAuth();
  const storageKey =
    isAuthenticated && user?.id
      ? `ai_copilot_workspace_${user.id}_${subscription?.id || 'default'}`
      : null;

  const [health, setHealth] = useState<AIHealthStatus | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [contextOptions, setContextOptions] = useState<AIContextOptions | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pageContext, setPageContextState] = useState<AIContextRefs>({});
  const [drawerSeed, setDrawerSeed] = useState<{
    prompt?: string;
    mode?: string;
    autoSend?: boolean;
    nonce: number;
  } | null>(null);

  const [activeConversationId, setActiveConversationIdState] = useState<string | null>(null);
  const [conversations, setConversations] = useState<AIConversationItem[]>([]);
  const [conversationsLoading, setConversationsLoading] = useState(false);

  const [chatState, setChatState] = useState<ChatWorkspaceState>(initialChatState);
  const [pipelineBuilderState, setPipelineBuilderState] = useState<PipelineBuilderWorkspaceState>(
    initialPipelineBuilderState
  );
  const [codingState, setCodingState] = useState<CodingAssistantWorkspaceState>(
    initialCodingAssistantState
  );
  const [buildTroubleshootState, setBuildTroubleshootState] =
    useState<BuildTroubleshootWorkspaceState>(initialBuildTroubleshootState);
  const [securityState, setSecurityState] =
    useState<SecurityAnalysisWorkspaceState>(initialSecurityState);

  const activeCancelRef = useRef<(() => void) | null>(null);
  const hydratedKeyRef = useRef<string | null>(null);
  const chatStateRef = useRef(chatState);
  chatStateRef.current = chatState;
  const pageContextRef = useRef(pageContext);
  pageContextRef.current = pageContext;
  const activeConvRef = useRef(activeConversationId);
  activeConvRef.current = activeConversationId;
  const pipelineStateRef = useRef(pipelineBuilderState);
  pipelineStateRef.current = pipelineBuilderState;
  const codingStateRef = useRef(codingState);
  codingStateRef.current = codingState;
  const buildStateRef = useRef(buildTroubleshootState);
  buildStateRef.current = buildTroubleshootState;
  const securityStateRef = useRef(securityState);
  securityStateRef.current = securityState;

  useEffect(() => {
    if (!storageKey) {
      hydratedKeyRef.current = null;
      return;
    }
    if (hydratedKeyRef.current === storageKey) return;
    hydratedKeyRef.current = storageKey;
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved.activeConversationId) {
        setActiveConversationIdState(saved.activeConversationId);
      }
      if (saved.pageContext) {
        setPageContextState(saved.pageContext);
      }
      if (saved.chat) {
        setChatState((prev) => ({
          ...prev,
          prompt: saved.chat.prompt ?? prev.prompt,
          mode: saved.chat.mode ?? prev.mode,
          userStartedNewChat: Boolean(saved.chat.userStartedNewChat),
        }));
      }
      if (saved.pipelineBuilder) {
        setPipelineBuilderState((prev) => ({
          ...prev,
          prompt: saved.pipelineBuilder.prompt || prev.prompt,
          refinePrompt: saved.pipelineBuilder.refinePrompt || '',
          repositoryUrl: saved.pipelineBuilder.repositoryUrl || '',
          githubConnId: saved.pipelineBuilder.githubConnId ?? null,
          branch: saved.pipelineBuilder.branch || 'main',
          draft: saved.pipelineBuilder.draft ?? null,
          previewBranch: saved.pipelineBuilder.previewBranch || 'main',
        }));
      }
      if (saved.coding) {
        setCodingState((prev) => ({
          ...prev,
          selectedRepoUrl: saved.coding.selectedRepoUrl || '',
          githubConnId: saved.coding.githubConnId ?? null,
          branch: saved.coding.branch || 'main',
          commitSha: saved.coding.commitSha || '',
          selectedFiles: Array.isArray(saved.coding.selectedFiles) ? saved.coding.selectedFiles : [],
          instruction: saved.coding.instruction || '',
          answer: saved.coding.answer ?? null,
          proposal: saved.coding.proposal ?? null,
        }));
      }
      if (saved.buildTroubleshoot) {
        setBuildTroubleshootState((prev) => ({
          ...prev,
          targetType: saved.buildTroubleshoot.targetType || 'build',
          pipelineId: saved.buildTroubleshoot.pipelineId || '',
          branch: saved.buildTroubleshoot.branch || 'main',
          buildNumber: saved.buildTroubleshoot.buildNumber || '',
          stageName: saved.buildTroubleshoot.stageName || '',
          argoAppId: saved.buildTroubleshoot.argoAppId || '',
          question: saved.buildTroubleshoot.question || '',
          analysis: saved.buildTroubleshoot.analysis ?? null,
        }));
      }
      if (saved.security) {
        setSecurityState((prev) => ({
          ...prev,
          pipelineId: saved.security.pipelineId || '',
          branch: saved.security.branch || 'main',
          buildNumber: Number(saved.security.buildNumber || 1),
          question: saved.security.question || '',
          analysis: saved.security.analysis ?? null,
        }));
      }
    } catch {
      // ignore corrupted sessionStorage
    }
  }, [storageKey]);

  useEffect(() => {
    if (!storageKey || hydratedKeyRef.current !== storageKey) return;
    try {
      const payload = {
        activeConversationId,
        pageContext,
        chat: {
          prompt: chatState.prompt,
          mode: chatState.mode,
          userStartedNewChat: chatState.userStartedNewChat,
        },
        pipelineBuilder: {
          prompt: pipelineBuilderState.prompt,
          refinePrompt: pipelineBuilderState.refinePrompt,
          repositoryUrl: pipelineBuilderState.repositoryUrl,
          githubConnId: pipelineBuilderState.githubConnId,
          branch: pipelineBuilderState.branch,
          draft: pipelineBuilderState.draft,
          previewBranch: pipelineBuilderState.previewBranch,
        },
        coding: {
          selectedRepoUrl: codingState.selectedRepoUrl,
          githubConnId: codingState.githubConnId,
          branch: codingState.branch,
          commitSha: codingState.commitSha,
          selectedFiles: codingState.selectedFiles,
          instruction: codingState.instruction,
          answer: codingState.answer,
          proposal: codingState.proposal,
        },
        buildTroubleshoot: {
          targetType: buildTroubleshootState.targetType,
          pipelineId: buildTroubleshootState.pipelineId,
          branch: buildTroubleshootState.branch,
          buildNumber: buildTroubleshootState.buildNumber,
          stageName: buildTroubleshootState.stageName,
          argoAppId: buildTroubleshootState.argoAppId,
          question: buildTroubleshootState.question,
          analysis: buildTroubleshootState.analysis,
        },
        security: {
          pipelineId: securityState.pipelineId,
          branch: securityState.branch,
          buildNumber: securityState.buildNumber,
          question: securityState.question,
          analysis: securityState.analysis,
        },
      };
      sessionStorage.setItem(storageKey, JSON.stringify(payload));
    } catch {
      // ignore storage quota exceeded
    }
  }, [
    storageKey,
    activeConversationId,
    pageContext,
    chatState.prompt,
    chatState.mode,
    chatState.userStartedNewChat,
    pipelineBuilderState.prompt,
    pipelineBuilderState.refinePrompt,
    pipelineBuilderState.repositoryUrl,
    pipelineBuilderState.githubConnId,
    pipelineBuilderState.branch,
    pipelineBuilderState.draft,
    pipelineBuilderState.previewBranch,
    codingState.selectedRepoUrl,
    codingState.githubConnId,
    codingState.branch,
    codingState.commitSha,
    codingState.selectedFiles,
    codingState.instruction,
    codingState.answer,
    codingState.proposal,
    buildTroubleshootState.targetType,
    buildTroubleshootState.pipelineId,
    buildTroubleshootState.branch,
    buildTroubleshootState.buildNumber,
    buildTroubleshootState.stageName,
    buildTroubleshootState.argoAppId,
    buildTroubleshootState.question,
    buildTroubleshootState.analysis,
    securityState.pipelineId,
    securityState.branch,
    securityState.buildNumber,
    securityState.question,
    securityState.analysis,
  ]);

  const refreshHealth = useCallback(
    async (force = false) => {
      if (!isAuthenticated) {
        setHealth(null);
        return;
      }
      setHealthLoading(true);
      try {
        const res = await aiService.getHealth(force);
        setHealth(res);
      } catch (err: any) {
        setHealth({
          enabled: true,
          available: false,
          status: 'AI Temporarily Unavailable',
          configured_model: 'AI Copilot',
          active_model: null,
          served_models: [],
          latency_ms: 0,
          queue_depth: 0,
          max_concurrent_requests: 1,
          detail: err?.message || 'Unable to verify AI engine health.',
        });
      } finally {
        setHealthLoading(false);
      }
    },
    [isAuthenticated]
  );

  const refreshContextOptions = useCallback(async (): Promise<AIContextOptions | null> => {
    if (!hasActiveSubscription) {
      setContextOptions(null);
      return null;
    }
    try {
      const res = await aiService.getContextOptions();
      setContextOptions(res);
      if (res.repositories.length > 0) {
        const firstRepo = res.repositories[0];
        const firstUrl = firstRepo.html_url || firstRepo.clone_url || '';
        setPipelineBuilderState((prev) =>
          prev.repositoryUrl
            ? prev
            : {
                ...prev,
                repositoryUrl: firstUrl,
                githubConnId: firstRepo.github_connection_id || prev.githubConnId,
                branch: firstRepo.default_branch || 'main',
              }
        );
        setCodingState((prev) =>
          prev.selectedRepoUrl
            ? prev
            : {
                ...prev,
                selectedRepoUrl: firstUrl,
                githubConnId: firstRepo.github_connection_id || null,
                branch: firstRepo.default_branch || 'main',
              }
        );
      }
      if (res.pipelines.length > 0) {
        const firstPipe = res.pipelines[0];
        setBuildTroubleshootState((prev) =>
          prev.pipelineId
            ? prev
            : {
                ...prev,
                pipelineId: firstPipe.id,
                branch: firstPipe.branches[0] || 'main',
                buildNumber: firstPipe.builds[0] ? String(firstPipe.builds[0].build_number) : '',
              }
        );
        setSecurityState((prev) =>
          prev.pipelineId
            ? prev
            : {
                ...prev,
                pipelineId: firstPipe.id,
                branch: firstPipe.branches[0] || 'main',
                buildNumber: firstPipe.builds[0] ? firstPipe.builds[0].build_number : 1,
              }
        );
      }
      if (res.argocd_applications.length > 0) {
        const firstArgo = res.argocd_applications[0];
        setBuildTroubleshootState((prev) =>
          prev.argoAppId ? prev : { ...prev, argoAppId: firstArgo.id }
        );
      }
      return res;
    } catch {
      return null;
    }
  }, [hasActiveSubscription]);

  const refreshConversations = useCallback(
    async (search = ''): Promise<AIConversationItem[]> => {
      if (!hasActiveSubscription) {
        setConversations([]);
        return [];
      }
      setConversationsLoading(true);
      try {
        const res = await aiService.listConversations(search);
        const list = res.conversations || [];
        setConversations(list);
        if (
          !search &&
          !activeConvRef.current &&
          !chatStateRef.current.userStartedNewChat &&
          list.length > 0
        ) {
          setActiveConversationIdState(list[0].id);
        }
        return list;
      } catch {
        return [];
      } finally {
        setConversationsLoading(false);
      }
    },
    [hasActiveSubscription]
  );

  useEffect(() => {
    if (!hasActiveSubscription) {
      setChatState((prev) => ({ ...prev, messages: [], loadingMessages: false }));
      return;
    }
    if (!activeConversationId) {
      if (!chatStateRef.current.streaming) {
        setChatState((prev) => ({ ...prev, messages: [], loadingMessages: false }));
      }
      return;
    }
    let cancelled = false;
    setChatState((prev) => ({ ...prev, loadingMessages: true }));
    aiService
      .getConversation(activeConversationId)
      .then((res) => {
        if (cancelled) return;
        const loadedMsgs = res.conversation.messages || [];
        setChatState((prev) => {
          if (prev.streaming && prev.messages.length > loadedMsgs.length) {
            return { ...prev, loadingMessages: false };
          }
          return { ...prev, messages: loadedMsgs, loadingMessages: false };
        });
        if (
          res.conversation.context_refs &&
          Object.keys(res.conversation.context_refs).length > 0
        ) {
          setPageContextState(res.conversation.context_refs);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setChatState((prev) => ({ ...prev, loadingMessages: false }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeConversationId, hasActiveSubscription]);

  useEffect(() => {
    if (!isAuthenticated) {
      activeCancelRef.current?.();
      activeCancelRef.current = null;
      setHealth(null);
      setContextOptions(null);
      setConversations([]);
      setActiveConversationIdState(null);
      setDrawerOpen(false);
      setPageContextState({});
      setChatState(initialChatState());
      setPipelineBuilderState(initialPipelineBuilderState());
      setCodingState(initialCodingAssistantState());
      setBuildTroubleshootState(initialBuildTroubleshootState());
      setSecurityState(initialSecurityState());
      return;
    }
    refreshHealth(false);
    if (hasActiveSubscription) {
      refreshConversations();
      refreshContextOptions();
    }
  }, [hasActiveSubscription, isAuthenticated, refreshContextOptions, refreshConversations, refreshHealth]);

  const setActiveConversationId = useCallback((id: string | null) => {
    setChatState((prev) => ({ ...prev, userStartedNewChat: id === null }));
    setActiveConversationIdState(id);
  }, []);

  const setPageContext = useCallback((ctx: AIContextRefs) => {
    setPageContextState(ctx);
  }, []);

  const mergePageContext = useCallback((patch: Partial<AIContextRefs>) => {
    setPageContextState((prev) => ({ ...prev, ...patch }));
  }, []);

  const clearPageContext = useCallback(() => {
    setPageContextState({});
  }, []);

  const toggleDrawer = useCallback(() => {
    setDrawerOpen((prev) => !prev);
  }, []);

  const openCopilotDrawer = useCallback(
    (opts?: { context?: AIContextRefs; prompt?: string; mode?: string; autoSend?: boolean }) => {
      if (opts?.context) {
        setPageContextState((prev) => ({ ...prev, ...opts.context }));
      }
      if (opts?.prompt || opts?.mode) {
        setDrawerSeed({
          prompt: opts.prompt,
          mode: opts.mode,
          autoSend: opts.autoSend,
          nonce: Date.now(),
        });
      }
      setDrawerOpen(true);
    },
    []
  );

  const closeCopilotDrawer = useCallback(() => {
    setDrawerOpen(false);
  }, []);

  const consumeDrawerSeed = useCallback(() => {
    setDrawerSeed(null);
  }, []);

  const setChatPrompt = useCallback((prompt: string) => {
    setChatState((prev) => ({ ...prev, prompt }));
  }, []);

  const setChatMode = useCallback((mode: string) => {
    setChatState((prev) => ({ ...prev, mode }));
  }, []);

  const setChatAttachments: React.Dispatch<React.SetStateAction<AIAttachment[]>> = useCallback(
    (updater) => {
      setChatState((prev) => ({
        ...prev,
        attachments: typeof updater === 'function' ? updater(prev.attachments) : updater,
      }));
    },
    []
  );

  const setChatErrorBanner = useCallback((errorBanner: string | null) => {
    setChatState((prev) => ({ ...prev, errorBanner }));
  }, []);

  const setChatEditingMessageId = useCallback((editingMessageId: string | null) => {
    setChatState((prev) => ({ ...prev, editingMessageId }));
  }, []);

  const stopChatStream = useCallback(() => {
    activeCancelRef.current?.();
    activeCancelRef.current = null;
    setChatState((prev) => ({
      ...prev,
      streaming: false,
      streamStatus: 'Request Cancelled',
    }));
  }, []);

  const startNewChat = useCallback(() => {
    activeCancelRef.current?.();
    activeCancelRef.current = null;
    setActiveConversationIdState(null);
    setChatState((prev) => ({
      ...prev,
      messages: [],
      errorBanner: null,
      streamDraft: '',
      streamStatus: null,
      streamProgress: [],
      streaming: false,
      userStartedNewChat: true,
    }));
  }, []);

  const sendChatMessage = useCallback(
    (overridePrompt?: string, regenerateMsgId?: string) => {
      const st = chatStateRef.current;
      const text = (overridePrompt ?? st.prompt).trim();
      if (!text && !regenerateMsgId) return;
      if (st.streaming) return;

      const convIdAtStart = activeConvRef.current;
      const ctxSnapshot = pageContextRef.current;
      const currentAttachments = st.attachments;
      const editTarget = st.editingMessageId || undefined;

      const optimisticUserMsg: AIMessageItem | null = !regenerateMsgId
        ? {
            id: `tmp_${Date.now()}`,
            conversation_id: convIdAtStart || 'pending',
            role: 'user',
            content: text,
            context_refs: ctxSnapshot,
            sources_used: [],
            attachments: currentAttachments.map((a) => ({ filename: a.filename, size: a.size })),
            prompt_tokens: 0,
            completion_tokens: 0,
            total_tokens: 0,
            usage_source: 'estimated',
            latency_ms: 0,
            status: 'completed',
            created_at: new Date().toISOString(),
          }
        : null;

      setChatState((prev) => ({
        ...prev,
        errorBanner: null,
        streaming: true,
        streamStatus: 'Resolving Platform Context',
        streamProgress: [],
        streamDraft: '',
        streamSources: [],
        prompt: !overridePrompt ? '' : prev.prompt,
        attachments: [],
        editingMessageId: null,
        userStartedNewChat: false,
        messages: optimisticUserMsg ? [...prev.messages, optimisticUserMsg] : prev.messages,
      }));

      let resolvedConvId = convIdAtStart;
      let accumulated = '';
      let latestSources: AISourceUsed[] = [];

      const handle = aiService.streamChat(
        {
          prompt: text || 'Regenerate response',
          conversation_id: convIdAtStart,
          mode: st.mode,
          context_refs: ctxSnapshot,
          attachments: currentAttachments,
          regenerate_from_message_id: regenerateMsgId,
          edit_message_id: editTarget,
        },
        (evt) => {
          if (evt.type === 'meta') {
            resolvedConvId = evt.conversation.id;
            if (!activeConvRef.current) {
              setActiveConversationIdState(evt.conversation.id);
            }
          } else if (evt.type === 'status') {
            setChatState((prev) => ({ ...prev, streamStatus: evt.status }));
          } else if (evt.type === 'progress') {
            setChatState((prev) => ({
              ...prev,
              streamProgress: [...prev.streamProgress.slice(-4), evt.message],
            }));
          } else if (evt.type === 'sources') {
            latestSources = evt.sources_used || [];
            setChatState((prev) => ({ ...prev, streamSources: latestSources }));
          } else if (evt.type === 'delta') {
            accumulated += evt.content || '';
            setChatState((prev) => ({ ...prev, streamDraft: accumulated }));
          } else if (evt.type === 'done' || evt.type === 'cancelled') {
            activeCancelRef.current = null;
            const assistantMsg: AIMessageItem = {
              id: evt.message_id || `asst_${Date.now()}`,
              conversation_id: evt.conversation_id || resolvedConvId || '',
              role: 'assistant',
              content: evt.content || accumulated,
              context_refs: ctxSnapshot,
              sources_used: evt.type === 'done' ? evt.sources_used || latestSources : latestSources,
              attachments: [],
              model_name: undefined,
              prompt_tokens: evt.type === 'done' ? evt.prompt_tokens : 0,
              completion_tokens: evt.type === 'done' ? evt.completion_tokens : 0,
              total_tokens: evt.type === 'done' ? evt.total_tokens : 0,
              usage_source: evt.type === 'done' ? evt.usage_source : 'estimated',
              latency_ms: evt.type === 'done' ? evt.latency_ms : 0,
              status: evt.type === 'cancelled' ? 'cancelled' : 'completed',
              created_at: new Date().toISOString(),
            };
            setChatState((prev) => ({
              ...prev,
              streaming: false,
              streamStatus: evt.type === 'cancelled' ? 'Request Cancelled' : null,
              streamDraft: '',
              messages: [...prev.messages, assistantMsg],
            }));
            refreshConversations();
          } else if (evt.type === 'error') {
            activeCancelRef.current = null;
            setChatState((prev) => ({
              ...prev,
              streaming: false,
              streamStatus: evt.status || 'AI Temporarily Unavailable',
              streamDraft: '',
              errorBanner: evt.detail || 'AI inference failed.',
            }));
          }
        },
        (err) => {
          activeCancelRef.current = null;
          setChatState((prev) => ({
            ...prev,
            streaming: false,
            streamStatus: 'AI Temporarily Unavailable',
            streamDraft: '',
            errorBanner: err.message || 'Streaming connection interrupted.',
          }));
        }
      );

      activeCancelRef.current = handle.cancel;
    },
    [refreshConversations]
  );

  const updatePipelineBuilderState = useCallback((patch: Partial<PipelineBuilderWorkspaceState>) => {
    setPipelineBuilderState((prev) => ({ ...prev, ...patch }));
  }, []);

  const refreshPipelineHistory = useCallback(async () => {
    if (!hasActiveSubscription) return;
    setPipelineBuilderState((prev) => ({ ...prev, historyLoading: true }));
    try {
      const res = await aiService.listAnalyses({ analysis_type: 'pipeline_generation' });
      const list = res.analyses || [];
      setPipelineBuilderState((prev) => {
        const latestDraft = !prev.draft && list.length > 0 ? list[0].result?.draft || null : prev.draft;
        const latestPrompt =
          !prev.draft && list.length > 0 && list[0].result?.question && prev.prompt === DEFAULT_PIPELINE_PROMPT
            ? String(list[0].result.question)
            : prev.prompt;
        return {
          ...prev,
          history: list,
          historyLoading: false,
          draft: latestDraft,
          prompt: latestPrompt,
          previewBranch:
            !prev.draft && latestDraft?.branches?.[0] ? latestDraft.branches[0] : prev.previewBranch,
        };
      });
    } catch {
      setPipelineBuilderState((prev) => ({ ...prev, historyLoading: false }));
    }
  }, [hasActiveSubscription]);

  const restorePipelineHistoryItem = useCallback((item: AIAnalysisRecord) => {
    const d = (item.result?.draft || null) as AIPipelineGeneratedConfig | null;
    const q = String(item.result?.question || item.summary || '');
    setPipelineBuilderState((prev) => ({
      ...prev,
      prompt: q || prev.prompt,
      repositoryUrl: String(item.result?.repository_url || d?.repository_url || prev.repositoryUrl),
      githubConnId: item.result?.github_connection_id ?? d?.github_connection_id ?? prev.githubConnId,
      branch: String(item.result?.branch || item.branch || d?.branches?.[0] || prev.branch),
      draft: d,
      previewBranch: d?.branches?.[0] || item.branch || 'main',
      error: null,
    }));
  }, []);

  const generatePipelineDraft = useCallback(async () => {
    const cur = pipelineStateRef.current;
    if (!cur.prompt.trim() || cur.generating) return;
    setPipelineBuilderState((prev) => ({ ...prev, generating: true, error: null }));
    try {
      const res = await aiService.generatePipeline({
        prompt: cur.prompt.trim(),
        repository_url: cur.repositoryUrl || undefined,
        github_connection_id: cur.githubConnId,
        branch: cur.branch || 'main',
      });
      setPipelineBuilderState((prev) => ({
        ...prev,
        generating: false,
        draft: res,
        previewBranch: res.branches?.[0] || cur.branch || 'main',
      }));
      refreshPipelineHistory();
    } catch (err: any) {
      setPipelineBuilderState((prev) => ({
        ...prev,
        generating: false,
        error: err?.message || 'Unable to generate pipeline configuration.',
      }));
    }
  }, [refreshPipelineHistory]);

  const refinePipelineDraft = useCallback(async () => {
    const cur = pipelineStateRef.current;
    if (!cur.draft || !cur.refinePrompt.trim() || cur.generating) return;
    setPipelineBuilderState((prev) => ({ ...prev, generating: true, error: null }));
    try {
      const res = await aiService.refinePipeline({
        prompt: cur.refinePrompt.trim(),
        current_config: cur.draft,
        repository_url: cur.repositoryUrl || cur.draft.repository_url || undefined,
        github_connection_id: cur.githubConnId || cur.draft.github_connection_id,
        branch: cur.branch || 'main',
      });
      setPipelineBuilderState((prev) => ({
        ...prev,
        generating: false,
        draft: res,
        refinePrompt: '',
        previewBranch: res.branches?.[0] || prev.previewBranch,
      }));
      refreshPipelineHistory();
    } catch (err: any) {
      setPipelineBuilderState((prev) => ({
        ...prev,
        generating: false,
        error: err?.message || 'Unable to refine pipeline.',
      }));
    }
  }, [refreshPipelineHistory]);

  const updateCodingState = useCallback((patch: Partial<CodingAssistantWorkspaceState>) => {
    setCodingState((prev) => ({ ...prev, ...patch }));
  }, []);

  const loadCodingRepoTreeAndCommits = useCallback(
    async (repoUrl: string, refBranch: string, connId: string | null) => {
      if (!repoUrl) return;
      setCodingState((prev) => ({ ...prev, treeLoading: true, error: null }));
      try {
        const [treeRes, commitRes] = await Promise.all([
          aiService.getGitTree({
            repository_url: repoUrl,
            ref: refBranch || 'main',
            github_connection_id: connId,
          }),
          aiService.getGitCommits({
            repository_url: repoUrl,
            branch: refBranch || 'main',
            github_connection_id: connId,
          }),
        ]);
        setCodingState((prev) => ({
          ...prev,
          treeLoading: false,
          files: (treeRes.tree || []).filter((t) => t.type === 'blob').map((t) => t.path),
          commits: commitRes.commits || [],
        }));
      } catch (err: any) {
        setCodingState((prev) => ({
          ...prev,
          treeLoading: false,
          files: [],
          error: err?.message || 'Unable to load repository tree.',
        }));
      }
    },
    []
  );

  const refreshCodingHistory = useCallback(async () => {
    if (!hasActiveSubscription) return;
    setCodingState((prev) => ({ ...prev, historyLoading: true }));
    try {
      const res = await aiService.listAnalyses({ analysis_type: 'coding_assistant,code_patch' });
      const list = res.analyses || [];
      setCodingState((prev) => {
        if (!prev.answer && !prev.proposal && list.length > 0) {
          const latest = list[0];
          const q = String(latest.result?.question || latest.summary || '');
          if (latest.analysis_type === 'code_patch' && latest.result?.patches) {
            return {
              ...prev,
              history: list,
              historyLoading: false,
              instruction: prev.instruction || q,
              proposal: {
                patch_id: latest.id,
                repository_url: latest.result.repository_url || '',
                branch: latest.result.branch || latest.branch || 'main',
                summary: latest.result.summary || latest.summary,
                explanation: latest.result.explanation || '',
                patches: latest.result.patches || [],
                sources_used: latest.sources_used || [],
              },
            };
          }
          return {
            ...prev,
            history: list,
            historyLoading: false,
            instruction: prev.instruction || q,
            answer: latest.result?.markdown || latest.summary || null,
          };
        }
        return { ...prev, history: list, historyLoading: false };
      });
    } catch {
      setCodingState((prev) => ({ ...prev, historyLoading: false }));
    }
  }, [hasActiveSubscription]);

  const restoreCodingHistoryItem = useCallback((item: AIAnalysisRecord) => {
    const q = String(item.result?.question || item.summary || '');
    if (item.analysis_type === 'code_patch' && item.result?.patches) {
      setCodingState((prev) => ({
        ...prev,
        instruction: q,
        proposal: {
          patch_id: item.id,
          repository_url: item.result.repository_url || prev.selectedRepoUrl,
          branch: item.result.branch || item.branch || prev.branch,
          summary: item.result.summary || item.summary,
          explanation: item.result.explanation || '',
          patches: item.result.patches || [],
          sources_used: item.sources_used || [],
        },
        error: null,
      }));
      return;
    }
    setCodingState((prev) => ({
      ...prev,
      instruction: q,
      answer: item.result?.markdown || item.summary || null,
      error: null,
    }));
  }, []);

  const askCodingAssistant = useCallback(
    async (overridePrompt?: string, taskType = 'general_coding') => {
      const cur = codingStateRef.current;
      const q = (overridePrompt ?? cur.instruction).trim();
      if (!q || cur.running || cur.proposing) return;
      setCodingState((prev) => ({
        ...prev,
        instruction: overridePrompt !== undefined ? overridePrompt : prev.instruction,
        running: true,
        error: null,
      }));
      try {
        const res = await aiService.generateCode({
          prompt: q,
          task_type: taskType,
          context_refs: {
            repository_url: cur.selectedRepoUrl || undefined,
            github_connection_id: cur.githubConnId,
            branch: cur.branch || 'main',
            commit_id: cur.commitSha || undefined,
            selected_files: cur.selectedFiles,
            include_git: Boolean(cur.selectedRepoUrl),
          },
        });
        setCodingState((prev) => ({ ...prev, running: false, answer: res.content }));
        refreshCodingHistory();
      } catch (err: any) {
        setCodingState((prev) => ({
          ...prev,
          running: false,
          error: err?.message || 'Code assistant request failed.',
        }));
      }
    },
    [refreshCodingHistory]
  );

  const proposeCodingPatch = useCallback(async () => {
    const cur = codingStateRef.current;
    if (!cur.selectedRepoUrl) {
      setCodingState((prev) => ({ ...prev, error: 'Select a GitHub repository first.' }));
      return;
    }
    if (cur.selectedFiles.length === 0) {
      setCodingState((prev) => ({
        ...prev,
        error: 'Select at least one repository file in the left explorer before proposing a patch.',
      }));
      return;
    }
    if (!cur.instruction.trim()) {
      setCodingState((prev) => ({
        ...prev,
        error: 'Describe the code change or fix you want to propose.',
      }));
      return;
    }
    setCodingState((prev) => ({ ...prev, proposing: true, error: null, proposal: null }));
    try {
      const res = await aiService.proposeCodePatch({
        repository_url: cur.selectedRepoUrl,
        branch: cur.branch || 'main',
        commit_id: cur.commitSha || undefined,
        github_connection_id: cur.githubConnId,
        selected_files: cur.selectedFiles,
        instruction: cur.instruction.trim(),
      });
      setCodingState((prev) => ({ ...prev, proposing: false, proposal: res }));
      refreshCodingHistory();
    } catch (err: any) {
      setCodingState((prev) => ({
        ...prev,
        proposing: false,
        error: err?.message || 'Unable to generate code patch.',
      }));
    }
  }, [refreshCodingHistory]);

  const updateBuildTroubleshootState = useCallback(
    (patch: Partial<BuildTroubleshootWorkspaceState>) => {
      setBuildTroubleshootState((prev) => ({ ...prev, ...patch }));
    },
    []
  );

  const refreshBuildHistory = useCallback(async () => {
    if (!hasActiveSubscription) return;
    setBuildTroubleshootState((prev) => ({ ...prev, historyLoading: true }));
    try {
      const res = await aiService.listAnalyses({ analysis_type: 'build,nexus,harbor,argocd' });
      const list = res.analyses || [];
      setBuildTroubleshootState((prev) => ({
        ...prev,
        history: list,
        historyLoading: false,
        analysis: prev.analysis ?? (list[0] || null),
        question:
          !prev.question && !prev.analysis && list[0]?.result?.question
            ? String(list[0].result.question)
            : prev.question,
      }));
    } catch {
      setBuildTroubleshootState((prev) => ({ ...prev, historyLoading: false }));
    }
  }, [hasActiveSubscription]);

  const restoreBuildHistoryItem = useCallback((item: AIAnalysisRecord) => {
    setBuildTroubleshootState((prev) => ({
      ...prev,
      targetType:
        item.analysis_type === 'nexus' ||
        item.analysis_type === 'harbor' ||
        item.analysis_type === 'argocd'
          ? item.analysis_type
          : 'build',
      pipelineId: item.pipeline_id || prev.pipelineId,
      branch: item.branch || prev.branch,
      buildNumber: item.build_number ? String(item.build_number) : prev.buildNumber,
      question: String(item.result?.question || prev.question),
      analysis: item,
      error: null,
    }));
  }, []);

  const runBuildTroubleshooting = useCallback(async () => {
    const cur = buildStateRef.current;
    if (cur.running) return;
    setBuildTroubleshootState((prev) => ({ ...prev, running: true, error: null }));
    try {
      let res: { analysis: AIAnalysisRecord };
      if (cur.targetType === 'build') {
        if (!cur.pipelineId) throw new Error('Select a pipeline to analyze.');
        res = await aiService.analyzeBuild(cur.pipelineId, {
          branch: cur.branch || undefined,
          build_number: cur.buildNumber ? Number(cur.buildNumber) : undefined,
          stage_name: cur.stageName.trim() || undefined,
          question: cur.question.trim() || undefined,
        });
      } else if (cur.targetType === 'nexus') {
        res = await aiService.analyzeNexus({
          pipeline_id: cur.pipelineId || undefined,
          branch: cur.branch || 'main',
          build_number: cur.buildNumber ? Number(cur.buildNumber) : undefined,
          question: cur.question.trim() || undefined,
        });
      } else if (cur.targetType === 'harbor') {
        res = await aiService.analyzeHarbor({
          pipeline_id: cur.pipelineId || undefined,
          branch: cur.branch || 'main',
          build_number: cur.buildNumber ? Number(cur.buildNumber) : undefined,
          question: cur.question.trim() || undefined,
        });
      } else {
        if (!cur.argoAppId) throw new Error('Select an ArgoCD application.');
        res = await aiService.analyzeArgoCd({
          application_id: cur.argoAppId,
          question: cur.question.trim() || undefined,
        });
      }
      setBuildTroubleshootState((prev) => ({ ...prev, running: false, analysis: res.analysis }));
      refreshBuildHistory();
    } catch (err: any) {
      setBuildTroubleshootState((prev) => ({
        ...prev,
        running: false,
        error: err?.message || 'Troubleshooting analysis failed.',
      }));
    }
  }, [refreshBuildHistory]);

  const updateSecurityState = useCallback((patch: Partial<SecurityAnalysisWorkspaceState>) => {
    setSecurityState((prev) => ({ ...prev, ...patch }));
  }, []);

  const fetchSecurityTrivyReports = useCallback(async (pId: string, bNum: number, br: string) => {
    if (!pId || !bNum) return;
    setSecurityState((prev) => ({ ...prev, loadingReports: true }));
    try {
      const res = await aiService.getBuildTrivyReports(pId, bNum, br);
      setSecurityState((prev) => ({
        ...prev,
        trivyReports: res.reports || [],
        loadingReports: false,
      }));
    } catch {
      setSecurityState((prev) => ({ ...prev, trivyReports: [], loadingReports: false }));
    }
  }, []);

  const refreshSecurityHistory = useCallback(async () => {
    if (!hasActiveSubscription) return;
    setSecurityState((prev) => ({ ...prev, historyLoading: true }));
    try {
      const res = await aiService.listAnalyses({ analysis_type: 'trivy,sonarqube' });
      const list = res.analyses || [];
      setSecurityState((prev) => ({
        ...prev,
        history: list,
        historyLoading: false,
        analysis: prev.analysis ?? (list[0] || null),
        question:
          !prev.question && !prev.analysis && list[0]?.result?.question
            ? String(list[0].result.question)
            : prev.question,
      }));
    } catch {
      setSecurityState((prev) => ({ ...prev, historyLoading: false }));
    }
  }, [hasActiveSubscription]);

  const restoreSecurityHistoryItem = useCallback((item: AIAnalysisRecord) => {
    setSecurityState((prev) => ({
      ...prev,
      pipelineId: item.pipeline_id || prev.pipelineId,
      branch: item.branch || prev.branch,
      buildNumber: item.build_number || prev.buildNumber,
      question: String(item.result?.question || prev.question),
      analysis: item,
      error: null,
    }));
  }, []);

  const runTrivySecurityAnalysis = useCallback(
    async (cveId?: string) => {
      const cur = securityStateRef.current;
      if (!cur.pipelineId || cur.analyzing) return;
      setSecurityState((prev) => ({ ...prev, analyzing: true, error: null }));
      try {
        const res = await aiService.analyzeTrivy({
          pipeline_id: cur.pipelineId,
          branch: cur.branch,
          build_number: cur.buildNumber,
          cve_id: cveId,
          question: cur.question.trim() || undefined,
        });
        setSecurityState((prev) => ({ ...prev, analyzing: false, analysis: res.analysis }));
        refreshSecurityHistory();
      } catch (err: any) {
        setSecurityState((prev) => ({
          ...prev,
          analyzing: false,
          error: err?.message || 'Trivy security analysis failed.',
        }));
      }
    },
    [refreshSecurityHistory]
  );

  const runSonarSecurityAnalysis = useCallback(async () => {
    const cur = securityStateRef.current;
    if (!cur.pipelineId || cur.analyzing) return;
    setSecurityState((prev) => ({ ...prev, analyzing: true, error: null }));
    try {
      const res = await aiService.analyzeSonarQube({
        pipeline_id: cur.pipelineId,
        branch: cur.branch,
        build_number: cur.buildNumber,
        question: cur.question.trim() || undefined,
      });
      setSecurityState((prev) => ({ ...prev, analyzing: false, analysis: res.analysis }));
      refreshSecurityHistory();
    } catch (err: any) {
      setSecurityState((prev) => ({
        ...prev,
        analyzing: false,
        error: err?.message || 'SonarQube security analysis failed.',
      }));
    }
  }, [refreshSecurityHistory]);

  return (
    <AIContext.Provider
      value={{
        health,
        healthLoading,
        refreshHealth,
        contextOptions,
        refreshContextOptions,
        drawerOpen,
        setDrawerOpen,
        toggleDrawer,
        openCopilotDrawer,
        closeCopilotDrawer,
        pageContext,
        setPageContext,
        mergePageContext,
        clearPageContext,
        drawerSeed,
        consumeDrawerSeed,
        activeConversationId,
        setActiveConversationId,
        conversations,
        conversationsLoading,
        refreshConversations,
        chatState,
        setChatPrompt,
        setChatMode,
        setChatAttachments,
        setChatErrorBanner,
        setChatEditingMessageId,
        sendChatMessage,
        stopChatStream,
        startNewChat,
        pipelineBuilderState,
        updatePipelineBuilderState,
        generatePipelineDraft,
        refinePipelineDraft,
        refreshPipelineHistory,
        restorePipelineHistoryItem,
        codingState,
        updateCodingState,
        loadCodingRepoTreeAndCommits,
        askCodingAssistant,
        proposeCodingPatch,
        refreshCodingHistory,
        restoreCodingHistoryItem,
        buildTroubleshootState,
        updateBuildTroubleshootState,
        runBuildTroubleshooting,
        refreshBuildHistory,
        restoreBuildHistoryItem,
        securityState,
        updateSecurityState,
        fetchSecurityTrivyReports,
        runTrivySecurityAnalysis,
        runSonarSecurityAnalysis,
        refreshSecurityHistory,
        restoreSecurityHistoryItem,
      }}
    >
      {children}
    </AIContext.Provider>
  );
};

export function useAI(): AIContextValue {
  const ctx = useContext(AIContext);
  if (!ctx) {
    throw new Error('useAI must be used within an AIProvider');
  }
  return ctx;
}
