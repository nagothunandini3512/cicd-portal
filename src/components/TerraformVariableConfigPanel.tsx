import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  FileCode2,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../services/apiClient';
import { SecretItem, TerraformRuntimeVar } from '../types/cicd';
import {
  buildTerraformApplyCommand,
  buildTerraformPlanCommand,
  isAutoLoadedTfVarFile,
  isValidTerraformVarKey,
  sanitizePlanOutFile,
  validateTerraformVarFilePath,
} from '../utils/terraformVars';

interface ScanResponse {
  repository: string;
  branch: string;
  working_directory: string;
  auto_loaded_files: string[];
  optional_var_files: string[];
  truncated?: boolean;
}

interface TerraformVariableConfigPanelProps {
  repoUrl?: string;
  branch?: string;
  githubConnectionId?: string;
  workingDirectory: string;
  onWorkingDirectoryChange?: (dir: string) => void;
  autoLoadedVarFiles: string[];
  selectedVarFiles: string[];
  runtimeVars: TerraformRuntimeVar[];
  planOutFile?: string;
  onChange: (patch: {
    autoLoadedVarFiles?: string[];
    selectedVarFiles?: string[];
    runtimeVars?: TerraformRuntimeVar[];
    planOutFile?: string;
  }) => void;
  secrets?: SecretItem[];
  compact?: boolean;
  autoApproveApply?: boolean;
  hidePlanPreview?: boolean;
}

