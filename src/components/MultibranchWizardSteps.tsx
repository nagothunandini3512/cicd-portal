import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Eye,
  EyeOff,
  FolderGit2,
  GitBranch,
  KeyRound,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  ApplicationType,
  BranchBuildConfig,
  Connector,
  DiscoveredBranch,
  InfraProvider,
  MultibranchPipelineConfig,
  SecretItem,
  StageTemplate,
} from '../types/cicd';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../services/apiClient';
import { createId, slugifyIdentifier } from '../utils/formatters';
import { applyInfraDefaultsToStep, createDefaultInfrastructureStages } from '../data/stepCatalog';
import {
  createBranchBuildConfigFromDiscovered,
  filterBranchesByPatterns,
  getBuildFileForTool,
} from '../services/jenkinsMultibranchService';
import { TerraformVariableConfigPanel } from './TerraformVariableConfigPanel';
import {
  deriveJenkinsfilePath,
  findPipelineJenkinsfileConflicts,
  normalizeApplicationDirectory,
  normalizeJenkinsfilePath,
  toRepoRelativeDir,
  validateApplicationDirectory,
} from '../utils/appDirectory';

interface GitHubRepoApiItem {
  id: number;
  name: string;
  full_name: string;
  clone_url: string;
  default_branch: string;
  private: boolean;
}

interface GitHubBranchApiItem {
  name: string;
  commit_sha: string;
  protected: boolean;
  has_jenkinsfile: boolean;
  detected_build_file?: string | null;
  detected_language: string;
  detected_build_tool: string;
  detected_runtime: string;
}

interface MultibranchWizardProps {
  onBackToModeSelect: () => void;
  onCancel: () => void;
  onOpenStudio: (overrideMbConfig?: MultibranchPipelineConfig) => void;
  name: string;
  setName: (v: string) => void;
  identifier: string;
  setIdentifier: (v: string) => void;
  setIdentifierTouched: (v: boolean) => void;
  description: string;
  setDescription: (v: string) => void;
  applicationType: ApplicationType;
  setApplicationType: (v: ApplicationType) => void;
  mbConfig: MultibranchPipelineConfig;
  setMbConfig: React.Dispatch<React.SetStateAction<MultibranchPipelineConfig>>;
  connectors: Connector[];
  stageTemplates?: StageTemplate[];
  error: string;
  setError: (v: string) => void;
}

