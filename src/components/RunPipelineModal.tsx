import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Play, Plus, Trash2, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { KeyValuePair } from '../types/cicd';

export const RunPipelineModal: React.FC = () => {
  const { state, runModalPipeline, runModalBranch, closeRunModal, startExecution } = useApp();
  const navigate = useNavigate();

  const [branch, setBranch] = useState('main');
  const [commitId, setCommitId] = useState('8f3c91a4e2d0b7c1');
  const [environment, setEnvironment] = useState('Production US-East');
  const [namespace, setNamespace] = useState('payments-prod');
  const [dryRun, setDryRun] = useState(false);
  const [runtimeVars, setRuntimeVars] = useState<KeyValuePair[]>([]);

  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (runModalPipeline) {
      const mb = runModalPipeline.multibranchConfig;
      const defaultBranch =
        (runModalBranch && mb?.selectedBranches.includes(runModalBranch) ? runModalBranch : null) ||
        mb?.selectedBranches[0] ||
        runModalPipeline.singleBranch ||
        runModalPipeline.gitSource?.branch ||
        'main';
      const branchCfg = mb?.branchConfigs[defaultBranch];

      setBranch(defaultBranch);
      setCommitId('8f3c91a4e2d0b7c1');
      setEnvironment(
        branchCfg?.deploymentEnvironment ||
          state.environments[state.environments.length - 1]?.name ||
          'Production US-East'
      );
      setNamespace('payments-prod');
      setDryRun(false);
      setRuntimeVars(
        branchCfg?.envVariables?.length
          ? branchCfg.envVariables.map((v) => ({ ...v }))
          : runModalPipeline.variables.length > 0
          ? runModalPipeline.variables.map((v) => ({ ...v }))
          : [{ key: 'LOG_LEVEL', value: 'INFO' }]
      );
    }
  }, [runModalPipeline, state.environments]);

  if (!runModalPipeline) return null;

  const mb = runModalPipeline.multibranchConfig;
  const availableBranches = mb
    ? mb.selectedBranches
    : Array.from(
        new Set([
          runModalPipeline.singleBranch || runModalPipeline.gitSource?.branch || 'main',
          'main',
          'release/1.14',
          'staging',
          'feat/iso20022-settlement',
        ])
      );
  const selectedBranchCfg = mb?.branchConfigs[branch];

  const handleBranchChange = (nextBranch: string) => {
    setBranch(nextBranch);
    const branchCfg = mb?.branchConfigs[nextBranch];
    if (branchCfg) {
      setEnvironment(branchCfg.deploymentEnvironment);
      setRuntimeVars(
        branchCfg.envVariables.length > 0
          ? branchCfg.envVariables.map((v) => ({ ...v }))
          : [{ key: 'LOG_LEVEL', value: 'INFO' }]
      );
    }
  };

  const handleAddVar = () => {
    setRuntimeVars((prev) => [...prev, { key: '', value: '' }]);
  };


  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const exec = await startExecution(runModalPipeline, {
        branch,
        commitId,
        environment,
        namespace,
        dryRun,
        runtimeVariables: runtimeVars.filter((v) => v.key.trim() !== ''),
        triggerType: 'Manual',
      });
      closeRunModal();
      if (exec) {
        navigate(`/executions/${exec.id}`);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4">
      <form
        onSubmit={handleRun}
        className="w-full max-w-xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#0C3346]">Run Pipeline</h2>
            <p className="text-xs text-[#64748B] mt-0.5 font-mono">
              {runModalPipeline.name}
              {mb ? ` · Multibranch` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={closeRunModal}
            className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1.5">
                Git Branch / Ref
              </label>
              <select
                value={branch}
                onChange={(e) => handleBranchChange(e.target.value)}
                className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
              >
                {availableBranches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1.5">
                Commit ID / Tag
              </label>
              <input
                type="text"
                value={commitId}
                onChange={(e) => setCommitId(e.target.value)}
                className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
              />
            </div>
          </div>

          {selectedBranchCfg && mb && (
            <div className="p-3 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] text-[11px] space-y-1">
              <div className="font-semibold text-[#0C3346]">
                Branch Snapshot Preview ({selectedBranchCfg.branch})
              </div>
              <div className="text-[#0F2433] font-mono">
                {selectedBranchCfg.language} / {selectedBranchCfg.buildTool} {selectedBranchCfg.runtimeVersion} ·{' '}
                {mb.containerization.imageName}:{selectedBranchCfg.dockerImageTag}
              </div>
              <div className="text-[#64748B]">
                Jenkinsfile: <span className="font-mono">{selectedBranchCfg.jenkinsfilePath}</span> (
                {runModalPipeline.generatedJenkinsfiles?.[branch]?.status || 'Pending Save'}
                {runModalPipeline.generatedJenkinsfiles?.[branch]?.commitSha
                  ? ` · ${runModalPipeline.generatedJenkinsfiles[branch].commitSha.slice(0, 8)}`
                  : ''}
                ) · Artifact Publish:{' '}
                {selectedBranchCfg.artifactPublishing.enabled
                  ? selectedBranchCfg.artifactPublishing.repositoryName
                  : 'Disabled'}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1.5">
                Target Environment
              </label>
              <select
                value={environment}
                onChange={(e) => setEnvironment(e.target.value)}
                className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
              >
                {state.environments.map((env) => (
                  <option key={env.id} value={env.name}>
                    {env.name} ({env.type})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1.5">
                Deployment Namespace
              </label>
              <select
                value={namespace}
                onChange={(e) => setNamespace(e.target.value)}
                className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
              >
                <option value="payments-prod">payments-prod</option>
                <option value="payments-staging">payments-staging</option>
                <option value="payments-qa">payments-qa</option>
                <option value="storefront-prod">storefront-prod</option>
              </select>
            </div>
          </div>

          {/* Runtime & Pipeline Variables */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-medium text-[#0F2433]">
                Runtime & Pipeline Variables
              </label>
              <button
                type="button"
                onClick={handleAddVar}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0C3346] hover:underline"
              >
                <Plus className="w-3 h-3" />
                <span>Add Variable</span>
              </button>
            </div>

            <div className="space-y-2">
              {runtimeVars.map((v, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder="KEY"
                    value={v.key}
                    onChange={(e) => {
                      const next = [...runtimeVars];
                      next[idx] = { ...next[idx], key: e.target.value };
                      setRuntimeVars(next);
                    }}
                    className="flex-1 px-2.5 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                  />
                  <input
                    type={v.isSecret ? 'password' : 'text'}
                    placeholder="Value"
                    value={v.value}
                    onChange={(e) => {
                      const next = [...runtimeVars];
                      next[idx] = { ...next[idx], value: e.target.value };
                      setRuntimeVars(next);
                    }}
                    className="flex-1 px-2.5 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setRuntimeVars((prev) => prev.filter((_, i) => i !== idx))}
                    className="p-1.5 text-[#64748B] hover:text-rose-700"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Dry Run Toggle */}
          <label className="flex items-start gap-3 p-3 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] cursor-pointer">
            <input
              type="checkbox"
              checked={dryRun}
              onChange={(e) => setDryRun(e.target.checked)}
              className="mt-0.5 rounded border-[#CBD5E1] bg-[#F4F7FA] text-[#0C3346]"
            />
            <div>
              <div className="text-xs font-semibold text-[#0C3346]">Enable Dry Run Mode</div>
              <p className="text-[11px] text-[#64748B] mt-0.5">
                Simulate stage transitions and validate connectors without mutating live cluster resources.
              </p>
            </div>
          </label>
        </div>

        <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={closeRunModal}
            className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433]"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Run Pipeline</span>
          </button>
        </div>
      </form>
    </div>
  );
};
