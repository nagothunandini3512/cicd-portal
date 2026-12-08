import React from 'react';
import {
  Box,
  Brain,
  CheckCircle2,
  CheckSquare,
  Cloud,
  Code2,
  Container,
  Copy,
  Cpu,
  GitBranch,
  GripVertical,
  Hammer,
  Layers,
  Rocket,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { PipelineStep, StepCategory } from '../types/cicd';
import { generateStepCommandPreview } from '../utils/commandGenerator';

interface StepCardProps {
  step: PipelineStep;
  selected: boolean;
  onSelect: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
}

function getCategoryIcon(category: StepCategory) {
  switch (category) {
    case 'Java':
    case 'Python':
    case 'Node.js':
      return <Hammer className="w-3.5 h-3.5 text-[#0C3346]" />;
    case 'SAST / Code Quality':
      return <Code2 className="w-3.5 h-3.5 text-teal-700" />;
    case 'Vulnerability Scanning':
    case 'Other Security':
      return <ShieldAlert className="w-3.5 h-3.5 text-amber-700" />;
    case 'Maven Deployment':
    case 'Gradle Publishing':
    case 'Generic Artifacts':
      return <Box className="w-3.5 h-3.5 text-indigo-700" />;
    case 'Container Operations':
      return <Container className="w-3.5 h-3.5 text-cyan-700" />;
    case 'Kubernetes & GitOps':
    case 'Verification':
      return <Rocket className="w-3.5 h-3.5 text-[#5A9E0C]" />;
    case 'Approval Gates':
      return <CheckSquare className="w-3.5 h-3.5 text-orange-700" />;
    case 'Source Control':
      return <GitBranch className="w-3.5 h-3.5 text-[#0C3346]" />;
    case 'Terraform':
      return <Cpu className="w-3.5 h-3.5 text-[#5A9E0C]" />;
    case 'CloudFormation':
      return <Cloud className="w-3.5 h-3.5 text-amber-700" />;
    case 'Ansible':
      return <Layers className="w-3.5 h-3.5 text-cyan-700" />;
    case 'Kubernetes Infrastructure':
      return <Server className="w-3.5 h-3.5 text-indigo-700" />;
    case 'Infrastructure Security':
      return <ShieldCheck className="w-3.5 h-3.5 text-amber-700" />;
    case 'LLM Lifecycle':
    case 'LLM Serving & Testing':
      return <Sparkles className="w-3.5 h-3.5 text-violet-700" />;
    case 'ML Data & Training':
    case 'ML Packaging & Deployment':
      return <Brain className="w-3.5 h-3.5 text-amber-700" />;
    default:
      return <Terminal className="w-3.5 h-3.5 text-[#334155]" />;
  }
}

export const StepCard: React.FC<StepCardProps> = ({
  step,
  selected,
  onSelect,
  onDuplicate,
  onDelete,
  onDragStart,
  onDragOver,
  onDrop,
}) => {
  const { provisionedNexusUrl: _provisionedNexusUrl } = useAuth();
  const preview = generateStepCommandPreview(step);

  return (
    <div
      draggable
      onDragStart={(e) => {
        e.stopPropagation();
        onDragStart(e);
      }}
      onDragOver={(e) => {
        e.stopPropagation();
        onDragOver(e);
      }}
      onDrop={(e) => {
        e.stopPropagation();
        onDrop(e);
      }}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      className={`group relative rounded-md border px-3 py-2.5 cursor-pointer transition-all ${
        selected
          ? 'border-[#0C3346] bg-[#EDF5F9] shadow-[0_0_0_1px_rgba(12,51,70,0.28)]'
          : 'border-[#DCE4EC] bg-[#F8FAFC] hover:border-[#9EB5C9] hover:bg-white'
      }`}
    >
      <div className="flex items-start gap-2">
        <span
          className="mt-0.5 text-[#94A3B8] hover:text-[#475569] cursor-grab active:cursor-grabbing shrink-0"
          title="Drag to reorder step"
        >
          <GripVertical className="w-3.5 h-3.5" />
        </span>

        <div className="w-6 h-6 rounded bg-white border border-[#DCE4EC] flex items-center justify-center shrink-0">
          {getCategoryIcon(step.category)}
        </div>

        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-[#0C3346] truncate leading-snug">
            {step.name}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-[#64748B] mt-0.5 truncate">
            <span>{step.type}</span>
            {step.conditionalExecution.conditionType !== 'OnSuccess' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700 font-medium">{step.conditionalExecution.conditionType}</span>
              </>
            )}
            {step.failureStrategy.onFailure !== 'Abort' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#0C3346] font-medium">{step.failureStrategy.onFailure}</span>
              </>
            )}
          </div>
          <div
            className="mt-1 text-[10px] font-mono text-[#475569] truncate"
            title={preview.command}
          >
            {preview.command}
          </div>
        </div>

        <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 transition-opacity shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDuplicate();
            }}
            className="p-1 rounded text-[#64748B] hover:text-[#0C3346] hover:bg-[#E2E8F0] cursor-pointer"
            title="Duplicate step"
          >
            <Copy className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            className="p-1 rounded text-[#64748B] hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
            title="Delete step"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      {!step.enabled && (
        <div className="mt-1.5 text-[10px] text-amber-700 flex items-center gap-1 font-medium">
          <CheckCircle2 className="w-3 h-3" />
          <span>Disabled</span>
        </div>
      )}
    </div>
  );
};

