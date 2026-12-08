import React, { useState } from 'react';
import { KeyRound, Layers, PlugZap, Plus, Server, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { Connector, ConnectorType, SecretItem } from '../types/cicd';
import { createId, slugifyIdentifier } from '../utils/formatters';

export type ContextualResourceTab = 'connectors' | 'secrets' | 'environments' | 'infrastructure';

interface ContextualResourceModalProps {
  isOpen: boolean;
  initialTab?: ContextualResourceTab;
  onClose: () => void;
}

export const ContextualResourceModal: React.FC<ContextualResourceModalProps> = ({
  isOpen,
  initialTab = 'connectors',
  onClose,
}) => {
  const { state, upsertConnector, upsertSecret } = useApp();
  const [tab, setTab] = useState<ContextualResourceTab>(initialTab);

  // Quick Connector creation
  const [newConnOpen, setNewConnOpen] = useState(false);
  const [connName, setConnName] = useState('');
  const [connType, setConnType] = useState<ConnectorType>('Nexus');
  const [connUrl, setConnUrl] = useState('');

  // Quick Secret creation
  const [newSecOpen, setNewSecOpen] = useState(false);
  const [secName, setSecName] = useState('');
  const [secValue, setSecValue] = useState('');

  React.useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
      setNewConnOpen(false);
      setNewSecOpen(false);
    }
  }, [isOpen, initialTab]);

  if (!isOpen) return null;

  const handleCreateConnector = (e: React.FormEvent) => {
    e.preventDefault();
    if (!connName.trim()) return;
    const item: Connector = {
      id: createId('conn'),
      name: connName.trim(),
      identifier: slugifyIdentifier(connName),
      type: connType,
      description: `Contextual ${connType} connector created from Pipeline Studio.`,
      status: 'Connected',
      lastTestedAt: new Date().toISOString(),
      config: {
        ...(connUrl.trim() ? { url: connUrl.trim(), serverUrl: connUrl.trim(), registryUrl: connUrl.trim(), nexusUrl: connUrl.trim() } : {}),
      },
      createdAt: new Date().toISOString(),
    };
    upsertConnector(item);
    setConnName('');
    setConnUrl('');
    setNewConnOpen(false);
  };

  const handleCreateSecret = (e: React.FormEvent) => {
    e.preventDefault();
    if (!secName.trim() || !secValue.trim()) return;
    const item: SecretItem = {
      id: createId('sec'),
      name: secName.trim(),
      identifier: slugifyIdentifier(secName),
      type: 'Text',
      description: 'Created contextually inside Pipeline Studio.',
      scope: 'Project',
      maskedPreview: '••••••••••••••••',
      referencedByCount: 0,
      allowedPipelines: ['All Pipelines'],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdBy: 'Elena Rostova',
    };
    upsertSecret(item);
    setSecName('');
    setSecValue('');
    setNewSecOpen(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4">
      <div className="w-full max-w-3xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#0C3346]">Project Resources & Integrations</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Contextual access to Connectors, Secrets, Environments, and Infrastructure used by your pipelines.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-6 border-b border-[#DCE4EC] bg-[#F4F7FA] flex items-center gap-5">
          {[
            { id: 'connectors', label: 'Connectors', Icon: PlugZap },
            { id: 'secrets', label: 'Secrets', Icon: KeyRound },
            { id: 'environments', label: 'Environments', Icon: Layers },
            { id: 'infrastructure', label: 'Infrastructure', Icon: Server },
          ].map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id as ContextualResourceTab)}
              className={`py-2.5 text-xs font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                tab === id
                  ? 'border-[#0C3346] text-[#0C3346]'
                  : 'border-transparent text-[#64748B] hover:text-[#0C3346]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-4 flex-1">
          {tab === 'connectors' && (
            <>
              <div className="flex items-center justify-between">
                <span className="text-xs text-[#64748B]">
                  {state.connectors.length} configured connectors
                </span>
                <button
                  type="button"
                  onClick={() => setNewConnOpen((v) => !v)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Connector</span>
                </button>
              </div>

              {newConnOpen && (
                <form
                  onSubmit={handleCreateConnector}
                  className="p-4 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] space-y-3"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <input
                      type="text"
                      placeholder="Connector Name"
                      value={connName}
                      onChange={(e) => setConnName(e.target.value)}
                      required
                      className="px-3 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                    />
                    <select
                      value={connType}
                      onChange={(e) => setConnType(e.target.value as ConnectorType)}
                      className="px-3 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                    >
                      <option value="GitHub">GitHub</option>
                      <option value="GitLab">GitLab</option>
                      <option value="Nexus">Nexus</option>
                      <option value="SonarQube">SonarQube</option>
                      <option value="DockerRegistry">Docker Registry</option>
                      <option value="Kubernetes">Kubernetes</option>
                      <option value="ArgoCD">ArgoCD</option>
                      <option value="AWS">AWS</option>
                    </select>
                    <input
                      type="text"
                      placeholder="Endpoint / URL"
                      value={connUrl}
                      onChange={(e) => setConnUrl(e.target.value)}
                      className="px-3 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setNewConnOpen(false)}
                      className="px-3 py-1 rounded border border-[#CBD5E1] text-xs text-[#475569]"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-3 py-1 rounded bg-[#0C3346] text-xs font-semibold text-white"
                    >
                      Save Connector
                    </button>
                  </div>
                </form>
              )}

              <div className="divide-y divide-[#DCE4EC] border border-[#CBD5E1] rounded-lg bg-[#F4F7FA]">
                {state.connectors.map((c) => (
                  <div key={c.id} className="px-4 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#0C3346]">{c.name}</div>
                      <div className="text-[11px] text-[#64748B] font-mono mt-0.5 truncate">
                        {c.type} · {c.identifier}
                      </div>
                    </div>
                    <span className="text-xs text-emerald-700 shrink-0">{c.status}</span>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === 'secrets' && (
            <>
              <div className="flex items-center justify-between">
                <span className="text-xs text-[#64748B]">
                  Reference secrets via {'<+secrets.getValue("identifier")>'}
                </span>
                <button
                  type="button"
                  onClick={() => setNewSecOpen((v) => !v)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Secret</span>
                </button>
              </div>

              {newSecOpen && (
                <form
                  onSubmit={handleCreateSecret}
                  className="p-4 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] space-y-3"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      placeholder="Secret Name (e.g., nexus_token)"
                      value={secName}
                      onChange={(e) => setSecName(e.target.value)}
                      required
                      className="px-3 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                    />
                    <input
                      type="password"
                      placeholder="Secret Value"
                      value={secValue}
                      onChange={(e) => setSecValue(e.target.value)}
                      required
                      className="px-3 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setNewSecOpen(false)}
                      className="px-3 py-1 rounded border border-[#CBD5E1] text-xs text-[#475569]"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-3 py-1 rounded bg-[#0C3346] text-xs font-semibold text-white"
                    >
                      Save Secret
                    </button>
                  </div>
                </form>
              )}

              <div className="divide-y divide-[#DCE4EC] border border-[#CBD5E1] rounded-lg bg-[#F4F7FA]">
                {state.secrets.map((s) => (
                  <div key={s.id} className="px-4 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#0C3346]">{s.name}</div>
                      <div className="text-[11px] text-[#64748B] font-mono mt-0.5">
                        {'<+secrets.getValue("' + s.identifier + '")>'}
                      </div>
                    </div>
                    <span className="text-xs font-mono text-[#64748B]">{s.scope}</span>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === 'environments' && (
            <div className="divide-y divide-[#DCE4EC] border border-[#CBD5E1] rounded-lg bg-[#F4F7FA]">
              {state.environments.map((env) => (
                <div key={env.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-[#0C3346]">{env.name}</div>
                    <div className="text-[11px] text-[#64748B] mt-0.5">{env.description}</div>
                  </div>
                  <span className="text-xs text-[#0C3346]">{env.type}</span>
                </div>
              ))}
            </div>
          )}

          {tab === 'infrastructure' && (
            <div className="divide-y divide-[#DCE4EC] border border-[#CBD5E1] rounded-lg bg-[#F4F7FA]">
              {state.infrastructures.map((inf) => (
                <div key={inf.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-[#0C3346]">{inf.name}</div>
                    <div className="text-[11px] text-[#64748B] font-mono mt-0.5">
                      {inf.type} · {inf.config.clusterName || inf.config.dockerHost || inf.identifier}
                    </div>
                  </div>
                  <span className="text-xs text-emerald-700">{inf.status}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
