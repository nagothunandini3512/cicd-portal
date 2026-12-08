import React, { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';

interface SafeMarkdownProps {
  content: string;
  className?: string;
}

function isSafeHttpUrl(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return trimmed.startsWith('http://') || trimmed.startsWith('https://');
}

const KEYWORD_SETS: Record<string, Set<string>> = {
  groovy: new Set([
    'pipeline', 'agent', 'any', 'none', 'stages', 'stage', 'steps', 'environment',
    'post', 'always', 'success', 'failure', 'sh', 'script', 'echo', 'withCredentials',
    'archiveArtifacts', 'checkout', 'scm', 'def', 'return', 'if', 'else', 'try', 'catch',
  ]),
  python: new Set([
    'def', 'class', 'import', 'from', 'return', 'if', 'elif', 'else', 'for', 'while',
    'try', 'except', 'finally', 'with', 'as', 'async', 'await', 'None', 'True', 'False',
  ]),
  typescript: new Set([
    'import', 'export', 'from', 'const', 'let', 'var', 'function', 'async', 'await',
    'return', 'interface', 'type', 'if', 'else', 'try', 'catch', 'throw', 'new',
  ]),
  javascript: new Set([
    'import', 'export', 'from', 'const', 'let', 'var', 'function', 'async', 'await',
    'return', 'if', 'else', 'try', 'catch', 'throw', 'new',
  ]),
  java: new Set([
    'public', 'private', 'protected', 'class', 'interface', 'extends', 'implements',
    'return', 'if', 'else', 'for', 'while', 'try', 'catch', 'throw', 'new', 'void', 'static', 'final',
  ]),
  yaml: new Set(['apiVersion', 'kind', 'metadata', 'spec', 'name', 'namespace', 'containers', 'image', 'ports', 'env']),
  dockerfile: new Set(['FROM', 'RUN', 'COPY', 'ADD', 'WORKDIR', 'ENV', 'EXPOSE', 'CMD', 'ENTRYPOINT', 'USER', 'ARG']),
  hcl: new Set(['resource', 'provider', 'variable', 'output', 'module', 'locals', 'data', 'terraform']),
};

function renderHighlightedLine(line: string, lang: string, lineIdx: number): React.ReactNode {
  const normLang = lang.toLowerCase();
  const commentTrimmed = line.trim();
  if (
    commentTrimmed.startsWith('#') ||
    commentTrimmed.startsWith('//') ||
    commentTrimmed.startsWith('--')
  ) {
    return (
      <span key={lineIdx} className="text-[#64748B] italic">
        {line}
      </span>
    );
  }

  const kwSet =
    KEYWORD_SETS[normLang] ||
    (normLang === 'jenkinsfile'
      ? KEYWORD_SETS.groovy
      : normLang === 'ts' || normLang === 'tsx'
      ? KEYWORD_SETS.typescript
      : normLang === 'js' || normLang === 'jsx'
      ? KEYWORD_SETS.javascript
      : normLang === 'yml'
      ? KEYWORD_SETS.yaml
      : normLang === 'tf' || normLang === 'terraform'
      ? KEYWORD_SETS.hcl
      : undefined);

  const tokens = line.split(/("[^"]*"|'[^']*'|`[^`]*`|\s+|[^\w\s]+)/g).filter((t) => t !== '');
  return (
    <React.Fragment key={lineIdx}>
      {tokens.map((tok, i) => {
        if (
          (tok.startsWith('"') && tok.endsWith('"')) ||
          (tok.startsWith("'") && tok.endsWith("'")) ||
          (tok.startsWith('`') && tok.endsWith('`'))
        ) {
          return (
            <span key={i} className="text-emerald-700">
              {tok}
            </span>
          );
        }
        if (kwSet && kwSet.has(tok)) {
          return (
            <span key={i} className="text-[#0C3346] font-medium">
              {tok}
            </span>
          );
        }
        if (/^\d+(\.\d+)?$/.test(tok)) {
          return (
            <span key={i} className="text-amber-700">
              {tok}
            </span>
          );
        }
        return <span key={i}>{tok}</span>;
      })}
    </React.Fragment>
  );
}

const CodeBlock: React.FC<{ language: string; code: string }> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);

  const langLabel = language || 'text';
  const extMap: Record<string, string> = {
    groovy: 'Jenkinsfile',
    jenkinsfile: 'Jenkinsfile',
    dockerfile: 'Dockerfile',
    yaml: 'config.yaml',
    yml: 'config.yml',
    json: 'payload.json',
    python: 'script.py',
    py: 'script.py',
    java: 'Main.java',
    typescript: 'index.ts',
    ts: 'index.ts',
    javascript: 'index.js',
    js: 'index.js',
    bash: 'script.sh',
    sh: 'script.sh',
    tf: 'main.tf',
    terraform: 'main.tf',
    hcl: 'main.tf',
    xml: 'pom.xml',
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    const filename = extMap[langLabel.toLowerCase()] || `snippet.${langLabel.toLowerCase() || 'txt'}`;
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const lines = code.split('\n');

  return (
    <div className="my-2.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 bg-white border-b border-[#DCE4EC]">
        <span className="text-[11px] font-mono font-semibold text-[#64748B] uppercase tracking-wide">
          {langLabel}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-[#475569] hover:text-[#0C3346] hover:bg-[#EDF2F7] transition-colors cursor-pointer"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-[#475569] hover:text-[#0C3346] hover:bg-[#EDF2F7] transition-colors cursor-pointer"
          >
            <Download className="w-3 h-3" />
            <span>Download</span>
          </button>
        </div>
      </div>
      <pre className="p-3 overflow-x-auto text-[12px] leading-relaxed font-mono text-[#0F2433]">
        <code>
          {lines.map((ln, idx) => (
            <div key={idx} className="whitespace-pre">
              {renderHighlightedLine(ln, langLabel, idx)}
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
};

function renderInline(text: string): React.ReactNode[] {
  const pattern = /(\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  const parts = text.split(pattern);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="px-1.5 py-0.5 mx-0.5 rounded bg-[#F8FAFC] border border-[#CBD5E1] font-mono text-[11.5px] text-[#0C3346]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-[#0C3346]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length >= 2) {
      return (
        <em key={idx} className="italic text-[#0F2433]">
          {part.slice(1, -1)}
        </em>
      );
    }
    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const [, label, href] = linkMatch;
      if (isSafeHttpUrl(href)) {
        return (
          <a
            key={idx}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#0C3346] hover:underline"
          >
            {label}
          </a>
        );
      }
      return <span key={idx}>{label}</span>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const SafeMarkdown: React.FC<SafeMarkdownProps> = ({ content, className = '' }) => {
  const normalized = String(content || '').replace(/\r\n/g, '\n');

  // Split by fenced code blocks first
  const segments: Array<{ kind: 'code'; lang: string; body: string } | { kind: 'text'; body: string }> = [];
  const fenceRegex = /```([a-zA-Z0-9_.-]*)\n([\s\S]*?)```/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(normalized)) !== null) {
    if (match.index > lastIdx) {
      segments.push({ kind: 'text', body: normalized.slice(lastIdx, match.index) });
    }
    segments.push({ kind: 'code', lang: match[1] || 'text', body: match[2].replace(/\n$/, '') });
    lastIdx = fenceRegex.lastIndex;
  }
  if (lastIdx < normalized.length) {
    segments.push({ kind: 'text', body: normalized.slice(lastIdx) });
  }

  return (
    <div className={`space-y-2 text-[13px] leading-relaxed text-[#0F2433] ${className}`}>
      {segments.map((seg, sIdx) => {
        if (seg.kind === 'code') {
          return <CodeBlock key={sIdx} language={seg.lang} code={seg.body} />;
        }

        const lines = seg.body.split('\n');
        const blocks: React.ReactNode[] = [];
        let i = 0;

        while (i < lines.length) {
          const line = lines[i];
          if (!line.trim()) {
            i += 1;
            continue;
          }

          // Heading
          const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
          if (hMatch) {
            const level = hMatch[1].length;
            const cls =
              level === 1
                ? 'text-base font-bold text-[#0C3346] mt-3 mb-1'
                : level === 2
                ? 'text-sm font-bold text-[#0C3346] mt-2.5 mb-1'
                : 'text-[13px] font-semibold text-[#0F2433] mt-2 mb-0.5';
            blocks.push(
              <div key={`${sIdx}-${i}`} className={cls}>
                {renderInline(hMatch[2])}
              </div>
            );
            i += 1;
            continue;
          }

          // Table (line starts with | and next line is |---|)
          if (
            line.trim().startsWith('|') &&
            i + 1 < lines.length &&
            /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])
          ) {
            const headerCells = line
              .trim()
              .replace(/^\||\|$/g, '')
              .split('|')
              .map((c) => c.trim());
            const bodyRows: string[][] = [];
            i += 2;
            while (i < lines.length && lines[i].trim().startsWith('|')) {
              const cells = lines[i]
                .trim()
                .replace(/^\||\|$/g, '')
                .split('|')
                .map((c) => c.trim());
              bodyRows.push(cells);
              i += 1;
            }
            blocks.push(
              <div key={`${sIdx}-tbl-${i}`} className="overflow-x-auto my-2 rounded-md border border-[#CBD5E1]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-[#F8FAFC] text-[#475569]">
                    <tr>
                      {headerCells.map((hc, hi) => (
                        <th key={hi} className="px-3 py-1.5 font-semibold border-b border-[#CBD5E1]">
                          {renderInline(hc)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DCE4EC] bg-[#F4F7FA]">
                    {bodyRows.map((row, ri) => (
                      <tr key={ri}>
                        {row.map((cell, ci) => (
                          <td key={ci} className="px-3 py-1.5 text-[#0F2433]">
                            {renderInline(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
            continue;
          }

          // Blockquote
          if (line.trim().startsWith('>')) {
            const quoteLines: string[] = [];
            while (i < lines.length && lines[i].trim().startsWith('>')) {
              quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
              i += 1;
            }
            blocks.push(
              <blockquote
                key={`${sIdx}-bq-${i}`}
                className="border-l-2 border-[#0C3346] pl-3 py-0.5 text-xs text-[#475569] italic my-1.5"
              >
                {quoteLines.map((ql, qi) => (
                  <p key={qi}>{renderInline(ql)}</p>
                ))}
              </blockquote>
            );
            continue;
          }

          // Unordered list
          if (/^\s*[-*•]\s+/.test(line)) {
            const items: string[] = [];
            while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
              items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
              i += 1;
            }
            blocks.push(
              <ul key={`${sIdx}-ul-${i}`} className="list-disc pl-5 space-y-1 my-1">
                {items.map((it, ii) => (
                  <li key={ii}>{renderInline(it)}</li>
                ))}
              </ul>
            );
            continue;
          }

          // Ordered list
          if (/^\s*\d+[.)]\s+/.test(line)) {
            const items: string[] = [];
            while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
              items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
              i += 1;
            }
            blocks.push(
              <ol key={`${sIdx}-ol-${i}`} className="list-decimal pl-5 space-y-1 my-1">
                {items.map((it, ii) => (
                  <li key={ii}>{renderInline(it)}</li>
                ))}
              </ol>
            );
            continue;
          }

          // Paragraph
          const paraLines: string[] = [line];
          i += 1;
          while (
            i < lines.length &&
            lines[i].trim() &&
            !/^(#{1,4})\s+/.test(lines[i]) &&
            !/^\s*[-*•]\s+/.test(lines[i]) &&
            !/^\s*\d+[.)]\s+/.test(lines[i]) &&
            !lines[i].trim().startsWith('>') &&
            !lines[i].trim().startsWith('|')
          ) {
            paraLines.push(lines[i]);
            i += 1;
          }
          blocks.push(
            <p key={`${sIdx}-p-${i}`} className="whitespace-pre-wrap">
              {renderInline(paraLines.join('\n'))}
            </p>
          );
        }

        return <React.Fragment key={sIdx}>{blocks}</React.Fragment>;
      })}
    </div>
  );
};
