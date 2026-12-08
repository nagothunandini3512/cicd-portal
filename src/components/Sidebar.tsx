import React, { useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  Bell,
  Box,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  Container,
  FolderGit2,
  FolderKanban,
  GitBranch,
  Globe2,
  History,
  Home,
  Layers,
  LayoutDashboard,
  LayoutTemplate,
  MessageSquare,
  Rocket,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Tag,
  Wand2,
  Workflow,
  Wrench,
} from 'lucide-react';
import { useApp } from '../context/AppContext';

interface SidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
}

const CI_NAV_ITEMS = [
  { label: 'Home', to: '/', icon: Home, exact: true },
  { label: 'Pipelines', to: '/pipelines', icon: GitBranch },
];

const STAGE_TEMPLATES_NAV_ITEMS = [
  { label: 'Stage Template Library', to: '/stage-templates', icon: FolderKanban },
];

const CD_NAV_ITEMS = [
  { label: 'Overview', to: '/cd', icon: LayoutDashboard, exact: true },
  { label: 'Applications', to: '/cd/applications', icon: Box },
  { label: 'Application Sets', to: '/cd/applicationsets', icon: Layers },
  { label: 'Releases', to: '/cd/releases', icon: Tag },
  { label: 'Approvals', to: '/cd/approvals', icon: CheckSquare },
  { label: 'Templates', to: '/cd/templates', icon: LayoutTemplate },
  { label: 'Environments', to: '/cd/environments', icon: Globe2 },
  { label: 'Clusters', to: '/cd/clusters', icon: Server },
  { label: 'Repositories', to: '/cd/repositories', icon: FolderGit2 },
  { label: 'Registries', to: '/cd/registries', icon: Container },
  { label: 'Projects', to: '/cd/projects', icon: ShieldCheck },
  { label: 'Notifications', to: '/cd/notifications', icon: Bell },
  { label: 'Deployment History', to: '/cd/history', icon: History },
  { label: 'Audit Logs', to: '/cd/audit-logs', icon: Activity },
  { label: 'CD Settings', to: '/cd/settings', icon: Settings },
];

const AI_NAV_ITEMS = [
  { label: 'AI Chat', to: '/ai/chat', icon: MessageSquare, exact: true },
  { label: 'Coding Assistant', to: '/ai/coding-assistant', icon: Code2 },
  { label: 'AI Pipeline Builder', to: '/ai/pipeline-builder', icon: Wand2 },
  { label: 'Build Troubleshooting', to: '/ai/troubleshooting', icon: Wrench },
  { label: 'Security Analysis', to: '/ai/security-analysis', icon: ShieldAlert },
  { label: 'Chat History', to: '/ai/history', icon: History },
];

