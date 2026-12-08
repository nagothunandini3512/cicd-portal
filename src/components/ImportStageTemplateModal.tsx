import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Folder,
  FolderOpen,
  Layers,
  Search,
  X,
} from 'lucide-react';
import { ApplicationType, InfraProvider, PipelineStage, StageTemplate } from '../types/cicd';
import { STAGE_METADATA } from '../data/stepCatalog';
import { cloneStagesForImport, getTemplateTotalSteps } from '../data/stageTemplates';
import { formatRelativeTime } from '../utils/formatters';
import { generateStepCommandPreview } from '../utils/commandGenerator';
import {
  ALLOWED_TERRAFORM_STAGE_TYPES,
  DISALLOWED_TERRAFORM_STEP_TYPES,
} from '../utils/terraformVars';

function getTemplateScopeLabel(tpl: StageTemplate): string {
  const appType = tpl.applicationType || 'WebApplication';
  if (appType === 'Infrastructure') {
    return `Infra · ${tpl.infraProvider || 'Terraform'}`;
  }
  if (appType === 'LLMApplication') return 'LLM App';
  if (appType === 'MLApplication') return 'ML App';
  return 'Web App';
}

interface ImportStageTemplateModalProps {
  isOpen: boolean;
  stageTemplates: StageTemplate[];
  branchName: string;
  existingStageCount: number;
  applicationType?: ApplicationType;
  infraProvider?: InfraProvider;
  onClose: () => void;
  onImportTemplate: (
    stages: PipelineStage[],
    template: StageTemplate,
    mode: 'append' | 'replace'
  ) => void;
  onOpenTemplateLibrary?: () => void;
}

