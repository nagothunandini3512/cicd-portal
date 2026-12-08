import React, { useState } from 'react';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { BreadcrumbSegment } from './Breadcrumb';
import { AICopilotDrawer } from './ai/AICopilotDrawer';

interface LayoutProps {
  breadcrumbs: BreadcrumbSegment[];
  headerActions?: React.ReactNode;
  children: React.ReactNode;
  noPadding?: boolean;
}

export const Layout: React.FC<LayoutProps> = ({
  breadcrumbs,
  headerActions,
  children,
  noPadding = false,
}) => {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-[#F4F7FA] text-[#0F2433]">
      <Sidebar collapsed={collapsed} onToggleCollapse={() => setCollapsed((v) => !v)} />
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        <Header breadcrumbs={breadcrumbs} actions={headerActions} />
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <main className={`flex-1 min-w-0 overflow-y-auto ${noPadding ? 'flex flex-col overflow-hidden' : 'p-6'}`}>
            {children}
          </main>
          <AICopilotDrawer />
        </div>
      </div>
    </div>
  );
};
