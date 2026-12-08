import React, { useEffect, useRef, useState } from 'react';
import { Copy, Download, Search, Terminal } from 'lucide-react';
import { LogEntry } from '../types/cicd';
import { downloadTextFile } from '../utils/formatters';

interface LogViewerProps {
  logs: LogEntry[];
  title?: string;
  filename?: string;
}

export const LogViewer: React.FC<LogViewerProps> = ({
  logs,
  title = 'Execution Console',
  filename = 'execution.log',
}) => {
  const [search, setSearch] = useState('');
  const [levelFilter, setLevelFilter] = useState<'ALL' | LogEntry['level']>('ALL');
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const filteredLogs = logs.filter((entry) => {
    const matchesLevel = levelFilter === 'ALL' || entry.level === levelFilter;
    const matchesSearch =
      !search.trim() || entry.message.toLowerCase().includes(search.toLowerCase());
    return matchesLevel && matchesSearch;
  });

  useEffect(() => {
    if (autoScroll && endRef.current) {
      endRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [autoScroll, filteredLogs.length]);

  const rawText = filteredLogs
    .map((l) => `[${l.timestamp}] [${l.level}] ${l.message}`)
    .join('\n');

  const levelColor = (lvl: LogEntry['level']) => {
    switch (lvl) {
      case 'ERROR':
        return 'text-rose-300';
      case 'WARN':
        return 'text-amber-300';
      case 'CMD':
        return 'text-[#A3D42B]';
      case 'SUCCESS':
        return 'text-emerald-300';
      default:
        return 'text-[#9BB4C4]';
    }
  };

  return (
    <div className="rounded-xl border border-[#DCE4EC] bg-[#082433] overflow-hidden flex flex-col shadow-sm">
      {/* Sify Navy Toolbar */}
      <div className="px-4 py-2.5 border-b border-[#16445B] bg-[#0C3346] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Terminal className="w-4 h-4 text-[#A3D42B]" />
          <span className="text-xs font-semibold text-white">{title}</span>
          <span className="text-[11px] font-mono text-[#9BB4C4] tabular-nums">
            ({filteredLogs.length} lines)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#8DB0C2] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search logs..."
              className="pl-8 pr-2.5 py-1 rounded bg-[#082433] border border-[#245A75] focus:border-[#A3D42B] focus:outline-none text-xs text-white placeholder-[#8DB0C2] w-44"
            />
          </div>

          <select
            value={levelFilter}
            onChange={(e) => setLevelFilter(e.target.value as any)}
            className="px-2.5 py-1 rounded bg-[#082433] border border-[#245A75] text-xs text-white"
          >
            <option value="ALL">All Levels</option>
            <option value="CMD">CMD</option>
            <option value="INFO">INFO</option>
            <option value="WARN">WARN</option>
            <option value="ERROR">ERROR</option>
            <option value="SUCCESS">SUCCESS</option>
          </select>

          <label className="inline-flex items-center gap-1.5 text-xs text-[#C6D8E4] px-2 cursor-pointer">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="accent-[#A3D42B]"
            />
            <span>Auto-scroll</span>
          </label>

          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(rawText);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1600);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#245A75] bg-[#103D54] hover:bg-[#154A66] text-xs text-white cursor-pointer"
          >
            <Copy className="w-3 h-3" />
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>

          <button
            type="button"
            onClick={() => downloadTextFile(filename, rawText)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#245A75] bg-[#103D54] hover:bg-[#154A66] text-xs text-white cursor-pointer"
          >
            <Download className="w-3 h-3" />
            <span>Download</span>
          </button>
        </div>
      </div>

      {/* Terminal Output */}
      <div className="p-4 font-mono text-xs leading-6 max-h-[380px] overflow-y-auto space-y-0.5 bg-[#082433]">
        {filteredLogs.length === 0 ? (
          <div className="text-[#8DB0C2] py-8 text-center">
            No log lines available for the selected filter.
          </div>
        ) : (
          filteredLogs.map((entry, idx) => (
            <div key={idx} className="flex items-start gap-3 hover:bg-[#0D3347] px-2 rounded">
              <span className="text-[#5C8296] select-none w-7 text-right shrink-0 tabular-nums">
                {idx + 1}
              </span>
              <span className="text-[#7FA4B8] shrink-0 tabular-nums">{entry.timestamp}</span>
              <span className={`w-16 shrink-0 font-semibold ${levelColor(entry.level)}`}>
                [{entry.level}]
              </span>
              <span
                className={`break-all ${
                  entry.level === 'ERROR'
                    ? 'text-rose-300'
                    : entry.level === 'CMD'
                    ? 'text-white font-medium'
                    : 'text-[#D8E6EE]'
                }`}
              >
                {entry.message}
              </span>
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>
    </div>
  );
};
