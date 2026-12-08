import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock, Plus, Settings, ShieldCheck, Trash2, X } from 'lucide-react';
import { Layout } from '../../components/Layout';
import { useGitOps } from '../../context/GitOpsContext';
import { useApp } from '../../context/AppContext';
import { cdApi } from '../../services/gitops/cdApi';
import {
  GitOpsAppProject,
  GitOpsContainerRegistry,
} from '../../types/gitops';
import { generateArgoAppProjectYaml } from '../../services/gitops/argoYamlGenerator';
import { createId, formatRelativeTime } from '../../utils/formatters';

export const GitOpsProjectsPage: React.FC = () => {
  const navigate = useNavigate();
  const { state: ciState, addToast } = useApp();
  const {
    gitops,
    upsertProject,
    refreshGitOpsData,
    upsertContainerRegistry,
    deleteContainerRegistry,
  } = useGitOps();

  const [tab, setTab] = useState<'projects' | 'registries'>('projects');
  const [selectedProjectId, setSelectedProjectId] = useState(gitops.projects[0]?.id || '');

  // Project modal & delete state
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [projName, setProjName] = useState('');
  const [tenantOrg, setTenantOrg] = useState('');
  const [projDesc, setProjDesc] = useState('');
  const [enforceIsolation, setEnforceIsolation] = useState(true);
  const [destClusterId, setDestClusterId] = useState(gitops.clusters[0]?.id || '*');
  const [destNamespacePattern, setDestNamespacePattern] = useState('*');
  const [confirmDeleteProj, setConfirmDeleteProj] = useState<GitOpsAppProject | null>(null);
  const [forceDeleteProj, setForceDeleteProj] = useState(false);
  const [deleteProjError, setDeleteProjError] = useState('');

  // Container Registry modal
  const [regModalOpen, setRegModalOpen] = useState(false);
  const [regName, setRegName] = useState('');
  const [regUrl, setRegUrl] = useState('');
  const [regProjectId, setRegProjectId] = useState(gitops.projects[0]?.id || 'default');
  const [regPullSecret, setRegPullSecret] = useState('registry-pull-secret');
  const [regAuthType, setRegAuthType] =
    useState<GitOpsContainerRegistry['authType']>('Token');
  const [regConnectorId, setRegConnectorId] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regSecretInput, setRegSecretInput] = useState('');

  const activeProject =
    gitops.projects.find((p) => p.id === selectedProjectId) || gitops.projects[0];

  const appProjectYaml = useMemo(() => {
    if (!activeProject) return '';
    return generateArgoAppProjectYaml(activeProject, gitops.repositories, gitops.clusters);
  }, [activeProject, gitops.clusters, gitops.repositories]);

  const ciDockerConnectors = useMemo(
    () => ciState.connectors.filter((c) => c.type === 'DockerRegistry' || c.type === 'Nexus'),
    [ciState.connectors]
  );

  const openProjectModal = () => {
    setProjName('');
    setTenantOrg('');
    setProjDesc('');
    setEnforceIsolation(true);
    setDestClusterId(gitops.clusters[0]?.id || '*');
    setDestNamespacePattern('*');
    setProjectModalOpen(true);
  };

  const openRegistryModal = () => {
    setRegName('');
    setRegUrl('');
    setRegProjectId(gitops.projects[0]?.id || 'default');
    setRegPullSecret('registry-pull-secret');
    setRegAuthType('Token');
    setRegConnectorId(ciDockerConnectors[0]?.id || '');
    setRegUsername('');
    setRegSecretInput('');
    setRegModalOpen(true);
  };

  const handleCreateProject = (e: React.FormEvent) => {
    e.preventDefault();
    const id = createId('gproj');
    const created: GitOpsAppProject = {
      id,
      name: projName.trim(),
      tenantOrg: tenantOrg.trim() || 'Default Tenant',
      description: projDesc.trim(),
      allowedRepoIds: [],
      allowAllProjectRepos: true,
      allowedDestinations: [
        { clusterId: destClusterId || '*', namespacePattern: destNamespacePattern.trim() || '*' },
      ],
      clusterResourceWhitelist: [{ group: '', kind: 'Namespace' }],
      clusterResourceBlacklist: [
        { group: '', kind: 'Node' },
        { group: 'argoproj.io', kind: 'AppProject' },
      ],
      namespaceResourceBlacklist: [{ group: '', kind: 'ResourceQuota' }],
      roles: [
        {
          id: createId('role'),
          name: 'tenant-deployer',
          description: 'Deploy and sync tenant applications within allowed destinations.',
          groups: [`${projName.trim()}-engineers`],
          canCreateApps: true,
          canUpdateApps: true,
          canDeleteApps: false,
          canSyncApps: true,
        },
      ],
      enforceTenantIsolation: enforceIsolation,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    upsertProject(created);
    setSelectedProjectId(id);
    setProjectModalOpen(false);
    setProjName('');
    setProjDesc('');
  };

  const handleConfirmDeleteProject = async () => {
    if (!confirmDeleteProj) return;
    setDeleteProjError('');
    try {
      await cdApi.deleteProject(confirmDeleteProj.id, forceDeleteProj);
      addToast({ type: 'info', title: 'Project Deleted', description: confirmDeleteProj.name });
      setConfirmDeleteProj(null);
      setForceDeleteProj(false);
      await refreshGitOpsData();
    } catch (err: any) {
      setDeleteProjError(err?.message || 'Project has linked applications.');
    }
  };

  const handleSaveRegistry = (e: React.FormEvent) => {
    e.preventDefault();
    upsertContainerRegistry({
      id: createId('greg'),
      name: regName.trim(),
      registryUrl: regUrl.trim(),
      projectId: regProjectId || 'default',
      imagePullSecretName: regPullSecret.trim() || 'registry-pull-secret',
      authType: regAuthType,
      reusedConnectorId: regAuthType === 'ReusedCIConnector' ? regConnectorId : undefined,
      usernamePreview: regUsername.trim() || undefined,
      maskedSecretPreview:
        regAuthType === 'ReusedCIConnector' ? `ref:${regConnectorId}` : '••••••••',
      status: 'Connected',
      lastVerifiedAt: new Date().toISOString(),
      rawSecretInput: regSecretInput,
    });
    setRegModalOpen(false);
    setRegName('');
    setRegUrl('');
    setRegSecretInput('');
  };

  return (
    <Layout
      breadcrumbs={[{ label: 'CD (GitOps)', to: '/cd' }, { label: 'Projects & Isolation' }]}
      headerActions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/cd/settings')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0C3346] cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Project RBAC Matrix</span>
          </button>
          {tab === 'projects' ? (
            <button
              type="button"
              onClick={openProjectModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create Project</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={openRegistryModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Container Registry</span>
            </button>
          )}
        </div>
      }
    >
      <div className="space-y-5">
        <div className="border-b border-[#CBD5E1] flex items-center gap-6 text-xs">
          <button
            type="button"
            onClick={() => setTab('projects')}
            className={`pb-3 font-medium border-b-2 cursor-pointer ${
              tab === 'projects'
                ? 'border-[#0C3346] text-[#0C3346]'
                : 'border-transparent text-[#64748B] hover:text-[#0C3346]'
            }`}
          >
            Argo CD AppProjects & Multi-Tenancy ({gitops.projects.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('registries')}
            className={`pb-3 font-medium border-b-2 cursor-pointer ${
              tab === 'registries'
                ? 'border-[#0C3346] text-[#0C3346]'
                : 'border-transparent text-[#64748B] hover:text-[#0C3346]'
            }`}
          >
            Container Registry ImagePullSecrets ({gitops.containerRegistries.length})
          </button>
        </div>

        {tab === 'projects' && (
          gitops.projects.length === 0 ? (
            <div className="rounded-lg border border-[#CBD5E1] bg-white px-6 py-14 text-center space-y-3">
              <div className="w-11 h-11 rounded-full bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center mx-auto">
                <ShieldCheck className="w-5 h-5 text-[#0C3346]" />
              </div>
              <h2 className="text-base font-semibold text-[#0C3346]">No AppProjects created</h2>
              <p className="text-xs text-[#475569] max-w-md mx-auto">
                Create an Argo CD AppProject to enforce multi-tenant destination, repository, and RBAC boundaries.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={openProjectModal}
                  className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold cursor-pointer"
                >
                  Create Project
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-4 space-y-2.5">
                {gitops.projects.map((proj) => {
                  const appCount = gitops.applications.filter((a) => a.projectId === proj.id).length;
                  return (
                    <div
                      key={proj.id}
                      onClick={() => setSelectedProjectId(proj.id)}
                      className={`rounded-lg border p-4 cursor-pointer transition-colors ${
                        activeProject?.id === proj.id
                          ? 'border-[#0C3346] bg-white'
                          : 'border-[#CBD5E1] bg-white hover:border-[#9EB5C9]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-[#0C3346]">{proj.name}</div>
                          <div className="text-[11px] text-[#64748B]">{proj.tenantOrg}</div>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteProj(proj);
                            setForceDeleteProj(false);
                            setDeleteProjError('');
                          }}
                          className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      {proj.description && (
                        <p className="text-xs text-[#475569] mt-2 line-clamp-2">{proj.description}</p>
                      )}
                      <div className="mt-3 pt-2 border-t border-[#DCE4EC] flex items-center justify-between text-[11px] text-[#64748B] tabular-nums">
                        <span>{proj.allowedDestinations.length} destinations</span>
                        <span>{appCount} app(s)</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {activeProject && (
                <div className="lg:col-span-8 space-y-5">
                  <div className="rounded-lg border border-[#CBD5E1] bg-white p-5 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <ShieldCheck className="w-4 h-4 text-[#0C3346]" />
                          <h2 className="text-base font-bold text-[#0C3346]">{activeProject.name}</h2>
                        </div>
                        {activeProject.description && (
                          <p className="text-xs text-[#64748B] mt-1">{activeProject.description}</p>
                        )}
                      </div>
                      <label className="flex items-center gap-2 text-xs text-emerald-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={activeProject.enforceTenantIsolation}
                          onChange={(e) =>
                            upsertProject({
                              ...activeProject,
                              enforceTenantIsolation: e.target.checked,
                            })
                          }
                        />
                        <span>Enforce Multi-Tenant Isolation</span>
                      </label>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3.5 space-y-2">
                        <div className="font-semibold text-[#0C3346]">Allowed Cluster Destinations</div>
                        {activeProject.allowedDestinations.map((d, idx) => {
                          const cl = gitops.clusters.find((c) => c.id === d.clusterId);
                          return (
                            <div
                              key={idx}
                              className="flex items-center justify-between font-mono text-[11px] text-[#0F2433]"
                            >
                              <span>{cl?.name || (d.clusterId === '*' ? 'All Registered Clusters' : d.clusterId)}</span>
                              <span className="text-[#0C3346]">ns: {d.namespacePattern}</span>
                            </div>
                          );
                        })}
                      </div>

                      <div className="rounded border border-[#CBD5E1] bg-[#F4F7FA] p-3.5 space-y-2">
                        <div className="font-semibold text-[#0C3346]">Cluster Resource Guardrails</div>
                        <div className="text-[11px] text-[#64748B]">
                          Allowed:{' '}
                          <span className="font-mono text-emerald-700">
                            {activeProject.clusterResourceWhitelist.map((r) => r.kind).join(', ') || 'None'}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#64748B]">
                          Denied:{' '}
                          <span className="font-mono text-rose-700">
                            {activeProject.clusterResourceBlacklist.map((r) => r.kind).join(', ') || 'None'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <div className="text-xs font-semibold text-[#0C3346]">Project Roles & RBAC</div>
                        <button
                          type="button"
                          onClick={() => navigate('/cd/settings')}
                          className="text-xs text-[#0C3346] hover:underline cursor-pointer"
                        >
                          Manage User/Group RBAC Bindings →
                        </button>
                      </div>
                      <div className="divide-y divide-[#DCE4EC] rounded border border-[#CBD5E1] bg-[#F4F7FA]">
                        {activeProject.roles.map((role) => (
                          <div key={role.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div>
                              <div className="font-semibold text-[#0C3346]">{role.name}</div>
                              <div className="text-[11px] text-[#64748B]">{role.description}</div>
                            </div>
                            <div className="font-mono text-[11px] text-[#0C3346]">
                              {[
                                role.canCreateApps && 'create',
                                role.canUpdateApps && 'update',
                                role.canSyncApps && 'sync',
                                role.canDeleteApps && 'delete',
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-[#CBD5E1] bg-[#F8FAFC] text-xs font-mono text-[#0F2433]">
                      Generated AppProject Manifest (argoproj.io/v1alpha1)
                    </div>
                    <pre className="p-4 text-xs font-mono text-[#0F2433] overflow-x-auto max-h-80 leading-5">
                      {appProjectYaml}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          )
        )}

        {tab === 'registries' && (
          <div className="space-y-4">
            <div className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-3 text-xs text-[#475569] flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5">
                <Lock className="w-4 h-4 text-[#0C3346] shrink-0" />
                <span>
                  Container Registry credentials provision Kubernetes{' '}
                  <span className="font-mono text-[#0C3346]">imagePullSecrets</span>. Manage tags & Harbor scans in Container Registries.
                </span>
              </div>
              <button
                type="button"
                onClick={() => navigate('/cd/registries')}
                className="text-xs text-[#0C3346] hover:underline shrink-0 cursor-pointer"
              >
                Open Registry Browser →
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {gitops.containerRegistries.map((reg) => {
                const proj = gitops.projects.find((p) => p.id === reg.projectId);
                return (
                  <div
                    key={reg.id}
                    className="rounded-lg border border-[#CBD5E1] bg-white p-4 space-y-2.5 text-xs"
                  >
                    <div className="flex items-start justify-between">
                      <div>
                        <div className="text-sm font-semibold text-[#0C3346]">{reg.name}</div>
                        <div className="font-mono text-[11px] text-[#0C3346] mt-0.5">
                          {reg.registryUrl}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => deleteContainerRegistry(reg.id)}
                        className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#DCE4EC] text-[11px]">
                      <div>
                        <span className="text-[#64748B]">ImagePullSecret: </span>
                        <span className="font-mono text-[#0C3346]">{reg.imagePullSecretName}</span>
                      </div>
                      <div>
                        <span className="text-[#64748B]">Project: </span>
                        <span className="text-[#0C3346]">{proj?.name || 'default'}</span>
                      </div>
                      <div>
                        <span className="text-[#64748B]">Secret Preview: </span>
                        <span className="font-mono text-[#475569]">{reg.maskedSecretPreview}</span>
                      </div>
                      <div>
                        <span className="text-[#64748B]">Verified: </span>
                        <span className="text-emerald-700 tabular-nums">
                          {formatRelativeTime(reg.lastVerifiedAt)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Create AppProject Modal */}
      {projectModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-lg rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#0C3346]">Create AppProject</h3>
              <button
                type="button"
                onClick={() => setProjectModalOpen(false)}
                className="p-1 text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateProject} className="space-y-3 text-xs">
              <div>
                <label className="block text-[#0F2433] mb-1">Project Name *</label>
                <input
                  type="text"
                  required
                  value={projName}
                  onChange={(e) => setProjName(e.target.value)}
                  placeholder="e.g. platform-core"
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                />
              </div>
              <div>
                <label className="block text-[#0F2433] mb-1">Tenant Organization</label>
                <input
                  type="text"
                  value={tenantOrg}
                  onChange={(e) => setTenantOrg(e.target.value)}
                  placeholder="e.g. Engineering Platform Team"
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                />
              </div>
              <div>
                <label className="block text-[#0F2433] mb-1">Initial Allowed Cluster & Namespace Pattern</label>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={destClusterId}
                    onChange={(e) => setDestClusterId(e.target.value)}
                    className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-2 text-[#0C3346]"
                  >
                    <option value="*">All Registered Clusters (*)</option>
                    {gitops.clusters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={destNamespacePattern}
                    onChange={(e) => setDestNamespacePattern(e.target.value)}
                    placeholder="e.g. team-* or *"
                    className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-2 font-mono text-[#0C3346]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[#0F2433] mb-1">Description</label>
                <input
                  type="text"
                  value={projDesc}
                  onChange={(e) => setProjDesc(e.target.value)}
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                />
              </div>
              <label className="flex items-center gap-2 text-[#0F2433] cursor-pointer">
                <input
                  type="checkbox"
                  checked={enforceIsolation}
                  onChange={(e) => setEnforceIsolation(e.target.checked)}
                />
                <span>Enforce strict multi-tenant destination & repo isolation</span>
              </label>
              <div className="flex justify-end gap-2 pt-3 border-t border-[#CBD5E1]">
                <button
                  type="button"
                  onClick={() => setProjectModalOpen(false)}
                  className="px-3.5 py-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0C3346] text-white font-semibold cursor-pointer"
                >
                  Create Project
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Project Confirmation */}
      {confirmDeleteProj && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <h3 className="text-sm font-bold text-[#0C3346]">Delete AppProject · {confirmDeleteProj.name}?</h3>
            <p className="text-xs text-[#475569]">
              Removes the AppProject isolation boundary from your tenant Argo CD instance.
            </p>
            {deleteProjError && (
              <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 space-y-2">
                <div>{deleteProjError}</div>
                <label className="flex items-center gap-2 text-amber-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={forceDeleteProj}
                    onChange={(e) => setForceDeleteProj(e.target.checked)}
                  />
                  <span>Force delete project despite active resources</span>
                </label>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteProj(null)}
                className="px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteProject()}
                className="px-3.5 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
              >
                {forceDeleteProj ? 'Force Delete' : 'Delete Project'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Container Registry Modal */}
      {regModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-lg rounded-lg border border-[#CBD5E1] bg-white p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#0C3346]">Add Container Registry Credential</h3>
              <button
                type="button"
                onClick={() => setRegModalOpen(false)}
                className="p-1 text-[#64748B] hover:text-[#0C3346] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveRegistry} className="space-y-3 text-xs">
              <div>
                <label className="block text-[#0F2433] mb-1">Display Name *</label>
                <input
                  type="text"
                  required
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder="e.g. Harbor Production"
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                />
              </div>
              <div>
                <label className="block text-[#0F2433] mb-1">Registry URL *</label>
                <input
                  type="text"
                  required
                  value={regUrl}
                  onChange={(e) => setRegUrl(e.target.value)}
                  placeholder="https://harbor.internal"
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#0F2433] mb-1">ImagePullSecret Name *</label>
                  <input
                    type="text"
                    required
                    value={regPullSecret}
                    onChange={(e) => setRegPullSecret(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-[#0F2433] mb-1">AppProject</label>
                  <select
                    value={regProjectId}
                    onChange={(e) => setRegProjectId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    <option value="default">default</option>
                    {gitops.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[#0F2433] mb-1">Credential Mode</label>
                <select
                  value={regAuthType}
                  onChange={(e) =>
                    setRegAuthType(e.target.value as GitOpsContainerRegistry['authType'])
                  }
                  className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                >
                  <option value="Token">Registry Token (Write-Only)</option>
                  <option value="UsernamePassword">Username & Password (Write-Only)</option>
                  <option value="ReusedCIConnector">Reuse Authorized CI Registry Connector</option>
                </select>
              </div>
              {regAuthType === 'ReusedCIConnector' ? (
                <div>
                  <label className="block text-[#0F2433] mb-1">CI Registry Connector</label>
                  <select
                    value={regConnectorId}
                    onChange={(e) => setRegConnectorId(e.target.value)}
                    className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                  >
                    {ciDockerConnectors.length === 0 ? (
                      <option value="">No CI registry connectors found</option>
                    ) : (
                      ciDockerConnectors.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.type})
                        </option>
                      ))
                    )}
                  </select>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[#0F2433] mb-1">Username</label>
                    <input
                      type="text"
                      value={regUsername}
                      onChange={(e) => setRegUsername(e.target.value)}
                      className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#0F2433] mb-1">Secret / Token (Write-Only)</label>
                    <input
                      type="password"
                      required
                      value={regSecretInput}
                      onChange={(e) => setRegSecretInput(e.target.value)}
                      className="w-full rounded border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[#0C3346]"
                    />
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-3 border-t border-[#CBD5E1]">
                <button
                  type="button"
                  onClick={() => setRegModalOpen(false)}
                  className="px-3.5 py-2 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F2433] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0C3346] text-white font-semibold cursor-pointer"
                >
                  Save Registry Credential
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Layout>
  );
};