export const ImportStageTemplateModal: React.FC<ImportStageTemplateModalProps> = ({
  isOpen,
  stageTemplates,
  branchName,
  existingStageCount,
  applicationType,
  infraProvider = 'Terraform',
  onClose,
  onImportTemplate,
  onOpenTemplateLibrary,
}) => {
  const [search, setSearch] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'matching' | 'all'>('matching');
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [expandedStageIds, setExpandedStageIds] = useState<Record<string, boolean>>({});
  const [importMode, setImportMode] = useState<'append' | 'replace'>('append');

  const isTerraformPipeline =
    applicationType === 'Infrastructure' && infraProvider !== 'CloudFormation';

  const compatibleTemplates = useMemo(() => {
    if (!isTerraformPipeline) return stageTemplates;
    return stageTemplates.filter((t) => {
      if ((t.applicationType || 'WebApplication') !== 'Infrastructure') return false;
      if ((t.infraProvider || 'Terraform') !== 'Terraform') return false;
      return (t.stages || []).every(
        (st) =>
          (ALLOWED_TERRAFORM_STAGE_TYPES as readonly string[]).includes(st.type) &&
          (st.steps || []).every((step) => !DISALLOWED_TERRAFORM_STEP_TYPES.has(step.type))
      );
    });
  }, [stageTemplates, isTerraformPipeline]);

  const matchingTemplates = useMemo(() => {
    if (!applicationType) return compatibleTemplates;
    if (isTerraformPipeline) return compatibleTemplates;
    return compatibleTemplates.filter(
      (t) => (t.applicationType || 'WebApplication') === applicationType
    );
  }, [compatibleTemplates, applicationType, isTerraformPipeline]);

  const sortedTemplates = useMemo(() => {
    const baseList = isTerraformPipeline
      ? matchingTemplates
      : scopeFilter === 'matching' && applicationType && matchingTemplates.length > 0
      ? matchingTemplates
      : compatibleTemplates;
    return [...baseList].sort((a, b) => {
      const aMatch = applicationType
        ? (a.applicationType || 'WebApplication') === applicationType
          ? 1
          : 0
        : 0;
      const bMatch = applicationType
        ? (b.applicationType || 'WebApplication') === applicationType
          ? 1
          : 0
        : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      if (applicationType === 'Infrastructure') {
        const aProv = a.infraProvider === infraProvider ? 1 : 0;
        const bProv = b.infraProvider === infraProvider ? 1 : 0;
        if (aProv !== bProv) return bProv - aProv;
      }
      return 0;
    });
  }, [
    compatibleTemplates,
    matchingTemplates,
    scopeFilter,
    applicationType,
    infraProvider,
    isTerraformPipeline,
  ]);

  useEffect(() => {
    if (isOpen) {
      setSearch('');
      setScopeFilter(applicationType && matchingTemplates.length > 0 ? 'matching' : 'all');
      const firstMatch =
        (applicationType &&
          compatibleTemplates.find(
            (t) =>
              (t.applicationType || 'WebApplication') === applicationType &&
              (applicationType !== 'Infrastructure' || t.infraProvider === infraProvider)
          )) ||
        matchingTemplates[0] ||
        compatibleTemplates[0];
      setSelectedTemplateId(firstMatch?.id || '');
      setImportMode(existingStageCount > 0 ? 'append' : 'replace');
    }
  }, [
    isOpen,
    compatibleTemplates,
    matchingTemplates,
    existingStageCount,
    applicationType,
    infraProvider,
  ]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sortedTemplates;
    return sortedTemplates.filter((t) => {
      const stageMatch = (t.stages || []).some(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.steps.some((st) => st.name.toLowerCase().includes(q))
      );
      return (
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        getTemplateScopeLabel(t).toLowerCase().includes(q) ||
        stageMatch
      );
    });
  }, [sortedTemplates, search]);

  const selectedTemplate = useMemo(
    () =>
      filteredTemplates.find((t) => t.id === selectedTemplateId) ||
      stageTemplates.find((t) => t.id === selectedTemplateId) ||
      filteredTemplates[0] ||
      null,
    [stageTemplates, selectedTemplateId, filteredTemplates]
  );

  useEffect(() => {
    if (selectedTemplate) {
      const nextExpanded: Record<string, boolean> = {};
      selectedTemplate.stages.forEach((s) => {
        nextExpanded[s.id] = true;
      });
      setExpandedStageIds(nextExpanded);
    }
  }, [selectedTemplate?.id]);

  if (!isOpen) return null;

  const handleImport = () => {
    if (!selectedTemplate) return;
    const clonedStages = cloneStagesForImport(selectedTemplate);
    onImportTemplate(clonedStages, selectedTemplate, importMode);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4">
      <div className="w-full max-w-5xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#EBF2F7] border border-[#CBD5E1] flex items-center justify-center">
              <FolderOpen className="w-4 h-4 text-[#0C3346]" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#0C3346]">
                Import Stage Template into{' '}
                <span className="font-mono text-[#0C3346]">{branchName}</span>
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                Open any saved Stage Template folder to inspect its stages and steps, then import an independent editable copy for this branch.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Folder Browser + Folder Preview */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
          {/* Left: Folder List */}
          <div className="lg:col-span-5 border-b lg:border-b-0 lg:border-r border-[#DCE4EC] bg-[#F4F7FA] p-4 flex flex-col gap-3 overflow-y-auto">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search template folders, stages, steps..."
                className="w-full pl-8 pr-3 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346]"
              />
            </div>

            {applicationType && matchingTemplates.length > 0 && !isTerraformPipeline && (
              <div className="inline-flex items-center rounded-md border border-[#CBD5E1] bg-[#F4F7FA] p-0.5 w-full">
                <button
                  type="button"
                  onClick={() => setScopeFilter('matching')}
                  className={`flex-1 py-1 rounded text-[11px] font-medium cursor-pointer ${
                    scopeFilter === 'matching'
                      ? 'bg-[#F8FAFC] text-[#0C3346]'
                      : 'text-[#64748B] hover:text-[#0C3346]'
                  }`}
                >
                  {applicationType === 'Infrastructure'
                    ? `Infrastructure (${matchingTemplates.length})`
                    : `Matching Workload (${matchingTemplates.length})`}
                </button>
                <button
                  type="button"
                  onClick={() => setScopeFilter('all')}
                  className={`flex-1 py-1 rounded text-[11px] font-medium cursor-pointer ${
                    scopeFilter === 'all'
                      ? 'bg-[#F8FAFC] text-[#0C3346]'
                      : 'text-[#64748B] hover:text-[#0C3346]'
                  }`}
                >
                  All Templates ({compatibleTemplates.length})
                </button>
              </div>
            )}

            <div className="space-y-2">
              {filteredTemplates.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#64748B]">
                  No Stage Templates match "{search}".
                </div>
              ) : (
                filteredTemplates.map((tpl) => {
                  const active = selectedTemplate?.id === tpl.id;
                  const stageCount = tpl.stages.length;
                  const stepCount = getTemplateTotalSteps(tpl);
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => setSelectedTemplateId(tpl.id)}
                      className={`w-full text-left p-3.5 rounded-lg border transition-all cursor-pointer ${
                        active
                          ? 'border-[#0C3346] bg-[#EBF2F7] shadow-[0_0_0_1px_rgba(0,173,228,0.2)]'
                          : 'border-[#CBD5E1] bg-white hover:border-[#9EB5C9]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {active ? (
                            <FolderOpen className="w-4 h-4 text-[#0C3346] shrink-0" />
                          ) : (
                            <Folder className="w-4 h-4 text-amber-700 shrink-0" />
                          )}
                          <span className="text-xs font-semibold text-[#0C3346] truncate">
                            {tpl.name}
                          </span>
                        </div>
                        <span className="text-[11px] font-mono text-[#0C3346] shrink-0 tabular-nums">
                          {stageCount} {stageCount === 1 ? 'stage' : 'stages'}
                        </span>
                      </div>

                      <div className="mt-1 flex items-center justify-between text-[10px] font-mono">
                        <span
                          className={
                            tpl.applicationType === 'Infrastructure'
                              ? 'text-emerald-700'
                              : 'text-[#64748B]'
                          }
                        >
                          {getTemplateScopeLabel(tpl)}
                        </span>
                      </div>

                      {tpl.description && (
                        <p className="text-[11px] text-[#64748B] mt-1.5 line-clamp-2 leading-relaxed">
                          {tpl.description}
                        </p>
                      )}

                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {tpl.stages.map((st) => (
                          <span
                            key={st.id}
                            className="px-2 py-0.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-[10px] text-[#0F2433]"
                          >
                            {st.name} ({st.steps.length})
                          </span>
                        ))}
                      </div>

                      <div className="mt-2 text-[10px] text-[#64748B] flex items-center justify-between">
                        <span>{stepCount} total steps</span>
                        <span>Updated {formatRelativeTime(tpl.updatedAt)}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right: Open Folder Contents Preview */}
          <div className="lg:col-span-7 p-5 overflow-y-auto space-y-4">
            {selectedTemplate ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3 pb-3.5 border-b border-[#DCE4EC]">
                  <div>
                    <div className="flex items-center gap-2">
                      <FolderOpen className="w-4 h-4 text-[#0C3346]" />
                      <h3 className="text-sm font-semibold text-[#0C3346]">
                        {selectedTemplate.name}
                      </h3>
                    </div>
                    <p className="text-xs text-[#64748B] mt-1">
                      {selectedTemplate.description || 'Reusable multi-stage folder template.'}
                    </p>
                  </div>
                  <div className="text-right text-[11px] font-mono text-[#64748B] shrink-0">
                    <div className="text-[#0C3346]">
                      {selectedTemplate.stages.length} stage(s) ·{' '}
                      {getTemplateTotalSteps(selectedTemplate)} step(s)
                    </div>
                    <div className="text-[10px] text-[#64748B] mt-0.5">
                      Updated {formatRelativeTime(selectedTemplate.updatedAt)}
                    </div>
                  </div>
                </div>

                {selectedTemplate.stages.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[#CBD5E1] bg-[#F4F7FA] py-10 px-4 text-center">
                    <Layers className="w-6 h-6 text-[#64748B] mx-auto mb-2" />
                    <p className="text-xs text-[#475569]">
                      This template folder currently has no stages configured.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="text-xs font-semibold text-[#0F2433]">
                      Stages & Steps Inside Folder
                    </div>
                    {selectedTemplate.stages.map((stage, sIdx) => {
                      const isExpanded = expandedStageIds[stage.id] ?? true;
                      const stageLabel = STAGE_METADATA[stage.type]?.label || stage.type;
                      return (
                        <div
                          key={stage.id}
                          className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedStageIds((prev) => ({
                                ...prev,
                                [stage.id]: !isExpanded,
                              }))
                            }
                            className="w-full px-3.5 py-2.5 bg-[#F8FAFC] flex items-center justify-between gap-3 text-left cursor-pointer hover:bg-[#EDF2F7]"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {isExpanded ? (
                                <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                              )}
                              <span className="text-[11px] font-mono text-[#64748B]">
                                #{sIdx + 1}
                              </span>
                              <span className="text-xs font-semibold text-[#0C3346] truncate">
                                {stage.name}
                              </span>
                              <span className="text-[11px] text-[#0C3346] shrink-0">
                                ({stageLabel})
                              </span>
                            </div>
                            <span className="text-[11px] text-[#64748B] tabular-nums shrink-0">
                              {stage.steps.length} {stage.steps.length === 1 ? 'step' : 'steps'}
                            </span>
                          </button>

                          {isExpanded && (
                            <div className="p-3 space-y-2">
                              {stage.steps.length === 0 ? (
                                <div className="text-[11px] text-[#64748B] italic px-1">
                                  Empty stage (no steps yet)
                                </div>
                              ) : (
                                stage.steps.map((step) => {
                                  const cmd = generateStepCommandPreview(step).command;
                                  return (
                                    <div
                                      key={step.id}
                                      className="p-2.5 rounded-md border border-[#DCE4EC] bg-[#F4F7FA] space-y-1"
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                                          <span className="text-xs font-medium text-[#0C3346] truncate">
                                            {step.name}
                                          </span>
                                        </div>
                                        <div className="flex items-center gap-2 shrink-0 text-[10px] font-mono text-[#64748B]">
                                          {step.envVariables.length > 0 && (
                                            <span className="text-amber-700">
                                              {step.envVariables.length} env var(s)
                                            </span>
                                          )}
                                          <span>{step.type}</span>
                                        </div>
                                      </div>
                                      {cmd && (
                                        <div className="text-[11px] font-mono text-[#64748B] truncate pl-5">
                                          {cmd}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {existingStageCount > 0 && (
                  <div className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] p-3.5 space-y-2">
                    <div className="text-xs font-semibold text-[#0C3346]">
                      Import Behavior ({existingStageCount} existing stage{existingStageCount === 1 ? '' : 's'} in {branchName})
                    </div>
                    <div className="flex flex-wrap gap-3 text-xs">
                      <label className="flex items-center gap-2 text-[#0F2433] cursor-pointer">
                        <input
                          type="radio"
                          name="importMode"
                          checked={importMode === 'append'}
                          onChange={() => setImportMode('append')}
                        />
                        <span>Append stages to current branch pipeline</span>
                      </label>
                      <label className="flex items-center gap-2 text-[#0F2433] cursor-pointer">
                        <input
                          type="radio"
                          name="importMode"
                          checked={importMode === 'replace'}
                          onChange={() => setImportMode('replace')}
                        />
                        <span>Replace current branch stages with template</span>
                      </label>
                    </div>
                  </div>
                )}

                <div className="text-[11px] text-[#64748B] bg-[#F4F7FA] border border-[#DCE4EC] rounded-md px-3 py-2">
                  Importing creates an independent copy for <span className="font-mono text-[#0C3346]">{branchName}</span>. Customizing steps or variables here will not affect other branches or the source template.
                </div>
              </>
            ) : (
              <div className="py-12 text-center text-xs text-[#64748B]">
                Select a Stage Template folder on the left to preview its stages and steps.
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between gap-3">
          {onOpenTemplateLibrary ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenTemplateLibrary();
              }}
              className="text-xs font-medium text-[#0C3346] hover:underline cursor-pointer"
            >
              Manage Stage Template Library →
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImport}
              disabled={!selectedTemplate || selectedTemplate.stages.length === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                Import{' '}
                {selectedTemplate
                  ? `(${selectedTemplate.stages.length} Stage${selectedTemplate.stages.length === 1 ? '' : 's'})`
                  : 'Template'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
