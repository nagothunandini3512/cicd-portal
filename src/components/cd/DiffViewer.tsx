import React, { useMemo, useRef, useState } from 'react';
import { Columns2, AlignJustify, ChevronDown, ChevronUp, ShieldCheck } from 'lucide-react';
import { computeLineDiff } from '../../services/gitops/argoYamlGenerator';

interface DiffViewerProps {
  liveYaml: string;
  desiredYaml: string;
  resourceLabel?: string;
  isSecret?: boolean;
}

export const DiffViewer: React.FC<DiffViewerProps> = ({
  liveYaml,
  desiredYaml,
  resourceLabel,
  isSecret,
}) => {
  const [viewMode, setViewMode] = useState<'unified' | 'split'>('split');
  const [changeCursor, setChangeCursor] = useState(0);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const diffLines = useMemo(
    () => computeLineDiff(liveYaml, desiredYaml),
    [desiredYaml, liveYaml]
  );

  const changeIndices = useMemo(
    () =>
      diffLines
        .map((l, idx) => (l.type !== 'equal' ? idx : -1))
        .filter((idx) => idx >= 0),
    [diffLines]
  );

  const hasChanges = changeIndices.length > 0;
  const addedCount = diffLines.filter((l) => l.type === 'added').length;
  const removedCount = diffLines.filter((l) => l.type === 'removed').length;

  const secretRedactedDetected =
    isSecret ||
    /<REDACTED|\*\*\*REDACTED\*\*\*/i.test(liveYaml || '') ||
    /<REDACTED|\*\*\*REDACTED\*\*\*/i.test(desiredYaml || '');

  const jumpToChange = (dir: 1 | -1) => {
    if (changeIndices.length === 0) return;
    const nextCursor = (changeCursor + dir + changeIndices.length) % changeIndices.length;
    setChangeCursor(nextCursor);
    const targetIdx = changeIndices[nextCursor];
    const rowEl = scrollContainerRef.current?.querySelector(`[data-diff-idx="${targetIdx}"]`);
    rowEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  // Build paired rows for split mode
  const splitRows = useMemo(() => {
    const rows: {
      idx: number;
      leftNum?: number;
      leftText: string;
      leftType: 'equal' | 'removed' | 'empty';
      rightNum?: number;
      rightText: string;
      rightType: 'equal' | 'added' | 'empty';
    }[] = [];
    for (let i = 0; i < diffLines.length; i += 1) {
      const cur = diffLines[i];
      if (cur.type === 'equal') {
        rows.push({
          idx: i,
          leftNum: cur.lineNumberLeft,
          leftText: cur.text,
          leftType: 'equal',
          rightNum: cur.lineNumberRight,
          rightText: cur.text,
          rightType: 'equal',
        });
      } else if (cur.type === 'removed' && diffLines[i + 1]?.type === 'added') {
        const next = diffLines[i + 1];
        rows.push({
          idx: i,
          leftNum: cur.lineNumberLeft,
          leftText: cur.text,
          leftType: 'removed',
          rightNum: next.lineNumberRight,
          rightText: next.text,
          rightType: 'added',
        });
        i += 1;
      } else if (cur.type === 'removed') {
        rows.push({
          idx: i,
          leftNum: cur.lineNumberLeft,
          leftText: cur.text,
          leftType: 'removed',
          rightText: '',
          rightType: 'empty',
        });
      } else {
        rows.push({
          idx: i,
          leftText: '',
          leftType: 'empty',
          rightNum: cur.lineNumberRight,
          rightText: cur.text,
          rightType: 'added',
        });
      }
    }
    return rows;
  }, [diffLines]);

  return (
    <div className="rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] overflow-hidden">
      <div className="px-4 py-2.5 border-b border-[#CBD5E1] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3 text-xs">
          <span className="font-mono text-[#0F2433] font-medium">
            {resourceLabel || 'Live Cluster vs Desired Git State'}
          </span>
          {hasChanges ? (
            <span className="text-[11px] font-mono tabular-nums text-[#475569]">
              <span className="text-emerald-700">+{addedCount}</span>
              {' / '}
              <span className="text-rose-700">-{removedCount}</span>
            </span>
          ) : (
            <span className="text-[11px] text-emerald-700">In Sync (No diff)</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#64748B]">
          {hasChanges && (
            <div className="inline-flex items-center rounded border border-[#CBD5E1] bg-[#F4F7FA] overflow-hidden mr-1">
              <button
                type="button"
                onClick={() => jumpToChange(-1)}
                title="Previous change"
                className="px-2 py-1 hover:bg-[#EDF2F7] text-[#0F2433] cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 border-x border-[#CBD5E1] tabular-nums">
                {changeIndices.length > 0 ? `${changeCursor + 1}/${changeIndices.length}` : '0'}
              </span>
              <button
                type="button"
                onClick={() => jumpToChange(1)}
                title="Next change"
                className="px-2 py-1 hover:bg-[#EDF2F7] text-[#0F2433] cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="inline-flex rounded border border-[#CBD5E1] bg-[#F4F7FA] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('split')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer ${
                viewMode === 'split'
                  ? 'bg-[#0C3346] text-white font-medium'
                  : 'text-[#64748B] hover:text-[#0C3346]'
              }`}
            >
              <Columns2 className="w-3 h-3" />
              <span>Side-by-Side</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('unified')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer ${
                viewMode === 'unified'
                  ? 'bg-[#0C3346] text-white font-medium'
                  : 'text-[#64748B] hover:text-[#0C3346]'
              }`}
            >
              <AlignJustify className="w-3 h-3" />
              <span>Unified</span>
            </button>
          </div>
        </div>
      </div>

      {secretRedactedDetected && (
        <div className="px-4 py-2 border-b border-amber-200 bg-amber-50 flex items-center gap-2 text-[11px] text-amber-700">
          <ShieldCheck className="w-3.5 h-3.5 text-amber-700 shrink-0" />
          <span>
            Kubernetes Secret values are redacted before diff rendering to prevent credential exposure.
          </span>
        </div>
      )}

      <div
        ref={scrollContainerRef}
        className="overflow-x-auto max-h-[540px] overflow-y-auto font-mono text-xs leading-5"
      >
        {viewMode === 'unified' ? (
          diffLines.map((line, idx) => {
            const rowClass =
              line.type === 'added'
                ? 'bg-emerald-50 text-emerald-700'
                : line.type === 'removed'
                ? 'bg-rose-50 text-rose-700'
                : 'text-[#475569] hover:bg-[#EDF2F7]';
            const marker = line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ';
            const markerColor =
              line.type === 'added'
                ? 'text-emerald-700'
                : line.type === 'removed'
                ? 'text-rose-700'
                : 'text-[#64748B]';

            return (
              <div
                key={idx}
                data-diff-idx={idx}
                className={`flex items-stretch border-b border-[#DCE4EC] ${rowClass}`}
              >
                <span className="w-11 shrink-0 px-2 py-0.5 text-right text-[11px] text-[#64748B] select-none tabular-nums border-r border-[#DCE4EC]">
                  {line.lineNumberLeft ?? ''}
                </span>
                <span className="w-11 shrink-0 px-2 py-0.5 text-right text-[11px] text-[#64748B] select-none tabular-nums border-r border-[#DCE4EC]">
                  {line.lineNumberRight ?? ''}
                </span>
                <span className={`w-6 shrink-0 text-center py-0.5 select-none font-bold ${markerColor}`}>
                  {marker}
                </span>
                <pre className="flex-1 px-3 py-0.5 whitespace-pre">{line.text}</pre>
              </div>
            );
          })
        ) : (
          <div className="min-w-[720px]">
            <div className="grid grid-cols-2 border-b border-[#CBD5E1] bg-white text-[11px] text-[#64748B] font-sans">
              <div className="px-3 py-1.5 border-r border-[#CBD5E1]">Live Cluster State</div>
              <div className="px-3 py-1.5">Desired Git Revision</div>
            </div>
            {splitRows.map((row, rIdx) => (
              <div
                key={rIdx}
                data-diff-idx={row.idx}
                className="grid grid-cols-2 border-b border-[#DCE4EC]"
              >
                <div
                  className={`flex items-stretch border-r border-[#CBD5E1] ${
                    row.leftType === 'removed'
                      ? 'bg-rose-50 text-rose-700'
                      : row.leftType === 'empty'
                      ? 'bg-[#F4F7FA] text-transparent'
                      : 'text-[#475569]'
                  }`}
                >
                  <span className="w-10 shrink-0 px-1.5 py-0.5 text-right text-[11px] text-[#64748B] select-none tabular-nums border-r border-[#DCE4EC]">
                    {row.leftNum ?? ''}
                  </span>
                  <pre className="flex-1 px-2.5 py-0.5 whitespace-pre overflow-x-auto">
                    {row.leftText}
                  </pre>
                </div>

                <div
                  className={`flex items-stretch ${
                    row.rightType === 'added'
                      ? 'bg-emerald-50 text-emerald-700'
                      : row.rightType === 'empty'
                      ? 'bg-[#F4F7FA] text-transparent'
                      : 'text-[#475569]'
                  }`}
                >
                  <span className="w-10 shrink-0 px-1.5 py-0.5 text-right text-[11px] text-[#64748B] select-none tabular-nums border-r border-[#DCE4EC]">
                    {row.rightNum ?? ''}
                  </span>
                  <pre className="flex-1 px-2.5 py-0.5 whitespace-pre overflow-x-auto">
                    {row.rightText}
                  </pre>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
