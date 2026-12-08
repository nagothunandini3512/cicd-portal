import React, { useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Inbox } from 'lucide-react';

export interface DataTableColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  sortable?: boolean;
  sortValue?: (row: T) => string | number;
  render: (row: T) => React.ReactNode;
  width?: string;
}

interface DataTableProps<T> {
  data: T[];
  columns: DataTableColumn<T>[];
  visibleColumnKeys?: string[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  loading?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: React.ReactNode;
}

export function DataTable<T>({
  data,
  columns,
  visibleColumnKeys,
  rowKey,
  onRowClick,
  loading = false,
  emptyTitle = 'No records found',
  emptyDescription = 'Adjust your search or filters, or create a new item.',
  emptyAction,
}: DataTableProps<T>) {
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const activeColumns = visibleColumnKeys
    ? columns.filter((c) => visibleColumnKeys.includes(c.key))
    : columns;

  const sortedData = React.useMemo(() => {
    if (!sortKey) return data;
    const col = columns.find((c) => c.key === sortKey);
    if (!col?.sortValue) return data;
    return [...data].sort((a, b) => {
      const va = col.sortValue!(a);
      const vb = col.sortValue!(b);
      if (va < vb) return sortDir === 'asc' ? -1 : 1;
      if (va > vb) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });
  }, [columns, data, sortDir, sortKey]);

  const handleSort = (col: DataTableColumn<T>) => {
    if (!col.sortable || !col.sortValue) return;
    if (sortKey === col.key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(col.key);
      setSortDir('asc');
    }
  };

  if (loading) {
    return (
      <div className="rounded-lg border border-[#DCE4EC] bg-white overflow-hidden shadow-sm">
        <div className="divide-y divide-[#E2E8F0]">
          {[...Array(5)].map((_, idx) => (
            <div key={idx} className="h-12 px-4 flex items-center gap-4 animate-pulse">
              <div className="h-3.5 w-44 rounded bg-[#E2E8F0]" />
              <div className="h-3.5 w-64 rounded bg-[#EDF2F7]" />
              <div className="h-3.5 w-24 rounded bg-[#EDF2F7] ml-auto" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (sortedData.length === 0) {
    return (
      <div className="rounded-lg border border-[#DCE4EC] bg-white py-14 px-6 text-center shadow-sm">
        <div className="mx-auto w-10 h-10 rounded-lg bg-[#F1F5F9] border border-[#DCE4EC] flex items-center justify-center mb-3">
          <Inbox className="w-5 h-5 text-[#64748B]" />
        </div>
        <h3 className="text-sm font-semibold text-[#0C3346]">{emptyTitle}</h3>
        <p className="text-xs text-[#64748B] mt-1 max-w-md mx-auto">{emptyDescription}</p>
        {emptyAction && <div className="mt-4">{emptyAction}</div>}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-[#DCE4EC] bg-white overflow-x-auto shadow-sm">
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="border-b border-[#DCE4EC] bg-[#F8FAFC]">
            {activeColumns.map((col) => (
              <th
                key={col.key}
                style={col.width ? { width: col.width } : undefined}
                className={`px-4 py-2.5 text-xs font-semibold text-[#475569] whitespace-nowrap ${
                  col.align === 'right' ? 'text-right' : 'text-left'
                }`}
              >
                {col.sortable ? (
                  <button
                    type="button"
                    onClick={() => handleSort(col)}
                    className="inline-flex items-center gap-1 hover:text-[#0C3346] transition-colors"
                  >
                    <span>{col.header}</span>
                    {sortKey === col.key ? (
                      sortDir === 'asc' ? (
                        <ArrowUp className="w-3 h-3 text-[#64A70B]" />
                      ) : (
                        <ArrowDown className="w-3 h-3 text-[#64A70B]" />
                      )
                    ) : (
                      <ArrowUpDown className="w-3 h-3 text-[#94A3B8]" />
                    )}
                  </button>
                ) : (
                  col.header
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[#EDF2F7]">
          {sortedData.map((row) => (
            <tr
              key={rowKey(row)}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={`h-11 transition-colors ${
                onRowClick ? 'cursor-pointer hover:bg-[#F4F8FB]' : 'hover:bg-[#F8FAFC]'
              }`}
            >
              {activeColumns.map((col) => (
                <td
                  key={col.key}
                  className={`px-4 py-2.5 text-xs text-[#1E293B] align-middle ${
                    col.align === 'right' ? 'text-right tabular-nums' : 'text-left'
                  }`}
                >
                  {col.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