export const TerraformVariableConfigPanel: React.FC<TerraformVariableConfigPanelProps> = ({
  repoUrl,
  branch,
  githubConnectionId,
  workingDirectory,
  onWorkingDirectoryChange,
  autoLoadedVarFiles,
  selectedVarFiles,
  runtimeVars,
  planOutFile = 'tfplan',
  onChange,
  secrets = [],
  compact = false,
  autoApproveApply = true,
  hidePlanPreview = false,
}) => {
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [detectedOptionalFiles, setDetectedOptionalFiles] = useState<string[]>([]);
  const [lastScannedKey, setLastScannedKey] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [customFileInput, setCustomFileInput] = useState('');
  const [customFileError, setCustomFileError] = useState('');
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const runScan = useCallback(async () => {
    const cleanRepo = (repoUrl || '').trim();
    const cleanBranch = (branch || 'main').trim();
    const cleanDir = (workingDirectory || '.').trim() || '.';
    if (!cleanRepo || !cleanBranch) {
      return;
    }

    const scanKey = `${githubConnectionId || ''}|${cleanRepo}|${cleanBranch}|${cleanDir}`;
    setScanning(true);
    setScanError('');
    try {
      const params = new URLSearchParams({
        repo_url: cleanRepo,
        branch: cleanBranch,
        working_directory: cleanDir,
      });
      if (githubConnectionId) {
        params.set('connection_id', githubConnectionId);
      }
      const res = await apiRequest<ScanResponse>(
        `/api/github/terraform-vars?${params.toString()}`
      );
      setDetectedOptionalFiles(res.optional_var_files || []);
      setLastScannedKey(scanKey);
      onChange({ autoLoadedVarFiles: res.auto_loaded_files || [] });
    } catch (err: any) {
      setScanError(
        err?.message || 'Unable to scan GitHub repository for Terraform variable files.'
      );
    } finally {
      setScanning(false);
    }
  }, [branch, githubConnectionId, onChange, repoUrl, workingDirectory]);

  // Automatically scan when repository, branch, connection, or working directory stabilizes
  useEffect(() => {
    const cleanRepo = (repoUrl || '').trim();
    const cleanBranch = (branch || 'main').trim();
    const cleanDir = (workingDirectory || '.').trim() || '.';
    if (!cleanRepo || !cleanBranch) return;
    if (!cleanRepo.includes('github.com') && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleanRepo)) {
      return;
    }
    const nextKey = `${githubConnectionId || ''}|${cleanRepo}|${cleanBranch}|${cleanDir}`;
    if (nextKey === lastScannedKey) return;
    const timer = window.setTimeout(() => {
      runScan();
    }, 550);
    return () => window.clearTimeout(timer);
  }, [branch, githubConnectionId, lastScannedKey, repoUrl, runScan, workingDirectory]);

  const availableOptionalOptions = useMemo(() => {
    const merged = new Set<string>([...detectedOptionalFiles, ...selectedVarFiles]);
    return Array.from(merged).sort((a, b) => a.localeCompare(b));
  }, [detectedOptionalFiles, selectedVarFiles]);

  const toggleOptionalFile = (filePath: string) => {
    const exists = selectedVarFiles.includes(filePath);
    const next = exists
      ? selectedVarFiles.filter((f) => f !== filePath)
      : [...selectedVarFiles, filePath];
    onChange({ selectedVarFiles: next });
  };

  const moveSelectedFile = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= selectedVarFiles.length) return;
    const next = [...selectedVarFiles];
    [next[index], next[target]] = [next[target], next[index]];
    onChange({ selectedVarFiles: next });
  };

  const handleAddCustomVarFile = () => {
    const res = validateTerraformVarFilePath(customFileInput);
    if (!res.valid) {
      setCustomFileError(res.error || 'Invalid variable file path.');
      return;
    }
    if (isAutoLoadedTfVarFile(res.normalized)) {
      setCustomFileError(
        `"${res.normalized}" is automatically loaded by Terraform and does not need to be added via -var-file.`
      );
      return;
    }
    setCustomFileError('');
    if (!selectedVarFiles.includes(res.normalized)) {
      onChange({ selectedVarFiles: [...selectedVarFiles, res.normalized] });
    }
    if (!detectedOptionalFiles.includes(res.normalized)) {
      setDetectedOptionalFiles((prev) => [...prev, res.normalized]);
    }
    setCustomFileInput('');
  };

  const addRuntimeVar = () => {
    onChange({
      runtimeVars: [...runtimeVars, { key: '', value: '', isSecret: false, credentialRef: '' }],
    });
  };

  const updateRuntimeVar = (idx: number, patch: Partial<TerraformRuntimeVar>) => {
    const next = [...runtimeVars];
    const updated = { ...next[idx], ...patch };
    if (updated.isSecret) {
      updated.value = '';
    }
    next[idx] = updated;
    onChange({ runtimeVars: next });
  };

  const removeRuntimeVar = (idx: number) => {
    onChange({ runtimeVars: runtimeVars.filter((_, i) => i !== idx) });
  };

  const planCommandMeta = useMemo(
    () =>
      buildTerraformPlanCommand({
        workingDirectory,
        selectedVarFiles,
        runtimeVars,
        planOutFile,
      }),
    [planOutFile, runtimeVars, selectedVarFiles, workingDirectory]
  );

  const applyCommandPreview = useMemo(
    () =>
      buildTerraformApplyCommand({
        workingDirectory,
        autoApprove: autoApproveApply,
        planOutFile,
      }),
    [autoApproveApply, planOutFile, workingDirectory]
  );

  return (
    <div className={`rounded-lg border border-[#DCE4EC] bg-[#F4F7FA] ${compact ? 'p-3' : 'p-4'} space-y-3.5`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-emerald-700 flex items-center gap-1.5">
            <FileCode2 className="w-3.5 h-3.5" />
            <span>Terraform Variable Configuration</span>
          </div>
          <p className="text-[11px] text-[#64748B] mt-0.5">
            Scans <span className="font-mono text-[#0F2433]">{branch || 'main'}</span> in{' '}
            <span className="font-mono text-[#0F2433]">{workingDirectory || '.'}</span> for auto-loaded &amp; selectable variable files.
          </p>
        </div>
        <button
          type="button"
          onClick={runScan}
          disabled={scanning || !repoUrl?.trim()}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] disabled:opacity-40 text-[11px] font-medium text-[#0C3346] cursor-pointer"
        >
          <RefreshCw className={`w-3 h-3 ${scanning ? 'animate-spin' : ''}`} />
          <span>{scanning ? 'Scanning...' : 'Scan Variable Files'}</span>
        </button>
      </div>

      {/* Working Directory & Plan Output File */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {onWorkingDirectoryChange && (
          <div>
            <label className="block text-[11px] font-medium text-[#0F2433] mb-1">
              Terraform Working Directory
            </label>
            <input
              type="text"
              value={workingDirectory}
              onChange={(e) => onWorkingDirectoryChange(e.target.value)}
              placeholder="terraform/prod"
              className="w-full px-2.5 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] font-mono"
            />
          </div>
        )}
        <div>
          <label className="block text-[11px] font-medium text-[#0F2433] mb-1">
            Saved Plan Output File (-out)
          </label>
          <input
            type="text"
            value={planOutFile}
            onChange={(e) => onChange({ planOutFile: e.target.value })}
            placeholder="tfplan"
            className="w-full px-2.5 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] font-mono"
          />
        </div>
      </div>

      {scanError && (
        <div className="px-2.5 py-2 rounded-md bg-amber-50 border border-amber-200 text-[11px] text-amber-700 flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{scanError}</span>
        </div>
      )}

      {/* Read-Only Auto-Loaded Files Section */}
      <div className="p-2.5 rounded-md border border-[#DCE4EC] bg-[#F4F7FA] space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#0F2433]">
            <Lock className="w-3 h-3 text-emerald-700" />
            <span>Automatically Loaded Files (Read-Only)</span>
          </div>
          <span className="text-[10px] text-[#64748B]">Loaded by Terraform automatically</span>
        </div>
        {autoLoadedVarFiles.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {autoLoadedVarFiles.map((file) => (
              <span
                key={file}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[11px] font-mono text-emerald-700"
              >
                <Check className="w-3 h-3" />
                <span>{file}</span>
              </span>
            ))}
          </div>
        ) : (
          <p className="text-[11px] text-[#64748B]">
            No <span className="font-mono">terraform.tfvars</span>,{' '}
            <span className="font-mono">terraform.tfvars.json</span>, or{' '}
            <span className="font-mono">*.auto.tfvars(.json)</span> detected in{' '}
            <span className="font-mono">{workingDirectory || '.'}</span>.
          </p>
        )}
      </div>

      {/* Additional Variable Files Multi-Select Dropdown & Ordering */}
      <div className="space-y-2">
        <label className="block text-[11px] font-medium text-[#0F2433]">
          Additional Variable Files (-var-file, optional)
        </label>

        <div className="relative" ref={dropdownRef}>
          <button
            type="button"
            onClick={() => setDropdownOpen((o) => !o)}
            className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] hover:border-[#9EB5C9] text-xs text-left flex items-center justify-between gap-2 cursor-pointer"
          >
            <span className={selectedVarFiles.length > 0 ? 'text-[#0C3346] font-mono truncate' : 'text-[#64748B]'}>
              {selectedVarFiles.length > 0
                ? `${selectedVarFiles.length} file(s) selected: ${selectedVarFiles.join(', ')}`
                : availableOptionalOptions.length > 0
                ? 'Select additional .tfvars / .tfvars.json files (optional)...'
                : 'No extra .tfvars detected — add custom path or rely on auto-loading'}
            </span>
            <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
          </button>

          {dropdownOpen && (
            <div className="absolute z-30 mt-1 w-full rounded-md border border-[#CBD5E1] bg-white shadow-xl max-h-56 overflow-y-auto p-1.5 space-y-1">
              {availableOptionalOptions.length === 0 ? (
                <div className="px-2.5 py-2 text-[11px] text-[#64748B]">
                  No additional <span className="font-mono">*.tfvars</span> or{' '}
                  <span className="font-mono">*.tfvars.json</span> files found in scan.
                </div>
              ) : (
                availableOptionalOptions.map((file) => {
                  const checked = selectedVarFiles.includes(file);
                  return (
                    <button
                      key={file}
                      type="button"
                      onClick={() => toggleOptionalFile(file)}
                      className={`w-full px-2.5 py-1.5 rounded text-xs font-mono flex items-center justify-between gap-2 cursor-pointer ${
                        checked
                          ? 'bg-[#EBF2F7] text-[#0C3346]'
                          : 'text-[#0F2433] hover:bg-[#EDF2F7]'
                      }`}
                    >
                      <span className="truncate">{file}</span>
                      {checked && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Manual path entry for custom .tfvars files */}
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={customFileInput}
            onChange={(e) => {
              setCustomFileInput(e.target.value);
              if (customFileError) setCustomFileError('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddCustomVarFile();
              }
            }}
            placeholder="Add custom path (e.g., dev.tfvars, envs/prod.tfvars.json)"
            className="flex-1 px-2.5 py-1.5 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] font-mono"
          />
          <button
            type="button"
            onClick={handleAddCustomVarFile}
            disabled={!customFileInput.trim()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] disabled:opacity-40 text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add File</span>
          </button>
        </div>

        {customFileError && (
          <p className="text-[11px] text-rose-700">{customFileError}</p>
        )}

        {/* Ordered Precedence List */}
        {selectedVarFiles.length > 0 ? (
          <div className="space-y-1.5 pt-1">
            <div className="text-[10px] text-[#64748B]">
              Precedence order (later files override earlier ones):
            </div>
            {selectedVarFiles.map((file, idx) => (
              <div
                key={file}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-[#EBF2F7] border border-[#CBD5E1]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[10px] font-mono text-[#64748B] w-4">
                    #{idx + 1}
                  </span>
                  <span className="text-xs font-mono text-[#0C3346] truncate">{file}</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveSelectedFile(idx, -1)}
                    className="p-1 rounded text-[#64748B] hover:text-[#0C3346] disabled:opacity-30 cursor-pointer"
                    title="Move up (lower precedence)"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === selectedVarFiles.length - 1}
                    onClick={() => moveSelectedFile(idx, 1)}
                    className="p-1 rounded text-[#64748B] hover:text-[#0C3346] disabled:opacity-30 cursor-pointer"
                    title="Move down (higher precedence)"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        selectedVarFiles: selectedVarFiles.filter((_, i) => i !== idx),
                      })
                    }
                    className="p-1 rounded text-[#64748B] hover:text-rose-700 cursor-pointer"
                    title="Remove file"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[11px] text-[#64748B]">
            No extra <span className="font-mono">-var-file</span> selected — Terraform will rely on default automatic variable loading.
          </p>
        )}
      </div>

      {/* Optional Key-Value Runtime Variable Overrides */}
      <div className="space-y-2 pt-2 border-t border-[#DCE4EC]">
        <div className="flex items-center justify-between">
          <div>
            <span className="text-[11px] font-medium text-[#0F2433]">
              Runtime Variable Overrides (optional)
            </span>
            <p className="text-[10px] text-[#64748B]">
              Plain values pass via <span className="font-mono">-var</span>; sensitive variables bind securely via Jenkins credentials (<span className="font-mono">TF_VAR_*</span>).
            </p>
          </div>
          <button
            type="button"
            onClick={addRuntimeVar}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0C3346] hover:underline cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>Add Variable</span>
          </button>
        </div>

        {runtimeVars.map((rv, idx) => {
          const cleanKey = (rv.key || '').trim();
          const keyInvalid = Boolean(cleanKey) && !isValidTerraformVarKey(cleanKey);
          return (
            <div
              key={idx}
              className="p-2 rounded-md border border-[#CBD5E1] bg-[#F4F7FA] space-y-1.5"
            >
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <input
                  type="text"
                  value={rv.key}
                  onChange={(e) => updateRuntimeVar(idx, { key: e.target.value })}
                  placeholder="var_name"
                  className={`w-full sm:w-40 px-2.5 py-1.5 rounded bg-[#F4F7FA] border text-xs text-[#0C3346] font-mono focus:outline-none ${
                    keyInvalid ? 'border-rose-500' : 'border-[#CBD5E1] focus:border-[#0C3346]'
                  }`}
                />

                {rv.isSecret ? (
                  <div className="flex-1 flex items-center gap-1.5 min-w-0">
                    <KeyRound className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    {secrets.length > 0 && (
                      <select
                        value={
                          secrets.some((s) => `<+secrets.getValue("${s.identifier}")>` === rv.credentialRef || s.identifier === rv.credentialRef)
                            ? rv.credentialRef || ''
                            : '__custom__'
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val !== '__custom__') {
                            updateRuntimeVar(idx, { credentialRef: val, value: '' });
                          }
                        }}
                        className="w-40 px-2 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] shrink-0"
                      >
                        <option value="__custom__">Jenkins Credential ID</option>
                        {secrets.map((sec) => (
                          <option
                            key={sec.id}
                            value={`<+secrets.getValue("${sec.identifier}")>`}
                          >
                            {sec.name} ({sec.identifier})
                          </option>
                        ))}
                      </select>
                    )}
                    <input
                      type="text"
                      value={rv.credentialRef || ''}
                      onChange={(e) =>
                        updateRuntimeVar(idx, { credentialRef: e.target.value, value: '' })
                      }
                      placeholder="jenkins-secret-id (masked in logs)"
                      className="flex-1 min-w-0 px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-amber-700 font-mono"
                    />
                  </div>
                ) : (
                  <input
                    type="text"
                    value={rv.value}
                    onChange={(e) => updateRuntimeVar(idx, { value: e.target.value })}
                    placeholder="override value"
                    className="flex-1 px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] focus:border-[#0C3346] focus:outline-none text-xs text-[#0C3346] font-mono"
                  />
                )}

                <label className="inline-flex items-center gap-1 text-[11px] text-[#475569] shrink-0 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(rv.isSecret)}
                    onChange={(e) =>
                      updateRuntimeVar(idx, {
                        isSecret: e.target.checked,
                        value: e.target.checked ? '' : rv.value,
                      })
                    }
                  />
                  <span>Sensitive</span>
                </label>

                <button
                  type="button"
                  onClick={() => removeRuntimeVar(idx)}
                  className="p-1 text-[#64748B] hover:text-rose-700 cursor-pointer shrink-0"
                  title="Remove variable"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {keyInvalid && (
                <p className="text-[10px] text-rose-700">
                  Variable key must start with a letter or underscore and contain only letters, digits, or underscores.
                </p>
              )}
              {rv.isSecret && !rv.credentialRef?.trim() && (
                <p className="text-[10px] text-amber-700">
                  Specify a Jenkins Credential ID or workspace Secret reference (value stays hidden).
                </p>
              )}
            </div>
          );
        })}
      </div>

      {/* Live Generated Command Preview */}
      {!hidePlanPreview && (
        <div className="p-3 rounded-md border border-[#DCE4EC] bg-[#F4F7FA] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#0C3346]">
              <Terminal className="w-3.5 h-3.5" />
              <span>Generated Command Preview</span>
            </div>
            <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700">
              <ShieldCheck className="w-3 h-3" />
              <span>Saved plan: {sanitizePlanOutFile(planOutFile)}</span>
            </span>
          </div>

          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[#64748B]">Terraform Plan</div>
            <pre className="p-2 rounded bg-[#082433] border border-[#16445B] text-[11px] font-mono text-[#D8E6EE] whitespace-pre-wrap break-all">
              {planCommandMeta.command}
            </pre>
            {planCommandMeta.secretBindings.length > 0 && (
              <div className="px-2 py-1.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-mono text-amber-700 space-y-0.5">
                {planCommandMeta.secretBindings.map((b) => (
                  <div key={b.key}>
                    withCredentials(TF_VAR_{b.key} = ******** from &quot;{b.credentialId}&quot;)
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[#64748B]">
              Terraform Apply (uses saved {sanitizePlanOutFile(planOutFile)} without re-passing var files)
            </div>
            <pre className="p-2 rounded bg-[#082433] border border-[#16445B] text-[11px] font-mono text-emerald-300 whitespace-pre-wrap break-all">
              {applyCommandPreview}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