export const Sidebar: React.FC<SidebarProps> = ({ collapsed, onToggleCollapse }) => {
  const { state, activeProject, setActiveProjectId } = useApp();
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  const isCDMode = location.pathname.startsWith('/cd');
  const isStageTemplatesMode = location.pathname.startsWith('/stage-templates');
  const isAIMode = location.pathname.startsWith('/ai');
  const activeModule: 'ci' | 'cd' | 'templates' | 'ai' = isAIMode
    ? 'ai'
    : isCDMode
    ? 'cd'
    : isStageTemplatesMode
    ? 'templates'
    : 'ci';

  const moduleMeta = {
    ci: {
      title: 'Continuous Integration',
      subtitle: 'Builds & Jenkins Pipelines',
    },
    cd: {
      title: 'GitOps Continuous Delivery',
      subtitle: 'Centralized Argo CD',
    },
    templates: {
      title: 'Stage Templates',
      subtitle: 'Reusable CI Stage Library',
    },
    ai: {
      title: 'AI Copilot',
      subtitle: 'AI DevOps & Code Assistant',
    },
  }[activeModule];

  return (
    <aside className="shrink-0 flex h-full select-none">
      {/* Primary Vertical Module Navigation Rail */}
      <div className="w-[74px] shrink-0 bg-[#082433] border-r border-[#123B50] flex flex-col items-center py-3 justify-between">
        <div className="w-full flex flex-col items-center gap-3">
          {/* Sify Brand Mark */}
          <button
            type="button"
            onClick={() => navigate(activeModule === 'cd' ? '/cd' : '/')}
            className="w-11 h-9 rounded-lg bg-[#0C3346] border border-[#194C66] hover:border-[#A3D42B]/60 flex items-center justify-center shadow-sm cursor-pointer transition-colors"
            title="Sify CloudInfinit CI/CD"
          >
            <svg width="32" height="22" viewBox="0 0 64 40" fill="none" aria-hidden="true">
              <text
                x="3"
                y="30"
                fill="#A3D42B"
                fontFamily="'Plus Jakarta Sans', sans-serif"
                fontWeight="800"
                fontSize="28"
                letterSpacing="-1.2"
              >
                sify
              </text>
              <rect x="52" y="5" width="6" height="6" rx="1" fill="#A3D42B" />
            </svg>
          </button>

          <div className="w-8 h-px bg-[#143F54]" />

          {/* Platform Modules */}
          <nav aria-label="Platform Modules" className="w-full px-1.5 space-y-1.5">
            <button
              type="button"
              onClick={() => navigate('/')}
              title="CI — Continuous Integration"
              className={`w-full flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-md text-[10px] font-semibold transition-colors cursor-pointer ${
                activeModule === 'ci'
                  ? 'bg-[#134761] text-[#A3D42B] border border-[#A3D42B]/40'
                  : 'text-[#B5CCD8] hover:text-white hover:bg-[#0E364A] border border-transparent'
              }`}
            >
              <Workflow className="w-4 h-4 shrink-0" />
              <span className="leading-tight whitespace-nowrap">CI</span>
            </button>

            <button
              type="button"
              onClick={() => navigate('/cd')}
              title="CD — GitOps Continuous Delivery"
              className={`w-full flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-md text-[10px] font-semibold transition-colors cursor-pointer ${
                activeModule === 'cd'
                  ? 'bg-[#134761] text-[#A3D42B] border border-[#A3D42B]/40'
                  : 'text-[#B5CCD8] hover:text-white hover:bg-[#0E364A] border border-transparent'
              }`}
            >
              <Rocket className="w-4 h-4 shrink-0" />
              <span className="leading-tight whitespace-nowrap">CD</span>
            </button>

            <button
              type="button"
              onClick={() => navigate('/stage-templates')}
              title="Stage Templates"
              className={`w-full flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-md text-[10px] font-semibold transition-colors cursor-pointer ${
                activeModule === 'templates'
                  ? 'bg-[#134761] text-[#A3D42B] border border-[#A3D42B]/40'
                  : 'text-[#B5CCD8] hover:text-white hover:bg-[#0E364A] border border-transparent'
              }`}
            >
              <FolderKanban className="w-4 h-4 shrink-0" />
              <span className="leading-tight text-center">Templates</span>
            </button>

            <button
              type="button"
              onClick={() => navigate('/ai/chat')}
              title="AI Copilot"
              className={`w-full flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-md text-[10px] font-semibold transition-colors cursor-pointer ${
                activeModule === 'ai'
                  ? 'bg-[#134761] text-[#A3D42B] border border-[#A3D42B]/40'
                  : 'text-[#B5CCD8] hover:text-white hover:bg-[#0E364A] border border-transparent'
              }`}
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              <span className="leading-tight text-center">AI Copilot</span>
            </button>
          </nav>
        </div>

        {/* Collapse / Expand Secondary Sidebar */}
        <button
          type="button"
          onClick={onToggleCollapse}
          className="p-2 rounded-md text-[#8DB0C2] hover:text-white hover:bg-[#0E364A] transition-colors cursor-pointer"
          title={collapsed ? 'Expand contextual sidebar' : 'Collapse contextual sidebar'}
        >
          {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
        </button>
      </div>

      {/* Secondary Contextual Sidebar */}
      {!collapsed && (
        <div className="w-56 bg-[#0C3346] border-r border-[#17465E] flex flex-col">
          {/* Active Module Header */}
          <div className="h-14 px-3.5 border-b border-[#16445B] flex flex-col justify-center">
            <div className="text-xs font-bold text-white truncate">{moduleMeta.title}</div>
            <div className="text-[11px] text-[#98BACB] truncate">{moduleMeta.subtitle}</div>
          </div>

          {/* Organization -> Project Switcher */}
          <div className="px-3 py-3 border-b border-[#16445B] relative">
            <div className="text-[11px] font-medium text-[#8DB0C2] mb-1 truncate">
              {activeProject.orgName}
            </div>
            <button
              type="button"
              onClick={() => setProjectMenuOpen((v) => !v)}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-[#082433] border border-[#1B4C66] hover:border-[#296889] text-left transition-colors cursor-pointer"
            >
              <span className="text-xs font-semibold text-white truncate">
                {activeProject.name}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-[#98BACB] shrink-0" />
            </button>

            {projectMenuOpen && (
              <div className="absolute left-3 right-3 top-[68px] z-30 rounded-md border border-[#1E536E] bg-[#0A2B3C] shadow-xl py-1">
                {state.projects.map((proj) => (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() => {
                      setActiveProjectId(proj.id);
                      setProjectMenuOpen(false);
                    }}
                    className={`w-full px-3 py-2 text-left text-xs transition-colors flex items-center justify-between cursor-pointer ${
                      proj.id === activeProject.id
                        ? 'bg-[#154A66] text-[#A3D42B] font-semibold'
                        : 'text-[#D8E6EE] hover:bg-[#113D54]'
                    }`}
                  >
                    <span className="truncate">{proj.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Contextual Navigation Items */}
          <nav className="flex-1 overflow-y-auto px-2 py-2.5 space-y-0.5">
            {activeModule === 'cd' &&
              CD_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.exact}
                    className={({ isActive }) =>
                      `flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                        isActive
                          ? 'bg-[#154A66] text-[#A3D42B] font-semibold'
                          : 'text-[#D2E2EC] hover:text-white hover:bg-[#124158]'
                      }`
                    }
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </NavLink>
                );
              })}

            {activeModule === 'ci' &&
              CI_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isPipelineContext =
                  item.to === '/pipelines' &&
                  (location.pathname.startsWith('/pipelines') ||
                    location.pathname.startsWith('/studio') ||
                    location.pathname.startsWith('/executions'));
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.exact}
                    className={({ isActive }) => {
                      const active = isActive || isPipelineContext;
                      return `flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-[#154A66] text-[#A3D42B] font-semibold'
                          : 'text-[#D2E2EC] hover:text-white hover:bg-[#124158]'
                      }`;
                    }}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </NavLink>
                );
              })}

            {activeModule === 'templates' &&
              STAGE_TEMPLATES_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = location.pathname.startsWith('/stage-templates');
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    className={`flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[#154A66] text-[#A3D42B] font-semibold'
                        : 'text-[#D2E2EC] hover:text-white hover:bg-[#124158]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </NavLink>
                );
              })}

            {activeModule === 'ai' &&
              AI_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.exact}
                    className={({ isActive }) =>
                      `flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                        isActive
                          ? 'bg-[#154A66] text-[#A3D42B] font-semibold'
                          : 'text-[#D2E2EC] hover:text-white hover:bg-[#124158]'
                      }`
                    }
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </NavLink>
                );
              })}
          </nav>
        </div>
      )}
    </aside>
  );
};
