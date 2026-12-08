import { TerraformRuntimeVar } from '../types/cicd';

export const ALLOWED_TERRAFORM_STAGE_TYPES = [
  'SourceControl',
  'TerraformFormat',
  'TerraformValidate',
  'InfrastructureSecurity',
  'TerraformPlan',
  'Approval',
  'TerraformApply',
  'TerraformDestroy',
  'Custom',
] as const;

export const DISALLOWED_TERRAFORM_STEP_TYPES = new Set([
  'AnsiblePlaybook',
  'AnsibleInventory',
  'AnsibleValidation',
  'ClusterConfiguration',
  'NamespaceManagement',
  'KubernetesResourceDeployment',
]);

const AUTO_LOADED_EXACT = new Set(['terraform.tfvars', 'terraform.tfvars.json']);
const SHELL_METACHAR_RE = /[;&|`$><(){}[\]!#*?'"\\\r\n\t]/;
const TF_VAR_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isAutoLoadedTfVarFile(filePath: string): boolean {
  const normalized = (filePath || '').trim().replace(/^\.\//, '');
  if (!normalized || normalized.includes('/')) return false;
  const lower = normalized.toLowerCase();
  return (
    AUTO_LOADED_EXACT.has(lower) ||
    lower.endsWith('.auto.tfvars') ||
    lower.endsWith('.auto.tfvars.json')
  );
}

export function validateTerraformVarFilePath(filePath: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const raw = (filePath || '').trim().replace(/^\.\//, '');
  if (!raw) {
    return { valid: false, normalized: '', error: 'Variable file path cannot be empty.' };
  }
  if (raw.length > 240) {
    return { valid: false, normalized: raw, error: 'Variable file path exceeds 240 characters.' };
  }
  if (raw.startsWith('/') || raw.startsWith('~') || raw.includes('\\') || raw.includes('\0')) {
    return {
      valid: false,
      normalized: raw,
      error: `Invalid variable file path "${raw}": absolute paths and backslashes are not allowed.`,
    };
  }
  if (SHELL_METACHAR_RE.test(raw) || /\s/.test(raw)) {
    return {
      valid: false,
      normalized: raw,
      error: `Invalid variable file path "${raw}": whitespace and shell metacharacters are not allowed.`,
    };
  }
  const segments = raw.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || seg === '.terraform')) {
    return {
      valid: false,
      normalized: raw,
      error: `Invalid variable file path "${raw}": directory traversal is not permitted.`,
    };
  }
  const lower = raw.toLowerCase();
  if (!lower.endsWith('.tfvars') && !lower.endsWith('.tfvars.json')) {
    return {
      valid: false,
      normalized: raw,
      error: `Invalid variable file "${raw}": only .tfvars and .tfvars.json files are allowed.`,
    };
  }
  return { valid: true, normalized: raw };
}

export function validateTerraformWorkingDirectory(dir: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const raw = (dir || '.').trim().replace(/\/+$/, '') || '.';
  if (raw === '.') return { valid: true, normalized: '.' };
  if (raw.startsWith('/') || raw.startsWith('~') || raw.includes('\\') || raw.includes('\0')) {
    return { valid: false, normalized: raw, error: 'Working directory must be a relative path.' };
  }
  if (SHELL_METACHAR_RE.test(raw) || /\s/.test(raw)) {
    return { valid: false, normalized: raw, error: 'Working directory contains invalid characters.' };
  }
  const segments = raw.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..')) {
    return { valid: false, normalized: raw, error: 'Working directory cannot contain ".." traversal.' };
  }
  return { valid: true, normalized: raw };
}

export function sanitizePlanOutFile(planOutFile?: string): string {
  const raw = (planOutFile || 'tfplan').trim();
  if (!raw || raw.startsWith('/') || raw.includes('..') || SHELL_METACHAR_RE.test(raw) || /\s/.test(raw)) {
    return 'tfplan';
  }
  return raw;
}

export function isValidTerraformVarKey(key: string): boolean {
  return TF_VAR_KEY_RE.test((key || '').trim());
}

export function extractCredentialId(raw?: string): string {
  return (raw || '')
    .trim()
    .replace(/^<\+secrets\.getValue\("([^"]+)"\)>$/, '$1')
    .trim();
}

export function shellSingleQuote(val: string): string {
  return `'${String(val).replace(/'/g, `'\\''`)}'`;
}

