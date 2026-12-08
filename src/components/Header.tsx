import React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Bell, LogOut, Plus, Shield, Sparkles } from 'lucide-react';
import { Breadcrumb, BreadcrumbSegment } from './Breadcrumb';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { useAI } from '../context/AIContext';

interface HeaderProps {
  breadcrumbs: BreadcrumbSegment[];
  actions?: React.ReactNode;
}

function getUserInitials(name?: string | null): string {
  if (!name) return 'U';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const Header: React.FC<HeaderProps> = ({ breadcrumbs, actions }) => {
  const { activeProject, setCreateWizardOpen, toasts } = useApp();
  const { user, logout, hasActiveSubscription } = useAuth();
  const { health, drawerOpen, toggleDrawer } = useAI();
  const location = useLocation();
  const navigate = useNavigate();
  const isCD = location.pathname.startsWith('/cd');
  const isAI = location.pathname.startsWith('/ai');

  const displayName = user?.full_name || user?.username || 'Tenant User';
  const initials = getUserInitials(displayName);

  const handleLogout = async () => {
    await logout();
    navigate('/', { replace: true });
  };

  return (
    <header className="h-14 shrink-0 border-b border-[#DCE4EC] bg-white px-6 flex items-center justify-between gap-4">
      <div className="min-w-0 flex-1 flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <Breadcrumb items={breadcrumbs} />
        </div>
      </div>

      <div className="flex items-center gap-3 shrink-0">
        {actions ? (
          actions
        ) : !isCD && !isAI ? (
          <button
            type="button"
            onClick={() => setCreateWizardOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Pipeline</span>
          </button>
        ) : null}

        {hasActiveSubscription && !isAI && (
          <button
            type="button"
            onClick={toggleDrawer}
            title={health?.detail || 'Toggle AI Copilot Drawer'}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              drawerOpen
                ? 'border-[#0C3346] bg-[#0C3346] text-white'
                : 'border-[#CBD5E1] bg-white hover:bg-[#F4F7FA] text-[#0C3346]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                health?.available ? 'bg-[#64A70B]' : 'bg-amber-500'
              }`}
            />
            <Sparkles className={`w-3.5 h-3.5 ${drawerOpen ? 'text-[#A3D42B]' : 'text-[#64A70B]'}`} />
            <span>AI Copilot</span>
          </button>
        )}

        {user?.role === 'admin' && (
          <Link
            to="/admin"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F4F7FA] text-xs font-medium text-[#0C3346] whitespace-nowrap shrink-0"
          >
            <Shield className="w-3.5 h-3.5 text-[#64A70B]" />
            <span className="hidden lg:inline">Admin</span>
          </Link>
        )}

        <div className="h-5 w-px bg-[#DCE4EC]" />

        <div className="hidden md:flex items-center gap-1.5 text-xs whitespace-nowrap shrink-0">
          <span className="font-semibold text-[#5A9E0C]">
            {user?.organization || activeProject.orgName}
          </span>
          <span className="text-[#94A3B8]">/</span>
          <span className="text-[#0C3346] font-semibold">{activeProject.name}</span>
        </div>

        <div
          className="relative p-1.5 rounded-md text-[#5D6E7E] hover:text-[#0C3346] hover:bg-[#F1F5F9] transition-colors shrink-0"
          title="Notifications"
        >
          <Bell className="w-4 h-4" />
          {toasts.length > 0 && (
            <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[#64A70B]" />
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="w-7 h-7 rounded-full bg-[#EBF2F7] border border-[#CBD5E1] flex items-center justify-center text-[11px] font-bold text-[#0C3346]">
            {initials}
          </div>
          <span className="hidden sm:inline text-xs font-medium text-[#1E293B] whitespace-nowrap">
            {displayName}
          </span>
          <button
            type="button"
            onClick={handleLogout}
            title="Sign Out"
            className="p-1.5 rounded-md text-[#64748B] hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
};
