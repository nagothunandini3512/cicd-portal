import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  Folder,
  FolderOpen,
  Layers,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { ApplicationType, InfraProvider, PipelineStage, StageTemplate } from '../types/cicd';
import { STAGE_METADATA } from '../data/stepCatalog';
import {
  cloneStagesForImport,
  getTemplateTotalSteps,
  TemplateResolutionContext,
} from '../data/stageTemplates';
import {
  ALLOWED_TERRAFORM_STAGE_TYPES,
  DISALLOWED_TERRAFORM_STEP_TYPES,
} from '../utils/terraformVars';

function templateScopeLabel(tpl: StageTemplate): string {
  const appType = tpl.applicationType || 'WebApplication';
  if (appType === 'Infrastructure') {
    return `Infra · ${tpl.infraProvider || 'Terraform'}`;
  }
  if (appType === 'LLMApplication') return 'LLM App';
  if (appType === 'MLApplication') return 'ML App';
  return 'Web App';
}

interface AddStageChoiceModalProps {
  isOpen: boolean;
  stageTemplates: StageTemplate[];
  resolutionContext: TemplateResolutionContext;
  applicationType?: ApplicationType;
  infraProvider?: InfraProvider;
  isParallel?: boolean;
  onClose: () => void;
  onChooseCreateNew: () => void;
  onImportStagesFromTemplate: (stages: PipelineStage[], template: StageTemplate) => void;
  onOpenTemplateLibrary?: () => void;
}

