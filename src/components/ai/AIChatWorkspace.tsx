import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Edit3,
  FileUp,
  FolderGit2,
  Layers,
  Loader2,
  MessageSquarePlus,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { useAI } from '../../context/AIContext';
import { aiService } from '../../services/aiService';
import { AIAttachment, AIContextRefs, AIMessageItem, AISourceUsed } from '../../types/ai';
import { ContextSelectorModal } from './ContextSelectorModal';
import { SafeMarkdown } from './SafeMarkdown';

interface AIChatWorkspaceProps {
  compact?: boolean;
  initialMode?: string;
}

const WELCOME_ACTIONS: Array<{
  title: string;
  desc: string;
  prompt: string;
  mode: string;
  route?: string;
  openContext?: boolean;
}> = [
  {
    title: 'Generate application code',
    desc: 'Create production Java, Python, Node.js, or Go modules',
    prompt: 'Generate a clean, production-ready ',
    mode: 'coding',
  },
  {
    title: 'Debug my code',
    desc: 'Paste an error or attach repository files for root-cause analysis',
    prompt: 'Debug the following issue and propose minimal corrected code:\n',
    mode: 'coding',
    openContext: true,
  },
  {
    title: 'Explain existing code',
    desc: 'Understand classes, dependencies, and build configs in your repo',
    prompt: 'Explain the architecture, entrypoints, and dependencies of the attached repository files.',
    mode: 'coding',
    openContext: true,
  },
  {
    title: 'Create a Jenkins pipeline',
    desc: 'Generate a visual CI/CD pipeline and Jenkinsfiles with natural language',
    prompt: '',
    mode: 'pipeline',
    route: '/ai/pipeline-builder',
  },
  {
    title: 'Troubleshoot a failed build',
    desc: 'Inspect Jenkins build logs, failing stage, and exact command error',
    prompt: 'Analyze the attached Jenkins build failure, summarize confirmed root causes, and provide concrete fixes.',
    mode: 'build_troubleshoot',
    openContext: true,
  },
  {
    title: 'Generate a Dockerfile',
    desc: 'Multi-stage, non-root, security-hardened container build',
    prompt: 'Generate a multi-stage, non-root production Dockerfile tailored to this repository.',
    mode: 'devops',
  },
  {
    title: 'Generate Kubernetes manifests',
    desc: 'Deployment, Service, Ingress, ConfigMap, and health probes',
    prompt: 'Generate production Kubernetes Deployment, Service, HPA, and Ingress YAML manifests with readiness/liveness probes.',
    mode: 'devops',
  },
  {
    title: 'Generate Terraform code',
    desc: 'Modular, remote-state-ready cloud infrastructure templates',
    prompt: 'Generate modular Terraform HCL code with variables, outputs, and remote state best practices for ',
    mode: 'devops',
  },
  {
    title: 'Analyze SonarQube issues',
    desc: 'Remediate bugs, code smells, coverage gaps, and security hotspots',
    prompt: 'Analyze SonarQube quality gate failures and issues for the selected pipeline and provide remediation snippets.',
    mode: 'security',
    openContext: true,
  },
  {
    title: 'Fix security vulnerabilities',
    desc: 'Review Trivy FS/Image CVEs and upgrade vulnerable dependencies',
    prompt: 'Analyze the Trivy vulnerability findings, highlight confirmed critical/high CVEs, and provide minimal remediation steps.',
    mode: 'security',
    openContext: true,
  },
  {
    title: 'Troubleshoot Nexus publishing',
    desc: 'Resolve pom.xml/settings.xml 401/403/405/checksum/version errors',
    prompt: 'Troubleshoot Nexus Repository artifact publishing failure and provide corrected build/settings configuration.',
    mode: 'build_troubleshoot',
    openContext: true,
  },
  {
    title: 'Troubleshoot ArgoCD deployments',
    desc: 'Diagnose OutOfSync, Degraded pods, ImagePullBackOff, and Sync hooks',
    prompt: 'Analyze the selected ArgoCD application sync/health status and diagnose deployment issues.',
    mode: 'devops',
    openContext: true,
  },
];

