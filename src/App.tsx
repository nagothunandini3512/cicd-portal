import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AppProvider } from './context/AppContext';
import { GitOpsProvider } from './context/GitOpsContext';
import { AIProvider } from './context/AIContext';
import { CreatePipelineWizard } from './components/CreatePipelineWizard';
import { RunPipelineModal } from './components/RunPipelineModal';
import { ToastContainer } from './components/ToastContainer';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { SubscribePage } from './pages/SubscribePage';
import { ProvisioningProgressPage } from './pages/ProvisioningProgressPage';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { HomePage } from './pages/HomePage';
import { PipelinesPage } from './pages/PipelinesPage';
import { PipelineStudioPage } from './pages/PipelineStudioPage';
import { ExecutionsPage } from './pages/ExecutionsPage';
import { ExecutionDetailsPage } from './pages/ExecutionDetailsPage';
import { RepositoriesPage } from './pages/RepositoriesPage';
import { ConnectorsPage } from './pages/ConnectorsPage';
import { SecretsPage } from './pages/SecretsPage';
import { TriggersPage } from './pages/TriggersPage';
import { EnvironmentsPage } from './pages/EnvironmentsPage';
import { InfrastructurePage } from './pages/InfrastructurePage';
import { ArtifactsPage } from './pages/ArtifactsPage';
import { TemplatesPage } from './pages/TemplatesPage';
import { StageTemplatesPage } from './pages/StageTemplatesPage';
import { StageTemplateBuilderPage } from './pages/StageTemplateBuilderPage';
import { DelegatesPage } from './pages/DelegatesPage';
import { ProjectSettingsPage } from './pages/ProjectSettingsPage';
import { GitOpsOverviewPage } from './pages/cd/GitOpsOverviewPage';
import { GitOpsApplicationsPage } from './pages/cd/GitOpsApplicationsPage';
import { GitOpsApplicationDetailsPage } from './pages/cd/GitOpsApplicationDetailsPage';
import { GitOpsApplicationSetsPage } from './pages/cd/GitOpsApplicationSetsPage';
import { GitOpsEnvironmentsPage } from './pages/cd/GitOpsEnvironmentsPage';
import { GitOpsClustersPage } from './pages/cd/GitOpsClustersPage';
import { GitOpsClusterDetailsPage } from './pages/cd/GitOpsClusterDetailsPage';
import { GitOpsRepositoriesPage } from './pages/cd/GitOpsRepositoriesPage';
import { GitOpsProjectsPage } from './pages/cd/GitOpsProjectsPage';
import { GitOpsReleasesPage } from './pages/cd/GitOpsReleasesPage';
import { GitOpsApprovalsPage } from './pages/cd/GitOpsApprovalsPage';
import { GitOpsTemplatesPage } from './pages/cd/GitOpsTemplatesPage';
import { GitOpsRegistriesPage } from './pages/cd/GitOpsRegistriesPage';
import { GitOpsNotificationsPage } from './pages/cd/GitOpsNotificationsPage';
import { GitOpsSettingsPage } from './pages/cd/GitOpsSettingsPage';
import { GitOpsDeploymentHistoryPage } from './pages/cd/GitOpsDeploymentHistoryPage';
import { GitOpsAuditLogsPage } from './pages/cd/GitOpsAuditLogsPage';
import { AIChatPage } from './pages/ai/AIChatPage';
import { AICodingAssistantPage } from './pages/ai/AICodingAssistantPage';
import { AIPipelineBuilderPage } from './pages/ai/AIPipelineBuilderPage';
import { AIBuildTroubleshootingPage } from './pages/ai/AIBuildTroubleshootingPage';
import { AISecurityAnalysisPage } from './pages/ai/AISecurityAnalysisPage';
import { AIChatHistoryPage } from './pages/ai/AIChatHistoryPage';