export const AddStageChoiceModal: React.FC<AddStageChoiceModalProps> = ({
  isOpen,
  stageTemplates,
  resolutionContext,
  applicationType,
  infraProvider = 'Terraform',
  isParallel,
  onClose,
  onChooseCreateNew,
  onImportStagesFromTemplate,
  onOpenTemplateLibrary,
}) => {
  const [view, setView] = useState<'choice' | 'templates'>('choice');
  const [search, setSearch] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'matching' | 'all'>('matching');
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');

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
      const aAppMatch = applicationType
        ? (a.applicationType || 'WebApplication') === applicationType
          ? 1
          : 0
        : 0;
      const bAppMatch = applicationType
        ? (b.applicationType || 'WebApplication') === applicationType
          ? 1
          : 0
        : 0;
      if (aAppMatch !== bAppMatch) return bAppMatch - aAppMatch;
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
      setView('choice');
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
    }
  }, [isOpen, compatibleTemplates, matchingTemplates, applicationType, infraProvider]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sortedTemplates;
    return sortedTemplates.filter((t) => {
      const matchesStages = (t.stages || []).some(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.steps.some((st) => st.name.toLowerCase().includes(q))
      );
      return (
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        templateScopeLabel(t).toLowerCase().includes(q) ||
        matchesStages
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

  if (!isOpen) return null;

  const handleConfirmTemplate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTemplate || selectedTemplate.stages.length === 0) return;
    const cloned = cloneStagesForImport(selectedTemplate);
    onImportStagesFromTemplate(cloned, selectedTemplate);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4">
      {view === 'choice' ? (
        <div className="w-full max-w-xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden flex flex-col">
          <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-[#0C3346]">
                {isParallel ? 'Add Parallel Stage' : 'Add Stage to Pipeline'}
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                Create a new stage of any type or import stages from a saved Stage Template folder.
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

          <div className="p-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <button
              type="button"
              onClick={() => {
                onClose();
                onChooseCreateNew();
              }}
              className="p-5 rounded-xl border border-[#CBD5E1] bg-[#F4F7FA] hover:border-[#0C3346] hover:bg-[#EDF2F7] text-left transition-all cursor-pointer flex flex-col justify-between gap-4 group"
            >
              <div className="space-y-2.5">
                <div className="w-10 h-10 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center">
                  <Layers className="w-5 h-5 text-[#0C3346]" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-[#0C3346] group-hover:text-[#0C3346] transition-colors">
                    1. Create New Stage
                  </h3>
                  <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                    {applicationType === 'Infrastructure'
                      ? infraProvider === 'CloudFormation'
                        ? 'Choose a CloudFormation stage type (Source Control, Validate, Package, IaC Security, Change Set, Approval, Deploy, etc.) and configure steps.'
                        : 'Choose a Terraform stage type (Source Control, Format, Validate, IaC Security, Plan, Approval, Apply, Destroy, etc.) and configure steps.'
                      : 'Choose a stage type (Build, Security, Containerization, Deployment, etc.) and configure steps manually.'}
                  </p>
                </div>
              </div>
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F2433] group-hover:text-[#0C3346]">
                <Plus className="w-3.5 h-3.5" />
                <span>Create Empty Stage</span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setView('templates')}
              className="p-5 rounded-xl border border-[#CBD5E1] bg-[#F4F7FA] hover:border-emerald-200 hover:bg-[#EDF2F7] text-left transition-all cursor-pointer flex flex-col justify-between gap-4 group"
            >
              <div className="space-y-2.5">
                <div className="w-10 h-10 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center">
                  <FolderOpen className="w-5 h-5 text-emerald-700" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-[#0C3346] group-hover:text-emerald-700 transition-colors">
                    2. Import Stage Template
                  </h3>
                  <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                    Browse saved Stage Template folders ({compatibleTemplates.length} available) and import preconfigured stages & steps.
                  </p>
                </div>
              </div>
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F2433] group-hover:text-emerald-700">
                <Sparkles className="w-3.5 h-3.5" />
                <span>Browse Stage Templates</span>
              </div>
            </button>
          </div>

          <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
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
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <form
          onSubmit={handleConfirmTemplate}
          className="w-full max-w-4xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        >
          <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setView('choice')}
                className="p-1.5 rounded-md border border-[#CBD5E1] bg-white text-[#475569] hover:text-[#0C3346] cursor-pointer"
                title="Back"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
              <div>
                <h2 className="text-base font-semibold text-[#0C3346]">
                  Import Stage Template for{' '}
                  <span className="font-mono text-[#0C3346]">{resolutionContext.branchName}</span>
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Select a folder to preview its stages and steps before importing an independent copy.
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

          <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
            <div className="lg:col-span-5 border-b lg:border-b-0 lg:border-r border-[#DCE4EC] bg-[#F4F7FA] p-4 flex flex-col gap-3 overflow-y-auto">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search templates, stages, steps..."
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
                  <div className="py-8 text-center text-xs text-[#64748B]">
                    No stage templates match your filter.
                  </div>
                ) : (
                  filteredTemplates.map((tpl) => {
                    const active = selectedTemplate?.id === tpl.id;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => setSelectedTemplateId(tpl.id)}
                        className={`w-full text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                          active
                            ? 'border-[#0C3346] bg-[#EBF2F7]'
                            : 'border-[#CBD5E1] bg-white hover:border-[#9EB5C9]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0C3346] truncate">
                            {active ? (
                              <FolderOpen className="w-3.5 h-3.5 text-[#0C3346] shrink-0" />
                            ) : (
                              <Folder className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                            )}
                            <span className="truncate">{tpl.name}</span>
                          </span>
                          <span className="text-[11px] font-mono text-[#0C3346] shrink-0">
                            {tpl.stages.length} stages
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 mt-1">
                          <span
                            className={`text-[10px] font-mono ${
                              tpl.applicationType === 'Infrastructure'
                                ? 'text-emerald-700'
                                : 'text-[#64748B]'
                            }`}
                          >
                            {templateScopeLabel(tpl)}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#475569] mt-1 line-clamp-2">
                          {tpl.description}
                        </p>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="lg:col-span-7 p-5 overflow-y-auto space-y-4">
              {selectedTemplate ? (
                <>
                  <div className="pb-3 border-b border-[#DCE4EC]">
                    <h3 className="text-sm font-semibold text-[#0C3346]">{selectedTemplate.name}</h3>
                    <p className="text-xs text-[#64748B] mt-0.5">{selectedTemplate.description}</p>
                    <div className="text-[11px] font-mono text-[#0C3346] mt-1.5">
                      {selectedTemplate.stages.length} stage(s) · {getTemplateTotalSteps(selectedTemplate)} step(s)
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    {selectedTemplate.stages.map((st, idx) => (
                      <div
                        key={st.id}
                        className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] p-3 space-y-2"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-[#0C3346]">
                            {idx + 1}. {st.name}{' '}
                            <span className="text-[#0C3346] font-normal">
                              ({STAGE_METADATA[st.type]?.label || st.type})
                            </span>
                          </span>
                          <span className="text-[11px] text-[#64748B]">
                            {st.steps.length} step(s)
                          </span>
                        </div>
                        {st.steps.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {st.steps.map((step) => (
                              <span
                                key={step.id}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[11px] text-[#0F2433]"
                              >
                                <CheckCircle2 className="w-3 h-3 text-emerald-700" />
                                <span>{step.name}</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="py-12 text-center text-xs text-[#64748B]">
                  Select a Stage Template folder on the left to preview its contents.
                </div>
              )}
            </div>
          </div>

          <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={() => setView('choice')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!selectedTemplate || selectedTemplate.stages.length === 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Import Stages from Template</span>
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
};