export const AIChatWorkspace: React.FC<AIChatWorkspaceProps> = ({
  compact = false,
  initialMode = 'general',
}) => {
  const navigate = useNavigate();
  const {
    health,
    refreshHealth,
    pageContext,
    setPageContext,
    drawerSeed,
    consumeDrawerSeed,
    activeConversationId,
    setActiveConversationId,
    conversations,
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
  } = useAI();

  const {
    messages,
    loadingMessages,
    prompt,
    mode,
    attachments,
    streaming,
    streamStatus,
    streamProgress,
    streamDraft,
    errorBanner,
    editingMessageId,
  } = chatState;

  const [searchQuery, setSearchQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [contextModalOpen, setContextModalOpen] = useState(false);

  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [expandedSources, setExpandedSources] = useState<Record<string, boolean>>({});
  const [sidebarOpen, setSidebarOpen] = useState(!compact);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streamDraft, streamStatus]);

  useEffect(() => {
    if (initialMode && initialMode !== 'general' && mode === 'general' && messages.length === 0) {
      setChatMode(initialMode);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialMode]);

  useEffect(() => {
    if (!drawerSeed) return;
    if (drawerSeed.mode) setChatMode(drawerSeed.mode);
    if (drawerSeed.prompt) {
      setChatPrompt(drawerSeed.prompt);
      if (drawerSeed.autoSend) {
        const text = drawerSeed.prompt;
        consumeDrawerSeed();
        window.setTimeout(() => {
          sendChatMessage(text);
        }, 40);
        return;
      }
    }
    consumeDrawerSeed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawerSeed]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => c.title.toLowerCase().includes(q));
  }, [conversations, searchQuery]);

  const contextChips = useMemo(() => {
    const chips: Array<{ key: keyof AIContextRefs | 'selected_file'; label: string; value?: string }> = [];
    if (pageContext.repository_url) {
      const shortRepo = pageContext.repository_url.split('/').slice(-2).join('/');
      chips.push({ key: 'repository_url', label: shortRepo });
    }
    if (pageContext.branch) {
      chips.push({ key: 'branch', label: `branch:${pageContext.branch}` });
    }
    if (pageContext.pipeline_name || pageContext.pipeline_id) {
      chips.push({
        key: 'pipeline_id',
        label: `pipeline:${pageContext.pipeline_name || pageContext.pipeline_id}`,
      });
    }
    if (pageContext.build_number) {
      chips.push({ key: 'build_number', label: `build:#${pageContext.build_number}` });
    }
    if (pageContext.stage_name) {
      chips.push({ key: 'stage_name', label: `stage:${pageContext.stage_name}` });
    }
    if (pageContext.argocd_application_name || pageContext.argocd_application_id) {
      chips.push({
        key: 'argocd_application_id',
        label: `argo:${pageContext.argocd_application_name || pageContext.argocd_application_id}`,
      });
    }
    for (const fp of pageContext.selected_files || []) {
      chips.push({ key: 'selected_file', label: fp, value: fp });
    }
    return chips;
  }, [pageContext]);

  const removeContextChip = (key: keyof AIContextRefs | 'selected_file', value?: string) => {
    if (key === 'selected_file' && value) {
      setPageContext({
        ...pageContext,
        selected_files: (pageContext.selected_files || []).filter((f) => f !== value),
      });
      return;
    }
    const next: AIContextRefs = { ...pageContext };
    delete (next as any)[key];
    if (key === 'pipeline_id') {
      delete next.pipeline_name;
      delete next.build_number;
      delete next.stage_name;
    }
    if (key === 'argocd_application_id') {
      delete next.argocd_application_name;
    }
    setPageContext(next);
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setChatErrorBanner(null);
    for (const file of Array.from(files)) {
      try {
        const uploaded = await aiService.uploadFile(file);
        setChatAttachments((prev) => [...prev, uploaded]);
      } catch (err: any) {
        setChatErrorBanner(err?.message || `Failed uploading ${file.name}`);
      }
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSend = (overridePrompt?: string, regenerateMsgId?: string) => {
    sendChatMessage(overridePrompt, regenerateMsgId);
  };

  const handleStop = () => {
    stopChatStream();
  };

  const handleNewChat = () => {
    startNewChat();
  };

  const handleRenameSubmit = async (convId: string) => {
    if (!renameText.trim()) {
      setRenamingId(null);
      return;
    }
    try {
      await aiService.updateConversation(convId, { title: renameText.trim() });
      await refreshConversations();
    } finally {
      setRenamingId(null);
    }
  };

  const handleDeleteConversation = async (convId: string) => {
    await aiService.deleteConversation(convId);
    if (activeConversationId === convId) {
      handleNewChat();
    }
    await refreshConversations();
  };

  return (
    <div className="flex h-full min-h-0 bg-[#F4F7FA] text-[#0F2433]">
      {sidebarOpen && (
        <aside
          className={`${
            compact ? 'w-56' : 'w-64'
          } shrink-0 border-r border-[#DCE4EC] bg-[#F4F7FA] flex flex-col min-h-0`}
        >
          <div className="p-3 border-b border-[#DCE4EC] space-y-2">
            <button
              type="button"
              onClick={handleNewChat}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer transition-colors"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              <span>New Chat</span>
            </button>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search conversations..."
                className="w-full pl-8 pr-2.5 py-1.5 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-xs text-[#0C3346] placeholder-[#94A3B8] focus:outline-none focus:border-[#0C3346]"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {filteredConversations.length === 0 ? (
              <div className="px-2 py-6 text-center text-[11px] text-[#64748B]">
                No conversations yet. Start chatting below.
              </div>
            ) : (
              filteredConversations.map((c) => {
                const isActive = c.id === activeConversationId;
                return (
                  <div
                    key={c.id}
                    className={`group rounded-md px-2.5 py-2 text-xs transition-colors ${
                      isActive
                        ? 'bg-[#EBF2F7] border border-[#0C3346]/40 text-[#0C3346]'
                        : 'hover:bg-[#EDF2F7] border border-transparent text-[#475569]'
                    }`}
                  >
                    {renamingId === c.id ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          handleRenameSubmit(c.id);
                        }}
                        className="flex items-center gap-1"
                      >
                        <input
                          autoFocus
                          value={renameText}
                          onChange={(e) => setRenameText(e.target.value)}
                          onBlur={() => handleRenameSubmit(c.id)}
                          className="w-full px-1.5 py-0.5 rounded bg-[#F4F7FA] border border-[#0C3346] text-xs text-[#0C3346]"
                        />
                      </form>
                    ) : (
                      <div className="flex items-start justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => setActiveConversationId(c.id)}
                          className="flex-1 text-left min-w-0 cursor-pointer"
                        >
                          <div className="font-medium truncate">{c.title}</div>
                          <div className="text-[10px] text-[#64748B] mt-0.5">
                            {new Date(c.updated_at).toLocaleDateString()}
                          </div>
                        </button>
                        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingId(c.id);
                              setRenameText(c.title);
                            }}
                            title="Rename"
                            className="p-1 rounded hover:bg-[#EDF2F7] text-[#64748B] hover:text-[#0C3346] cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteConversation(c.id)}
                            title="Delete"
                            className="p-1 rounded hover:bg-rose-50 text-[#64748B] hover:text-rose-700 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}

      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        <div className="px-4 py-2 border-b border-[#DCE4EC] bg-[#F4F7FA] flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="px-2 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#475569] hover:text-[#0C3346] text-[11px] cursor-pointer"
            >
              {sidebarOpen ? 'Hide History' : 'Show History'}
            </button>

            <select
              value={mode}
              onChange={(e) => setChatMode(e.target.value)}
              className="px-2 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] text-[11px]"
            >
              <option value="general">General DevOps Copilot</option>
              <option value="coding">Coding Assistant</option>
              <option value="build_troubleshoot">Build Troubleshooting</option>
              <option value="security">Security Analysis (Sonar / Trivy)</option>
              <option value="devops">Infrastructure / K8s / ArgoCD</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                health?.available
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-amber-200 bg-amber-50 text-amber-700'
              }`}
              title={health?.detail || ''}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  health?.available ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              <span>{health?.available ? 'AI Ready' : health?.status || 'Checking AI...'}</span>
            </span>
            <button
              type="button"
              onClick={() => refreshHealth(true)}
              title="Refresh AI engine health status"
              className="p-1 rounded hover:bg-[#EDF2F7] text-[#64748B] hover:text-[#0C3346] cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-5 space-y-5">
          {loadingMessages ? (
            <div className="flex items-center justify-center py-16 gap-2 text-xs text-[#64748B]">
              <Loader2 className="w-4 h-4 animate-spin text-[#0C3346]" />
              <span>Loading conversation...</span>
            </div>
          ) : messages.length === 0 && !streaming ? (
            <div className="max-w-4xl mx-auto py-4 space-y-6">
              <div className="text-center space-y-2">
                <div className="w-10 h-10 rounded-xl bg-[#EBF2F7] border border-[#0C3346]/40 flex items-center justify-center mx-auto">
                  <Sparkles className="w-5 h-5 text-[#0C3346]" />
                </div>
                <h1 className={`${compact ? 'text-base' : 'text-xl'} font-bold text-[#0C3346]`}>
                  How can I help you build today?
                </h1>
                <p className="text-xs text-[#64748B] max-w-xl mx-auto">
                  Context-aware DevOps &amp; Coding Copilot connected directly to your GitHub
                  repositories, Jenkins logs, SonarQube, Trivy, Nexus, Harbor, and ArgoCD.
                </p>
              </div>

              <div
                className={`grid gap-2.5 ${
                  compact ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
                }`}
              >
                {WELCOME_ACTIONS.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => {
                      if (item.route) {
                        navigate(item.route);
                        return;
                      }
                      setChatMode(item.mode);
                      setChatPrompt(item.prompt);
                      if (item.openContext) {
                        setContextModalOpen(true);
                      }
                    }}
                    className="p-3 rounded-lg border border-[#DCE4EC] bg-white hover:border-[#0C3346]/40 hover:bg-[#EDF2F7] text-left transition-colors cursor-pointer group"
                  >
                    <div className="text-xs font-semibold text-[#0C3346] group-hover:text-[#0C3346] flex items-center justify-between">
                      <span>{item.title}</span>
                      <ChevronRight className="w-3.5 h-3.5 text-[#64748B] group-hover:text-[#0C3346]" />
                    </div>
                    <p className="text-[11px] text-[#64748B] mt-1 leading-snug">{item.desc}</p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="max-w-4xl mx-auto space-y-5">
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                const sourcesOpen = Boolean(expandedSources[msg.id]);
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[92%] rounded-xl px-4 py-3 ${
                        isUser
                          ? 'bg-[#EBF2F7] border border-[#0C3346]/40 text-[#0C3346]'
                          : 'bg-white border border-[#CBD5E1] text-[#0F2433] w-full'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3 mb-1.5 text-[10px] text-[#64748B]">
                        <span className="font-semibold uppercase tracking-wider">
                          {isUser ? 'You' : 'AI Copilot'}
                        </span>
                        <span>{new Date(msg.created_at).toLocaleTimeString()}</span>
                      </div>

                      {isUser ? (
                        <div className="whitespace-pre-wrap text-[13px]">{msg.content}</div>
                      ) : (
                        <SafeMarkdown content={msg.content} />
                      )}

                      {msg.attachments && msg.attachments.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {msg.attachments.map((att, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[11px] font-mono text-[#0C3346]"
                            >
                              <Paperclip className="w-3 h-3" />
                              {att.filename}
                            </span>
                          ))}
                        </div>
                      )}

                      {!isUser && (
                        <div className="mt-3 pt-2 border-t border-[#DCE4EC] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard.writeText(msg.content);
                                setCopiedMsgId(msg.id);
                                window.setTimeout(() => setCopiedMsgId(null), 1600);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[#EDF2F7] hover:text-[#0C3346] cursor-pointer"
                            >
                              {copiedMsgId === msg.id ? (
                                <Check className="w-3 h-3 text-emerald-700" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              <span>{copiedMsgId === msg.id ? 'Copied' : 'Copy Response'}</span>
                            </button>

                            <button
                              type="button"
                              disabled={streaming}
                              onClick={() => handleSend('Regenerate response', msg.id)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[#EDF2F7] hover:text-[#0C3346] disabled:opacity-50 cursor-pointer"
                            >
                              <RefreshCw className="w-3 h-3" />
                              <span>Regenerate</span>
                            </button>

                            {msg.sources_used && msg.sources_used.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedSources((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                                }
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[#EDF2F7] text-[#0C3346] cursor-pointer"
                              >
                                {sourcesOpen ? (
                                  <ChevronDown className="w-3 h-3" />
                                ) : (
                                  <ChevronRight className="w-3 h-3" />
                                )}
                                <span>Sources Used ({msg.sources_used.length})</span>
                              </button>
                            )}
                          </div>

                          {msg.total_tokens > 0 && (
                            <span className="font-mono text-[10px]">
                              {msg.total_tokens} tok ({msg.usage_source}) · {msg.latency_ms}ms
                            </span>
                          )}
                        </div>
                      )}

                      {isUser && (
                        <div className="mt-2 flex justify-end">
                          <button
                            type="button"
                            disabled={streaming}
                            onClick={() => {
                              setChatEditingMessageId(msg.id);
                              setChatPrompt(msg.content);
                            }}
                            className="inline-flex items-center gap-1 text-[10px] text-[#64748B] hover:text-[#0C3346] cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                            <span>Edit Prompt</span>
                          </button>
                        </div>
                      )}

                      {!isUser && sourcesOpen && msg.sources_used && (
                        <div className="mt-2 p-2.5 rounded-lg bg-[#F4F7FA] border border-[#DCE4EC] space-y-1 text-[11px]">
                          {msg.sources_used.map((src, sIdx) => (
                            <div key={sIdx} className="flex items-center justify-between gap-2">
                              <span
                                className={
                                  src.available ? 'text-emerald-700' : 'text-amber-700'
                                }
                              >
                                {src.available ? '✓' : '⚠'} {src.label}
                              </span>
                              {src.detail && (
                                <span className="text-[#64748B] truncate max-w-[220px]">
                                  {src.detail}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {streaming && (
                <div className="rounded-xl px-4 py-3 bg-white border border-[#0C3346]/40 space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <div className="flex items-center gap-2 text-[#0C3346] font-semibold">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{streamStatus || 'Generating Response'}</span>
                    </div>
                    {streamProgress.length > 0 && (
                      <span className="text-[#64748B] truncate">
                        {streamProgress[streamProgress.length - 1]}
                      </span>
                    )}
                  </div>
                  {streamDraft && <SafeMarkdown content={streamDraft} />}
                </div>
              )}

              <div ref={scrollRef} />
            </div>
          )}
        </div>

        {errorBanner && (
          <div className="mx-4 mb-2 px-3 py-2 rounded-lg border border-rose-200 bg-rose-50 flex items-center justify-between gap-2 text-xs text-rose-700">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
              <span>{errorBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setChatErrorBanner(null)}
              className="p-1 text-rose-700 hover:text-[#0C3346] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="p-3 border-t border-[#DCE4EC] bg-[#F4F7FA] space-y-2">
          {(contextChips.length > 0 || attachments.length > 0 || editingMessageId) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {editingMessageId && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-700">
                  Editing previous prompt
                  <button
                    type="button"
                    onClick={() => {
                      setChatEditingMessageId(null);
                      setChatPrompt('');
                    }}
                    className="hover:text-[#0C3346] cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
              {contextChips.map((chip, idx) => (
                <span
                  key={`${chip.key}-${idx}`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[11px] text-[#0C3346] font-mono"
                >
                  <span>{chip.label}</span>
                  <button
                    type="button"
                    onClick={() => removeContextChip(chip.key, chip.value)}
                    className="text-[#64748B] hover:text-[#0C3346] cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
              {attachments.map((att, idx) => (
                <span
                  key={`${att.filename}-${idx}`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-700 font-mono"
                >
                  <Paperclip className="w-3 h-3" />
                  <span>{att.filename}</span>
                  <button
                    type="button"
                    onClick={() => setChatAttachments((prev) => prev.filter((_, i) => i !== idx))}
                    className="hover:text-[#0C3346] cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="rounded-xl border border-[#CBD5E1] bg-white p-2 focus-within:border-[#0C3346] transition-colors">
            <textarea
              rows={compact ? 2 : 3}
              value={prompt}
              onChange={(e) => setChatPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder="Ask AI Copilot about your code, Jenkins build logs, SonarQube, Trivy CVEs, Nexus, Harbor, or pipelines..."
              className="w-full bg-transparent text-xs text-[#0C3346] placeholder-[#94A3B8] resize-none focus:outline-none px-1.5 py-1"
            />
            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#DCE4EC]">
              <div className="flex items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => handleFileUpload(e.target.files)}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
                >
                  <FileUp className="w-3.5 h-3.5 text-[#0C3346]" />
                  <span>Upload File</span>
                </button>
                <button
                  type="button"
                  onClick={() => setContextModalOpen(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5 text-[#0C3346]" />
                  <span>Add Context</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                {streaming ? (
                  <button
                    type="button"
                    onClick={handleStop}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!prompt.trim()}
                    onClick={() => handleSend()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Send</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <ContextSelectorModal
        open={contextModalOpen}
        initialContext={pageContext}
        onClose={() => setContextModalOpen(false)}
        onApply={(next) => setPageContext(next)}
      />
    </div>
  );
};
