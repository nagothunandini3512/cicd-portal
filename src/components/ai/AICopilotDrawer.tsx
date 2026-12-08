import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Maximize2, Sparkles, Trash2, X } from 'lucide-react';
import { useAI } from '../../context/AIContext';
import { AIChatWorkspace } from './AIChatWorkspace';

export const AICopilotDrawer: React.FC = () => {
  const navigate = useNavigate();
  const { drawerOpen, closeCopilotDrawer, clearPageContext, health } = useAI();

  if (!drawerOpen) return null;

  return (
    <aside className="w-full sm:w-[460px] lg:w-[500px] shrink-0 h-full border-l border-[#CBD5E1] bg-[#F4F7FA] flex flex-col shadow-2xl z-30">
      <div className="h-14 px-4 border-b border-[#DCE4EC] bg-white flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-md bg-[#EBF2F7] border border-[#0C3346]/40 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-[#0C3346]" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-[#0C3346] truncate">AI Copilot</div>
            <div className="text-[10px] text-[#64748B] truncate">
              {health?.available
                ? 'AI Ready'
                : health?.status || 'Checking AI service...'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={clearPageContext}
            title="Clear attached page context"
            className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              closeCopilotDrawer();
              navigate('/ai/chat');
            }}
            title="Open Fullscreen AI Workspace"
            className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={closeCopilotDrawer}
            title="Close Copilot Drawer"
            className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0">
        <AIChatWorkspace compact />
      </div>
    </aside>
  );
};
