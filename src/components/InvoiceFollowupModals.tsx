'use client';

import React, { useMemo, useState } from 'react';
import {
  X,
  Search,
  PhoneCall,
  Calendar,
  History,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  User,
  Receipt,
} from 'lucide-react';
import { Drawer } from '@/src/modules/reach/components/shared/Drawer';
import { fmtDateDisplay, fmtINR, canonicalInvoiceStatus } from '@/src/lib/invoicePdfEngine';
import type { InvoiceFollowupDocument } from '@/src/config/schema';
import {
  UnpaidClientCollectionGroup,
  formatFollowupTimestamp,
  getFollowupDispositionTextClass,
  getInvoiceBalanceFigures,
  getInvoiceNumberText,
} from '@/src/lib/invoiceFollowupUtils';

/* -------------------------------------------------------------------------- */
/*  Reusable Client-Grouped Collections Panel (used in Modal & Billing Tab)   */
/* -------------------------------------------------------------------------- */

export interface PendingCollectionsPanelProps {
  groups: UnpaidClientCollectionGroup[];
  onInspectHistory?: (group: UnpaidClientCollectionGroup) => void;
  compactHeader?: boolean;
}

export function PendingCollectionsPanel({
  groups,
  onInspectHistory,
  compactHeader = false,
}: PendingCollectionsPanelProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [repFilter, setRepFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'called' | 'uncalled'>('all');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const salesReps = useMemo(() => {
    const names = new Set<string>();
    groups.forEach((g) => {
      if (g.salesPersonName) names.add(g.salesPersonName);
    });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [groups]);

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return groups.filter((g) => {
      if (repFilter !== 'all' && g.salesPersonName !== repFilter) return false;
      const hasCalls = Boolean(g.followup && g.followup.totalCalls > 0);
      if (statusFilter === 'called' && !hasCalls) return false;
      if (statusFilter === 'uncalled' && hasCalls) return false;
      if (!q) return true;
      if (g.clientName.toLowerCase().includes(q)) return true;
      if (g.salesPersonName.toLowerCase().includes(q)) return true;
      if (String(g.followup?.lastDisposition || '').toLowerCase().includes(q)) return true;
      if (String(g.followup?.lastNote || '').toLowerCase().includes(q)) return true;
      return g.invoices.some((inv) => getInvoiceNumberText(inv).toLowerCase().includes(q));
    });
  }, [groups, searchQuery, repFilter, statusFilter]);

  const summary = useMemo(() => {
    let totalDue = 0;
    let totalInvoices = 0;
    let totalCalls = 0;
    let calledClients = 0;
    groups.forEach((g) => {
      totalDue += g.totalBalance;
      totalInvoices += g.invoices.length;
      if (g.followup && g.followup.totalCalls > 0) {
        calledClients += 1;
        totalCalls += g.followup.totalCalls;
      }
    });
    return {
      totalDue,
      totalClients: groups.length,
      totalInvoices,
      totalCalls,
      calledClients,
    };
  }, [groups]);

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="space-y-4">
      {/* KPI Strip */}
      <div className={`grid grid-cols-2 ${compactHeader ? 'sm:grid-cols-4' : 'lg:grid-cols-4'} gap-3`}>
        <div className="bg-gray-50 dark:bg-[#161616] border border-gray-200 dark:border-[#2C2C2C] rounded-xl p-3.5">
          <div className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
            Total Outstanding
          </div>
          <div className="text-lg font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400 mt-0.5">
            {fmtINR(summary.totalDue)}
          </div>
        </div>
        <div className="bg-gray-50 dark:bg-[#161616] border border-gray-200 dark:border-[#2C2C2C] rounded-xl p-3.5">
          <div className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
            Unpaid Clients
          </div>
          <div className="text-lg font-bold font-mono tabular-nums text-gray-900 dark:text-white mt-0.5">
            {summary.totalClients}
            <span className="text-xs font-normal text-gray-500 dark:text-gray-400 ml-1.5">
              ({summary.totalInvoices} bills)
            </span>
          </div>
        </div>
        <div className="bg-gray-50 dark:bg-[#161616] border border-gray-200 dark:border-[#2C2C2C] rounded-xl p-3.5">
          <div className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
            Clients Followed Up
          </div>
          <div className="text-lg font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
            {summary.calledClients}/{summary.totalClients}
          </div>
        </div>
        <div className="bg-gray-50 dark:bg-[#161616] border border-gray-200 dark:border-[#2C2C2C] rounded-xl p-3.5">
          <div className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
            Total Sales Calls
          </div>
          <div className="text-lg font-bold font-mono tabular-nums text-[#B8890D] dark:text-[#D4AF37] mt-0.5">
            {summary.totalCalls}
          </div>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="relative flex-1 max-w-md">
          <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search client, sales rep, invoice #, or note..."
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#161616] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white placeholder:text-gray-400 focus:outline-none focus:border-[#D4AF37]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center p-0.5 rounded-lg bg-gray-100 dark:bg-[#161616] border border-gray-200 dark:border-[#2C2C2C]">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'called', label: 'Followed Up' },
                { id: 'uncalled', label: 'No Calls' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusFilter(opt.id)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  statusFilter === opt.id
                    ? 'bg-white dark:bg-[#262626] text-gray-900 dark:text-white shadow-sm'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {salesReps.length > 1 && (
            <select
              value={repFilter}
              onChange={(e) => setRepFilter(e.target.value)}
              aria-label="Filter by assigned sales rep"
              className="px-2.5 py-1.5 text-xs rounded-lg bg-white dark:bg-[#161616] border border-gray-200 dark:border-[#333333] text-gray-800 dark:text-gray-200 focus:outline-none focus:border-[#D4AF37]"
            >
              <option value="all">All Sales Reps</option>
              {salesReps.map((rep) => (
                <option key={rep} value={rep}>
                  {rep}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Grouped Client Rows */}
      <div className="rounded-xl border border-gray-200 dark:border-[#333333] bg-white dark:bg-[#1E1E1E] overflow-hidden divide-y divide-gray-100 dark:divide-[#2A2A2A]">
        {groups.length === 0 ? (
          <div className="py-14 px-6 text-center">
            <CheckCircle2 className="w-9 h-9 text-emerald-500 mx-auto mb-2 opacity-80" />
            <p className="text-sm font-semibold text-gray-900 dark:text-white">
              All caught up — no pending receivables.
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              Unpaid and partially paid client invoices will appear here with Sales Rep follow-ups.
            </p>
          </div>
        ) : filteredGroups.length === 0 ? (
          <div className="py-12 px-6 text-center text-xs text-gray-500 dark:text-gray-400">
            No pending clients match your current filter.
          </div>
        ) : (
          filteredGroups.map((group) => {
            const fu = group.followup;
            const historyList = Array.isArray(fu?.history) ? [...fu!.history].reverse() : [];
            const isExpanded = Boolean(expandedKeys[group.clientKey]);
            const invNumbers = group.invoices.map(getInvoiceNumberText);

            return (
              <div key={group.clientKey}>
                <div className="p-4 flex flex-col lg:flex-row lg:items-start justify-between gap-4 hover:bg-gray-50/70 dark:hover:bg-[#242424]/50 transition-colors">
                  {/* Left: Client, Rep, Invoice Nos, Latest Follow-Up */}
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <h4 className="text-sm font-bold text-gray-900 dark:text-white truncate">
                        {group.clientName}
                      </h4>
                      <span className="inline-flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
                        <User className="w-3 h-3" />
                        <span>{group.salesPersonName}</span>
                      </span>
                    </div>

                    <div className="text-[11px] text-gray-500 dark:text-gray-400 tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="inline-flex items-center gap-1 font-medium text-gray-600 dark:text-gray-300">
                        <Receipt className="w-3 h-3 text-[#D4AF37]" />
                        <span>{invNumbers.join(', ')}</span>
                      </span>
                      {group.partialCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-sky-600 dark:text-sky-400 font-medium">
                            {group.partialCount} partially paid
                          </span>
                        </>
                      )}
                    </div>

                    {fu && fu.totalCalls > 0 ? (
                      <div className="space-y-1 pt-0.5">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums">
                          <span className="font-semibold text-[#9A740E] dark:text-[#D4AF37] inline-flex items-center gap-1">
                            <PhoneCall className="w-3 h-3" />
                            {fu.totalCalls} {fu.totalCalls === 1 ? 'Call' : 'Calls'}
                          </span>
                          <span className="text-gray-400" aria-hidden="true">·</span>
                          <span className={`font-semibold ${getFollowupDispositionTextClass(fu.lastDisposition)}`}>
                            {fu.lastDisposition}
                          </span>
                          <span className="text-gray-400" aria-hidden="true">·</span>
                          <span className="text-gray-500 dark:text-gray-400">
                            Last: {fmtDateDisplay(fu.lastCalledDate)}
                          </span>
                          {fu.nextFollowUpDate && (
                            <>
                              <span className="text-gray-400" aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                                <Calendar className="w-3 h-3" />
                                Next: {fmtDateDisplay(fu.nextFollowUpDate)}
                              </span>
                            </>
                          )}
                        </div>
                        {fu.lastNote && (
                          <p className="text-xs text-gray-600 dark:text-gray-300 leading-relaxed max-w-2xl">
                            <span className="text-gray-400 mr-1">Last note:</span>
                            {fu.lastNote}
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-gray-400 dark:text-gray-500 pt-0.5">
                        No calls logged by sales yet
                      </p>
                    )}
                  </div>

                  {/* Right: Total Due + Timeline/Drawer Controls */}
                  <div className="flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-3 shrink-0">
                    <div className="text-left lg:text-right tabular-nums">
                      <div className="text-[11px] text-gray-500 dark:text-gray-400">
                        Total Outstanding
                      </div>
                      <div className="text-base font-bold font-mono text-amber-600 dark:text-amber-400">
                        {fmtINR(group.totalBalance)}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => toggleExpand(group.clientKey)}
                        aria-expanded={isExpanded}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-gray-100 dark:bg-[#262626] hover:bg-gray-200 dark:hover:bg-[#323232] text-gray-700 dark:text-gray-200 border border-gray-200 dark:border-[#363636] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <History className="w-3.5 h-3.5" />
                        <span>
                          {historyList.length > 0 ? `History (${historyList.length})` : 'Bills'}
                        </span>
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>

                      {onInspectHistory && (
                        <button
                          type="button"
                          onClick={() => onInspectHistory(group)}
                          className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#9A740E] dark:text-[#D4AF37] bg-[#D4AF37]/10 hover:bg-[#D4AF37]/20 border border-[#D4AF37]/30 transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Open Drawer
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Expandable Invoice Breakdown + Full Call History Timeline */}
                {isExpanded && (
                  <div className="bg-gray-50/80 dark:bg-[#151515] border-t border-gray-100 dark:border-[#2A2A2A] px-4 py-3.5 grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* Unpaid Bills */}
                    <div className="space-y-2">
                      <div className="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
                        Unpaid Invoices ({group.invoices.length})
                      </div>
                      <div className="divide-y divide-gray-200/70 dark:divide-[#262626] rounded-lg border border-gray-200/70 dark:border-[#262626] bg-white dark:bg-[#1B1B1B]">
                        {group.invoices.map((inv) => {
                          const { balance } = getInvoiceBalanceFigures(inv);
                          const isPartial =
                            canonicalInvoiceStatus(String(inv.status || '')) === 'PARTIALLY_PAID';
                          return (
                            <div
                              key={inv.id}
                              className="px-3 py-2 flex items-center justify-between gap-2 text-xs tabular-nums"
                            >
                              <div className="min-w-0">
                                <span className="font-mono font-semibold text-[#B8890D] dark:text-[#D4AF37]">
                                  {getInvoiceNumberText(inv)}
                                </span>
                                <span className="text-gray-400 mx-1.5" aria-hidden="true">·</span>
                                <span className="text-gray-500 dark:text-gray-400">
                                  {fmtDateDisplay(inv.invDate)}
                                </span>
                              </div>
                              <div className="text-right shrink-0">
                                <span className="font-mono font-semibold text-gray-900 dark:text-white">
                                  {fmtINR(balance)}
                                </span>
                                <span
                                  className={`ml-2 text-[11px] font-medium ${
                                    isPartial
                                      ? 'text-sky-600 dark:text-sky-400'
                                      : 'text-amber-600 dark:text-amber-400'
                                  }`}
                                >
                                  {isPartial ? 'Partial' : 'Pending'}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Call History Timeline */}
                    <div className="space-y-2">
                      <div className="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
                        Sales Call Timeline ({historyList.length})
                      </div>
                      {historyList.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-gray-200 dark:border-[#2E2E2E] px-3 py-5 text-center text-xs text-gray-400 dark:text-gray-500">
                          No follow-up calls have been logged for this client yet.
                        </div>
                      ) : (
                        <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                          {historyList.map((entry, idx) => (
                            <div
                              key={`${entry.calledAt}-${idx}`}
                              className="rounded-lg border border-gray-200/70 dark:border-[#262626] bg-white dark:bg-[#1B1B1B] px-3 py-2 text-xs space-y-1"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums">
                                <span
                                  className={`font-semibold ${getFollowupDispositionTextClass(
                                    entry.disposition
                                  )}`}
                                >
                                  {entry.disposition}
                                </span>
                                <span className="text-[11px] text-gray-500 dark:text-gray-400">
                                  {formatFollowupTimestamp(entry.calledAt)}
                                </span>
                              </div>
                              <p className="text-gray-700 dark:text-gray-300 leading-relaxed">
                                {entry.note}
                              </p>
                              {entry.calledBy && (
                                <p className="text-[10px] text-gray-400 dark:text-gray-500">
                                  Logged by {entry.calledBy}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Outstanding Collections Modal (for Overview "Outstanding Receivables")    */
/* -------------------------------------------------------------------------- */

export interface OutstandingCollectionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  groups: UnpaidClientCollectionGroup[];
}

export function OutstandingCollectionsModal({
  isOpen,
  onClose,
  groups,
}: OutstandingCollectionsModalProps) {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Outstanding Collections and Sales Follow-Ups"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/65 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl max-h-[88vh] flex flex-col rounded-2xl bg-white dark:bg-[#141414] border border-gray-200 dark:border-[#303030] shadow-2xl overflow-hidden"
      >
        <div className="px-5 sm:px-6 py-4 border-b border-gray-200 dark:border-[#2A2A2A] flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <PhoneCall className="w-4 h-4 text-[#D4AF37]" />
              <span>Outstanding Collections &amp; Sales Follow-Ups</span>
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              Client-grouped unpaid invoices paired with live call logs from the sales team.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-[#242424] transition-colors shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 sm:p-6">
          <PendingCollectionsPanel groups={groups} compactHeader />
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Read-Only Call History Drawer (for Billing Dashboard & Invoice History)   */
/* -------------------------------------------------------------------------- */

export interface ReadOnlyFollowupDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  clientName: string;
  invoiceNo?: string;
  salesPersonName?: string;
  followup: InvoiceFollowupDocument | null;
  linkedInvoices?: any[];
}

export function ReadOnlyFollowupDrawer({
  isOpen,
  onClose,
  clientName,
  invoiceNo,
  salesPersonName,
  followup,
  linkedInvoices = [],
}: ReadOnlyFollowupDrawerProps) {
  const historyList = Array.isArray(followup?.history) ? [...followup!.history].reverse() : [];

  return (
    <Drawer
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel={`Collection call history for ${clientName}`}
      testId="owner-followup-readonly-drawer"
      maxWidthClass="sm:max-w-lg"
    >
      <div className="flex flex-col h-full gap-5">
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-3 border-b border-gray-200 dark:border-white/10 pb-3.5">
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
                Sales Collection Follow-Up (Read-Only)
              </p>
              <h3 className="text-lg font-bold text-gray-900 dark:text-white truncate mt-0.5">
                {clientName}
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 tabular-nums">
                {invoiceNo ? `Invoice ${invoiceNo}` : null}
                {invoiceNo && salesPersonName ? ' · ' : null}
                {salesPersonName ? `Rep: ${salesPersonName}` : null}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close drawer"
              className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-white/10 transition-colors shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Summary Block */}
          {followup && followup.totalCalls > 0 ? (
            <div className="rounded-xl border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#171B24] p-4 space-y-2.5 text-xs tabular-nums">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={`font-bold text-sm ${getFollowupDispositionTextClass(followup.lastDisposition)}`}>
                  {followup.lastDisposition}
                </span>
                <span className="font-semibold text-[#9A740E] dark:text-[#D4AF37]">
                  {followup.totalCalls} Total {followup.totalCalls === 1 ? 'Call' : 'Calls'}
                </span>
              </div>
              {followup.lastNote && (
                <p className="text-gray-700 dark:text-gray-300 leading-relaxed">
                  {followup.lastNote}
                </p>
              )}
              <div className="pt-2 border-t border-gray-200/80 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-500 dark:text-gray-400">
                <span>Last called: {fmtDateDisplay(followup.lastCalledDate)}</span>
                {followup.nextFollowUpDate && (
                  <span className="text-amber-700 dark:text-amber-400 font-medium inline-flex items-center gap-1">
                    <Calendar className="w-3 h-3" />
                    Next: {fmtDateDisplay(followup.nextFollowUpDate)}
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-gray-200 dark:border-white/15 px-4 py-6 text-center text-xs text-gray-500 dark:text-gray-400">
              No collection calls have been logged for this client yet.
            </div>
          )}

          {/* Linked Unpaid Bills */}
          {linkedInvoices.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
                Linked Unpaid Invoices ({linkedInvoices.length})
              </div>
              <div className="max-h-32 overflow-y-auto divide-y divide-gray-200/70 dark:divide-white/10 rounded-lg border border-gray-200 dark:border-white/10 bg-gray-50/70 dark:bg-[#171B24]">
                {linkedInvoices.map((inv) => {
                  const { balance } = getInvoiceBalanceFigures(inv);
                  return (
                    <div
                      key={inv.id}
                      className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs tabular-nums"
                    >
                      <span className="font-mono font-semibold text-[#B8890D] dark:text-[#D4AF37]">
                        {getInvoiceNumberText(inv)}
                      </span>
                      <span className="font-mono text-gray-800 dark:text-gray-200 font-semibold">
                        {fmtINR(balance)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Chronological Call History */}
          {historyList.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-700 dark:text-gray-200">
                <History className="w-3.5 h-3.5 text-gray-400" />
                <span>Call History ({historyList.length})</span>
              </div>
              <div className="max-h-80 overflow-y-auto space-y-2 pr-1">
                {historyList.map((entry, idx) => (
                  <div
                    key={`${entry.calledAt}-${idx}`}
                    className="rounded-lg border border-gray-200/80 dark:border-white/10 bg-gray-50/70 dark:bg-[#161A23] px-3 py-2.5 text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums">
                      <span className={`font-semibold ${getFollowupDispositionTextClass(entry.disposition)}`}>
                        {entry.disposition}
                      </span>
                      <span className="text-[11px] text-gray-500 dark:text-gray-400">
                        {formatFollowupTimestamp(entry.calledAt)}
                      </span>
                    </div>
                    <p className="text-gray-700 dark:text-gray-300 leading-relaxed">
                      {entry.note}
                    </p>
                    {entry.calledBy && (
                      <p className="text-[10px] text-gray-400 dark:text-gray-500">
                        Logged by {entry.calledBy}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="pt-4 border-t border-gray-200 dark:border-white/10 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-semibold bg-gray-100 dark:bg-white/10 hover:bg-gray-200 dark:hover:bg-white/15 text-gray-800 dark:text-white transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </Drawer>
  );
}