export function resolveSelectedVarFiles(cfg: {
  selectedVarFiles?: string[];
  varFileMode?: 'none' | 'always' | 'if-available';
  varFile?: string;
}): string[] {
  if (Array.isArray(cfg.selectedVarFiles)) {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of cfg.selectedVarFiles) {
      const check = validateTerraformVarFilePath(item);
      if (check.valid && !seen.has(check.normalized)) {
        seen.add(check.normalized);
        out.push(check.normalized);
      }
    }
    return out;
  }
  // Legacy fallback if older pipeline used varFileMode='always' with a non-auto-loaded .tfvars file
  const legacyFile = (cfg.varFile || '').trim();
  if (cfg.varFileMode === 'always' && legacyFile && !isAutoLoadedTfVarFile(legacyFile)) {
    const check = validateTerraformVarFilePath(legacyFile);
    if (check.valid) return [check.normalized];
  }
  return [];
}

export function buildTerraformPlanCommand(cfg: {
  workingDirectory?: string;
  selectedVarFiles?: string[];
  varFileMode?: 'none' | 'always' | 'if-available';
  varFile?: string;
  runtimeVars?: TerraformRuntimeVar[];
  planOutFile?: string;
}): {
  command: string;
  secretBindings: Array<{ key: string; credentialId: string; displayRef: string }>;
  invalidPaths: string[];
  invalidKeys: string[];
  missingCredentialKeys: string[];
} {
  const dirRes = validateTerraformWorkingDirectory(cfg.workingDirectory || '.');
  const workDir = dirRes.valid ? dirRes.normalized : '.';
  const planOut = sanitizePlanOutFile(cfg.planOutFile);

  const invalidPaths: string[] = [];
  const validVarFiles: string[] = [];
  const rawFiles = Array.isArray(cfg.selectedVarFiles)
    ? cfg.selectedVarFiles
    : resolveSelectedVarFiles(cfg);

  const seenFiles = new Set<string>();
  for (const file of rawFiles) {
    const check = validateTerraformVarFilePath(file);
    if (!check.valid) {
      invalidPaths.push(file);
    } else if (!seenFiles.has(check.normalized)) {
      seenFiles.add(check.normalized);
      validVarFiles.push(check.normalized);
    }
  }

  const parts: string[] = [
    `terraform -chdir=${workDir} plan`,
    `-input=false`,
    ...validVarFiles.map((f) => `-var-file="${f}"`),
  ];

  const invalidKeys: string[] = [];
  const missingCredentialKeys: string[] = [];
  const secretBindings: Array<{ key: string; credentialId: string; displayRef: string }> = [];

  for (const rv of cfg.runtimeVars || []) {
    const key = (rv.key || '').trim();
    if (!key) continue;
    if (!isValidTerraformVarKey(key)) {
      invalidKeys.push(key);
      continue;
    }
    if (rv.isSecret) {
      const credId = extractCredentialId(rv.credentialRef || rv.value);
      if (!credId) {
        missingCredentialKeys.push(key);
      } else {
        secretBindings.push({
          key,
          credentialId: credId,
          displayRef: rv.credentialRef?.trim() || credId,
        });
      }
    } else {
      parts.push(`-var ${shellSingleQuote(`${key}=${rv.value ?? ''}`)}`);
    }
  }

  parts.push(`-out=${planOut}`);

  return {
    command: parts.join(' '),
    secretBindings,
    invalidPaths,
    invalidKeys,
    missingCredentialKeys,
  };
}

export function buildTerraformApplyCommand(cfg: {
  workingDirectory?: string;
  autoApprove?: boolean;
  planOutFile?: string;
}): string {
  const dirRes = validateTerraformWorkingDirectory(cfg.workingDirectory || '.');
  const workDir = dirRes.valid ? dirRes.normalized : '.';
  const planOut = sanitizePlanOutFile(cfg.planOutFile);
  const autoApproveFlag = cfg.autoApprove !== false ? '-auto-approve ' : '';
  return `terraform -chdir=${workDir} apply -input=false ${autoApproveFlag}${planOut}`.replace(/\s+/g, ' ').trim();
}
