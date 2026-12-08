import React from 'react';
import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';

export interface BreadcrumbSegment {
  label: string;
  to?: string;
}

interface BreadcrumbProps {
  items: BreadcrumbSegment[];
}

export const Breadcrumb: React.FC<BreadcrumbProps> = ({ items }) => {
  return (
    <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-[#64748B] overflow-hidden">
      {items.map((item, idx) => {
        const isLast = idx === items.length - 1;
        return (
          <React.Fragment key={`${item.label}-${idx}`}>
            {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />}
            {item.to && !isLast ? (
              <Link
                to={item.to}
                className="hover:text-[#0C3346] transition-colors whitespace-nowrap truncate max-w-[180px]"
              >
                {item.label}
              </Link>
            ) : (
              <span
                className={`whitespace-nowrap truncate max-w-[240px] ${
                  isLast ? 'text-[#0C3346] font-semibold' : 'text-[#64748B]'
                }`}
              >
                {item.label}
              </span>
            )}
          </React.Fragment>
        );
      })}
    </nav>
  );
};
