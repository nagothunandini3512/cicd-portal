import React, { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, GitBranch, GitPullRequest, Layers, Play, Server, X } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useGitOps } from '../../context/GitOpsContext';
import { CiToCdLink } from '../../types/gitops';
import { createId } from '../../utils/formatters';

interface CiToCdIntegrationModalProps {
  open: boolean;
  onClose: () => void;
  defaultApplicationId?: string;
}

export const CiToCdIntegrationModal: React.FC<CiToCdIntegrationModalProps> = ({
  open,
  onClose,
  defaultApplicationId,
}) => {
  const { state: ciState } = useApp();
  const { gitops, upsertCiToCdLink, triggerCiToCdPromotion } = useGitOps();

  const [ciPipelineId, setCiPipelineId] = useState(ciState.pipelines[0]?.id || '');
  const [gitopsAppId, setGitopsAppId] = useState(
    defaultApplicationId || gitops.applications[0]?.id || ''
  );
  const selectedApp = gitops.applications.find((a) => a.id === gitopsAppId);
  const [environmentId, setEnvironmentId] = useState(
    selectedApp?.environmentId || gitops.environments[0]?.id || ''
  );
  const [imageRepository, setImageRepository] = useState('');
  const [tagStrategy, setTagStrategy] = useState<CiToCdLink['tagStrategy']>('CommitShortSha');
  const [gitopsRepoId, setGitopsRepoId] = useState(
    selectedApp?.sources[0]?.repoId || gitops.repositories[0]?.id || ''
  );
  const [gitopsBranch, setGitopsBranch] = useState('main');
  const [targetFilePath, setTargetFilePath] = useState('');
  const [manifestOrValuesKey, setManifestOrValuesKey] = useState('image.tag');
  const [updateMethod, setUpdateMethod] = useState<CiToCdLink['updateMethod']>('DirectCommit');
  const [requireApproval, setRequireApproval] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCiPipelineId(ciState.pipelines[0]?.id || '');
    const appId = defaultApplicationId || gitops.applications[0]?.id || '';
    setGitopsAppId(appId);
    const app = gitops.applications.find((a) => a.id === appId);
    setEnvironmentId(app?.environmentId || gitops.environments[0]?.id || '');
    setGitopsRepoId(
      app?.sources[0]?.repoId ||
        gitops.repositories.find((r) => r.type === 'Git')?.id ||
        gitops.repositories[0]?.id ||
        ''
    );
  }, [
    open,
    defaultApplicationId,
    ciState.pipelines,
    gitops.applications,
    gitops.environments,
    gitops.repositories,
  ]);

  if (!open) return null;

  const selectedPipeline = ciState.pipelines.find((p) => p.id === ciPipelineId);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPipeline || !selectedApp) return;
    const link: CiToCdLink = {
      id: createId('cicd'),
      name: `${selectedPipeline.name} -> ${selectedApp.name}`,
      ciPipelineId: selectedPipeline.id,
      ciPipelineName: selectedPipeline.name,
      gitopsApplicationId: selectedApp.id,
      gitopsApplicationName: selectedApp.name,
      environmentId,
      imageRepository: imageRepository.trim(),
      tagStrategy,
      gitopsRepoId,
      gitopsBranch: gitopsBranch.trim() || 'main',
      targetFilePath: targetFilePath.trim(),
      manifestOrValuesKey: manifestOrValuesKey.trim() || 'image.tag',
      updateMethod,
      requireApproval,
      enabled: true,
    };
    upsertCiToCdLink(link);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto">
      <div className="w-full max-w-3xl rounded-lg border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden my-auto">
        <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-[#0C3346]">Additive CI-to-CD GitOps Integration</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Connect an existing CI pipeline to update GitOps manifests or Helm values without modifying your CI pipeline definition.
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

        {/* End-to-End GitOps Flow Diagram */}
        <div className="px-6 py-3.5 bg-[#F4F7FA] border-b border-[#CBD5E1]">
          <div className="text-[11px] font-semibold text-[#64748B] uppercase tracking-wider mb-2.5">
            GitOps Promotion Architecture (No Direct kubectl/helm from Jenkins)
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-white text-[#0F2433]">
              <Play className="w-3.5 h-3.5 text-[#0C3346]" />
              <span>CI Builds & Pushes Image</span>
            </div>
            <ArrowRight className="w-3.5 h-3.5 text-[#64748B]" />
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#CBD5E1] bg-white text-[#0F2433]">
              {updateMethod === 'PullRequest' ? (
                <GitPullRequest className="w-3.5 h-3.5 text-amber-700" />
              ) : (
                <GitBranch className="w-3.5 h-3.5 text-emerald-700" />
              )}
              <span>
                {updateMethod === 'PullRequest' ? 'Open GitOps PR' : 'Commit Tag to GitOps Repo'}
              </span>
            </div>
            <ArrowRight className="w-3.5 h-3.5 text-[#64748B]" />
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#0C3346]/40 bg-white text-[#0C3346]">
              <Layers className="w-3.5 h-3.5" />
              <span>Centralized Argo CD Reconciles</span>
            </div>
            <ArrowRight className="w-3.5 h-3.5 text-[#64748B]" />
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-700">
              <Server className="w-3.5 h-3.5" />
              <span>Customer Kubernetes Cluster</span>
            </div>
          </div>
        </div>

        <form onSubmit={handleSave} className="p-6 space-y-4 max-h-[70vh] overflow-y-auto">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                Existing CI Pipeline (Read-Only Link)
              </label>
              <select
                value={ciPipelineId}
                onChange={(e) => setCiPipelineId(e.target.value)}
                className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
              >
                {ciState.pipelines.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.applicationType})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                Target GitOps Application
              </label>
              <select
                value={gitopsAppId}
                onChange={(e) => {
                  const id = e.target.value;
                  setGitopsAppId(id);
                  const found = gitops.applications.find((a) => a.id === id);
                  if (found) {
                    setEnvironmentId(found.environmentId);
                    if (found.sources[0]?.repoId) setGitopsRepoId(found.sources[0].repoId);
                  }
                }}
                className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
              >
                {gitops.applications.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.namespace})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                Target Logical Environment
              </label>
              <select
                value={environmentId}
                onChange={(e) => setEnvironmentId(e.target.value)}
                className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
              >
                {gitops.environments.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name} ({env.type})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                Container Image Tag Strategy
              </label>
              <select
                value={tagStrategy}
                onChange={(e) => setTagStrategy(e.target.value as CiToCdLink['tagStrategy'])}
                className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
              >
                <option value="CommitShortSha">Commit Short SHA (v&lt;build&gt;-&lt;sha7&gt;)</option>
                <option value="BranchAndBuild">Branch + Build Number</option>
                <option value="SemVer">Semantic Version Tag</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                Container Image Repository
              </label>
              <input
                type="text"
                required
                value={imageRepository}
                onChange={(e) => setImageRepository(e.target.value)}
                placeholder="ghcr.io/org/service"
                className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                GitOps Manifest Repository
              </label>
              <select
                value={gitopsRepoId}
                onChange={(e) => setGitopsRepoId(e.target.value)}
                className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
              >
                {gitops.repositories
                  .filter((r) => r.type === 'Git')
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                Target Branch
              </label>
              <input
                type="text"
                required
                value={gitopsBranch}
                onChange={(e) => setGitopsBranch(e.target.value)}
                className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                Manifest or Values File Path
              </label>
              <input
                type="text"
                required
                value={targetFilePath}
                onChange={(e) => setTargetFilePath(e.target.value)}
                placeholder="charts/service/values-dev.yaml"
                className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                YAML Key to Update
              </label>
              <input
                type="text"
                required
                value={manifestOrValuesKey}
                onChange={(e) => setManifestOrValuesKey(e.target.value)}
                placeholder="image.tag or images[0].newTag"
                className="w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs font-mono text-[#0C3346] focus:outline-none focus:border-[#0C3346]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            <label
              className={`flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer ${
                updateMethod === 'DirectCommit'
                  ? 'border-[#0C3346] bg-white'
                  : 'border-[#CBD5E1] bg-[#F8FAFC]'
              }`}
            >
              <input
                type="radio"
                name="updateMethod"
                checked={updateMethod === 'DirectCommit'}
                onChange={() => setUpdateMethod('DirectCommit')}
                className="mt-0.5"
              />
              <div>
                <div className="text-xs font-semibold text-[#0C3346]">Direct Git Commit</div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  Commit image tag update directly to target GitOps branch (ideal for Dev/QA).
                </div>
              </div>
            </label>

            <label
              className={`flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer ${
                updateMethod === 'PullRequest'
                  ? 'border-[#0C3346] bg-white'
                  : 'border-[#CBD5E1] bg-[#F8FAFC]'
              }`}
            >
              <input
                type="radio"
                name="updateMethod"
                checked={updateMethod === 'PullRequest'}
                onChange={() => setUpdateMethod('PullRequest')}
                className="mt-0.5"
              />
              <div>
                <div className="text-xs font-semibold text-[#0C3346]">Create Pull Request</div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  Open reviewable PR for peer approval before centralized Argo CD syncs.
                </div>
              </div>
            </label>
          </div>

          <label className="flex items-center gap-2 text-xs text-[#0F2433] cursor-pointer">
            <input
              type="checkbox"
              checked={requireApproval}
              onChange={(e) => setRequireApproval(e.target.checked)}
              className="rounded border-[#CBD5E1] bg-[#F8FAFC]"
            />
            <span>Require manual deployment approval before automated Argo CD reconciliation</span>
          </label>

          {/* Existing Linked Pipelines Quick Trigger Preview */}
          {gitops.ciToCdLinks.length > 0 && (
            <div className="rounded-lg border border-[#CBD5E1] bg-white p-3.5 space-y-2">
              <div className="text-[11px] font-semibold text-[#64748B] uppercase tracking-wider">
                Active CI-to-CD Links ({gitops.ciToCdLinks.length})
              </div>
              <div className="divide-y divide-[#DCE4EC]">
                {gitops.ciToCdLinks.map((lnk) => (
                  <div key={lnk.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-medium text-[#0C3346] truncate">{lnk.name}</div>
                      <div className="text-[11px] text-[#64748B] font-mono truncate">
                        {lnk.targetFilePath} ({lnk.updateMethod})
                        {lnk.lastImageTag ? ` · Last tag: ${lnk.lastImageTag}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => triggerCiToCdPromotion(lnk.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] font-medium text-[#0C3346] shrink-0 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      <span>Simulate CI Tag Push</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="pt-3 border-t border-[#CBD5E1] flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] text-xs font-medium text-[#0F2433] hover:text-[#0C3346] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
            >
              Save CI-to-CD Link
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
