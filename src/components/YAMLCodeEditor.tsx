import React, { useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  RotateCcw,
  Save,
  ShieldCheck,
} from 'lucide-react';
import { downloadTextFile } from '../utils/formatters';

interface YAMLCodeEditorProps {
  value: string;
  onChange: (val: string) => void;
  onValidate: (val: string) => { valid: boolean; errors: string[] };
  onSave?: (val: string) => boolean;
  onReset?: () => void;
  language?: 'yaml' | 'groovy';
  filename?: string;
  readOnly?: boolean;
  height?: string;
}

export const YAMLCodeEditor: React.FC<YAMLCodeEditorProps> = ({
  value,
  onChange,
  onValidate,
  onSave,
  onReset,
  language = 'yaml',
  filename = 'pipeline.yaml',
  readOnly = false,
  height = 'calc(100vh - 220px)',
}) => {
  const [validationState, setValidationState] = useState<{
    checked: boolean;
    valid: boolean;
    errors: string[];
  }>({ checked: false, valid: true, errors: [] });
  const [copied, setCopied] = useState(false);
  const [activeLang, setActiveLang] = useState<'yaml' | 'groovy'>(language);
  const editorRef = useRef<any>(null);

  const handleValidate = () => {
    const res = onValidate(value);
    setValidationState({ checked: true, valid: res.valid, errors: res.errors });
    return res;
  };

  const handleSave = () => {
    const res = handleValidate();
    if (!res.valid) return;
    if (onSave) onSave(value);
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="flex flex-col rounded-lg border border-[#DCE4EC] bg-white overflow-hidden shadow-sm">
      {/* Toolbar */}
      <div className="px-4 py-2.5 border-b border-[#DCE4EC] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="text-xs font-mono font-semibold text-[#0C3346]">{filename}</span>
          {!readOnly && (
            <div className="flex items-center rounded-md bg-white border border-[#CBD5E1] p-0.5">
              <button
                type="button"
                onClick={() => setActiveLang('yaml')}
                className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors ${
                  activeLang === 'yaml'
                    ? 'bg-[#0C3346] text-white'
                    : 'text-[#64748B] hover:text-[#0C3346]'
                }`}
              >
                YAML
              </button>
              <button
                type="button"
                onClick={() => setActiveLang('groovy')}
                className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors ${
                  activeLang === 'groovy'
                    ? 'bg-[#0C3346] text-white'
                    : 'text-[#64748B] hover:text-[#0C3346]'
                }`}
              >
                Groovy
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {!readOnly && (
            <button
              type="button"
              onClick={handleValidate}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#0C3346] transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#64A70B]" />
              <span>Validate</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#0C3346] transition-colors cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>

          <button
            type="button"
            onClick={() => downloadTextFile(filename, value, 'text/plain')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#0C3346] transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export</span>
          </button>

          {onReset && !readOnly && (
            <button
              type="button"
              onClick={() => {
                onReset();
                setValidationState({ checked: false, valid: true, errors: [] });
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#0C3346] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          )}

          {onSave && !readOnly && (
            <button
              type="button"
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Apply & Save</span>
            </button>
          )}
        </div>
      </div>

      {/* Validation Result Banner */}
      {validationState.checked && (
        <div
          className={`px-4 py-2 border-b flex items-start gap-2 text-xs ${
            validationState.valid
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {validationState.valid ? (
            <>
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>Configuration is valid.</span>
            </>
          ) : (
            <>
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                {validationState.errors.map((err, i) => (
                  <div key={i}>{err}</div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Monaco Editor */}
      <div style={{ height }} className="min-h-[420px]">
        <Editor
          height="100%"
          language={activeLang}
          value={value}
          onChange={(val) => {
            onChange(val ?? '');
            if (validationState.checked) {
              setValidationState({ checked: false, valid: true, errors: [] });
            }
          }}
          onMount={(editor, monaco) => {
            editorRef.current = editor;
            monaco.editor.defineTheme('sify-code', {
              base: 'vs-dark',
              inherit: true,
              rules: [
                { token: 'type', foreground: 'A3D42B' },
                { token: 'key', foreground: '7DD3FC' },
                { token: 'string', foreground: 'A7F3D0' },
                { token: 'number', foreground: 'FCD34D' },
              ],
              colors: {
                'editor.background': '#082433',
                'editor.lineHighlightBackground': '#0F364B',
                'editorLineNumber.foreground': '#6A8EA2',
                'editorLineNumber.activeForeground': '#D8E6EE',
                'editor.selectionBackground': '#1A597899',
              },
            });
            monaco.editor.setTheme('sify-code');
          }}
          options={{
            readOnly,
            minimap: { enabled: false },
            fontSize: 13,
            fontFamily: "'JetBrains Mono', monospace",
            lineNumbers: 'on',
            scrollBeyondLastLine: false,
            automaticLayout: true,
            tabSize: 2,
            wordWrap: 'on',
            padding: { top: 14, bottom: 14 },
          }}
        />
      </div>
    </div>
  );
};
