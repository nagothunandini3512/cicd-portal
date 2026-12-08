import React, { useEffect, useState } from 'react';
import {
  Box,
  Brain,
  CheckSquare,
  Cloud,
  Code2,
  Container,
  Cpu,
  GitBranch,
  Hammer,
  Layers,
  Plus,
  Rocket,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { getStageTypesForApplication, getStepsForStageType, STAGE_METADATA } from '../data/stepCatalog';
import { ApplicationType, InfraProvider, StageType, StepCategory, StepType } from '../types/cicd';

interface StepPaletteModalProps {
  isOpen: boolean;
  stageType: StageType;
  applicationType?: ApplicationType;
  infraProvider?: InfraProvider;
  isParallel?: boolean;
  onClose: () => void;
  onSelectStep: (type: StepType) => void;
}

function getStepIcon(category: StepCategory) {
  switch (category) {
    case 'Java':
    case 'Python':
    case 'Node.js':
      return <Hammer className="w-4 h-4 text-[#0C3346]" />;
    case 'Other Build Operations':
    case 'Automation & Control':
      return <Terminal className="w-4 h-4 text-slate-700" />;
    case 'SAST / Code Quality':
      return <Code2 className="w-4 h-4 text-teal-700" />;
    case 'Vulnerability Scanning':
    case 'Other Security':
      return <ShieldAlert className="w-4 h-4 text-amber-700" />;
    case 'Maven Deployment':
    case 'Gradle Publishing':
    case 'Generic Artifacts':
      return <Box className="w-4 h-4 text-indigo-700" />;
    case 'Container Operations':
      return <Container className="w-4 h-4 text-[#0C3346]" />;
    case 'Kubernetes & GitOps':
    case 'Verification':
      return <Rocket className="w-4 h-4 text-emerald-700" />;
    case 'Approval Gates':
      return <CheckSquare className="w-4 h-4 text-orange-700" />;
    case 'Source Control':
      return <GitBranch className="w-4 h-4 text-[#0C3346]" />;
    case 'Terraform':
      return <Cpu className="w-4 h-4 text-emerald-700" />;
    case 'CloudFormation':
      return <Cloud className="w-4 h-4 text-amber-700" />;
    case 'Ansible':
      return <Layers className="w-4 h-4 text-[#0C3346]" />;
    case 'Kubernetes Infrastructure':
      return <Server className="w-4 h-4 text-indigo-700" />;
    case 'Infrastructure Security':
      return <ShieldCheck className="w-4 h-4 text-amber-700" />;
    case 'LLM Lifecycle':
    case 'LLM Serving & Testing':
      return <Sparkles className="w-4 h-4 text-violet-700" />;
    case 'ML Data & Training':
    case 'ML Packaging & Deployment':
      return <Brain className="w-4 h-4 text-amber-700" />;
    default:
      return <Terminal className="w-4 h-4 text-slate-700" />;
  }
}

export const StepPaletteModal: React.FC<StepPaletteModalProps> = ({
  isOpen,
  stageType,
  applicationType,
  infraProvider = 'Terraform',
  isParallel,
  onClose,
  onSelectStep,
}) => {
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<StepCategory | 'All'>('All');
  const [showAllLibrary, setShowAllLibrary] = useState(stageType === 'Custom');

  useEffect(() => {
    if (isOpen) {
      setSearch('');
      setActiveCategory('All');
      setShowAllLibrary(stageType === 'Custom');
    }
  }, [isOpen, stageType]);

  if (!isOpen) return null;

  const isTerraformPipeline =
    applicationType === 'Infrastructure' && infraProvider !== 'CloudFormation';
  const stageMeta = STAGE_METADATA[stageType];
  const scopedSteps = getStepsForStageType(stageType, applicationType, infraProvider);
  const allStageKeys = isTerraformPipeline
    ? getStageTypesForApplication('Infrastructure', 'Terraform')
    : (Object.keys(STAGE_METADATA) as StageType[]);
  const allSteps = Array.from(
    new Map(
      allStageKeys
        .flatMap((st) => getStepsForStageType(st, applicationType, infraProvider))
        .map((entry) => [entry.type, entry])
    ).values()
  );
  const stageSteps = showAllLibrary ? allSteps : scopedSteps;
  const scopedCategories = Array.from(new Set(scopedSteps.map((s) => s.category)));
  const categories = showAllLibrary
    ? Array.from(new Set(allSteps.map((s) => s.category)))
    : isTerraformPipeline
    ? scopedCategories
    : stageMeta.categories;

  const filtered = stageSteps.filter((entry) => {
    const matchesCategory = activeCategory === 'All' || entry.category === activeCategory;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      entry.label.toLowerCase().includes(q) ||
      entry.description.toLowerCase().includes(q) ||
      entry.category.toLowerCase().includes(q);
    return matchesCategory && matchesSearch;
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4">
      <div className="w-full max-w-4xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden flex flex-col h-[78vh] max-h-[680px]">
        <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-base font-semibold text-[#0C3346]">
              {isParallel
                ? `Add Parallel Step — ${stageMeta.label}`
                : 'Step Library'}
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Select a step to add to this stage and configure its parameters.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-xs text-[#475569] cursor-pointer">
              <input
                type="checkbox"
                checked={showAllLibrary}
                onChange={(e) => {
                  setShowAllLibrary(e.target.checked);
                  setActiveCategory('All');
                }}
              />
              <span>Show all step categories</span>
            </label>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="px-6 py-3 border-b border-[#DCE4EC] bg-[#F4F7FA] shrink-0">
          <div className="relative">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search steps by name, tool, or category..."
              className="w-full pl-9 pr-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346]"
              autoFocus
            />
          </div>
        </div>

        <div className="flex-1 min-h-0 flex overflow-hidden">
          <aside className="w-56 shrink-0 border-r border-[#DCE4EC] bg-[#F4F7FA] p-3 space-y-1 overflow-y-auto">
            <button
              type="button"
              onClick={() => setActiveCategory('All')}
              className={`w-full text-left px-3 py-2 rounded-md text-xs font-medium transition-colors flex items-center justify-between cursor-pointer ${
                activeCategory === 'All'
                  ? 'bg-[#EBF2F7] text-[#0C3346]'
                  : 'text-[#475569] hover:text-[#0C3346] hover:bg-[#EDF2F7]'
              }`}
            >
              <span>All Steps</span>
              <span className="text-[11px] font-mono tabular-nums opacity-75">
                {stageSteps.length}
              </span>
            </button>

            <div className="my-2 border-t border-[#DCE4EC]" />

            {categories.map((cat) => {
              const count = stageSteps.filter((s) => s.category === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setActiveCategory(cat)}
                  className={`w-full text-left px-3 py-2 rounded-md text-xs font-medium transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                    activeCategory === cat
                      ? 'bg-[#EBF2F7] text-[#0C3346]'
                      : 'text-[#475569] hover:text-[#0C3346] hover:bg-[#EDF2F7]'
                  }`}
                >
                  <span className="truncate">{cat}</span>
                  <span className="text-[11px] font-mono tabular-nums opacity-75">{count}</span>
                </button>
              );
            })}
          </aside>

          <div className="flex-1 overflow-y-auto p-5 space-y-2.5">
            {filtered.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#64748B]">
                No matching steps found for "{search}".
              </div>
            ) : (
              filtered.map((item) => (
                <div
                  key={item.type}
                  className="p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] hover:border-[#9EB5C9] transition-colors flex items-center justify-between gap-4"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="w-8 h-8 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center shrink-0 mt-0.5">
                      {getStepIcon(item.category)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-[#0C3346]">{item.label}</span>
                        <span className="text-[11px] text-[#64748B]">· {item.category}</span>
                      </div>
                      <p className="text-[11px] text-[#64748B] mt-0.5 leading-relaxed">
                        {item.description}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onSelectStep(item.type)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white shrink-0 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Step</span>
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
