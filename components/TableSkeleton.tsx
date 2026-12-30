'use client';

import React from 'react';

export interface TableSkeletonProps {
  rows?: number;
  cols?: number;
  asTableRows?: boolean;
  className?: string;
}

const WIDTH_CLASSES = ['w-3/4', 'w-5/6', 'w-2/3', 'w-1/2', 'w-4/5', 'w-3/5'];

export default function TableSkeleton({
  rows = 6,
  cols = 6,
  asTableRows = false,
  className = ''
}: TableSkeletonProps) {
  const rowIndices = Array.from({ length: Math.max(1, rows) }, (_, i) => i);
  const colIndices = Array.from({ length: Math.max(1, cols) }, (_, i) => i);

  const skeletonRows = rowIndices.map((rIdx) => (
    <tr
      key={`skeleton-row-${rIdx}`}
      className="animate-pulse border-b border-gray-100 dark:border-[#242424]"
      aria-hidden="true"
    >
      {colIndices.map((cIdx) => {
        const widthCls = WIDTH_CLASSES[(rIdx + cIdx) % WIDTH_CLASSES.length];
        return (
          <td key={`skeleton-cell-${rIdx}-${cIdx}`} className="py-3.5 px-4">
            <div
              className={`h-3.5 rounded-md bg-gray-200 dark:bg-[#262626] ${widthCls}`}
            />
          </td>
        );
      })}
    </tr>
  ));

  if (asTableRows) {
    return <>{skeletonRows}</>;
  }

  return (
    <div
      className={`w-full rounded-xl border border-gray-200 dark:border-[#2C2C2C] bg-white dark:bg-[#161616] overflow-hidden ${className}`}
      role="status"
      aria-label="Loading table data"
    >
      <div className="responsive-table-container">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-gray-50 dark:bg-[#1C1C1C] border-b border-gray-200 dark:border-[#2A2A2A]">
              {colIndices.map((cIdx) => (
                <th key={`skeleton-head-${cIdx}`} className="py-3 px-4">
                  <div className="h-3 w-20 rounded bg-gray-200 dark:bg-[#2A2A2A] animate-pulse" />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{skeletonRows}</tbody>
        </table>
      </div>
    </div>
  );
}