const SessionLoadingScreen: React.FC = () => (
  <div className="min-h-screen bg-[#F4F7FA] text-[#0F2433] flex items-center justify-center">
    <div className="flex flex-col items-center gap-3">
      <div className="w-7 h-7 rounded-full border-2 border-[#0C3346] border-t-[#64A70B] animate-spin" />
      <p className="text-xs text-[#64748B]">Loading workspace session...</p>
    </div>
  </div>
);

const RootEntryRoute: React.FC = () => {
  const { loading, isAuthenticated, user, subscription, hasActiveSubscription } = useAuth();

  if (loading) return <SessionLoadingScreen />;
  if (!isAuthenticated) return <LandingPage />;
  if (user?.role === 'admin' && !hasActiveSubscription) {
    return <Navigate to="/admin" replace />;
  }
  if (!subscription) return <Navigate to="/subscribe" replace />;
  if (!hasActiveSubscription) {
    if (subscription.latest_task_id) {
      return <Navigate to={`/provisioning/${subscription.latest_task_id}`} replace />;
    }
    return <Navigate to="/subscribe" replace />;
  }
  return <HomePage />;
};

const RequireAuth: React.FC<{ children: React.ReactElement }> = ({ children }) => {
  const { loading, isAuthenticated } = useAuth();
  if (loading) return <SessionLoadingScreen />;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return children;
};

const RequireActiveSubscription: React.FC<{ children: React.ReactElement }> = ({ children }) => {
  const { loading, isAuthenticated, user, subscription, hasActiveSubscription } = useAuth();

  if (loading) return <SessionLoadingScreen />;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!subscription) {
    if (user?.role === 'admin') return <Navigate to="/admin" replace />;
    return <Navigate to="/subscribe" replace />;
  }
  if (!hasActiveSubscription) {
    if (subscription.latest_task_id) {
      return <Navigate to={`/provisioning/${subscription.latest_task_id}`} replace />;
    }
    return <Navigate to="/subscribe" replace />;
  }
  return children;
};

const RequireAdmin: React.FC<{ children: React.ReactElement }> = ({ children }) => {
  const { loading, isAuthenticated, user } = useAuth();
  if (loading) return <SessionLoadingScreen />;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (user?.role !== 'admin') return <Navigate to="/" replace />;
  return children;
};

