import React from 'react';

export function formatMetricValue(
  value: number | string | null | undefined,
  suffix = '',
  decimals?: number
): string {
  if (value === null || value === undefined || value === '') {
    return 'N/A';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'N/A';
    const formatted =
      decimals !== undefined
        ? value.toFixed(decimals)
        : Number.isInteger(value)
        ? value.toLocaleString()
        : value.toFixed(1);
    return `${formatted}${suffix}`;
  }
  return `${value}${suffix}`;
}

export function formatTechnicalDebt(
  formatted?: string | null,
  minutes?: number | null
): string {
  if (formatted && formatted.trim()) return formatted;
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) {
    return 'N/A';
  }
  const mins = Math.round(minutes);
  if (mins === 0) return '0min';
  const days = Math.floor(mins / 480);
  const rem = mins % 480;
  const hours = Math.floor(rem / 60);
  const remMins = rem % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (remMins || parts.length === 0) parts.push(`${remMins}min`);
  return parts.join(' ');
}

export function formatQualityGateLabel(status?: string | null): {
  label: string;
  tone: 'emerald' | 'rose' | 'amber' | 'slate';
} {
  const s = String(status || '').toUpperCase();
  if (s === 'OK' || s === 'PASSED') {
    return { label: 'Passed', tone: 'emerald' };
  }
  if (s === 'ERROR' || s === 'FAILED') {
    return { label: 'Failed', tone: 'rose' };
  }
  if (s === 'WARN') {
    return { label: 'Warning', tone: 'amber' };
  }
  if (s === 'PENDING' || s === 'IN_PROGRESS') {
    return { label: 'Pending', tone: 'amber' };
  }
  if (s === 'NOT_EVALUATED') {
    return { label: 'Not Evaluated', tone: 'slate' };
  }
  return { label: 'Unavailable', tone: 'slate' };
}

export function getRatingBadgeClasses(rating?: string | null): string {
  const r = String(rating || '').toUpperCase();
  if (r === 'A') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (r === 'B') return 'bg-[#EBF2F7] text-[#0C3346] border-[#CBD8E4]';
  if (r === 'C') return 'bg-amber-50 text-amber-700 border-amber-200';
  if (r === 'D') return 'bg-orange-50 text-orange-700 border-orange-200';
  if (r === 'E') return 'bg-rose-50 text-rose-700 border-rose-200';
  return 'bg-[#F8FAFC] text-[#64748B] border-[#CBD5E1]';
}

export function getSeverityBadgeClasses(severity?: string | null): string {
  const s = String(severity || '').toUpperCase();
  if (s === 'BLOCKER' || s === 'CRITICAL' || s === 'HIGH') {
    return 'bg-rose-50 text-rose-700 border-rose-200';
  }
  if (s === 'MAJOR' || s === 'MEDIUM') {
    return 'bg-amber-50 text-amber-700 border-amber-200';
  }
  if (s === 'MINOR' || s === 'LOW') {
    return 'bg-[#EBF2F7] text-[#0C3346] border-[#CBD8E4]';
  }
  return 'bg-[#F8FAFC] text-[#475569] border-[#CBD5E1]';
}

export function formatComparatorSymbol(op?: string | null): string {
  switch (String(op || '').toUpperCase()) {
    case 'LT':
      return '<';
    case 'GT':
      return '>';
    case 'EQ':
      return '=';
    case 'NE':
      return '!=';
    default:
      return op || '—';
  }
}

export function formatIsoDateTime(iso?: string | null): string {
  if (!iso) return 'N/A';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Safely renders SonarQube rule/hotspot HTML fragments without using raw HTML injection.
 * Uses DOMParser when available to convert safe block/inline nodes into React elements.
 */
export function renderSafeSonarRichText(raw?: string | null): React.ReactNode {
  if (!raw || !raw.trim()) {
    return <span className="text-[#64748B]">No detailed description provided by SonarQube.</span>;
  }

  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    return <p className="whitespace-pre-wrap text-xs text-[#0F2433]">{raw.replace(/<[^>]+>/g, ' ')}</p>;
  }

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(raw, 'text/html');

    const convertNode = (node: ChildNode, keyPrefix: string): React.ReactNode => {
      if (node.nodeType === Node.TEXT_NODE) {
        return node.textContent;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        return null;
      }
      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'iframe' || tag === 'object' || tag === 'embed') {
        return null;
      }
      const children = Array.from(el.childNodes).map((ch, idx) =>
        convertNode(ch, `${keyPrefix}-${idx}`)
      );

      switch (tag) {
        case 'h1':
        case 'h2':
        case 'h3':
        case 'h4':
          return (
            <h4 key={keyPrefix} className="text-xs font-semibold text-[#0C3346] mt-3 mb-1">
              {children}
            </h4>
          );
        case 'p':
          return (
            <p key={keyPrefix} className="text-xs text-[#0F2433] leading-relaxed mb-2">
              {children}
            </p>
          );
        case 'ul':
          return (
            <ul key={keyPrefix} className="list-disc pl-5 space-y-1 text-xs text-[#0F2433] mb-2">
              {children}
            </ul>
          );
        case 'ol':
          return (
            <ol key={keyPrefix} className="list-decimal pl-5 space-y-1 text-xs text-[#0F2433] mb-2">
              {children}
            </ol>
          );
        case 'li':
          return <li key={keyPrefix}>{children}</li>;
        case 'pre':
          return (
            <pre
              key={keyPrefix}
              className="p-2.5 rounded-md bg-[#F4F7FA] border border-[#DCE4EC] text-[11px] font-mono text-[#0F2433] overflow-x-auto my-2"
            >
              {children}
            </pre>
          );
        case 'code':
          return (
            <code
              key={keyPrefix}
              className="px-1 py-0.5 rounded bg-[#F8FAFC] text-[#0C3346] font-mono text-[11px]"
            >
              {children}
            </code>
          );
        case 'strong':
        case 'b':
          return (
            <strong key={keyPrefix} className="font-semibold text-[#0C3346]">
              {children}
            </strong>
          );
        case 'em':
        case 'i':
          return (
            <em key={keyPrefix} className="italic text-[#0F2433]">
              {children}
            </em>
          );
        case 'a': {
          const href = el.getAttribute('href') || '';
          const safeHref = /^https?:\/\//i.test(href) ? href : undefined;
          return safeHref ? (
            <a
              key={keyPrefix}
              href={safeHref}
              target="_blank"
              rel="noreferrer"
              className="text-[#0C3346] hover:underline"
            >
              {children}
            </a>
          ) : (
            <span key={keyPrefix}>{children}</span>
          );
        }
        case 'br':
          return <br key={keyPrefix} />;
        default:
          return <span key={keyPrefix}>{children}</span>;
      }
    };

    const rendered = Array.from(doc.body.childNodes).map((ch, idx) =>
      convertNode(ch, `root-${idx}`)
    );
    return <div className="space-y-1">{rendered}</div>;
  } catch {
    return <p className="whitespace-pre-wrap text-xs text-[#0F2433]">{raw.replace(/<[^>]+>/g, ' ')}</p>;
  }
}

export function extractPlainTextLine(codeHtmlOrText: string): string {
  if (!codeHtmlOrText) return '';
  if (!/[<>]/.test(codeHtmlOrText)) return codeHtmlOrText;
  if (typeof window !== 'undefined' && typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(codeHtmlOrText, 'text/html');
      return doc.body.textContent || '';
    } catch {
      return codeHtmlOrText.replace(/<[^>]+>/g, '');
    }
  }
  return codeHtmlOrText.replace(/<[^>]+>/g, '');
}
