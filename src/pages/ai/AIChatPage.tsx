import React from 'react';
import { Layout } from '../../components/Layout';
import { AIChatWorkspace } from '../../components/ai/AIChatWorkspace';

export const AIChatPage: React.FC = () => {
  return (
    <Layout
      noPadding
      breadcrumbs={[{ label: 'AI Copilot', to: '/ai/chat' }, { label: 'AI Chat' }]}
    >
      <div className="flex-1 min-h-0 h-full">
        <AIChatWorkspace />
      </div>
    </Layout>
  );
};
