import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  Cpu,
  Eye,
  EyeOff,
  FolderGit2,
  GitBranch,
  GitFork,
  Globe,
  KeyRound,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../services/apiClient';
import { DEFAULT_PIPELINE_SETTINGS } from '../data/mockData';
import { APPLICATION_TYPE_META_LIST } from './workloadMeta';
import {
  ApplicationType,
  Connector,
  InfraProvider,
  MultibranchPipelineConfig,
  Pipeline,
  PipelineMode,
  SecretItem,
  TerraformRuntimeVar,
} from '../types/cicd';
import { createDefaultInfrastructureStages } from '../data/stepCatalog';
import { createId, slugifyIdentifier } from '../utils/formatters';
import {
  createDefaultContainerization,
  createDefaultGlobalSecurity,
} from '../services/jenkinsMultibranchService';
import { MultibranchWizardFlow } from './MultibranchWizardSteps';
import { TerraformVariableConfigPanel } from './TerraformVariableConfigPanel';
import {
  deriveJenkinsfilePath,
  findPipelineJenkinsfileConflicts,
  normalizeApplicationDirectory,
  normalizeJenkinsfilePath,
  validateApplicationDirectory,
} from '../utils/appDirectory';

interface GitHubRepoItem {
  id: number;
  name: string;
  full_name: string;
  clone_url: string;
  default_branch: string;
  private: boolean;
}

function buildInitialMultibranchConfig(
  defaultConnectorId: string,
  defaultGithubConnId?: string
): MultibranchPipelineConfig {
  return {
    provider: 'GitHub',
    repoUrl: '',
    applicationDirectory: './',
    connectorId: defaultConnectorId,
    githubConnectionId: defaultGithubConnId,
    credentialsRef: '',
    defaultJenkinsfilePath: 'Jenkinsfile',
    discoveredBranches: [],
    selectedBranches: [],
    includePattern: '*',
    excludePattern: '',
    futureBranchDiscovery: true,
    futureBranchPatterns: ['feature/*', 'release/*', 'hotfix/*'],
    globalSecurity: createDefaultGlobalSecurity('service'),
    containerization: createDefaultContainerization('service'),
    sharedStages: [],
    branchConfigs: {},
  };
}

