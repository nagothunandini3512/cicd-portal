import type { Pipeline } from '../types/cicd';

/**
 * Validates raw Application Directory user input.
 * Rejects path traversal segments (`..`) and control/null characters.
 */
export function validateApplicationDirectory(raw?: string | null): string | null {
  const s = String(raw ?? '').replace(/\\/g, '/').trim();
  if (!s) return null;
  if (/[\0\r\n]/.test(s)) {
    return 'Application directory contains invalid control characters.';
  }
  const parts = s.split('/').filter((p) => p.length > 0 && p !== '.');
  if (parts.some((p) => p === '..')) {
    return 'Application directory cannot contain ".." parent-directory traversal.';
  }
  return null;
}

/**
 * Normalizes Application Directory into canonical UI display form:
 * - Repository root -> "./"
 * - Subdirectory    -> "services/api" (no leading "./" or "/", no trailing "/")
 */
export function normalizeApplicationDirectory(raw?: string | null): string {
  let s = String(raw ?? '').replace(/\\/g, '/').trim();
  if (!s) return './';
  s = s.replace(/\/{2,}/g, '/');
  while (s.startsWith('./')) {
    s = s.slice(2);
  }
  s = s.replace(/^\/+|\/+$/g, '');
  if (!s || s === '.') {
    return './';
  }
  return s;
}

/**
 * Converts Application Directory into a repository-relative directory string
 * suitable for Jenkins `dir('...')`, GitHub contents API paths, and Docker `--context`:
 * - "./"           -> "."
 * - "services/api" -> "services/api"
 */
export function toRepoRelativeDir(appDir?: string | null): string {
  const norm = normalizeApplicationDirectory(appDir);
  return norm === './' ? '.' : norm;
}

/**
 * Normalizes a Jenkinsfile path (e.g. "./services/api/Jenkinsfile" -> "services/api/Jenkinsfile").
 */
export function normalizeJenkinsfilePath(raw?: string | null): string {
  let s = String(raw ?? '').replace(/\\/g, '/').trim();
  s = s.replace(/\/{2,}/g, '/');
  while (s.startsWith('./')) {
    s = s.slice(2);
  }
  s = s.replace(/^\/+|\/+$/g, '');
  if (!s || s === '.') return 'Jenkinsfile';
  return s;
}

/**
 * Generates the default Jenkinsfile path by appending "/Jenkinsfile" to the application directory.
 * - "./"           -> "Jenkinsfile"
 * - "services/api" -> "services/api/Jenkinsfile"
 */
export function deriveJenkinsfilePath(appDir?: string | null): string {
  const rel = toRepoRelativeDir(appDir);
  return rel === '.' ? 'Jenkinsfile' : `${rel}/Jenkinsfile`;
}

/**
 * Derives default Dockerfile path from application directory unless explicitly customized.
 */
export function deriveDockerfilePath(appDir?: string | null, explicitPath?: string | null): string {
  const trimmed = String(explicitPath ?? '').replace(/\\/g, '/').trim();
  if (trimmed && trimmed !== 'Dockerfile' && trimmed !== './Dockerfile') {
    while (trimmed.startsWith('./')) {
      return trimmed.slice(2);
    }
    return trimmed.replace(/^\/+/, '');
  }
  const rel = toRepoRelativeDir(appDir);
  return rel === '.' ? 'Dockerfile' : `${rel}/Dockerfile`;
}

/**
 * Normalizes a Git repository URL (HTTPS, SSH, or owner/repo) to "owner/repo" lowercase
 * for accurate cross-pipeline conflict detection.
 */
