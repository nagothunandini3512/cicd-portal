import React, { useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpCircle,
  BookmarkPlus,
  Box,
  Brain,
  CheckCircle2,
  CheckSquare,
  Cloud,
  Code2,
  Container,
  Copy,
  Cpu,
  Database,
  FileCheck2,
  GitBranch,
  GripHorizontal,
  Hammer,
  Layers,
  Package,
  PackageCheck,
  Pencil,
  Play,
  Plus,
  Rocket,
  Server,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';
import { STAGE_METADATA } from '../data/stepCatalog';
import { PipelineStage, PipelineStep, StageTemplate, StageType } from '../types/cicd';
import { StepCard } from './StepCard';

interface StageCardProps {
  stage: PipelineStage;
  stageIndex: number;
  totalStages: number;
  isSelected: boolean;
  selectedStepId: string | null;
  onSelectStage: () => void;
  onRenameStage: (newName: string) => void;
  onDuplicateStage: () => void;
  onDeleteStage: () => void;
  onMoveStage: (direction: -1 | 1) => void;
  onStageDragStart: (e: React.DragEvent) => void;
  onStageDragOver: (e: React.DragEvent) => void;
  onStageDrop: (e: React.DragEvent) => void;
  onSelectStep: (step: PipelineStep) => void;
  onAddStep: (parallelWithStepId?: string) => void;
  onDuplicateStep: (stepId: string) => void;
  onDeleteStep: (stepId: string) => void;
  onReorderSteps: (fromStepId: string, toStepId: string) => void;
  stageTemplates?: StageTemplate[];
  onUpgradeTemplate?: () => void;
  onSaveAsTemplate?: () => void;
}

function getStageBadgeInfo(type: StageType) {
  const label = `${STAGE_METADATA[type]?.label || type} Stage`;
  switch (type) {
    case 'Build':
      return { Icon: Hammer, label, accent: 'text-[#A3D42B]' };
    case 'Security':
      return { Icon: ShieldAlert, label, accent: 'text-amber-300' };
    case 'ArtifactManagement':
      return { Icon: Box, label, accent: 'text-sky-200' };
    case 'Containerization':
      return { Icon: Container, label, accent: 'text-cyan-200' };
    case 'Deployment':
      return { Icon: Rocket, label, accent: 'text-[#A3D42B]' };
    case 'Approval':
      return { Icon: CheckSquare, label, accent: 'text-amber-300' };
    case 'SourceControl':
      return { Icon: GitBranch, label, accent: 'text-sky-200' };
    case 'TerraformFormat':
      return { Icon: Code2, label, accent: 'text-[#A3D42B]' };
    case 'TerraformValidate':
      return { Icon: FileCheck2, label, accent: 'text-teal-200' };
    case 'TerraformPlan':
      return { Icon: Layers, label, accent: 'text-sky-200' };
    case 'TerraformApply':
      return { Icon: Play, label, accent: 'text-[#A3D42B]' };
    case 'TerraformDestroy':
      return { Icon: Trash2, label, accent: 'text-rose-300' };
    case 'CloudFormationValidate':
      return { Icon: FileCheck2, label, accent: 'text-amber-300' };
    case 'CloudFormationPackage':
      return { Icon: Package, label, accent: 'text-sky-200' };
    case 'CloudFormationChangeSet':
      return { Icon: Layers, label, accent: 'text-cyan-200' };
    case 'CloudFormationDeploy':
      return { Icon: Cloud, label, accent: 'text-[#A3D42B]' };
    case 'CloudFormationDelete':
      return { Icon: Trash2, label, accent: 'text-rose-300' };
    case 'InfrastructureProvisioning':
      return { Icon: Cpu, label, accent: 'text-[#A3D42B]' };
    case 'ConfigurationManagement':
      return { Icon: Layers, label, accent: 'text-cyan-200' };
    case 'InfrastructureSecurity':
      return { Icon: ShieldCheck, label, accent: 'text-amber-300' };
    case 'Validation':
      return { Icon: CheckCircle2, label, accent: 'text-teal-200' };
    case 'InfrastructureDeployment':
      return { Icon: Server, label, accent: 'text-sky-200' };
    case 'ModelAcquisition':
      return { Icon: Sparkles, label, accent: 'text-violet-200' };
    case 'ModelValidation':
      return { Icon: Activity, label, accent: 'text-teal-200' };
    case 'ModelPackaging':
      return { Icon: PackageCheck, label, accent: 'text-sky-200' };
    case 'ModelServing':
      return { Icon: Rocket, label, accent: 'text-[#A3D42B]' };
    case 'DataEngineering':
      return { Icon: Database, label, accent: 'text-sky-200' };
    case 'ModelTraining':
      return { Icon: Brain, label, accent: 'text-amber-300' };
    case 'ModelRegistry':
      return { Icon: PackageCheck, label, accent: 'text-sky-200' };
    case 'ModelDeployment':
      return { Icon: Rocket, label, accent: 'text-[#A3D42B]' };
    default:
      return { Icon: Wrench, label, accent: 'text-slate-200' };
  }
}

export const StageCard: React.FC<StageCardProps> = ({
  stage,
  stageIndex,
  totalStages,
  isSelected,
  selectedStepId,
  onSelectStage,
  onRenameStage,
  onDuplicateStage,
  onDeleteStage,
  onMoveStage,
  onStageDragStart,
  onStageDragOver,
  onStageDrop,
  onSelectStep,
  onAddStep,
  onDuplicateStep,
  onDeleteStep,
  onReorderSteps,
  stageTemplates = [],
  onUpgradeTemplate,
  onSaveAsTemplate,
}) => {
  const [draggedStepId, setDraggedStepId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(stage.name);
  const { Icon, label, accent } = getStageBadgeInfo(stage.type);
  const matchedTemplate = stage.templateRef
    ? stageTemplates.find((t) => t.id === stage.templateRef?.templateId)
    : undefined;
  const hasTemplateUpdate = false;

  // Group steps sequentially or into parallel blocks
  const stepBlocks: Array<{ parallel: boolean; steps: PipelineStep[] }> = [];
  const seenGroups = new Set<string>();

  stage.steps.forEach((step) => {
    if (step.parallelGroupId) {
      if (seenGroups.has(step.parallelGroupId)) return;
      seenGroups.add(step.parallelGroupId);
      stepBlocks.push({
        parallel: true,
        steps: stage.steps.filter((s) => s.parallelGroupId === step.parallelGroupId),
      });
    } else {
      stepBlocks.push({ parallel: false, steps: [step] });
    }
  });

  const commitRename = () => {
    setEditingName(false);
    if (nameDraft.trim() && nameDraft.trim() !== stage.name) {
      onRenameStage(nameDraft.trim());
    } else {
      setNameDraft(stage.name);
    }
  };

  return (
    <div
      draggable
      onDragStart={onStageDragStart}
      onDragOver={onStageDragOver}
      onDrop={onStageDrop}
      onClick={onSelectStage}
      className={`w-[328px] shrink-0 rounded-xl border transition-all flex flex-col bg-white shadow-sm ${
        isSelected
          ? 'border-[#64A70B] ring-2 ring-[#64A70B]/25'
          : 'border-[#DCE4EC] hover:border-[#9EB5C9]'
      }`}
    >
      {/* Sify Navy Stage Header matching Screenshot 1 right-side cards */}
      <div className="px-4 py-3 border-b border-[#16445B] bg-[#0C3346] rounded-t-xl flex items-start justify-between gap-2 text-white">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[11px] font-medium mb-0.5">
            <span
              className="text-[#8DB0C2] hover:text-white cursor-grab active:cursor-grabbing"
              title="Drag stage to reorder"
            >
              <GripHorizontal className="w-3.5 h-3.5" />
            </span>
            <Icon className={`w-3.5 h-3.5 ${accent}`} />
            <span className={accent}>{label}</span>
            {stage.conditionalExecution.conditionType !== 'OnSuccess' && (
              <>
                <span className="text-[#6A8EA2]" aria-hidden="true">·</span>
                <span className="text-amber-300">{stage.conditionalExecution.conditionType}</span>
              </>
            )}
          </div>

          {editingName ? (
            <input
              type="text"
              value={nameDraft}
              autoFocus
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') {
                  setNameDraft(stage.name);
                  setEditingName(false);
                }
              }}
              className="w-full px-2 py-0.5 rounded bg-[#082433] border border-[#A3D42B] text-sm font-semibold text-white focus:outline-none"
            />
          ) : (
            <div className="flex items-center gap-1.5 group/title">
              <h3 className="text-sm font-semibold text-white truncate">{stage.name}</h3>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setNameDraft(stage.name);
                  setEditingName(true);
                }}
                className="opacity-0 group-hover/title:opacity-100 p-0.5 text-[#98BACB] hover:text-white transition-opacity"
                title="Rename stage"
              >
                <Pencil className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {stageIndex > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMoveStage(-1);
              }}
              className="p-1 rounded text-[#98BACB] hover:text-white hover:bg-[#154A66]"
              title="Move stage left"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
          )}
          {stageIndex < totalStages - 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMoveStage(1);
              }}
              className="p-1 rounded text-[#98BACB] hover:text-white hover:bg-[#154A66]"
              title="Move stage right"
            >
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
          {onSaveAsTemplate && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSaveAsTemplate();
              }}
              className="p-1 rounded text-[#98BACB] hover:text-[#A3D42B] hover:bg-[#154A66]"
              title="Save as Stage Template"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDuplicateStage();
            }}
            className="p-1 rounded text-[#98BACB] hover:text-white hover:bg-[#154A66]"
            title="Duplicate stage"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectStage();
            }}
            className="p-1 rounded text-[#98BACB] hover:text-white hover:bg-[#154A66]"
            title="Configure stage"
          >
            <Settings2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDeleteStage();
            }}
            className="p-1 rounded text-[#98BACB] hover:text-rose-300 hover:bg-[#154A66]"
            title="Delete stage"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Stage Sub-meta */}
      <div className="px-4 py-1.5 border-b border-[#E2E8F0] bg-[#F8FAFC] text-[11px] text-[#64748B] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-mono truncate">{stage.identifier}</span>
          {stage.templateRef && (
            <span className="text-[10px] font-mono text-[#5A9E0C] font-semibold shrink-0">
              · tpl v{stage.templateRef.templateVersion}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {hasTemplateUpdate && matchedTemplate && onUpgradeTemplate && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onUpgradeTemplate();
              }}
              className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 hover:text-amber-800 cursor-pointer"
              title={`Upgrade stage from Template`}
            >
              <ArrowUpCircle className="w-3 h-3" />
              <span>Update Stage</span>
            </button>
          )}
          <span className="tabular-nums font-medium">{stage.steps.length} step(s)</span>
        </div>
        {stage.tags && stage.tags.length > 0 && (
          <div className="w-full flex flex-wrap gap-1 pt-0.5">
            {stage.tags.map((tag) => (
              <span
                key={tag}
                className="px-1.5 py-0.5 rounded bg-[#EBF2F7] border border-[#CBD8E4] text-[10px] font-mono text-[#0C3346]"
              >
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Steps Flow */}
      <div className="p-3.5 space-y-2.5">
        {stepBlocks.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#CBD5E1] py-5 px-3 text-center">
            <p className="text-xs text-[#64748B]">
              No steps yet. Add a {STAGE_METADATA[stage.type]?.label.toLowerCase()} step below.
            </p>
          </div>
        ) : (
          stepBlocks.map((block, bIdx) => (
            <React.Fragment key={bIdx}>
              {bIdx > 0 && (
                <div className="flex justify-center">
                  <div className="w-px h-3 bg-[#CBD5E1]" />
                </div>
              )}

              {block.parallel ? (
                <div className="rounded-lg border border-dashed border-[#B8C7D6] bg-[#F4F7FA] p-2 space-y-2">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-[10px] font-semibold text-[#0C3346]">
                      Parallel Execution ({block.steps.length})
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onAddStep(block.steps[0].id);
                      }}
                      className="text-[10px] font-medium text-[#64748B] hover:text-[#0C3346]"
                    >
                      + Parallel Step
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-2">
                    {block.steps.map((s) => (
                      <StepCard
                        key={s.id}
                        step={s}
                        selected={selectedStepId === s.id}
                        onSelect={() => onSelectStep(s)}
                        onDuplicate={() => onDuplicateStep(s.id)}
                        onDelete={() => onDeleteStep(s.id)}
                        onDragStart={(e) => {
                          setDraggedStepId(s.id);
                          e.dataTransfer.setData('application/x-step-id', s.id);
                        }}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          const sourceId =
                            draggedStepId || e.dataTransfer.getData('application/x-step-id');
                          if (sourceId && sourceId !== s.id) {
                            onReorderSteps(sourceId, s.id);
                          }
                          setDraggedStepId(null);
                        }}
                      />
                    ))}
                  </div>
                </div>
              ) : (
                <div className="relative group/stepwrap">
                  <StepCard
                    step={block.steps[0]}
                    selected={selectedStepId === block.steps[0].id}
                    onSelect={() => onSelectStep(block.steps[0])}
                    onDuplicate={() => onDuplicateStep(block.steps[0].id)}
                    onDelete={() => onDeleteStep(block.steps[0].id)}
                    onDragStart={(e) => {
                      setDraggedStepId(block.steps[0].id);
                      e.dataTransfer.setData('application/x-step-id', block.steps[0].id);
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const sourceId =
                        draggedStepId || e.dataTransfer.getData('application/x-step-id');
                      if (sourceId && sourceId !== block.steps[0].id) {
                        onReorderSteps(sourceId, block.steps[0].id);
                      }
                      setDraggedStepId(null);
                    }}
                  />
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onAddStep(block.steps[0].id);
                    }}
                    className="opacity-0 group-hover/stepwrap:opacity-100 mt-1 text-[10px] text-[#64748B] hover:text-[#0C3346] transition-opacity flex items-center gap-1 mx-auto"
                  >
                    <Plus className="w-2.5 h-2.5" />
                    <span>Run step in parallel</span>
                  </button>
                </div>
              )}
            </React.Fragment>
          ))
        )}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onAddStep();
          }}
          className="w-full py-2 rounded-md border border-dashed border-[#B8C7D6] hover:border-[#0C3346] hover:bg-[#EBF2F7] text-xs font-semibold text-[#475569] hover:text-[#0C3346] transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5 text-[#64A70B]" />
          <span>Add Step</span>
        </button>
      </div>
    </div>
  );
};
