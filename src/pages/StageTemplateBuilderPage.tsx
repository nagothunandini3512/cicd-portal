import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  FolderOpen,
  Layers,
  Pencil,
  PlugZap,
  Plus,
  Save,
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { PipelineCanvas } from '../components/PipelineCanvas';
import { ConfigurationDrawer } from '../components/ConfigurationDrawer';
import { AddStageModal } from '../components/AddStageModal';
import { StepPaletteModal } from '../components/StepPaletteModal';
import {
  ContextualResourceModal,
  ContextualResourceTab,
} from '../components/ContextualResourceModal';
import { useApp } from '../context/AppContext';
import { createEmptyStage, createStepFromCatalog } from '../data/stepCatalog';
import {
  ApplicationType,
  InfraProvider,
  PipelineStage,
  PipelineStep,
  StageTemplate,
  StageType,
  StepType,
} from '../types/cicd';
import { createId, formatRelativeTime } from '../utils/formatters';

export const StageTemplateBuilderPage: React.FC = () => {
  const { templateId } = useParams<{ templateId: string }>();
  const navigate = useNavigate();
  const { state, activeProject, upsertStageTemplate, addToast } = useApp();

  const sourceTemplate = (state.stageTemplates || []).find((t) => t.id === templateId) || null;

  const [draft, setDraft] = useState<StageTemplate | null>(() =>
    sourceTemplate ? JSON.parse(JSON.stringify(sourceTemplate)) : null
  );
  const [dirty, setDirty] = useState(false);
  const [editingHeader, setEditingHeader] = useState(false);

  // Canvas & Drawer selection state
  const [drawerMode, setDrawerMode] = useState<'stage' | 'step' | null>(null);
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);

  // Modals
  const [addStageModal, setAddStageModal] = useState<{
    open: boolean;
    parallelTargetId?: string;
  }>({ open: false });
  const [addStepModal, setAddStepModal] = useState<{
    open: boolean;
    stageId: string;
    parallelWithStepId?: string;
  }>({ open: false, stageId: '' });
  const [resourceModal, setResourceModal] = useState<{
    open: boolean;
    tab: ContextualResourceTab;
  }>({ open: false, tab: 'connectors' });

  useEffect(() => {
    if (sourceTemplate && (!draft || sourceTemplate.id !== draft.id)) {
      setDraft(JSON.parse(JSON.stringify(sourceTemplate)));
      setDirty(false);
      setDrawerMode(null);
      setSelectedStageId(null);
      setSelectedStepId(null);
    }
  }, [sourceTemplate, draft]);

  if (!sourceTemplate || !draft) {
    return (
      <Layout
        breadcrumbs={[
          { label: activeProject.orgName, to: '/' },
          { label: activeProject.name, to: '/' },
          { label: 'Stage Template Library', to: '/stage-templates' },
          { label: 'Not Found' },
        ]}
      >
        <div className="p-10 text-center space-y-3">
          <p className="text-sm text-[#64748B]">Stage Template folder was not found.</p>
          <button
            type="button"
            onClick={() => navigate('/stage-templates')}
            className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
          >
            Back to Stage Template Library
          </button>
        </div>
      </Layout>
    );
  }

  const updateDraft = (updater: (prev: StageTemplate) => StageTemplate) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    setDirty(true);
  };

  const updateStages = (updater: (prevStages: PipelineStage[]) => PipelineStage[]) => {
    updateDraft((prev) => ({
      ...prev,
      stages: updater(prev.stages || []),
    }));
  };

  const handleSaveTemplate = () => {
    if (!draft.name.trim()) {
      addToast({
        type: 'error',
        title: 'Template Name Required',
        description: 'Enter a name for this Stage Template folder before saving.',
      });
      return;
    }
    const saved = upsertStageTemplate(draft);
    setDraft(JSON.parse(JSON.stringify(saved)));
    setDirty(false);
  };

  const handleAddStage = (params: {
    type: StageType;
    name: string;
    identifier: string;
    description: string;
    tags: string[];
  }) => {
    const { parallelTargetId } = addStageModal;
    let createdStageId = '';

    updateStages((prevStages) => {
      let nextStages = [...prevStages];
      let pGroupId: string | undefined;

      if (parallelTargetId) {
        const target = nextStages.find(
          (s) => s.id === parallelTargetId || s.parallelGroupId === parallelTargetId
        );
        if (target) {
          pGroupId = target.parallelGroupId || createId('pstage');
          nextStages = nextStages.map((s) =>
            s.id === target.id
              ? { ...s, parallelGroupId: pGroupId, executionStrategy: 'Parallel' }
              : s
          );
        }
      }

      const newStage = createEmptyStage(
        params.type,
        params.name,
        params.identifier,
        params.description,
        pGroupId,
        params.tags
      );
      createdStageId = newStage.id;
      nextStages.push(newStage);
      return nextStages;
    });

    setSelectedStageId(createdStageId);
    setSelectedStepId(null);
    setDrawerMode('stage');
  };

  const handleRenameStage = (stageId: string, newName: string) => {
    updateStages((prev) => prev.map((s) => (s.id === stageId ? { ...s, name: newName } : s)));
  };

  const handleDuplicateStage = (stageId: string) => {
    updateStages((prev) => {
      const idx = prev.findIndex((s) => s.id === stageId);
      if (idx < 0) return prev;
      const source = prev[idx];
      const clonedStage: PipelineStage = {
        ...JSON.parse(JSON.stringify(source)),
        id: createId('stage'),
        name: `${source.name} (Copy)`,
        identifier: `${source.identifier}_copy_${Math.random().toString(36).slice(2, 5)}`,
        parallelGroupId: undefined,
        steps: source.steps.map((st) => ({
          ...JSON.parse(JSON.stringify(st)),
          id: createId('step'),
          identifier: `${st.identifier}_copy_${Math.random().toString(36).slice(2, 5)}`,
        })),
      };
      const next = [...prev];
      next.splice(idx + 1, 0, clonedStage);
      return next;
    });
  };

  const handleDeleteStage = (stageId: string) => {
    updateStages((prev) => prev.filter((s) => s.id !== stageId));
    if (selectedStageId === stageId) {
      setDrawerMode(null);
      setSelectedStageId(null);
      setSelectedStepId(null);
    }
  };

  const handleMoveStage = (stageId: string, dir: -1 | 1) => {
    updateStages((prev) => {
      const idx = prev.findIndex((s) => s.id === stageId);
      const targetIdx = idx + dir;
      if (idx < 0 || targetIdx < 0 || targetIdx >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[targetIdx]] = [next[targetIdx], next[idx]];
      return next;
    });
  };

  const handleReorderStages = (fromStageId: string, toStageId: string) => {
    updateStages((prev) => {
      const next = [...prev];
      const fromIdx = next.findIndex((s) => s.id === fromStageId);
      const toIdx = next.findIndex((s) => s.id === toStageId);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return prev;
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  };

  const handleAddStep = (stepType: StepType) => {
    const { stageId, parallelWithStepId } = addStepModal;
    const newStep = createStepFromCatalog(stepType);
    updateStages((prev) =>
      prev.map((st) => {
        if (st.id !== stageId) return st;
        let steps = [...st.steps];
        if (parallelWithStepId) {
          const target = steps.find((s) => s.id === parallelWithStepId);
          const pgId = target?.parallelGroupId || createId('pstep');
          steps = steps.map((s) =>
            s.id === parallelWithStepId ? { ...s, parallelGroupId: pgId } : s
          );
          newStep.parallelGroupId = pgId;
        }
        steps.push(newStep);
        return { ...st, steps };
      })
    );
    setAddStepModal({ open: false, stageId: '' });
    setSelectedStageId(stageId);
    setSelectedStepId(newStep.id);
    setDrawerMode('step');
  };

  const handleDuplicateStep = (stageId: string, stepId: string) => {
    updateStages((prev) =>
      prev.map((st) => {
        if (st.id !== stageId) return st;
        const idx = st.steps.findIndex((s) => s.id === stepId);
        if (idx < 0) return st;
        const source = st.steps[idx];
        const copy: PipelineStep = {
          ...JSON.parse(JSON.stringify(source)),
          id: createId('step'),
          name: `${source.name} (Copy)`,
          identifier: `${source.identifier}_copy_${Math.random().toString(36).slice(2, 5)}`,
          parallelGroupId: undefined,
        };
        const steps = [...st.steps];
        steps.splice(idx + 1, 0, copy);
        return { ...st, steps };
      })
    );
  };

  const handleDeleteStep = (stageId: string, stepId: string) => {
    updateStages((prev) =>
      prev.map((st) =>
        st.id === stageId ? { ...st, steps: st.steps.filter((s) => s.id !== stepId) } : st
      )
    );
    if (selectedStepId === stepId) {
      setDrawerMode(null);
      setSelectedStepId(null);
    }
  };

  const handleReorderSteps = (stageId: string, fromStepId: string, toStepId: string) => {
    updateStages((prev) =>
      prev.map((st) => {
        if (st.id !== stageId) return st;
        const list = [...st.steps];
        const fromIdx = list.findIndex((s) => s.id === fromStepId);
        const toIdx = list.findIndex((s) => s.id === toStepId);
        if (fromIdx < 0 || toIdx < 0) return st;
        const [moved] = list.splice(fromIdx, 1);
        list.splice(toIdx, 0, moved);
        return { ...st, steps: list };
      })
    );
  };

  const activeStage = draft.stages.find((s) => s.id === selectedStageId) || null;
  const activeStep = activeStage?.steps.find((s) => s.id === selectedStepId) || null;
  const stepModalStageType: StageType =
    draft.stages.find((s) => s.id === addStepModal.stageId)?.type || 'Build';
  const totalSteps = draft.stages.reduce((acc, s) => acc + s.steps.length, 0);

  return (
    <Layout
      noPadding
      breadcrumbs={[
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Stage Template Library', to: '/stage-templates' },
        { label: draft.name },
      ]}
      headerActions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/stage-templates')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-[#0C3346]" />
            <span>Back to Library</span>
          </button>

          <span className="hidden xl:inline-flex items-center gap-1.5 text-[11px] text-[#64748B] mr-1">
            {dirty ? (
              <span className="text-amber-700">Unsaved changes</span>
            ) : (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                <span>Saved {formatRelativeTime(draft.updatedAt)}</span>
              </>
            )}
          </span>

          <button
            type="button"
            onClick={() => setResourceModal({ open: true, tab: 'connectors' })}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer whitespace-nowrap"
          >
            <PlugZap className="w-3.5 h-3.5 text-[#0C3346]" />
            <span>Resources</span>
          </button>

          <button
            type="button"
            onClick={() => setAddStageModal({ open: true })}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5 text-[#0C3346]" />
            <span>Add Stage</span>
          </button>

          <button
            type="button"
            onClick={handleSaveTemplate}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save Template</span>
          </button>
        </div>
      }
    >
      {/* Folder Builder Sub-Header */}
      <div className="px-6 py-3 border-b border-[#DCE4EC] bg-white flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div className="w-9 h-9 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center shrink-0 mt-0.5">
            <FolderOpen className="w-4 h-4 text-[#0C3346]" />
          </div>

          {editingHeader ? (
            <div className="flex-1 max-w-xl space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) =>
                    updateDraft((prev) => ({ ...prev, name: e.target.value }))
                  }
                  className="px-2.5 py-1 rounded bg-[#F4F7FA] border border-[#0C3346] text-sm font-semibold text-[#0C3346] focus:outline-none w-72"
                  placeholder="Template Name"
                />
                <button
                  type="button"
                  onClick={() => setEditingHeader(false)}
                  className="px-2.5 py-1 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-xs text-[#0C3346] hover:text-[#0C3346] cursor-pointer"
                >
                  Done
                </button>
              </div>
              <input
                type="text"
                value={draft.description}
                onChange={(e) =>
                  updateDraft((prev) => ({ ...prev, description: e.target.value }))
                }
                className="w-full px-2.5 py-1 rounded bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] text-xs text-[#0F2433] focus:outline-none"
                placeholder="Template description..."
              />
            </div>
          ) : (
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-bold text-[#0C3346] truncate">{draft.name}</h1>
                <button
                  type="button"
                  onClick={() => setEditingHeader(true)}
                  className="p-1 rounded text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
                  title="Edit template name and description"
                >
                  <Pencil className="w-3 h-3" />
                </button>
              </div>
              <p className="text-xs text-[#64748B] truncate">
                {draft.description || 'Stage Template Folder — add and configure reusable stages below.'}
              </p>
            </div>
          )}
        </div>

        {/* Folder Contents Summary & Workload Scope */}
        <div className="flex flex-wrap items-center gap-2.5 text-[11px] font-mono text-[#64748B]">
          <div className="flex items-center gap-1.5">
            <select
              aria-label="Template Workload Type"
              value={draft.applicationType || 'WebApplication'}
              onChange={(e) => {
                const nextType = e.target.value as ApplicationType;
                updateDraft((prev) => ({
                  ...prev,
                  applicationType: nextType,
                  infraProvider:
                    nextType === 'Infrastructure' ? prev.infraProvider || 'Terraform' : undefined,
                }));
              }}
              className="px-2 py-1 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-xs font-sans text-[#0F2433] focus:outline-none focus:border-[#0C3346]"
            >
              <option value="WebApplication">Web Application</option>
              <option value="Infrastructure">Infrastructure</option>
              <option value="LLMApplication">LLM Application</option>
              <option value="MLApplication">ML Application</option>
            </select>

            {draft.applicationType === 'Infrastructure' && (
              <select
                aria-label="Template IaC Engine"
                value={draft.infraProvider || 'Terraform'}
                onChange={(e) =>
                  updateDraft((prev) => ({
                    ...prev,
                    infraProvider: e.target.value as InfraProvider,
                  }))
                }
                className="px-2 py-1 rounded bg-white border border-emerald-200 text-xs font-sans text-emerald-700 focus:outline-none focus:border-[#0C3346]"
              >
                <option value="Terraform">Terraform (HCL)</option>
                <option value="CloudFormation">CloudFormation</option>
              </select>
            )}
          </div>

          <span>·</span>
          <span className="inline-flex items-center gap-1 text-[#0C3346]">
            <Layers className="w-3.5 h-3.5" />
            <span>
              {draft.stages.length} {draft.stages.length === 1 ? 'Stage' : 'Stages'}
            </span>
          </span>
          <span>·</span>
          <span>
            {totalSteps} {totalSteps === 1 ? 'Step' : 'Steps'}
          </span>
          {draft.stages.length > 0 && (
            <>
              <span className="hidden md:inline">·</span>
              <div className="hidden md:flex items-center gap-1.5">
                {draft.stages.map((st) => (
                  <span
                    key={st.id}
                    className="px-2 py-0.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[#0F2433]"
                  >
                    {st.name} ({st.steps.length})
                  </span>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Visual Stage & Step Canvas + Existing Configuration Drawer */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <PipelineCanvas
          stagesOverride={draft.stages}
          emptyTitle="Empty Stage Template Folder"
          emptyDescription={
            draft.applicationType === 'Infrastructure'
              ? (draft.infraProvider || 'Terraform') === 'CloudFormation'
                ? 'Add AWS CloudFormation stages (Source Control, Validate, Package, IaC Security, Change Set, Approval, Deploy, Delete) and configure their steps inside this template.'
                : 'Add Terraform stages (Source Control, Format, Validate, IaC Security, Plan, Approval, Apply, Destroy) and configure their steps inside this template.'
              : 'Add any combination of stages (Build, Security, Artifact Management, Containerization, Deployment, Approval, Custom) and configure their steps inside this template.'
          }
          addStageLabel="Add Stage"
          selectedStageId={selectedStageId}
          selectedStepId={selectedStepId}
          onSelectStage={(stage) => {
            setSelectedStageId(stage.id);
            setSelectedStepId(null);
            setDrawerMode('stage');
          }}
          onSelectStep={(stage, step) => {
            setSelectedStageId(stage.id);
            setSelectedStepId(step.id);
            setDrawerMode('step');
          }}
          onOpenAddStage={(parallelTargetId) =>
            setAddStageModal({ open: true, parallelTargetId })
          }
          onRenameStage={handleRenameStage}
          onDuplicateStage={handleDuplicateStage}
          onDeleteStage={handleDeleteStage}
          onMoveStage={handleMoveStage}
          onReorderStages={handleReorderStages}
          onOpenAddStep={(stageId, parallelWithStepId) =>
            setAddStepModal({ open: true, stageId, parallelWithStepId })
          }
          onDuplicateStep={handleDuplicateStep}
          onDeleteStep={handleDeleteStep}
          onReorderSteps={handleReorderSteps}
        />

        <ConfigurationDrawer
          mode={drawerMode}
          stage={activeStage}
          step={activeStep}
          stages={draft.stages}
          onClose={() => {
            setDrawerMode(null);
            setSelectedStepId(null);
          }}
          onOpenResources={(tab) => setResourceModal({ open: true, tab })}
          onSaveStage={(updatedStage) => {
            updateStages((prev) =>
              prev.map((s) => (s.id === updatedStage.id ? updatedStage : s))
            );
            addToast({
              type: 'success',
              title: 'Stage Updated',
              description: `${updatedStage.name} updated in template draft.`,
            });
          }}
          onSaveStep={(stageId, updatedStep) => {
            updateStages((prev) =>
              prev.map((st) =>
                st.id === stageId
                  ? {
                      ...st,
                      steps: st.steps.map((s) => (s.id === updatedStep.id ? updatedStep : s)),
                    }
                  : st
              )
            );
            addToast({
              type: 'success',
              title: 'Step Updated',
              description: `${updatedStep.name} updated in template draft.`,
            });
          }}
        />
      </div>

      {/* Stage Selection Modal */}
      <AddStageModal
        isOpen={addStageModal.open}
        applicationType={draft.applicationType}
        infraProvider={draft.infraProvider || 'Terraform'}
        isParallel={Boolean(addStageModal.parallelTargetId)}
        onClose={() => setAddStageModal({ open: false })}
        onAddStage={handleAddStage}
      />

      {/* Step Selection Modal */}
      <StepPaletteModal
        isOpen={addStepModal.open}
        applicationType={draft.applicationType}
        infraProvider={draft.infraProvider || 'Terraform'}
        stageType={stepModalStageType}
        isParallel={Boolean(addStepModal.parallelWithStepId)}
        onClose={() => setAddStepModal({ open: false, stageId: '' })}
        onSelectStep={handleAddStep}
      />

      {/* Connectors / Secrets / Infra Modal */}
      <ContextualResourceModal
        isOpen={resourceModal.open}
        initialTab={resourceModal.tab}
        onClose={() => setResourceModal({ open: false, tab: 'connectors' })}
      />
    </Layout>
  );
};