export function normalizeRepoIdentifier(repoUrl?: string | null): string {
  const clean = String(repoUrl ?? '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  const match = clean.match(/(?:https?:\/\/[^/]+\/|git@[^:]+:)([^/\s]+\/[^/\s]+?)(?:\.git)?$/i);
  if (match && match[1]) {
    return match[1].replace(/\.git$/i, '').toLowerCase();
  }
  const bare = clean.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  return bare.toLowerCase();
}

export interface PipelineJenkinsfileConflict {
  conflictingPipelineId: string;
  conflictingPipelineName: string;
  branch: string;
  jenkinsfilePath: string;
}

export function getPipelineEffectiveAppDir(pipeline: Pipeline): string {
  return normalizeApplicationDirectory(
    pipeline.applicationDirectory ||
      pipeline.multibranchConfig?.applicationDirectory ||
      pipeline.singleBranchRepo?.applicationDirectory ||
      './'
  );
}

export function getPipelineBranchTargets(
  pipeline: Pipeline
): Array<{ branch: string; jenkinsfilePath: string }> {
  const fallbackAppDir = getPipelineEffectiveAppDir(pipeline);
  if (pipeline.pipelineMode === 'Multibranch' && pipeline.multibranchConfig) {
    const mb = pipeline.multibranchConfig;
    const branches =
      mb.selectedBranches && mb.selectedBranches.length > 0
        ? mb.selectedBranches
        : [pipeline.gitSource?.branch || 'main'];
    const defaultJf = normalizeJenkinsfilePath(
      mb.defaultJenkinsfilePath || deriveJenkinsfilePath(fallbackAppDir)
    );
    return branches.map((br) => ({
      branch: br,
      jenkinsfilePath: normalizeJenkinsfilePath(
        mb.branchConfigs?.[br]?.jenkinsfilePath || defaultJf
      ),
    }));
  }

  const br =
    pipeline.singleBranch ||
    pipeline.singleBranchRepo?.branch ||
    pipeline.gitSource?.branch ||
    'main';
  const jf = normalizeJenkinsfilePath(
    pipeline.singleBranchRepo?.jenkinsfilePath ||
      pipeline.gitSource?.yamlPath ||
      deriveJenkinsfilePath(fallbackAppDir)
  );
  return [{ branch: br, jenkinsfilePath: jf }];
}

/**
 * Checks whether a candidate pipeline configuration conflicts with any other existing pipeline
 * in the workspace on the same (repository, branch, Jenkinsfile path) tuple.
 */
export function findPipelineJenkinsfileConflicts(
  candidate: {
    excludePipelineId?: string;
    repoUrl: string;
    targets: Array<{ branch: string; jenkinsfilePath: string }>;
  },
  existingPipelines: Pipeline[]
): PipelineJenkinsfileConflict[] {
  const candidateRepo = normalizeRepoIdentifier(candidate.repoUrl);
  if (!candidateRepo || candidate.targets.length === 0) return [];

  const conflicts: PipelineJenkinsfileConflict[] = [];
  const seenKeys = new Set<string>();

  for (const existing of existingPipelines) {
    if (candidate.excludePipelineId && existing.id === candidate.excludePipelineId) {
      continue;
    }
    const existingRepoUrl =
      existing.multibranchConfig?.repoUrl ||
      existing.singleBranchRepo?.repoUrl ||
      existing.gitSource?.repoUrl ||
      '';
    const existingRepo = normalizeRepoIdentifier(existingRepoUrl);
    if (!existingRepo || existingRepo !== candidateRepo) {
      continue;
    }

    const existingTargets = getPipelineBranchTargets(existing);
    for (const ct of candidate.targets) {
      const normCandJf = normalizeJenkinsfilePath(ct.jenkinsfilePath);
      const matched = existingTargets.find(
        (et) => et.branch === ct.branch && et.jenkinsfilePath === normCandJf
      );
      if (matched) {
        const key = `${existing.id}::${ct.branch}::${normCandJf}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          conflicts.push({
            conflictingPipelineId: existing.id,
            conflictingPipelineName: existing.name,
            branch: ct.branch,
            jenkinsfilePath: normCandJf,
          });
        }
      }
    }
  }

  return conflicts;
}