export const MultibranchWizardFlow: React.FC<MultibranchWizardProps> = ({
  onBackToModeSelect,
  onCancel,
  onOpenStudio,
  name,
  setName,
  identifier,
  setIdentifier,
  setIdentifierTouched,
  description,
  setDescription,
  applicationType,
  setApplicationType,
  mbConfig,
  setMbConfig,
  connectors,
  stageTemplates = [],
  error,
  setError,
}) => {
  const { state, upsertConnector, upsertSecret, githubConnections, createGithubConnection, addToast } =
    useApp();
  const { user } = useAuth();
  const actorName = user?.full_name || user?.username || 'Tenant User';

  const [scanning, setScanning] = useState(false);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [githubRepos, setGithubRepos] = useState<GitHubRepoApiItem[]>([]);
  const [showAddPat, setShowAddPat] = useState(false);
  const [patName, setPatName] = useState('');
  const [patToken, setPatToken] = useState('');
  const [savingPat, setSavingPat] = useState(false);
  const [futurePatternInput, setFuturePatternInput] = useState('');
  const [prepopulateInfraStages, setPrepopulateInfraStages] = useState(false);
  const [awsCredSource, setAwsCredSource] = useState<
    'access_key' | 'existing_connector' | 'iam_role'
  >('access_key');
  const [awsAccessKeyId, setAwsAccessKeyId] = useState('');
  const [awsSecretAccessKey, setAwsSecretAccessKey] = useState('');
  const [showAwsSecretKey, setShowAwsSecretKey] = useState(false);
  const [awsCredIdTouched, setAwsCredIdTouched] = useState(false);
  const [savingAwsCreds, setSavingAwsCreds] = useState(false);
  const [jenkinsfilePathTouched, setJenkinsfilePathTouched] = useState(false);

  const gitConnectors = useMemo(
    () => connectors.filter((c) => ['GitHub', 'GitLab', 'Bitbucket'].includes(c.type)),
    [connectors]
  );

  const awsConnectors = useMemo(
    () => connectors.filter((c) => c.type === 'AWS'),
    [connectors]
  );

  const activeInfraProvider: InfraProvider = mbConfig.infraProvider || 'Terraform';
  const activeAwsDefaults = mbConfig.infraAwsDefaults || {
    awsAuthMode: 'jenkins_aws_credentials',
    awsConnectorRef: awsConnectors[0]?.identifier || '',
    awsCredentialsId: awsConnectors[0]?.config?.jenkinsCredentialsId || 'aws-prod-credentials',
    awsRegion: awsConnectors[0]?.config?.region || 'us-east-1',
    workingDirectory: 'terraform/prod',
    varFileMode: 'if-available',
    varFile: '',
    autoLoadedVarFiles: [],
    selectedVarFiles: [],
    runtimeVars: [],
    planOutFile: 'tfplan',
  };

  const syncBranchConfigs = (
    discovered: DiscoveredBranch[],
    selected: string[],
    defaultJfPath: string,
    existing: Record<string, BranchBuildConfig>,
    overrideInfraProvider?: InfraProvider,
    overridePrepopulate?: boolean,
    overrideAppDir?: string
  ): Record<string, BranchBuildConfig> => {
    const providerToUse = overrideInfraProvider || activeInfraProvider;
    const shouldPrepopulate =
      overridePrepopulate !== undefined ? overridePrepopulate : prepopulateInfraStages;
    const effAppDir = normalizeApplicationDirectory(
      overrideAppDir ?? mbConfig.applicationDirectory ?? './'
    );
    const next: Record<string, BranchBuildConfig> = {};
    for (const branchName of selected) {
      if (existing[branchName]) {
        next[branchName] = existing[branchName];
      } else {
        const disc = discovered.find((d) => d.name === branchName) || {
          name: branchName,
          lastCommit: 'HEAD',
          lastAuthor: actorName,
          updatedAt: new Date().toISOString(),
          jenkinsfilePath: defaultJfPath || deriveJenkinsfilePath(effAppDir),
          detectedLanguage: 'Java' as const,
          detectedBuildTool: 'Maven' as const,
        };
        const cfg = createBranchBuildConfigFromDiscovered(
          disc,
          defaultJfPath,
          name || 'service-app',
          mbConfig.globalSecurity,
          mbConfig.containerization,
          {
            applicationType,
            infraProvider: providerToUse,
            awsDefaults: activeAwsDefaults,
            applicationDirectory: effAppDir,
          }
        );
        if (applicationType === 'Infrastructure' && shouldPrepopulate) {
          cfg.stages = createDefaultInfrastructureStages(
            providerToUse,
            mbConfig.repoUrl,
            branchName,
            activeAwsDefaults
          );
        }
        next[branchName] = cfg;
      }
    }
    return next;
  };

  const updateInfraAwsDefaults = (patch: Partial<typeof activeAwsDefaults>) => {
    setMbConfig((prev) => {
      const nextAws = {
        ...activeAwsDefaults,
        ...(prev.infraAwsDefaults || {}),
        ...patch,
      };
      const prov = prev.infraProvider || 'Terraform';
      const updatedBranches: Record<string, BranchBuildConfig> = {};
      Object.entries(prev.branchConfigs).forEach(([bName, bCfg]) => {
        updatedBranches[bName] = {
          ...bCfg,
          infraProvider: prov,
          awsAuthMode: nextAws.awsAuthMode,
          awsConnectorRef: nextAws.awsConnectorRef,
          awsCredentialsId: nextAws.awsCredentialsId,
          awsRegion: nextAws.awsRegion,
          workingDirectory: nextAws.workingDirectory || bCfg.workingDirectory,
          varFileMode: nextAws.varFileMode || bCfg.varFileMode,
          varFile: nextAws.varFile !== undefined ? nextAws.varFile : bCfg.varFile,
          autoLoadedVarFiles: nextAws.autoLoadedVarFiles ?? bCfg.autoLoadedVarFiles,
          selectedVarFiles: nextAws.selectedVarFiles ?? bCfg.selectedVarFiles,
          runtimeVars: nextAws.runtimeVars ?? bCfg.runtimeVars,
          planOutFile: nextAws.planOutFile || bCfg.planOutFile,
          stages:
            bCfg.stages.length > 0
              ? createDefaultInfrastructureStages(prov, prev.repoUrl, bName, nextAws)
              : bCfg.stages,
        };
      });
      return {
        ...prev,
        infraAwsDefaults: nextAws,
        branchConfigs: updatedBranches,
      };
    });
  };

  const handleLoadRepos = async (connId: string) => {
    if (!connId) return;
    setLoadingRepos(true);
    setError('');
    try {
      const repos = await apiRequest<GitHubRepoApiItem[]>(
        `/api/github/repositories?connection_id=${encodeURIComponent(connId)}`
      );
      setGithubRepos(repos);
      if (repos.length > 0 && !mbConfig.repoUrl.trim()) {
        setMbConfig((prev) => ({ ...prev, repoUrl: repos[0].clone_url }));
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load GitHub repositories for the selected connection.');
    } finally {
      setLoadingRepos(false);
    }
  };

  const handleSavePat = async () => {
    if (!patName.trim() || !patToken.trim()) {
      setError('Enter both a connection name and a GitHub Personal Access Token.');
      return;
    }
    setSavingPat(true);
    setError('');
    try {
      const created = await createGithubConnection({
        connection_name: patName.trim(),
        access_token: patToken.trim(),
      });
      setMbConfig((prev) => ({
        ...prev,
        githubConnectionId: created.id,
        credentialsRef: created.connection_name,
      }));
      setPatName('');
      setPatToken('');
      setShowAddPat(false);
      addToast({
        type: 'success',
        title: 'GitHub PAT Connected',
        description: `Verified ${created.github_username || created.connection_name}.`,
      });
      await handleLoadRepos(created.id);
    } catch (err: any) {
      setError(err?.message || 'Failed to verify and store GitHub PAT.');
    } finally {
      setSavingPat(false);
    }
  };

  const handleScanRepository = async () => {
    if (!mbConfig.repoUrl.trim()) {
      setError('Enter a Repository URL before scanning.');
      return;
    }
    const dirErr = validateApplicationDirectory(mbConfig.applicationDirectory);
    if (dirErr) {
      setError(dirErr);
      return;
    }
    const connId = mbConfig.githubConnectionId || githubConnections[0]?.id;
    if (!connId) {
      setError('Connect and select a GitHub PAT before scanning repository branches.');
      return;
    }

    const normAppDir = normalizeApplicationDirectory(mbConfig.applicationDirectory);
    const effectiveJfPath = normalizeJenkinsfilePath(
      jenkinsfilePathTouched ? mbConfig.defaultJenkinsfilePath : deriveJenkinsfilePath(normAppDir)
    );

    setError('');
    setScanning(true);
    try {
      const params = new URLSearchParams({
        connection_id: connId,
        repo_url: mbConfig.repoUrl.trim(),
        application_directory: normAppDir,
        jenkinsfile_path: effectiveJfPath,
      });
      const rows = await apiRequest<GitHubBranchApiItem[]>(
        `/api/github/branches?${params.toString()}`
      );
      const nowIso = new Date().toISOString();
      const discovered: DiscoveredBranch[] = rows.map((row) => ({
        name: row.name,
        lastCommit: row.commit_sha || 'HEAD',
        lastAuthor: 'GitHub Remote',
        updatedAt: nowIso,
        hasExistingJenkinsfile: Boolean(row.has_jenkinsfile),
        jenkinsfilePath: effectiveJfPath,
        detectedBuildFile: row.detected_build_file || undefined,
        detectedLanguage: (row.detected_language as DiscoveredBranch['detectedLanguage']) || 'Java',
        detectedBuildTool: (row.detected_build_tool as DiscoveredBranch['detectedBuildTool']) || 'Maven',
        detectedRuntime: row.detected_runtime || undefined,
        protected: Boolean(row.protected),
        ...(applicationType === 'Infrastructure'
          ? {
              detectedInfraProvider: activeInfraProvider,
              detectedIacFiles:
                activeInfraProvider === 'CloudFormation' ? 'template.yaml' : 'main.tf',
            }
          : {}),
      }));

      const filtered = filterBranchesByPatterns(
        discovered,
        mbConfig.includePattern,
        mbConfig.excludePattern
      );
      const selectedNames = filtered.map((b) => b.name);
      setMbConfig((prev) => ({
        ...prev,
        applicationDirectory: normAppDir,
        defaultJenkinsfilePath: effectiveJfPath,
        githubConnectionId: connId,
        lastScannedAt: nowIso,
        discoveredBranches: discovered,
        selectedBranches: selectedNames,
        branchConfigs: syncBranchConfigs(
          discovered,
          selectedNames,
          effectiveJfPath,
          {},
          undefined,
          undefined,
          normAppDir
        ),
      }));
    } catch (err: any) {
      setError(err?.message || 'GitHub branch scan failed. Verify PAT scopes and repository URL.');
    } finally {
      setScanning(false);
    }
  };

  const toggleBranchSelection = (branchName: string) => {
    setMbConfig((prev) => {
      const exists = prev.selectedBranches.includes(branchName);
      const nextSelected = exists
        ? prev.selectedBranches.filter((b) => b !== branchName)
        : [...prev.selectedBranches, branchName];
      return {
        ...prev,
        selectedBranches: nextSelected,
        branchConfigs: syncBranchConfigs(
          prev.discoveredBranches,
          nextSelected,
          prev.defaultJenkinsfilePath,
          prev.branchConfigs
        ),
      };
    });
  };

  const handleSelectAll = () => {
    const filtered = filterBranchesByPatterns(
      mbConfig.discoveredBranches,
      mbConfig.includePattern,
      mbConfig.excludePattern
    ).map((b) => b.name);
    setMbConfig((prev) => ({
      ...prev,
      selectedBranches: filtered,
      branchConfigs: syncBranchConfigs(
        prev.discoveredBranches,
        filtered,
        prev.defaultJenkinsfilePath,
        prev.branchConfigs
      ),
    }));
  };

  const handleDeselectAll = () => {
    setMbConfig((prev) => ({
      ...prev,
      selectedBranches: [],
      branchConfigs: {},
    }));
  };

  const handleApplyPatterns = (includePattern: string, excludePattern: string) => {
    setMbConfig((prev) => {
      const matching = filterBranchesByPatterns(
        prev.discoveredBranches,
        includePattern,
        excludePattern
      ).map((b) => b.name);
      const nextSelected = prev.discoveredBranches.length > 0 ? matching : prev.selectedBranches;
      return {
        ...prev,
        includePattern,
        excludePattern,
        selectedBranches: nextSelected,
        branchConfigs: syncBranchConfigs(
          prev.discoveredBranches,
          nextSelected,
          prev.defaultJenkinsfilePath,
          prev.branchConfigs
        ),
      };
    });
  };

  const normalizedMbAppDir = normalizeApplicationDirectory(mbConfig.applicationDirectory || './');
  const resolvedMbDefaultJf = normalizeJenkinsfilePath(
    jenkinsfilePathTouched
      ? mbConfig.defaultJenkinsfilePath
      : deriveJenkinsfilePath(normalizedMbAppDir)
  );
  const mbCrossConflicts = useMemo(() => {
    if (!mbConfig.repoUrl.trim() || mbConfig.selectedBranches.length === 0) return [];
    const targets = mbConfig.selectedBranches.map((br) => ({
      branch: br,
      jenkinsfilePath: normalizeJenkinsfilePath(
        mbConfig.branchConfigs?.[br]?.jenkinsfilePath || resolvedMbDefaultJf
      ),
    }));
    return findPipelineJenkinsfileConflicts(
      {
        repoUrl: mbConfig.repoUrl.trim(),
        targets,
      },
      state.pipelines
    );
  }, [
    mbConfig.repoUrl,
    mbConfig.selectedBranches,
    mbConfig.branchConfigs,
    resolvedMbDefaultJf,
    state.pipelines,
  ]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!name.trim()) {
      setError('Pipeline Name is required.');
      return;
    }
    if (!identifier.trim()) {
      setError('Pipeline Identifier is required.');
      return;
    }
    if (!mbConfig.repoUrl.trim()) {
      setError('Repository URL is required.');
      return;
    }
    const appDirErr = validateApplicationDirectory(mbConfig.applicationDirectory);
    if (appDirErr) {
      setError(appDirErr);
      return;
    }
    if (mbConfig.discoveredBranches.length === 0) {
      setError('Click "Scan Repository" to discover and select branches.');
      return;
    }
    if (mbConfig.selectedBranches.length === 0) {
      setError('Select at least one branch.');
      return;
    }
    if (mbCrossConflicts.length > 0) {
      const c = mbCrossConflicts[0];
      setError(
        `Jenkinsfile path conflict: pipeline "${c.conflictingPipelineName}" already manages "${c.jenkinsfilePath}" on branch "${c.branch}" for this repository. Select a different Application Directory or Jenkinsfile Path.`
      );
      return;
    }

    if (applicationType === 'Infrastructure') {
      const effectiveCredId =
        awsCredSource === 'access_key' && !awsCredIdTouched && name.trim()
          ? `${slugifyIdentifier(name).replace(/_/g, '-')}-aws-creds`
          : (activeAwsDefaults.awsCredentialsId || '').trim() || 'aws-prod-credentials';
      const effectiveRegion = (activeAwsDefaults.awsRegion || '').trim() || 'us-east-1';
      let effectiveConnectorRef = activeAwsDefaults.awsConnectorRef || '';
      let effectiveAwsSecretRef = activeAwsDefaults.awsSecretRef;

      if (awsCredSource === 'access_key') {
        if (!awsAccessKeyId.trim() || !awsSecretAccessKey.trim()) {
          setError(
            'Enter your AWS Access Key ID and AWS Secret Access Key (or switch to Existing AWS Connector / IAM Role).'
          );
          return;
        }
        setSavingAwsCreds(true);
        try {
          const awsRes = await apiRequest<{
            status: string;
            credentials_id: string;
            credential_reference: string;
            masked_access_key: string;
            jenkins_synced: boolean;
            message: string;
          }>('/api/credentials/aws', {
            method: 'POST',
            body: JSON.stringify({
              credentials_id: effectiveCredId,
              access_key_id: awsAccessKeyId.trim(),
              secret_access_key: awsSecretAccessKey.trim(),
              region: effectiveRegion,
              description: `AWS IAM credentials for pipeline ${name.trim()}`,
              sync_to_jenkins: true,
            }),
          });
          effectiveAwsSecretRef = awsRes.credential_reference;
          addToast({
            type: awsRes.jenkins_synced ? 'success' : 'info',
            title: awsRes.jenkins_synced
              ? 'AWS Credentials Created in Jenkins'
              : 'AWS Credentials Encrypted in Vault',
            description: awsRes.message,
          });
        } catch (err: any) {
          setSavingAwsCreds(false);
          setError(
            err?.message ||
              'Failed to create AWS credentials in Jenkins. Verify Jenkins connectivity or credentials.'
          );
          return;
        } finally {
          setSavingAwsCreds(false);
        }

        const nowIso = new Date().toISOString();
        const secretIdentifier = `${slugifyIdentifier(effectiveCredId)}_aws_secret`;
        const connIdentifier = slugifyIdentifier(`${name.trim()}_aws`);
        const accessTail = awsAccessKeyId.trim().slice(-4);
        const secretItem: SecretItem = {
          id: createId('sec'),
          name: `${name.trim()} AWS Credentials`,
          identifier: secretIdentifier,
          type: 'Text',
          description: `Encrypted AWS IAM Access Key & Secret bound to Jenkins credential "${effectiveCredId}" (${effectiveRegion}).`,
          scope: 'Project',
          maskedPreview: `AKIA••••••••${accessTail} / ••••••••••••••••`,
          referencedByCount: 1,
          allowedPipelines: [name.trim()],
          createdAt: nowIso,
          updatedAt: nowIso,
          createdBy: actorName,
        };
        upsertSecret(secretItem);

        const awsConn: Connector = {
          id: createId('conn'),
          name: `${name.trim()} AWS`,
          identifier: connIdentifier,
          type: 'AWS',
          description: `AWS Access Key credential bound in Jenkins as "${effectiveCredId}" (${effectiveRegion}).`,
          status: 'Connected',
          lastTestedAt: nowIso,
          config: {
            authMethod: 'AccessKey',
            region: effectiveRegion,
            jenkinsCredentialsId: effectiveCredId,
            accessKeyRef: `<+secrets.getValue("${secretIdentifier}_access_key")>`,
            secretKeyRef: `<+secrets.getValue("${secretIdentifier}")>`,
            ...(effectiveAwsSecretRef ? { backendSecretRef: effectiveAwsSecretRef } : {}),
          },
          createdAt: nowIso,
        };
        upsertConnector(awsConn);
        effectiveConnectorRef = awsConn.identifier;
      }

      const nextAws = {
        ...activeAwsDefaults,
        awsAuthMode:
          awsCredSource === 'iam_role'
            ? ('iam_instance_role' as const)
            : ('jenkins_aws_credentials' as const),
        awsConnectorRef: effectiveConnectorRef,
        awsCredentialsId: effectiveCredId,
        ...(effectiveAwsSecretRef ? { awsSecretRef: effectiveAwsSecretRef } : {}),
        awsRegion: effectiveRegion,
      };
      const syncedBranchConfigs: Record<string, BranchBuildConfig> = {};
      Object.entries(mbConfig.branchConfigs).forEach(([bName, bCfg]) => {
        const syncedStages =
          bCfg.stages.length > 0
            ? bCfg.stages.map((st) => ({
                ...st,
                steps: st.steps.map((step) =>
                  applyInfraDefaultsToStep(step, nextAws, {
                    repoUrl: mbConfig.repoUrl,
                    branch: bName,
                  })
                ),
              }))
            : bCfg.stages;
        syncedBranchConfigs[bName] = {
          ...bCfg,
          infraProvider: activeInfraProvider,
          awsAuthMode: nextAws.awsAuthMode,
          awsConnectorRef: nextAws.awsConnectorRef,
          awsCredentialsId: nextAws.awsCredentialsId,
          ...(nextAws.awsSecretRef ? { awsSecretRef: nextAws.awsSecretRef } : {}),
          awsRegion: nextAws.awsRegion,
          stages: syncedStages,
        };
      });
      const nextMbConfig: MultibranchPipelineConfig = {
        ...mbConfig,
        infraProvider: activeInfraProvider,
        infraAwsDefaults: nextAws,
        branchConfigs: syncedBranchConfigs,
      };
      setMbConfig(nextMbConfig);
      onOpenStudio(nextMbConfig);
      return;
    }

    onOpenStudio();
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="w-full max-w-4xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
    >
      {/* Header */}
      <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-[#0C3346]" />
            <h2 className="text-base font-semibold text-[#0C3346]">
              Configure Multibranch Repository & Branches
            </h2>
          </div>
          <p className="text-xs text-[#64748B] mt-0.5">
            Scan repository branches with automatic build detection, then manage each branch pipeline independently with Stage Templates.
          </p>
        </div>

        <button
          type="button"
          onClick={onCancel}
          className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Body */}
      <div className="p-6 overflow-y-auto space-y-5 flex-1">
        {error && (
          <div className="px-3.5 py-2.5 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-[#0F2433] mb-1">
              Pipeline Name <span className="text-rose-700">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., core-orders-multibranch"
              className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346]"
              autoFocus
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#0F2433] mb-1">
              Pipeline Identifier <span className="text-rose-700">*</span>
            </label>
            <input
              type="text"
              value={identifier}
              onChange={(e) => {
                setIdentifierTouched(true);
                setIdentifier(e.target.value);
              }}
              placeholder="core_orders_multibranch"
              className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#0F2433] mb-1">
              Workload Type
            </label>
            <select
              value={applicationType}
              onChange={(e) => {
                const nextType = e.target.value as ApplicationType;
                setApplicationType(nextType);
                if (mbConfig.discoveredBranches.length > 0) {
                  const reDiscovered = mbConfig.discoveredBranches.map((b) => ({
                    ...b,
                    ...(nextType === 'Infrastructure'
                      ? {
                          detectedInfraProvider: activeInfraProvider,
                          detectedIacFiles:
                            activeInfraProvider === 'CloudFormation' ? 'template.yaml' : 'main.tf',
                        }
                      : {}),
                  }));
                  const filtered = filterBranchesByPatterns(
                    reDiscovered,
                    mbConfig.includePattern,
                    mbConfig.excludePattern
                  );
                  const selectedNames = filtered.map((b) => b.name);
                  const nextConfigs: Record<string, BranchBuildConfig> = {};
                  for (const bName of selectedNames) {
                    const disc =
                      reDiscovered.find((d) => d.name === bName) || reDiscovered[0];
                    const cfg = createBranchBuildConfigFromDiscovered(
                      disc,
                      mbConfig.defaultJenkinsfilePath,
                      name || 'service-app',
                      mbConfig.globalSecurity,
                      mbConfig.containerization,
                      {
                        applicationType: nextType,
                        infraProvider: activeInfraProvider,
                        awsDefaults: activeAwsDefaults,
                      }
                    );
                    if (nextType === 'Infrastructure' && prepopulateInfraStages) {
                      cfg.stages = createDefaultInfrastructureStages(
                        activeInfraProvider,
                        mbConfig.repoUrl,
                        bName,
                        activeAwsDefaults
                      );
                    }
                    nextConfigs[bName] = cfg;
                  }
                  setMbConfig((prev) => ({
                    ...prev,
                    discoveredBranches: reDiscovered,
                    selectedBranches: selectedNames,
                    branchConfigs: nextConfigs,
                  }));
                }
              }}
              className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
            >
              <option value="WebApplication">Web Application</option>
              <option value="LLMApplication">LLM Application</option>
              <option value="MLApplication">ML Application</option>
              <option value="Infrastructure">Infrastructure</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[#0F2433] mb-1">Description</label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional description of this multibranch pipeline..."
            className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
          />
        </div>

        {applicationType === 'Infrastructure' && (
          <div className="rounded-lg border border-emerald-200 bg-[#F4F7FA] p-4 space-y-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0C3346]">
                Infrastructure IaC Engine
              </span>
              <span className="text-[11px] text-[#64748B]">
                Scopes Pipeline Studio stage options &amp; inline commands
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(['Terraform', 'CloudFormation'] as InfraProvider[]).map((prov) => (
                <button
                  key={prov}
                  type="button"
                  onClick={() => {
                    setMbConfig((prev) => {
                      const nextWorkDir =
                        prov === 'CloudFormation' ? 'infra/prod' : 'terraform/prod';
                      const nextAws = {
                        ...activeAwsDefaults,
                        ...(prev.infraAwsDefaults || {}),
                        workingDirectory:
                          prev.infraAwsDefaults?.workingDirectory === 'terraform/prod' ||
                          prev.infraAwsDefaults?.workingDirectory === 'infra/prod' ||
                          !prev.infraAwsDefaults?.workingDirectory
                            ? nextWorkDir
                            : prev.infraAwsDefaults.workingDirectory,
                      };
                      const nextDiscovered = prev.discoveredBranches.map((b) => ({
                        ...b,
                        detectedInfraProvider: prov,
                        detectedIacFiles: prov === 'CloudFormation' ? 'template.yaml' : 'main.tf',
                      }));
                      const updatedBranches: Record<string, BranchBuildConfig> = {};
                      Object.entries(prev.branchConfigs).forEach(([bName, bCfg]) => {
                        updatedBranches[bName] = {
                          ...bCfg,
                          infraProvider: prov,
                          stages:
                            bCfg.stages.length > 0
                              ? createDefaultInfrastructureStages(
                                  prov,
                                  prev.repoUrl,
                                  bName,
                                  nextAws
                                )
                              : bCfg.stages,
                        };
                      });
                      return {
                        ...prev,
                        infraProvider: prov,
                        infraAwsDefaults: nextAws,
                        discoveredBranches: nextDiscovered,
                        branchConfigs: updatedBranches,
                      };
                    });
                  }}
                  className={`p-3 rounded-lg border text-left transition-all cursor-pointer ${
                    activeInfraProvider === prov
                      ? 'border-[#0C3346] bg-[#EBF2F7]'
                      : 'border-[#CBD5E1] bg-[#F4F7FA] hover:border-[#9EB5C9]'
                  }`}
                >
                  <div className="text-xs font-semibold text-[#0C3346]">
                    {prov === 'Terraform' ? 'Terraform (HCL)' : 'AWS CloudFormation'}
                  </div>
                  <div className="text-[11px] text-[#64748B] mt-0.5">
                    {prov === 'Terraform'
                      ? 'Checkout → Format → Validate → IaC Security → Plan → Approval → Apply'
                      : 'Checkout → Validate → Package → IaC Security → Change Set → Approval → Deploy'}
                  </div>
                </button>
              ))}
            </div>

            <div className="pt-2 border-t border-[#DCE4EC] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-amber-700" />
                  <span className="text-xs font-semibold text-amber-700">
                    AWS Account Credentials &amp; Region
                  </span>
                </div>
                <span className="text-[11px] text-[#64748B]">
                  Bound via Jenkins AWS Credentials in generated Jenkinsfiles
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAwsCredSource('access_key');
                    updateInfraAwsDefaults({ awsAuthMode: 'jenkins_aws_credentials' });
                  }}
                  className={`px-3 py-2 rounded-md border text-left text-[11px] font-semibold transition-colors cursor-pointer ${
                    awsCredSource === 'access_key'
                      ? 'border-amber-400 bg-amber-50 text-amber-700'
                      : 'border-[#CBD5E1] bg-[#F4F7FA] text-[#475569] hover:text-[#0C3346]'
                  }`}
                >
                  AWS Access Key &amp; Secret
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAwsCredSource('existing_connector');
                    updateInfraAwsDefaults({ awsAuthMode: 'jenkins_aws_credentials' });
                  }}
                  className={`px-3 py-2 rounded-md border text-left text-[11px] font-semibold transition-colors cursor-pointer ${
                    awsCredSource === 'existing_connector'
                      ? 'border-amber-400 bg-amber-50 text-amber-700'
                      : 'border-[#CBD5E1] bg-[#F4F7FA] text-[#475569] hover:text-[#0C3346]'
                  }`}
                >
                  Existing AWS Connector / ID
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAwsCredSource('iam_role');
                    updateInfraAwsDefaults({ awsAuthMode: 'iam_instance_role' });
                  }}
                  className={`px-3 py-2 rounded-md border text-left text-[11px] font-semibold transition-colors cursor-pointer ${
                    awsCredSource === 'iam_role'
                      ? 'border-amber-400 bg-amber-50 text-amber-700'
                      : 'border-[#CBD5E1] bg-[#F4F7FA] text-[#475569] hover:text-[#0C3346]'
                  }`}
                >
                  Jenkins IAM Role / OIDC
                </button>
              </div>

              {awsCredSource === 'access_key' && (
                <div className="space-y-3 p-3.5 rounded-lg border border-amber-200 bg-[#F4F7FA]">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-[#0F2433] mb-1">
                        AWS Access Key ID <span className="text-rose-700">*</span>
                      </label>
                      <input
                        type="text"
                        value={awsAccessKeyId}
                        onChange={(e) => setAwsAccessKeyId(e.target.value)}
                        placeholder="AKIAIOSFODNN7EXAMPLE"
                        className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#0F2433] mb-1">
                        AWS Secret Access Key <span className="text-rose-700">*</span>
                      </label>
                      <div className="relative">
                        <input
                          type={showAwsSecretKey ? 'text' : 'password'}
                          value={awsSecretAccessKey}
                          onChange={(e) => setAwsSecretAccessKey(e.target.value)}
                          placeholder="wJalrXUtnFEMI/K7MDENG/bPxRfiCY..."
                          className="w-full pl-3 pr-9 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] font-mono"
                        />
                        <button
                          type="button"
                          onClick={() => setShowAwsSecretKey((v) => !v)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0C3346] cursor-pointer"
                          aria-label={showAwsSecretKey ? 'Hide secret key' : 'Show secret key'}
                        >
                          {showAwsSecretKey ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-[#0F2433] mb-1">
                        Jenkins AWS Credentials ID <span className="text-rose-700">*</span>
                      </label>
                      <input
                        type="text"
                        value={
                          awsCredIdTouched
                            ? activeAwsDefaults.awsCredentialsId || ''
                            : name.trim()
                            ? `${slugifyIdentifier(name).replace(/_/g, '-')}-aws-creds`
                            : activeAwsDefaults.awsCredentialsId || 'aws-prod-credentials'
                        }
                        onChange={(e) => {
                          setAwsCredIdTouched(true);
                          updateInfraAwsDefaults({ awsCredentialsId: e.target.value });
                        }}
                        placeholder="aws-prod-credentials"
                        className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#0F2433] mb-1">AWS Region</label>
                      <input
                        type="text"
                        value={activeAwsDefaults.awsRegion || 'us-east-1'}
                        onChange={(e) => updateInfraAwsDefaults({ awsRegion: e.target.value })}
                        placeholder="us-east-1"
                        className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                      />
                    </div>
                  </div>
                </div>
              )}

              {awsCredSource === 'existing_connector' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-[#0F2433] mb-1">AWS Connector</label>
                    <select
                      value={activeAwsDefaults.awsConnectorRef || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        const found = awsConnectors.find((c) => c.identifier === val);
                        setAwsCredIdTouched(true);
                        updateInfraAwsDefaults({
                          awsConnectorRef: val,
                          ...(found?.config?.region ? { awsRegion: found.config.region } : {}),
                          ...(val
                            ? { awsCredentialsId: found?.config?.jenkinsCredentialsId || val }
                            : {}),
                        });
                      }}
                      className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                    >
                      <option value="">Custom Jenkins Credential ID</option>
                      {awsConnectors.map((c) => (
                        <option key={c.id} value={c.identifier}>
                          {c.name} ({c.config?.region || 'us-east-1'})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#0F2433] mb-1">
                      Jenkins AWS Credentials ID
                    </label>
                    <input
                      type="text"
                      value={activeAwsDefaults.awsCredentialsId || ''}
                      onChange={(e) => {
                        setAwsCredIdTouched(true);
                        updateInfraAwsDefaults({ awsCredentialsId: e.target.value });
                      }}
                      placeholder="aws-prod-credentials"
                      className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#0F2433] mb-1">AWS Region</label>
                    <input
                      type="text"
                      value={activeAwsDefaults.awsRegion || 'us-east-1'}
                      onChange={(e) => updateInfraAwsDefaults({ awsRegion: e.target.value })}
                      className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                </div>
              )}

              {awsCredSource === 'iam_role' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                  <div>
                    <label className="block text-xs text-[#0F2433] mb-1">AWS Region</label>
                    <input
                      type="text"
                      value={activeAwsDefaults.awsRegion || 'us-east-1'}
                      onChange={(e) => updateInfraAwsDefaults({ awsRegion: e.target.value })}
                      className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                  <div className="text-[11px] text-[#64748B] py-2">
                    Uses the Jenkins agent EC2 Instance Profile or EKS IRSA OIDC IAM Role.
                  </div>
                </div>
              )}

              <div className="px-3 py-2 rounded bg-[#F4F7FA] border border-[#DCE4EC] text-[11px] font-mono text-[#475569]">
                {awsCredSource !== 'iam_role'
                  ? `Jenkins binding: AmazonWebServicesCredentialsBinding(credentialsId: "${
                      awsCredSource === 'access_key' && !awsCredIdTouched && name.trim()
                        ? `${slugifyIdentifier(name).replace(/_/g, '-')}-aws-creds`
                        : activeAwsDefaults.awsCredentialsId || 'aws-prod-credentials'
                    }") · AWS_DEFAULT_REGION="${activeAwsDefaults.awsRegion || 'us-east-1'}"`
                  : `Jenkins binding: Agent IAM Instance Role / OIDC · AWS_DEFAULT_REGION="${activeAwsDefaults.awsRegion || 'us-east-1'}"`}
              </div>
            </div>

            {activeInfraProvider === 'Terraform' && (
              <div className="pt-2 border-t border-[#DCE4EC]">
                <TerraformVariableConfigPanel
                  repoUrl={mbConfig.repoUrl}
                  branch={mbConfig.selectedBranches[0] || mbConfig.discoveredBranches[0]?.name || 'main'}
                  githubConnectionId={mbConfig.githubConnectionId}
                  workingDirectory={activeAwsDefaults.workingDirectory || 'terraform/prod'}
                  onWorkingDirectoryChange={(dir) =>
                    updateInfraAwsDefaults({ workingDirectory: dir })
                  }
                  autoLoadedVarFiles={activeAwsDefaults.autoLoadedVarFiles || []}
                  selectedVarFiles={activeAwsDefaults.selectedVarFiles || []}
                  runtimeVars={activeAwsDefaults.runtimeVars || []}
                  planOutFile={activeAwsDefaults.planOutFile || 'tfplan'}
                  secrets={state.secrets}
                  compact
                  onChange={(patch) => updateInfraAwsDefaults(patch)}
                />
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-[#0F2433] cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={prepopulateInfraStages}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setPrepopulateInfraStages(checked);
                  setMbConfig((prev) => {
                    const prov = prev.infraProvider || 'Terraform';
                    const updated: Record<string, BranchBuildConfig> = {};
                    Object.entries(prev.branchConfigs).forEach(([bName, bCfg]) => {
                      updated[bName] = {
                        ...bCfg,
                        stages: checked
                          ? createDefaultInfrastructureStages(
                              prov,
                              prev.repoUrl,
                              bName,
                              activeAwsDefaults
                            )
                          : [],
                      };
                    });
                    return { ...prev, branchConfigs: updated };
                  });
                }}
                className="rounded border-[#CBD5E1] bg-[#F4F7FA] text-[#0C3346]"
              />
              <span>
                Pre-populate all default {activeInfraProvider} stages on scanned branches (leave unchecked to start empty and add stage by stage yourself, same as Web)
              </span>
            </label>
          </div>
        )}

        {/* Repository Configuration */}
        <div className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#0C3346]">
              <FolderGit2 className="w-4 h-4 text-[#0C3346]" />
              <span>Repository Configuration</span>
            </div>
            <span className="text-[11px] text-[#64748B]">
              Jenkinsfiles will be generated and pushed to selected branches on Save
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#0F2433] mb-1">Git Provider</label>
              <select
                value={mbConfig.provider}
                onChange={(e) =>
                  setMbConfig((prev) => ({
                    ...prev,
                    provider: e.target.value as 'GitHub' | 'GitLab' | 'Bitbucket',
                  }))
                }
                className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
              >
                <option value="GitHub">GitHub</option>
                <option value="GitLab">GitLab</option>
                <option value="Bitbucket">Bitbucket</option>
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs text-[#0F2433]">
                  GitHub Connection (Encrypted PAT)
                </label>
                <button
                  type="button"
                  onClick={() => setShowAddPat((v) => !v)}
                  className="text-[11px] font-medium text-[#0C3346] hover:underline cursor-pointer"
                >
                  {showAddPat ? 'Cancel' : '+ Connect GitHub PAT'}
                </button>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={mbConfig.githubConnectionId || githubConnections[0]?.id || ''}
                  onChange={(e) => {
                    const cid = e.target.value;
                    const gc = githubConnections.find((g) => g.id === cid);
                    setMbConfig((prev) => ({
                      ...prev,
                      githubConnectionId: cid,
                      credentialsRef: gc?.connection_name || prev.credentialsRef,
                    }));
                    if (cid) void handleLoadRepos(cid);
                  }}
                  className="flex-1 px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                >
                  <option value="">
                    {githubConnections.length === 0
                      ? 'No GitHub PAT connected — click "+ Connect GitHub PAT"'
                      : 'Select GitHub connection...'}
                  </option>
                  {githubConnections.map((gc) => (
                    <option key={gc.id} value={gc.id}>
                      {gc.connection_name} {gc.github_username ? `(@${gc.github_username})` : ''} ·{' '}
                      {gc.masked_token}
                    </option>
                  ))}
                  {gitConnectors.map((c) => (
                    <option key={c.id} value={c.id}>
                      CI Connector: {c.name} ({c.type})
                    </option>
                  ))}
                </select>
                {(mbConfig.githubConnectionId || githubConnections[0]?.id) && (
                  <button
                    type="button"
                    disabled={loadingRepos}
                    onClick={() =>
                      void handleLoadRepos(mbConfig.githubConnectionId || githubConnections[0]?.id)
                    }
                    className="px-2.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs text-[#0C3346] cursor-pointer whitespace-nowrap"
                  >
                    {loadingRepos ? 'Loading...' : 'Fetch Repos'}
                  </button>
                )}
              </div>
            </div>
          </div>

          {showAddPat && (
            <div className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] p-3.5 space-y-2.5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={patName}
                  onChange={(e) => setPatName(e.target.value)}
                  placeholder="Connection name (e.g. github-prod-pat)"
                  className="px-3 py-2 rounded-md bg-white border border-[#CBD5E1] text-xs text-[#0C3346]"
                />
                <input
                  type="password"
                  value={patToken}
                  onChange={(e) => setPatToken(e.target.value)}
                  placeholder="ghp_... or github_pat_..."
                  className="px-3 py-2 rounded-md bg-white border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#64748B]">
                  Stored encrypted with repo &amp; webhook scopes; verified live against GitHub API.
                </span>
                <button
                  type="button"
                  disabled={savingPat}
                  onClick={() => void handleSavePat()}
                  className="px-3 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] disabled:opacity-60 text-xs font-semibold text-white cursor-pointer"
                >
                  {savingPat ? 'Verifying...' : 'Verify & Connect PAT'}
                </button>
              </div>
            </div>
          )}

          {githubRepos.length > 0 && (
            <div>
              <label className="block text-xs text-[#0F2433] mb-1">
                Pick Accessible GitHub Repository
              </label>
              <select
                value={mbConfig.repoUrl}
                onChange={(e) =>
                  setMbConfig((prev) => ({
                    ...prev,
                    repoUrl: e.target.value,
                    discoveredBranches: [],
                    selectedBranches: [],
                    branchConfigs: {},
                  }))
                }
                className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
              >
                <option value="">-- Select repository or type URL below --</option>
                {githubRepos.map((repo) => (
                  <option key={repo.id} value={repo.clone_url}>
                    {repo.full_name} {repo.private ? '(private)' : '(public)'} · default: {repo.default_branch}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-start">
            <div className="md:col-span-2">
              <label className="block text-xs text-[#0F2433] mb-1">
                Repository URL <span className="text-rose-700">*</span>
              </label>
              <input
                type="text"
                value={mbConfig.repoUrl}
                onChange={(e) =>
                  setMbConfig((prev) => ({ ...prev, repoUrl: e.target.value }))
                }
                placeholder="https://github.com/your-org/your-service.git"
                className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
              />
            </div>

            <div>
              <label className="block text-xs text-[#0F2433] mb-1">
                Application Directory
              </label>
              <input
                type="text"
                value={mbConfig.applicationDirectory ?? './'}
                onChange={(e) => {
                  const rawDir = e.target.value;
                  const dirValid = !validateApplicationDirectory(rawDir);
                  setMbConfig((prev) => {
                    const nextJf =
                      !jenkinsfilePathTouched && dirValid
                        ? deriveJenkinsfilePath(rawDir)
                        : prev.defaultJenkinsfilePath;
                    const relDir = dirValid ? toRepoRelativeDir(rawDir) : undefined;
                    const updatedDiscovered = prev.discoveredBranches.map((d) => ({
                      ...d,
                      jenkinsfilePath: !jenkinsfilePathTouched && dirValid ? nextJf : d.jenkinsfilePath,
                    }));
                    const updatedBranches: Record<string, BranchBuildConfig> = {};
                    Object.entries(prev.branchConfigs).forEach(([bName, bCfg]) => {
                      updatedBranches[bName] = {
                        ...bCfg,
                        jenkinsfilePath:
                          !jenkinsfilePathTouched && dirValid ? nextJf : bCfg.jenkinsfilePath,
                        ...(relDir && applicationType !== 'Infrastructure'
                          ? { workingDirectory: relDir }
                          : {}),
                      };
                    });
                    return {
                      ...prev,
                      applicationDirectory: rawDir,
                      defaultJenkinsfilePath: nextJf,
                      discoveredBranches: updatedDiscovered,
                      branchConfigs: updatedBranches,
                    };
                  });
                }}
                onBlur={() => {
                  const normDir = normalizeApplicationDirectory(mbConfig.applicationDirectory);
                  const nextJf = !jenkinsfilePathTouched
                    ? deriveJenkinsfilePath(normDir)
                    : mbConfig.defaultJenkinsfilePath;
                  setMbConfig((prev) => ({
                    ...prev,
                    applicationDirectory: normDir,
                    defaultJenkinsfilePath: nextJf,
                  }));
                }}
                placeholder="./"
                className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
              />
              <p className="text-[11px] text-[#64748B] mt-1">
                Root <span className="font-mono">./</span> or subdir (e.g.{' '}
                <span className="font-mono">services/api</span>)
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs text-[#0F2433]">Jenkinsfile Path</label>
                {jenkinsfilePathTouched && (
                  <button
                    type="button"
                    onClick={() => {
                      const nextJf = deriveJenkinsfilePath(mbConfig.applicationDirectory);
                      setJenkinsfilePathTouched(false);
                      setMbConfig((prev) => {
                        const updatedBranches: Record<string, BranchBuildConfig> = {};
                        Object.entries(prev.branchConfigs).forEach(([bName, bCfg]) => {
                          updatedBranches[bName] = { ...bCfg, jenkinsfilePath: nextJf };
                        });
                        return {
                          ...prev,
                          defaultJenkinsfilePath: nextJf,
                          discoveredBranches: prev.discoveredBranches.map((d) => ({
                            ...d,
                            jenkinsfilePath: nextJf,
                          })),
                          branchConfigs: updatedBranches,
                        };
                      });
                    }}
                    className="text-[11px] font-medium text-[#0C3346] hover:underline cursor-pointer"
                  >
                    Auto-sync
                  </button>
                )}
              </div>
              <input
                type="text"
                value={mbConfig.defaultJenkinsfilePath}
                onChange={(e) => {
                  const nextJf = e.target.value;
                  setJenkinsfilePathTouched(true);
                  setMbConfig((prev) => {
                    const updatedBranches: Record<string, BranchBuildConfig> = {};
                    Object.entries(prev.branchConfigs).forEach(([bName, bCfg]) => {
                      updatedBranches[bName] = { ...bCfg, jenkinsfilePath: nextJf };
                    });
                    return {
                      ...prev,
                      defaultJenkinsfilePath: nextJf,
                      discoveredBranches: prev.discoveredBranches.map((d) => ({
                        ...d,
                        jenkinsfilePath: nextJf,
                      })),
                      branchConfigs: updatedBranches,
                    };
                  });
                }}
                placeholder="Jenkinsfile"
                className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
              />
              <p className="text-[11px] text-[#64748B] mt-1 font-mono truncate">
                Script path: {resolvedMbDefaultJf}
              </p>
            </div>
          </div>

          {mbCrossConflicts.length > 0 && (
            <div className="px-3.5 py-2.5 rounded-md border border-rose-200 bg-rose-50 text-xs text-rose-700 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  Jenkinsfile Path Conflict Detected Across Pipelines
                </div>
                <div className="text-[11px] mt-0.5">
                  {mbCrossConflicts.slice(0, 2).map((c) => (
                    <div key={`${c.conflictingPipelineId}-${c.branch}`}>
                      Pipeline &ldquo;{c.conflictingPipelineName}&rdquo; already manages{' '}
                      <span className="font-mono">{c.jenkinsfilePath}</span> on branch{' '}
                      <span className="font-mono">{c.branch}</span>.
                    </div>
                  ))}
                  Change the Application Directory or Jenkinsfile Path to avoid overwriting another pipeline&apos;s Jenkinsfile.
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="text-[11px] text-[#64748B] font-mono">
              {mbConfig.githubConnectionId ? (
                <span>
                  GitHub Connection ID:{' '}
                  <span className="text-[#0F2433]">{mbConfig.githubConnectionId}</span>
                </span>
              ) : (
                <span>Select or connect a GitHub PAT to scan live repository branches</span>
              )}
            </div>
            <button
              type="button"
              onClick={handleScanRepository}
              disabled={scanning}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-60 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
              <span>{scanning ? 'Scanning Repository...' : 'Scan Repository'}</span>
            </button>
          </div>
        </div>

        {/* Discovered Branches & Future Branch Auto-Onboarding */}
        {mbConfig.discoveredBranches.length > 0 && (
          <div className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h4 className="text-xs font-semibold text-[#0C3346]">
                  Discovered Branches ({mbConfig.selectedBranches.length} / {mbConfig.discoveredBranches.length} selected)
                </h4>
                <p className="text-[11px] text-[#64748B] mt-0.5">
                  Select branches to include. Branch-specific build & artifact settings can be customized per branch in Pipeline Studio.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSelectAll}
                  className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
                >
                  Select All
                </button>
                <button
                  type="button"
                  onClick={handleDeselectAll}
                  className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-[11px] text-[#0F2433] cursor-pointer"
                >
                  Deselect All
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-[#475569] mb-1">
                  Include Pattern (comma or space separated globs)
                </label>
                <input
                  type="text"
                  value={mbConfig.includePattern}
                  onChange={(e) =>
                    handleApplyPatterns(e.target.value, mbConfig.excludePattern)
                  }
                  placeholder="*, main, develop, feature/*, release/*"
                  className="w-full px-3 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#475569] mb-1">
                  Exclude Pattern
                </label>
                <input
                  type="text"
                  value={mbConfig.excludePattern}
                  onChange={(e) =>
                    handleApplyPatterns(mbConfig.includePattern, e.target.value)
                  }
                  placeholder="e.g., archive/*, wip/*"
                  className="w-full px-3 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                />
              </div>
            </div>

            <div className="divide-y divide-[#DCE4EC] rounded-md border border-[#CBD5E1] bg-[#F4F7FA]">
              {mbConfig.discoveredBranches.map((b) => {
                const checked = mbConfig.selectedBranches.includes(b.name);
                return (
                  <label
                    key={b.name}
                    className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[#EDF2F7] cursor-pointer"
                  >
                    <div className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleBranchSelection(b.name)}
                        className="rounded border-[#CBD5E1] bg-[#F4F7FA] text-[#0C3346]"
                      />
                      <div>
                        <div className="text-xs font-mono font-semibold text-[#0C3346]">
                          {b.name}
                        </div>
                        <div className="text-[11px] text-[#64748B] font-mono">
                          {b.lastCommit.slice(0, 8)} · {b.lastAuthor}
                        </div>
                      </div>
                    </div>

                    <div className="text-[11px] font-mono text-[#64748B] flex items-center gap-2">
                      {applicationType === 'Infrastructure' ? (
                        <>
                          <span className="px-1.5 py-0.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[#0F2433]">
                            {b.detectedIacFiles ||
                              b.detectedBuildFile ||
                              (activeInfraProvider === 'CloudFormation'
                                ? 'template.yaml'
                                : 'main.tf')}
                          </span>
                          <span className="text-emerald-700">
                            {b.detectedInfraProvider || activeInfraProvider}
                            {b.detectedRuntime ? ` · ${b.detectedRuntime}` : ''}
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="px-1.5 py-0.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-[#0F2433]">
                            {b.detectedBuildFile ||
                              getBuildFileForTool(b.detectedLanguage, b.detectedBuildTool)}
                          </span>
                          <span>
                            {b.detectedLanguage} / {b.detectedBuildTool}
                            {b.detectedRuntime
                              ? ` / ${
                                  b.detectedLanguage === 'Java'
                                    ? `JDK ${b.detectedRuntime}`
                                    : `${b.detectedLanguage} ${b.detectedRuntime}`
                                }`
                              : ''}
                          </span>
                        </>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>

            {/* Future Branch Discovery */}
            <div className="pt-2 border-t border-[#DCE4EC] space-y-3">
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={mbConfig.futureBranchDiscovery}
                  onChange={(e) =>
                    setMbConfig((prev) => ({
                      ...prev,
                      futureBranchDiscovery: e.target.checked,
                    }))
                  }
                  className="mt-0.5 rounded border-[#CBD5E1] bg-[#F4F7FA] text-[#0C3346]"
                />
                <div>
                  <div className="text-xs font-semibold text-[#0C3346]">
                    Automatically onboard future matching branches
                  </div>
                  <p className="text-[11px] text-[#64748B] mt-0.5">
                    When a new matching branch is created, the platform generates its Jenkinsfile, commits & pushes it, then triggers Jenkins branch indexing.
                  </p>
                </div>
              </label>

              {mbConfig.futureBranchDiscovery && (
                <div className="pl-7 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {mbConfig.futureBranchPatterns.map((pat) => (
                      <span
                        key={pat}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#F8FAFC] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                      >
                        <span>{pat}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setMbConfig((prev) => ({
                              ...prev,
                              futureBranchPatterns: prev.futureBranchPatterns.filter(
                                (p) => p !== pat
                              ),
                            }))
                          }
                          className="text-[#64748B] hover:text-rose-700 cursor-pointer"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={futurePatternInput}
                      onChange={(e) => setFuturePatternInput(e.target.value)}
                      placeholder="Add pattern (e.g. feature/*, release/*, hotfix/*)"
                      className="flex-1 max-w-xs px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const val = futurePatternInput.trim();
                        if (!val) return;
                        if (!mbConfig.futureBranchPatterns.includes(val)) {
                          setMbConfig((prev) => ({
                            ...prev,
                            futureBranchPatterns: [...prev.futureBranchPatterns, val],
                          }));
                        }
                        setFuturePatternInput('');
                      }}
                      className="px-3 py-1.5 rounded border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs text-[#0C3346] cursor-pointer"
                    >
                      <span>Add Pattern</span>
                    </button>
                  </div>

                  {stageTemplates.length > 0 && (
                    <div className="pt-2 space-y-1.5">
                      <div className="text-[11px] text-[#475569]">
                        Optional Default Stage Templates for Future Auto-Onboarded Branches:
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {(applicationType === 'Infrastructure'
                          ? stageTemplates.filter(
                              (t) => (t.applicationType || 'WebApplication') === 'Infrastructure'
                            ).length > 0
                            ? stageTemplates.filter(
                                (t) =>
                                  (t.applicationType || 'WebApplication') === 'Infrastructure'
                              )
                            : stageTemplates
                          : stageTemplates
                        ).map((tpl) => {
                          const checked = (mbConfig.defaultTemplateIds || []).includes(tpl.id);
                          return (
                            <label
                              key={tpl.id}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] cursor-pointer transition-colors ${
                                checked
                                  ? 'border-[#0C3346] bg-[#EBF2F7] text-[#0C3346]'
                                  : 'border-[#CBD5E1] bg-[#F4F7FA] text-[#475569] hover:text-[#0C3346]'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setMbConfig((prev) => {
                                    const cur = prev.defaultTemplateIds || [];
                                    return {
                                      ...prev,
                                      defaultTemplateIds: cur.includes(tpl.id)
                                        ? cur.filter((id) => id !== tpl.id)
                                        : [...cur, tpl.id],
                                    };
                                  })
                                }
                              />
                              <span>{tpl.name}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBackToModeSelect}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Change Pipeline Type</span>
        </button>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            Cancel
          </button>

          <button
            type="submit"
            disabled={savingAwsCreds}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-60 text-xs font-semibold text-white cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{savingAwsCreds ? 'Syncing AWS Credentials...' : 'Create Pipeline'}</span>
          </button>
        </div>
      </div>
    </form>
  );
};