const AuthenticatedGlobalModals: React.FC = () => {
  const { hasActiveSubscription } = useAuth();
  if (!hasActiveSubscription) return null;
  return (
    <>
      <CreatePipelineWizard />
      <RunPipelineModal />
    </>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <AppProvider>
        <GitOpsProvider>
          <AIProvider>
            <BrowserRouter>
              <Routes>
              {/* Public Entry & Auth Routes */}
              <Route path="/" element={<RootEntryRoute />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />

              {/* Authenticated Onboarding & Provisioning */}
              <Route
                path="/subscribe"
                element={
                  <RequireAuth>
                    <SubscribePage />
                  </RequireAuth>
                }
              />
              <Route
                path="/provisioning/:taskId"
                element={
                  <RequireAuth>
                    <ProvisioningProgressPage />
                  </RequireAuth>
                }
              />

              {/* Platform Operator Admin Console */}
              <Route
                path="/admin"
                element={
                  <RequireAdmin>
                    <AdminDashboardPage />
                  </RequireAdmin>
                }
              />

              {/* Tenant CI/CD Studio Routes (Requires Active Subscription) */}
              <Route
                path="/pipelines"
                element={
                  <RequireActiveSubscription>
                    <PipelinesPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/studio/:id"
                element={
                  <RequireActiveSubscription>
                    <PipelineStudioPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/studio/:id/branch/*"
                element={
                  <RequireActiveSubscription>
                    <PipelineStudioPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/stage-templates"
                element={
                  <RequireActiveSubscription>
                    <StageTemplatesPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/stage-templates/:templateId"
                element={
                  <RequireActiveSubscription>
                    <StageTemplateBuilderPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/executions"
                element={
                  <RequireActiveSubscription>
                    <ExecutionsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/executions/:id"
                element={
                  <RequireActiveSubscription>
                    <ExecutionDetailsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/repositories"
                element={
                  <RequireActiveSubscription>
                    <RepositoriesPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/connectors"
                element={
                  <RequireActiveSubscription>
                    <ConnectorsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/secrets"
                element={
                  <RequireActiveSubscription>
                    <SecretsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/triggers"
                element={
                  <RequireActiveSubscription>
                    <TriggersPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/environments"
                element={
                  <RequireActiveSubscription>
                    <EnvironmentsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/infrastructure"
                element={
                  <RequireActiveSubscription>
                    <InfrastructurePage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/artifacts"
                element={
                  <RequireActiveSubscription>
                    <ArtifactsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/templates"
                element={
                  <RequireActiveSubscription>
                    <TemplatesPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/delegates"
                element={
                  <RequireActiveSubscription>
                    <DelegatesPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/settings"
                element={
                  <RequireActiveSubscription>
                    <ProjectSettingsPage />
                  </RequireActiveSubscription>
                }
              />

              {/* CD (GitOps) Module Routes */}
              <Route
                path="/cd"
                element={
                  <RequireActiveSubscription>
                    <GitOpsOverviewPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/applications"
                element={
                  <RequireActiveSubscription>
                    <GitOpsApplicationsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/applications/:appId"
                element={
                  <RequireActiveSubscription>
                    <GitOpsApplicationDetailsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/applicationsets"
                element={
                  <RequireActiveSubscription>
                    <GitOpsApplicationSetsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/environments"
                element={
                  <RequireActiveSubscription>
                    <GitOpsEnvironmentsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/clusters"
                element={
                  <RequireActiveSubscription>
                    <GitOpsClustersPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/clusters/:clusterId"
                element={
                  <RequireActiveSubscription>
                    <GitOpsClusterDetailsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/releases"
                element={
                  <RequireActiveSubscription>
                    <GitOpsReleasesPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/approvals"
                element={
                  <RequireActiveSubscription>
                    <GitOpsApprovalsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/templates"
                element={
                  <RequireActiveSubscription>
                    <GitOpsTemplatesPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/registries"
                element={
                  <RequireActiveSubscription>
                    <GitOpsRegistriesPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/notifications"
                element={
                  <RequireActiveSubscription>
                    <GitOpsNotificationsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/settings"
                element={
                  <RequireActiveSubscription>
                    <GitOpsSettingsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/repositories"
                element={
                  <RequireActiveSubscription>
                    <GitOpsRepositoriesPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/projects"
                element={
                  <RequireActiveSubscription>
                    <GitOpsProjectsPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/history"
                element={
                  <RequireActiveSubscription>
                    <GitOpsDeploymentHistoryPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/cd/audit-logs"
                element={
                  <RequireActiveSubscription>
                    <GitOpsAuditLogsPage />
                  </RequireActiveSubscription>
                }
              />

              {/* AI Copilot Module Routes */}
              <Route
                path="/ai/chat"
                element={
                  <RequireActiveSubscription>
                    <AIChatPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/ai/coding-assistant"
                element={
                  <RequireActiveSubscription>
                    <AICodingAssistantPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/ai/pipeline-builder"
                element={
                  <RequireActiveSubscription>
                    <AIPipelineBuilderPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/ai/troubleshooting"
                element={
                  <RequireActiveSubscription>
                    <AIBuildTroubleshootingPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/ai/security-analysis"
                element={
                  <RequireActiveSubscription>
                    <AISecurityAnalysisPage />
                  </RequireActiveSubscription>
                }
              />
              <Route
                path="/ai/history"
                element={
                  <RequireActiveSubscription>
                    <AIChatHistoryPage />
                  </RequireActiveSubscription>
                }
              />

              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>

            <AuthenticatedGlobalModals />
            <ToastContainer />
          </BrowserRouter>
          </AIProvider>
        </GitOpsProvider>
      </AppProvider>
    </AuthProvider>
  );
}