export const CreatePipelineWizard: React.FC = () => {
  const {
    state,
    activeProject,
    isCreateWizardOpen,
    setCreateWizardOpen,
    createPipeline,
    upsertConnector,
    upsertSecret,
    githubConnections,
    createGithubConnection,
    testGithubConnection,
    addToast,
  } = useApp();
  const { user } = useAuth();
  const actorName = user?.full_name || user?.username || 'Tenant User';
  const navigate = useNavigate();

  const gitConnectors = state.connectors.filter((c) =>
    ['GitHub', 'GitLab', 'Bitbucket'].includes(c.type)
  );
  const defaultGitConnectorId = gitConnectors[0]?.id || '';
  const defaultGithubConnId = githubConnections[0]?.id || '';

  const [step, setStep] = useState<'pipelineType' | 'workload' | 'details' | 'multibranch'>(
    'pipelineType'
  );
  const [pipelineMode, setPipelineMode] = useState<PipelineMode>('SingleBranch');
  const [mbConfig, setMbConfig] = useState<MultibranchPipelineConfig>(() =>
    buildInitialMultibranchConfig(defaultGitConnectorId, defaultGithubConnId)
  );

  // GitHub PAT inline helper state for Single Branch
  const [selectedGithubConnId, setSelectedGithubConnId] = useState(defaultGithubConnId);
  const [githubRepos, setGithubRepos] = useState<GitHubRepoItem[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [showAddPat, setShowAddPat] = useState(false);
  const [patName, setPatName] = useState('');
  const [patToken, setPatToken] = useState('');
  const [savingPat, setSavingPat] = useState(false);
  const [testingAccess, setTestingAccess] = useState(false);

  const awsConnectors = state.connectors.filter((c) => c.type === 'AWS');
  const defaultAwsConn = awsConnectors[0];

  const [applicationType, setApplicationType] = useState<ApplicationType>('WebApplication');
  const [infraProvider, setInfraProvider] = useState<InfraProvider>('Terraform');
  const [initInfraStages, setInitInfraStages] = useState(false);
  const [awsCredSource, setAwsCredSource] = useState<
    'access_key' | 'existing_connector' | 'iam_role'
  >('access_key');
  const [awsConnectorRef, setAwsConnectorRef] = useState(defaultAwsConn?.identifier || '');
  const [awsCredentialsId, setAwsCredentialsId] = useState(
    defaultAwsConn?.config?.jenkinsCredentialsId || 'aws-prod-credentials'
  );
  const [awsCredIdTouched, setAwsCredIdTouched] = useState(false);
  const [awsAccessKeyId, setAwsAccessKeyId] = useState('');
  const [awsSecretAccessKey, setAwsSecretAccessKey] = useState('');
  const [showAwsSecretKey, setShowAwsSecretKey] = useState(false);
  const [awsRegion, setAwsRegion] = useState(defaultAwsConn?.config?.region || 'us-east-1');
  const [savingAwsCreds, setSavingAwsCreds] = useState(false);

  const [tfWorkingDir, setTfWorkingDir] = useState('terraform/prod');
  const [tfVarFileMode, setTfVarFileMode] = useState<'none' | 'always' | 'if-available'>(
    'if-available'
  );
  const [tfVarFile, setTfVarFile] = useState('');
  const [tfAutoLoadedVarFiles, setTfAutoLoadedVarFiles] = useState<string[]>([]);
  const [tfSelectedVarFiles, setTfSelectedVarFiles] = useState<string[]>([]);
  const [tfRuntimeVars, setTfRuntimeVars] = useState<TerraformRuntimeVar[]>([]);
  const [tfPlanOutFile, setTfPlanOutFile] = useState('tfplan');
  const [name, setName] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [identifierTouched, setIdentifierTouched] = useState(false);
  const [description, setDescription] = useState('');

  // Single Branch Repository Configuration
  const [singleProvider, setSingleProvider] = useState<'GitHub' | 'GitLab' | 'Bitbucket'>('GitHub');
  const [gitConnectorId, setGitConnectorId] = useState(defaultGitConnectorId);
  const [repoUrl, setRepoUrl] = useState('');
  const [applicationDirectory, setApplicationDirectory] = useState('./');
  const [singleBranchChoice, setSingleBranchChoice] = useState('main');
  const [customSingleBranch, setCustomSingleBranch] = useState('');
  const [jenkinsfilePath, setJenkinsfilePath] = useState('Jenkinsfile');
  const [jenkinsfilePathTouched, setJenkinsfilePathTouched] = useState(false);
  const [detectingStack, setDetectingStack] = useState(false);
  const [detectedStack, setDetectedStack] = useState<{
    buildFile?: string | null;
    language?: string;
    buildTool?: string;
    runtime?: string;
    hasJenkinsfile?: boolean;
  } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!identifierTouched) {
      setIdentifier(name ? slugifyIdentifier(name) : '');
    }
    if (awsCredSource === 'access_key' && !awsCredIdTouched) {
      const slug = name.trim() ? slugifyIdentifier(name).replace(/_/g, '-') : '';
      setAwsCredentialsId(slug ? `${slug}-aws-creds` : 'aws-prod-credentials');
    }
  }, [name, identifierTouched, awsCredSource, awsCredIdTouched]);

  useEffect(() => {
    if (pipelineMode === 'Multibranch' && name.trim()) {
      const safe = slugifyIdentifier(name).replace(/_/g, '-');
      setMbConfig((prev) => ({
        ...prev,
        globalSecurity: {
          ...prev.globalSecurity,
          sonarQubeProjectKeyPrefix: safe,
        },
        containerization: {
          ...prev.containerization,
          imageName: safe,
          repository: `platform/${safe}`,
        },
      }));
    }
  }, [name, pipelineMode]);

  if (!isCreateWizardOpen) return null;

  const resetAndClose = () => {
    setStep('pipelineType');
    setPipelineMode('SingleBranch');
    setMbConfig(buildInitialMultibranchConfig(defaultGitConnectorId, githubConnections[0]?.id));
    setSelectedGithubConnId(githubConnections[0]?.id || '');
    setGithubRepos([]);
    setShowAddPat(false);
    setPatName('');
    setPatToken('');
    setApplicationType('WebApplication');
    setInfraProvider('Terraform');
    setInitInfraStages(false);
    setAwsCredSource('access_key');
    setAwsConnectorRef(defaultAwsConn?.identifier || '');
    setAwsCredentialsId(defaultAwsConn?.config?.jenkinsCredentialsId || 'aws-prod-credentials');
    setAwsCredIdTouched(false);
    setAwsAccessKeyId('');
    setAwsSecretAccessKey('');
    setShowAwsSecretKey(false);
    setAwsRegion(defaultAwsConn?.config?.region || 'us-east-1');
    setTfWorkingDir('terraform/prod');
    setTfVarFileMode('if-available');
    setTfVarFile('');
    setTfAutoLoadedVarFiles([]);
    setTfSelectedVarFiles([]);
    setTfRuntimeVars([]);
    setTfPlanOutFile('tfplan');
    setName('');
    setIdentifier('');
    setIdentifierTouched(false);
    setDescription('');
    setSingleProvider('GitHub');
    setGitConnectorId(defaultGitConnectorId);
    setRepoUrl('');
    setApplicationDirectory('./');
    setSingleBranchChoice('main');
    setCustomSingleBranch('');
    setJenkinsfilePath('Jenkinsfile');
    setJenkinsfilePathTouched(false);
    setDetectingStack(false);
    setDetectedStack(null);
    setError('');
    setCreateWizardOpen(false);
  };

  const handleLoadRepos = async (connId: string) => {
    if (!connId) return;
    setLoadingRepos(true);
    setError('');
    try {
      const repos = await apiRequest<GitHubRepoItem[]>(
        `/api/github/repositories?connection_id=${encodeURIComponent(connId)}`
      );
      setGithubRepos(repos);
      if (repos.length > 0 && !repoUrl.trim()) {
        setRepoUrl(repos[0].clone_url);
        setSingleBranchChoice(
          ['main', 'develop', 'staging', 'release/1.0'].includes(repos[0].default_branch)
            ? repos[0].default_branch
            : '__custom__'
        );
        if (!['main', 'develop', 'staging', 'release/1.0'].includes(repos[0].default_branch)) {
          setCustomSingleBranch(repos[0].default_branch);
        }
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to fetch GitHub repositories for this PAT.');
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
      setSelectedGithubConnId(created.id);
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
      setError(err?.message || 'Failed to verify GitHub PAT.');
    } finally {
      setSavingPat(false);
    }
  };

  const resolvedSingleBranch =
    singleBranchChoice === '__custom__' ? customSingleBranch.trim() : singleBranchChoice;

  const normalizedAppDir = normalizeApplicationDirectory(applicationDirectory);
  const resolvedSingleJfPath = normalizeJenkinsfilePath(
    jenkinsfilePathTouched ? jenkinsfilePath : deriveJenkinsfilePath(normalizedAppDir)
  );
  const singleBranchCrossConflicts =
    repoUrl.trim() && resolvedSingleBranch
      ? findPipelineJenkinsfileConflicts(
          {
            repoUrl: repoUrl.trim(),
            targets: [{ branch: resolvedSingleBranch, jenkinsfilePath: resolvedSingleJfPath }],
          },
          state.pipelines
        )
      : [];

  const handleDetectSingleBranchStack = async (overrideDir?: string, overrideBranch?: string) => {
    const connId = selectedGithubConnId || githubConnections[0]?.id;
    const targetBranch = overrideBranch || resolvedSingleBranch || 'main';
    const targetDir = normalizeApplicationDirectory(overrideDir ?? applicationDirectory);
    if (!connId || !repoUrl.trim()) {
      setError('Select a GitHub PAT connection and enter a Repository URL to detect stack.');
      return;
    }
    const dirErr = validateApplicationDirectory(targetDir);
    if (dirErr) {
      setError(dirErr);
      return;
    }
    setDetectingStack(true);
    try {
      const params = new URLSearchParams({
        connection_id: connId,
        repo_url: repoUrl.trim(),
        branch: targetBranch,
        application_directory: targetDir,
        jenkinsfile_path: jenkinsfilePathTouched
          ? normalizeJenkinsfilePath(jenkinsfilePath)
          : deriveJenkinsfilePath(targetDir),
      });
      const res = await apiRequest<{
        detected_build_file?: string | null;
        detected_language?: string;
        detected_build_tool?: string;
        detected_runtime?: string;
        has_jenkinsfile?: boolean;
      }>(`/api/github/detect-stack?${params.toString()}`);
      setDetectedStack({
        buildFile: res.detected_build_file || null,
        language: res.detected_language,
        buildTool: res.detected_build_tool,
        runtime: res.detected_runtime,
        hasJenkinsfile: res.has_jenkinsfile,
      });
    } catch {
      setDetectedStack(null);
    } finally {
      setDetectingStack(false);
    }
  };

  const handleTestRepoAccess = async () => {
    const connId = selectedGithubConnId || githubConnections[0]?.id;
    if (!connId || !repoUrl.trim()) {
      setError('Select a GitHub PAT connection and enter a Repository URL to test access.');
      return;
    }
    setTestingAccess(true);
    setError('');
    try {
      const res = await testGithubConnection({
        connection_id: connId,
        repo_url: repoUrl.trim(),
      });
      addToast({
        type: 'success',
        title: 'Repository Access Verified',
        description: res?.repository?.full_name
          ? `Connected to ${res.repository.full_name} (default: ${res.repository.default_branch}).`
          : 'GitHub token and repository permissions verified.',
      });
      await handleDetectSingleBranchStack(
        applicationDirectory,
        resolvedSingleBranch || res?.repository?.default_branch || 'main'
      );
    } catch (err: any) {
      setError(err?.message || 'GitHub repository access verification failed.');
    } finally {
      setTestingAccess(false);
    }
  };

  const handleSelectSingleBranch = () => {
    setError('');
    setPipelineMode('SingleBranch');
    setStep('workload');
  };

  const handleSelectMultibranch = () => {
    setError('');
    setPipelineMode('Multibranch');
    setStep('multibranch');
  };

  const handleSelectWorkload = (type: ApplicationType) => {
    setApplicationType(type);
    setStep('details');
    setError('');
  };

  const handleCreateSingleBranch = async (e: React.FormEvent) => {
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
    if (!repoUrl.trim()) {
      setError('Repository URL is required.');
      return;
    }
    if (!resolvedSingleBranch) {
      setError('Select or enter a target repository branch.');
      return;
    }
    const dirErr = validateApplicationDirectory(applicationDirectory);
    if (dirErr) {
      setError(dirErr);
      return;
    }
    if (singleBranchCrossConflicts.length > 0) {
      const c = singleBranchCrossConflicts[0];
      setError(
        `Jenkinsfile path conflict: pipeline "${c.conflictingPipelineName}" already manages "${c.jenkinsfilePath}" on branch "${c.branch}" for this repository. Choose a different Application Directory or Jenkinsfile Path.`
      );
      return;
    }

    if (applicationType === 'Infrastructure' && awsCredSource === 'access_key') {
      if (!awsAccessKeyId.trim() || !awsSecretAccessKey.trim()) {
        setError(
          'Enter your AWS Access Key ID and AWS Secret Access Key (or switch to Existing AWS Connector / IAM Role).'
        );
        return;
      }
      if (!awsCredentialsId.trim()) {
        setError('Jenkins AWS Credentials ID is required.');
        return;
      }
    }

    const nowIso = new Date().toISOString();
    const conn = gitConnectors.find((c) => c.id === gitConnectorId);
    const credRef = conn
      ? `<+secrets.getValue("${conn.identifier}_token")>`
      : '<+secrets.getValue("github_enterprise_pat")>';
    const jfPath = resolvedSingleJfPath;

    let effectiveAwsConnectorRef = awsConnectorRef;
    let effectiveAwsSecretRef: string | undefined;
    const effectiveAwsCredentialsId = awsCredentialsId.trim() || 'aws-prod-credentials';
    const effectiveAwsRegion = awsRegion.trim() || 'us-east-1';
    const effectiveAwsAuthMode: 'jenkins_aws_credentials' | 'iam_instance_role' =
      awsCredSource === 'iam_role' ? 'iam_instance_role' : 'jenkins_aws_credentials';

    if (applicationType === 'Infrastructure' && awsCredSource === 'access_key') {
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
            credentials_id: effectiveAwsCredentialsId,
            access_key_id: awsAccessKeyId.trim(),
            secret_access_key: awsSecretAccessKey.trim(),
            region: effectiveAwsRegion,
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

      const secretIdentifier = `${slugifyIdentifier(effectiveAwsCredentialsId)}_aws_secret`;
      const connIdentifier = slugifyIdentifier(`${name.trim()}_aws`);
      const accessTail = awsAccessKeyId.trim().slice(-4);
      const secretItem: SecretItem = {
        id: createId('sec'),
        name: `${name.trim()} AWS Credentials`,
        identifier: secretIdentifier,
        type: 'Text',
        description: `Encrypted AWS IAM Access Key & Secret bound to Jenkins credential "${effectiveAwsCredentialsId}" (${effectiveAwsRegion}).`,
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
        description: `AWS Access Key credential bound in Jenkins as "${effectiveAwsCredentialsId}" (${effectiveAwsRegion}).`,
        status: 'Connected',
        lastTestedAt: nowIso,
        config: {
          authMethod: 'AccessKey',
          region: effectiveAwsRegion,
          jenkinsCredentialsId: effectiveAwsCredentialsId,
          accessKeyRef: `<+secrets.getValue("${secretIdentifier}_access_key")>`,
          secretKeyRef: `<+secrets.getValue("${secretIdentifier}")>`,
          ...(effectiveAwsSecretRef ? { backendSecretRef: effectiveAwsSecretRef } : {}),
        },
        createdAt: nowIso,
      };
      upsertConnector(awsConn);
      effectiveAwsConnectorRef = awsConn.identifier;
    }

    const infraAwsDefaults =
      applicationType === 'Infrastructure'
        ? {
            awsAuthMode: effectiveAwsAuthMode,
            awsConnectorRef: effectiveAwsConnectorRef,
            awsCredentialsId: effectiveAwsCredentialsId,
            ...(effectiveAwsSecretRef ? { awsSecretRef: effectiveAwsSecretRef } : {}),
            awsRegion: effectiveAwsRegion,
            workingDirectory: tfWorkingDir.trim() || 'terraform/prod',
            varFileMode: tfVarFileMode,
            varFile: tfVarFile.trim(),
            autoLoadedVarFiles: tfAutoLoadedVarFiles,
            selectedVarFiles: tfSelectedVarFiles,
            runtimeVars: tfRuntimeVars,
            planOutFile: tfPlanOutFile.trim() || 'tfplan',
          }
        : undefined;

    const initialStages =
      applicationType === 'Infrastructure' && initInfraStages
        ? createDefaultInfrastructureStages(
            infraProvider,
            repoUrl.trim(),
            resolvedSingleBranch,
            infraAwsDefaults
          )
        : [];

    const activeGhConnId = selectedGithubConnId || githubConnections[0]?.id || undefined;

    const pipeline: Pipeline = {
      id: createId('pipe'),
      name: name.trim(),
      identifier: slugifyIdentifier(identifier),
      description: description.trim(),
      projectId: activeProject.id,
      orgId: activeProject.orgId,
      applicationType,
      ...(applicationType === 'Infrastructure' ? { infraProvider, infraAwsDefaults } : {}),
      pipelineMode: 'SingleBranch',
      applicationDirectory: normalizedAppDir,
      githubConnectionId: activeGhConnId,
      singleBranch: resolvedSingleBranch,
      singleBranchRepo: {
        provider: singleProvider,
        repoUrl: repoUrl.trim(),
        applicationDirectory: normalizedAppDir,
        connectorId: gitConnectorId,
        githubConnectionId: activeGhConnId,
        credentialsRef: credRef,
        branch: resolvedSingleBranch,
        jenkinsfilePath: jfPath,
        ...(detectedStack?.buildFile ? { detectedBuildFile: detectedStack.buildFile } : {}),
        ...(detectedStack?.language ? { detectedLanguage: detectedStack.language as any } : {}),
        ...(detectedStack?.buildTool ? { detectedBuildTool: detectedStack.buildTool as any } : {}),
        ...(detectedStack?.runtime ? { detectedRuntime: detectedStack.runtime } : {}),
      },
      store: 'Git',
      gitSource: {
        connectorId: gitConnectorId,
        repoUrl: repoUrl.trim(),
        branch: resolvedSingleBranch,
        yamlPath: jfPath,
      },
      tags: [
        'single-branch',
        singleProvider.toLowerCase(),
        ...(applicationType === 'Infrastructure' ? [infraProvider.toLowerCase()] : []),
      ],
      stages: initialStages,
      variables: [],
      settings: JSON.parse(JSON.stringify(DEFAULT_PIPELINE_SETTINGS)),
      createdAt: nowIso,
      updatedAt: nowIso,
      lastSavedAt: nowIso,
      createdBy: actorName,
    };

    createPipeline(pipeline);
    resetAndClose();
    navigate(`/studio/${pipeline.id}`);
  };

  const handleCreateMultibranchEmptyStudio = (overrideMbConfig?: MultibranchPipelineConfig) => {
    const nowIso = new Date().toISOString();
    const activeMb = overrideMbConfig || mbConfig;
    const effectiveInfraProvider =
      applicationType === 'Infrastructure'
        ? activeMb.infraProvider || 'Terraform'
        : undefined;
    const effectiveInfraAwsDefaults = effectiveInfraProvider
      ? activeMb.infraAwsDefaults || {
          awsAuthMode: 'jenkins_aws_credentials' as const,
          awsConnectorRef: defaultAwsConn?.identifier || 'aws_prod_iam',
          awsCredentialsId:
            defaultAwsConn?.config?.jenkinsCredentialsId || 'aws-prod-credentials',
          awsRegion: defaultAwsConn?.config?.region || 'us-east-1',
          workingDirectory: 'terraform/prod',
          varFileMode: 'if-available' as const,
          varFile: 'terraform.tfvars',
        }
      : undefined;
    const normalizedMbAppDir = normalizeApplicationDirectory(activeMb.applicationDirectory || './');
    const normalizedMbJfPath = normalizeJenkinsfilePath(
      activeMb.defaultJenkinsfilePath || deriveJenkinsfilePath(normalizedMbAppDir)
    );
    const normalizedMbConfig: MultibranchPipelineConfig = {
      ...activeMb,
      applicationDirectory: normalizedMbAppDir,
      defaultJenkinsfilePath: normalizedMbJfPath,
      ...(effectiveInfraProvider
        ? {
            infraProvider: effectiveInfraProvider,
            infraAwsDefaults: effectiveInfraAwsDefaults,
          }
        : {}),
    };
    const pipeline: Pipeline = {
      id: createId('pipe'),
      name: name.trim(),
      identifier: slugifyIdentifier(identifier),
      description:
        description.trim() ||
        `Multibranch pipeline across ${activeMb.selectedBranches.length} branch(es).`,
      projectId: activeProject.id,
      orgId: activeProject.orgId,
      applicationType,
      applicationDirectory: normalizedMbAppDir,
      ...(effectiveInfraProvider
        ? {
            infraProvider: effectiveInfraProvider,
            infraAwsDefaults: effectiveInfraAwsDefaults,
          }
        : {}),
      pipelineMode: 'Multibranch',
      githubConnectionId: activeMb.githubConnectionId || githubConnections[0]?.id || undefined,
      multibranchConfig: normalizedMbConfig,
      store: 'Git',
      gitSource: {
        connectorId: activeMb.connectorId,
        repoUrl: activeMb.repoUrl.trim(),
        branch: activeMb.selectedBranches[0] || 'main',
        yamlPath: normalizedMbJfPath,
      },
      tags: [
        'multibranch',
        activeMb.provider.toLowerCase(),
        ...(effectiveInfraProvider ? [effectiveInfraProvider.toLowerCase()] : []),
      ],
      stages: [],
      variables: [],
      settings: JSON.parse(JSON.stringify(DEFAULT_PIPELINE_SETTINGS)),
      createdAt: nowIso,
      updatedAt: nowIso,
      lastSavedAt: nowIso,
      createdBy: actorName,
    };

    createPipeline(pipeline);
    resetAndClose();
    navigate(`/studio/${pipeline.id}`);
  };

  const iconForType = (type: ApplicationType) => {
    switch (type) {
      case 'WebApplication':
        return <Globe className="w-5 h-5 text-[#0C3346]" />;
      case 'LLMApplication':
        return <Sparkles className="w-5 h-5 text-violet-700" />;
      case 'MLApplication':
        return <Brain className="w-5 h-5 text-amber-700" />;
      case 'Infrastructure':
        return <Cpu className="w-5 h-5 text-emerald-700" />;
    }
  };

  const selectedMeta = APPLICATION_TYPE_META_LIST.find((m) => m.type === applicationType)!;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4">
      {step === 'pipelineType' && (
        <div className="w-full max-w-4xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
          <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between bg-[#F8FAFC]">
            <div>
              <h2 className="text-base font-semibold text-[#0C3346]">
                How do you want to create your pipeline?
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                Configure repository details, compose stages visually in Pipeline Studio, or generate a complete pipeline with AI.
              </p>
            </div>
            <button
              type="button"
              onClick={resetAndClose}
              className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-6 overflow-y-auto grid grid-cols-1 md:grid-cols-3 gap-4">
            <div
              onClick={handleSelectSingleBranch}
              className="p-5 rounded-xl border border-[#CBD5E1] bg-[#F4F7FA] hover:border-[#0C3346] hover:bg-[#EDF2F7] transition-all cursor-pointer flex flex-col justify-between gap-4 group"
            >
              <div className="space-y-2.5">
                <div className="w-10 h-10 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center">
                  <GitBranch className="w-5 h-5 text-[#0C3346]" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-[#0C3346] group-hover:text-[#0C3346] transition-colors">
                    Single Branch Pipeline
                  </h3>
                  <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                    Target one repository branch, build stages in Pipeline Studio, auto-generate and push the Jenkinsfile, and create a Jenkins Pipeline job.
                  </p>
                </div>
              </div>
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F2433] group-hover:text-[#0C3346]">
                <span>Select Single Branch</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </div>
            </div>

            <div
              onClick={handleSelectMultibranch}
              className="p-5 rounded-xl border border-[#CBD5E1] bg-[#F4F7FA] hover:border-[#0C3346] hover:bg-[#EDF2F7] transition-all cursor-pointer flex flex-col justify-between gap-4 group"
            >
              <div className="space-y-2.5">
                <div className="w-10 h-10 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center">
                  <GitFork className="w-5 h-5 text-emerald-700" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-[#0C3346] group-hover:text-[#0C3346] transition-colors">
                    Multibranch Pipeline
                  </h3>
                  <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                    Scan repository branches with automatic build detection, manage each branch workspace independently with Stage Templates, and auto-generate Jenkinsfiles per branch.
                  </p>
                </div>
              </div>
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F2433] group-hover:text-[#0C3346]">
                <span>Select Multibranch</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </div>
            </div>

            <div
              onClick={() => {
                resetAndClose();
                navigate('/ai/pipeline-builder');
              }}
              className="p-5 rounded-xl border border-[#0C3346]/40 bg-gradient-to-b from-[#F4F7FA] to-[#F4F7FA] hover:border-[#0C3346] hover:from-[#F4F7FA] transition-all cursor-pointer flex flex-col justify-between gap-4 group"
            >
              <div className="space-y-2.5">
                <div className="w-10 h-10 rounded-lg bg-[#EBF2F7] border border-[#0C3346]/40 flex items-center justify-center">
                  <Sparkles className="w-5 h-5 text-[#0C3346]" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-[#0C3346] group-hover:text-[#0C3346] transition-colors">
                    Create Pipeline with AI
                  </h3>
                  <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                    Describe your CI/CD workflow in plain English, inspect the target Git repository automatically, review &amp; refine stages with AI Copilot, and preview the Jenkinsfile before creating.
                  </p>
                </div>
              </div>
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0C3346]">
                <span>Open AI Pipeline Builder</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </div>
            </div>
          </div>

          <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-end">
            <button
              type="button"
              onClick={resetAndClose}
              className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {step === 'multibranch' && (
        <MultibranchWizardFlow
          onBackToModeSelect={() => setStep('pipelineType')}
          onCancel={resetAndClose}
          onOpenStudio={handleCreateMultibranchEmptyStudio}
          name={name}
          setName={setName}
          identifier={identifier}
          setIdentifier={setIdentifier}
          setIdentifierTouched={setIdentifierTouched}
          description={description}
          setDescription={setDescription}
          applicationType={applicationType}
          setApplicationType={setApplicationType}
          mbConfig={mbConfig}
          setMbConfig={setMbConfig}
          connectors={state.connectors}
          stageTemplates={state.stageTemplates || []}
          error={error}
          setError={setError}
        />
      )}

      {step === 'workload' && (
        <div className="w-full max-w-3xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
          <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between bg-[#F8FAFC]">
            <div>
              <h2 className="text-base font-semibold text-[#0C3346]">
                What type of workload are you building?
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                Single Branch Pipeline · Select a workload type to scope the Pipeline Studio stage library.
              </p>
            </div>
            <button
              type="button"
              onClick={resetAndClose}
              className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-6 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-4">
            {APPLICATION_TYPE_META_LIST.map((item) => (
              <div
                key={item.type}
                onClick={() => handleSelectWorkload(item.type)}
                className="p-5 rounded-xl border border-[#CBD5E1] bg-[#F4F7FA] hover:border-[#0C3346] hover:bg-[#EDF2F7] transition-all flex flex-col justify-between gap-4 cursor-pointer group"
              >
                <div className="space-y-2.5">
                  <div className="w-10 h-10 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] flex items-center justify-center">
                    {iconForType(item.type)}
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-[#0C3346] group-hover:text-[#0C3346] transition-colors">
                      {item.label}
                    </h3>
                    <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                      {item.description}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleSelectWorkload(item.type);
                  }}
                  className="w-full py-2 px-3 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] group-hover:bg-[#0C3346] group-hover:border-[#0C3346] text-xs font-semibold text-[#0F2433] group-hover:text-white transition-colors cursor-pointer"
                >
                  Select {item.label}
                </button>
              </div>
            ))}
          </div>

          <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
            <button
              type="button"
              onClick={() => setStep('pipelineType')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Change Pipeline Type</span>
            </button>
            <button
              type="button"
              onClick={resetAndClose}
              className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {step === 'details' && (
        <form
          onSubmit={handleCreateSingleBranch}
          className="w-full max-w-2xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        >
          <div className="px-6 py-4 border-b border-[#CBD5E1] flex items-center justify-between bg-[#F8FAFC]">
            <div>
              <h2 className="text-base font-semibold text-[#0C3346]">
                Configure Single Branch {selectedMeta.label} Pipeline
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                Starts with an empty Pipeline Studio canvas. Jenkinsfile is automatically generated from your stages on Save.
              </p>
            </div>
            <button
              type="button"
              onClick={resetAndClose}
              className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-6 overflow-y-auto space-y-4">
            {error && (
              <div className="px-3.5 py-2.5 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-700">
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#0F2433] mb-1.5">
                  Pipeline Name <span className="text-rose-700">*</span>
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={
                    applicationType === 'Infrastructure'
                      ? 'e.g., eks-vpc-provisioning'
                      : 'e.g., orders-api-pipeline'
                  }
                  className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346]"
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#0F2433] mb-1.5">
                  Pipeline Identifier <span className="text-rose-700">*</span>
                </label>
                <input
                  type="text"
                  value={identifier}
                  onChange={(e) => {
                    setIdentifierTouched(true);
                    setIdentifier(e.target.value);
                  }}
                  placeholder="orders_api_pipeline"
                  className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1.5">Description</label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional description of what this pipeline automates..."
                className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346]"
              />
            </div>

            {applicationType === 'Infrastructure' && (
              <div className="p-4 rounded-lg border border-emerald-200 bg-[#F4F7FA] space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#0C3346]">
                    Infrastructure IaC Tool <span className="text-rose-700">*</span>
                  </span>
                  <span className="text-[11px] text-[#64748B]">
                    Scopes Pipeline Studio stages & inline commands
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setInfraProvider('Terraform')}
                    className={`p-3 rounded-lg border text-left transition-all cursor-pointer ${
                      infraProvider === 'Terraform'
                        ? 'border-[#0C3346] bg-[#EBF2F7]'
                        : 'border-[#CBD5E1] bg-[#F4F7FA] hover:border-[#9EB5C9]'
                    }`}
                  >
                    <div className="text-xs font-semibold text-[#0C3346]">Terraform (HCL)</div>
                    <div className="text-[11px] text-[#64748B] mt-1">
                      Checkout → Format → Validate → IaC Security → Plan → Approval → Apply
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setInfraProvider('CloudFormation')}
                    className={`p-3 rounded-lg border text-left transition-all cursor-pointer ${
                      infraProvider === 'CloudFormation'
                        ? 'border-[#0C3346] bg-[#EBF2F7]'
                        : 'border-[#CBD5E1] bg-[#F4F7FA] hover:border-[#9EB5C9]'
                    }`}
                  >
                    <div className="text-xs font-semibold text-[#0C3346]">AWS CloudFormation</div>
                    <div className="text-[11px] text-[#64748B] mt-1">
                      Checkout → Validate → Package → IaC Security → Change Set → Approval → Deploy Stack
                    </div>
                  </button>
                </div>

                {/* AWS Credentials & Region */}
                <div className="pt-2 border-t border-[#DCE4EC] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-amber-700" />
                      <span className="text-xs font-semibold text-amber-700">
                        AWS Account Credentials &amp; Region
                      </span>
                    </div>
                    <span className="text-[11px] text-[#64748B]">
                      Used by Jenkins when executing Terraform / CloudFormation commands
                    </span>
                  </div>

                  {/* Direct 3-mode selector */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setAwsCredSource('access_key')}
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
                      onClick={() => setAwsCredSource('existing_connector')}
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
                      onClick={() => setAwsCredSource('iam_role')}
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
                            value={awsCredentialsId}
                            onChange={(e) => {
                              setAwsCredIdTouched(true);
                              setAwsCredentialsId(e.target.value);
                            }}
                            placeholder="aws-prod-credentials"
                            className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-[#0F2433] mb-1">AWS Region</label>
                          <input
                            type="text"
                            value={awsRegion}
                            onChange={(e) => setAwsRegion(e.target.value)}
                            placeholder="us-east-1"
                            className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                          />
                        </div>
                      </div>
                      <p className="text-[11px] text-[#64748B]">
                        Keys are encrypted in the Secrets Vault and mapped to Jenkins credential ID{' '}
                        <span className="font-mono text-amber-700">
                          {awsCredentialsId || 'aws-prod-credentials'}
                        </span>{' '}
                        via <span className="font-mono text-[#0F2433]">AmazonWebServicesCredentialsBinding</span> (never stored in plain text in Jenkinsfile).
                      </p>
                    </div>
                  )}

                  {awsCredSource === 'existing_connector' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs text-[#0F2433] mb-1">AWS Connector</label>
                        <select
                          value={awsConnectorRef}
                          onChange={(e) => {
                            const val = e.target.value;
                            setAwsConnectorRef(val);
                            const found = awsConnectors.find((c) => c.identifier === val);
                            if (found?.config?.region) setAwsRegion(found.config.region);
                            if (val) {
                              setAwsCredIdTouched(true);
                              setAwsCredentialsId(found?.config?.jenkinsCredentialsId || val);
                            }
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
                          Jenkins AWS Credentials ID <span className="text-rose-700">*</span>
                        </label>
                        <input
                          type="text"
                          value={awsCredentialsId}
                          onChange={(e) => {
                            setAwsCredIdTouched(true);
                            setAwsCredentialsId(e.target.value);
                          }}
                          placeholder="aws-prod-credentials"
                          className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#0F2433] mb-1">AWS Region</label>
                        <input
                          type="text"
                          value={awsRegion}
                          onChange={(e) => setAwsRegion(e.target.value)}
                          placeholder="us-east-1"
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
                          value={awsRegion}
                          onChange={(e) => setAwsRegion(e.target.value)}
                          placeholder="us-east-1"
                          className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                        />
                      </div>
                      <div className="text-[11px] text-[#64748B] py-2">
                        Uses the Jenkins agent EC2 Instance Profile or EKS IRSA OIDC IAM Role without static keys.
                      </div>
                    </div>
                  )}

                  <div className="px-3 py-2 rounded bg-[#F4F7FA] border border-[#DCE4EC] text-[11px] font-mono text-[#475569]">
                    {awsCredSource !== 'iam_role'
                      ? `Jenkins binding: AmazonWebServicesCredentialsBinding(credentialsId: "${awsCredentialsId || 'aws-prod-credentials'}") · AWS_DEFAULT_REGION="${awsRegion || 'us-east-1'}"`
                      : `Jenkins binding: Agent IAM Instance Role / OIDC · AWS_DEFAULT_REGION="${awsRegion || 'us-east-1'}"`}
                  </div>
                </div>

                {/* Terraform Variable Configuration */}
                {infraProvider === 'Terraform' && (
                  <div className="pt-2 border-t border-[#DCE4EC]">
                    <TerraformVariableConfigPanel
                      repoUrl={repoUrl}
                      branch={resolvedSingleBranch || 'main'}
                      githubConnectionId={selectedGithubConnId}
                      workingDirectory={tfWorkingDir}
                      onWorkingDirectoryChange={setTfWorkingDir}
                      autoLoadedVarFiles={tfAutoLoadedVarFiles}
                      selectedVarFiles={tfSelectedVarFiles}
                      runtimeVars={tfRuntimeVars}
                      planOutFile={tfPlanOutFile}
                      secrets={state.secrets}
                      compact
                      onChange={(patch) => {
                        if (patch.autoLoadedVarFiles !== undefined) {
                          setTfAutoLoadedVarFiles(patch.autoLoadedVarFiles);
                        }
                        if (patch.selectedVarFiles !== undefined) {
                          setTfSelectedVarFiles(patch.selectedVarFiles);
                        }
                        if (patch.runtimeVars !== undefined) {
                          setTfRuntimeVars(patch.runtimeVars);
                        }
                        if (patch.planOutFile !== undefined) {
                          setTfPlanOutFile(patch.planOutFile);
                        }
                      }}
                    />
                  </div>
                )}

                <label className="flex items-center gap-2 text-xs text-[#0F2433] cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={initInfraStages}
                    onChange={(e) => setInitInfraStages(e.target.checked)}
                    className="rounded border-[#CBD5E1] bg-[#F4F7FA] text-[#0C3346]"
                  />
                  <span>
                    Pre-populate all default {infraProvider} stages (leave unchecked to start empty and add stage by stage yourself, same as Web)
                  </span>
                </label>
              </div>
            )}

            {/* Repository Configuration */}
            <div className="p-4 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#0C3346]">
                <FolderGit2 className="w-4 h-4 text-[#0C3346]" />
                <span>Repository Configuration</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Git Provider</label>
                  <select
                    value={singleProvider}
                    onChange={(e) =>
                      setSingleProvider(e.target.value as 'GitHub' | 'GitLab' | 'Bitbucket')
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
                      {showAddPat ? 'Cancel' : '+ Connect PAT'}
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={selectedGithubConnId || githubConnections[0]?.id || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSelectedGithubConnId(val);
                        if (val) void handleLoadRepos(val);
                      }}
                      className="flex-1 px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                    >
                      <option value="">
                        {githubConnections.length === 0
                          ? 'No PAT connected yet'
                          : 'Select GitHub PAT...'}
                      </option>
                      {githubConnections.map((gc) => (
                        <option key={gc.id} value={gc.id}>
                          {gc.connection_name}{' '}
                          {gc.github_username ? `(@${gc.github_username})` : ''} · {gc.masked_token}
                        </option>
                      ))}
                    </select>
                    {(selectedGithubConnId || githubConnections[0]?.id) && (
                      <button
                        type="button"
                        disabled={loadingRepos}
                        onClick={() =>
                          void handleLoadRepos(selectedGithubConnId || githubConnections[0]?.id)
                        }
                        className="px-2.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs text-[#0C3346] cursor-pointer whitespace-nowrap"
                      >
                        {loadingRepos ? 'Loading...' : 'Repos'}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {showAddPat && (
                <div className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] p-3 space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      value={patName}
                      onChange={(e) => setPatName(e.target.value)}
                      placeholder="Connection name (e.g. github-main)"
                      className="px-3 py-1.5 rounded bg-white border border-[#CBD5E1] text-xs text-[#0C3346]"
                    />
                    <input
                      type="password"
                      value={patToken}
                      onChange={(e) => setPatToken(e.target.value)}
                      placeholder="ghp_... / github_pat_..."
                      className="px-3 py-1.5 rounded bg-white border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[#64748B]">
                      Verified live with GitHub API and encrypted at rest.
                    </span>
                    <button
                      type="button"
                      disabled={savingPat}
                      onClick={() => void handleSavePat()}
                      className="px-3 py-1.5 rounded bg-[#0C3346] hover:bg-[#134760] disabled:opacity-60 text-xs font-semibold text-white cursor-pointer"
                    >
                      {savingPat ? 'Verifying...' : 'Verify & Connect'}
                    </button>
                  </div>
                </div>
              )}

              {githubRepos.length > 0 && (
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">
                    Accessible Repositories
                  </label>
                  <select
                    value={repoUrl}
                    onChange={(e) => {
                      const nextUrl = e.target.value;
                      setRepoUrl(nextUrl);
                      const matched = githubRepos.find((r) => r.clone_url === nextUrl);
                      if (matched) {
                        if (
                          ['main', 'develop', 'staging', 'release/1.0'].includes(
                            matched.default_branch
                          )
                        ) {
                          setSingleBranchChoice(matched.default_branch);
                        } else {
                          setSingleBranchChoice('__custom__');
                          setCustomSingleBranch(matched.default_branch);
                        }
                      }
                    }}
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                  >
                    <option value="">-- Select repository or enter URL below --</option>
                    {githubRepos.map((repo) => (
                      <option key={repo.id} value={repo.clone_url}>
                        {repo.full_name} {repo.private ? '(private)' : '(public)'}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs text-[#0F2433]">
                    Repository URL <span className="text-rose-700">*</span>
                  </label>
                  {(selectedGithubConnId || githubConnections[0]?.id) && repoUrl.trim() && (
                    <button
                      type="button"
                      disabled={testingAccess}
                      onClick={() => void handleTestRepoAccess()}
                      className="text-[11px] font-medium text-[#0C3346] hover:underline cursor-pointer"
                    >
                      {testingAccess ? 'Testing...' : 'Verify Repo Access'}
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  placeholder="https://github.com/your-org/your-service.git"
                  className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">
                    Target Branch <span className="text-rose-700">*</span>
                  </label>
                  <select
                    value={singleBranchChoice}
                    onChange={(e) => setSingleBranchChoice(e.target.value)}
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                  >
                    <option value="main">main</option>
                    <option value="develop">develop</option>
                    <option value="release/1.0">release/1.0</option>
                    <option value="staging">staging</option>
                    <option value="__custom__">Custom branch...</option>
                  </select>
                  {singleBranchChoice === '__custom__' && (
                    <input
                      type="text"
                      value={customSingleBranch}
                      onChange={(e) => setCustomSingleBranch(e.target.value)}
                      placeholder="e.g., feature/payments-v2"
                      className="mt-2 w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs text-[#0F2433]">Application Directory</label>
                    {(selectedGithubConnId || githubConnections[0]?.id) && repoUrl.trim() && (
                      <button
                        type="button"
                        disabled={detectingStack}
                        onClick={() => void handleDetectSingleBranchStack()}
                        className="text-[11px] font-medium text-[#0C3346] hover:underline cursor-pointer"
                      >
                        {detectingStack ? 'Detecting...' : 'Detect Stack'}
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={applicationDirectory}
                    onChange={(e) => {
                      const val = e.target.value;
                      setApplicationDirectory(val);
                      if (!jenkinsfilePathTouched && !validateApplicationDirectory(val)) {
                        setJenkinsfilePath(deriveJenkinsfilePath(val));
                      }
                    }}
                    onBlur={() => {
                      const norm = normalizeApplicationDirectory(applicationDirectory);
                      setApplicationDirectory(norm);
                      if (!jenkinsfilePathTouched) {
                        setJenkinsfilePath(deriveJenkinsfilePath(norm));
                      }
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
                          setJenkinsfilePathTouched(false);
                          setJenkinsfilePath(deriveJenkinsfilePath(applicationDirectory));
                        }}
                        className="text-[11px] font-medium text-[#0C3346] hover:underline cursor-pointer"
                      >
                        Auto-sync
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={jenkinsfilePath}
                    onChange={(e) => {
                      setJenkinsfilePathTouched(true);
                      setJenkinsfilePath(e.target.value);
                    }}
                    placeholder="Jenkinsfile"
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                  />
                  <p className="text-[11px] text-[#64748B] mt-1 font-mono truncate">
                    Script path: {resolvedSingleJfPath}
                  </p>
                </div>
              </div>

              {detectedStack && (
                <div className="px-3 py-2 rounded-md border border-emerald-200 bg-emerald-50/70 text-[11px] text-[#0F2433] flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Detected in <span className="font-mono font-semibold">{normalizedAppDir}</span>:{' '}
                    <span className="font-mono font-semibold text-[#0C3346]">
                      {detectedStack.buildFile || 'No standard build file'}
                    </span>
                    {detectedStack.language &&
                      ` · ${detectedStack.language} / ${detectedStack.buildTool || ''}${
                        detectedStack.runtime ? ` / ${detectedStack.runtime}` : ''
                      }`}
                  </span>
                  {detectedStack.hasJenkinsfile && (
                    <span className="font-mono text-amber-700">
                      Existing {resolvedSingleJfPath} found on {resolvedSingleBranch}
                    </span>
                  )}
                </div>
              )}

              {singleBranchCrossConflicts.length > 0 && (
                <div className="px-3 py-2.5 rounded-md border border-rose-200 bg-rose-50 text-xs text-rose-700">
                  <div className="font-semibold">
                    Jenkinsfile Path Conflict Detected Across Pipelines
                  </div>
                  <div className="text-[11px] mt-0.5">
                    Pipeline &ldquo;{singleBranchCrossConflicts[0].conflictingPipelineName}&rdquo; already manages{' '}
                    <span className="font-mono">{singleBranchCrossConflicts[0].jenkinsfilePath}</span> on branch{' '}
                    <span className="font-mono">{singleBranchCrossConflicts[0].branch}</span>. Select a different Application Directory or Jenkinsfile Path to avoid overwriting it.
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={() => setStep('workload')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Change Workload</span>
            </button>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={resetAndClose}
                className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingAwsCreds}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-60 text-xs font-semibold text-white transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{savingAwsCreds ? 'Syncing AWS Credentials...' : 'Open Pipeline Studio'}</span>
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
};
