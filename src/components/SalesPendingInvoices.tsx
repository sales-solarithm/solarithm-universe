'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/src/lib/firebase';
import { COLLECTIONS } from '@/src/config/schema';
import {
  InvoiceData,
  compareInvoicesDateDesc,
  fmtDateDisplay,
  fmtINR,
  isInvoiceGST
} from '@/src/lib/invoicePdfEngine';
import {
  Receipt,
  Search,
  Loader2,
  CheckCircle2,
  Clock,
  AlertCircle,
  IndianRupee
} from 'lucide-react';

export interface SalesPendingInvoicesProps {
  userEmail: string;
}

export default function SalesPendingInvoices({ userEmail }: SalesPendingInvoicesProps) {
  const [invoices, setInvoices] = useState<InvoiceData[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  const normalizedEmail = useMemo(
    () => String(userEmail || '').trim().toLowerCase(),
    [userEmail]
  );

  useEffect(() => {
    if (!db || !normalizedEmail) {
      setInvoices([]);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);

    const pendingQuery = query(
      collection(db, COLLECTIONS.INVOICES),
      where('salesPersonEmail', '==', normalizedEmail),
      where('status', 'in', ['PENDING', 'PARTIALLY_PAID'])
    );

    const unsub = onSnapshot(
      pendingQuery,
      (snapshot) => {
        const list = snapshot.docs
          .map((d) => ({ ...(d.data() as InvoiceData), id: d.id }))
          .sort(compareInvoicesDateDesc);
        setInvoices(list);
        setIsLoading(false);
      },
      (err) => {
        console.warn('[SalesPendingInvoices] Query notice:', err?.message || err);
        setErrorMsg('Unable to load pending invoices right now. Please try again later.');
        setIsLoading(false);
      }
    );

    return () => unsub();
  }, [normalizedEmail]);

  const filteredInvoices = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return invoices;
    return invoices.filter((inv) => {
      const invNo = String(inv.invNo || '').toLowerCase();
      const clientName = String(inv.client?.name || '').toLowerCase();
      return invNo.includes(q) || clientName.includes(q);
    });
  }, [invoices, searchTerm]);

  const summary = useMemo(() => {
    let totalInvoiced = 0;
    let totalReceived = 0;
    let totalBalance = 0;
    let partiallyPaidCount = 0;

    invoices.forEach((inv) => {
      const payable = Number(inv.totals?.payable ?? 0) || 0;
      const received = Math.max(0, Number(inv.amountReceived ?? 0) || 0);
      const balance = Math.max(0, payable - received);
      totalInvoiced += payable;
      totalReceived += received;
      totalBalance += balance;
      if (String(inv.status || '').toUpperCase() === 'PARTIALLY_PAID') {
        partiallyPaidCount += 1;
      }
    });

    return {
      count: invoices.length,
      partiallyPaidCount,
      pendingCount: invoices.length - partiallyPaidCount,
      totalInvoiced,
      totalReceived,
      totalBalance
    };
  }, [invoices]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <Receipt className="w-5 h-5 text-[#D4AF37]" />
            <span>Pending Invoices</span>
          </h2>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
            Read-only summary of unpaid and partially paid invoices for your assigned clients.
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search invoice # or client..."
            className="w-full pl-9 pr-3 py-2 text-xs rounded-xl bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white placeholder:text-gray-400 focus:outline-none focus:border-[#D4AF37]"
          />
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl p-4 shadow-sm">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
            Total Pending Amount
          </div>
          <div className="text-2xl font-bold font-mono text-[#D4AF37] mt-1 flex items-center gap-1">
            <IndianRupee className="w-5 h-5 shrink-0" />
            <span>{fmtINR(summary.totalBalance).replace(/^₹\s*/, '')}</span>
          </div>
          <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-1">
            Across {summary.count} {summary.count === 1 ? 'invoice' : 'invoices'}
          </div>
        </div>

        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl p-4 shadow-sm">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
            Total Invoiced Value
          </div>
          <div className="text-2xl font-bold font-mono text-gray-900 dark:text-white mt-1">
            {fmtINR(summary.totalInvoiced)}
          </div>
          <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-1">
            {summary.totalReceived > 0
              ? `${fmtINR(summary.totalReceived)} received so far`
              : 'No partial payments logged yet'}
          </div>
        </div>

        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl p-4 shadow-sm">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
            Status Breakdown
          </div>
          <div className="flex items-center gap-4 mt-2">
            <div>
              <div className="text-lg font-bold font-mono text-amber-600 dark:text-amber-400">
                {summary.pendingCount}
              </div>
              <div className="text-[10px] uppercase tracking-wider text-gray-500">Pending</div>
            </div>
            <div className="w-px h-8 bg-gray-200 dark:bg-[#333333]" />
            <div>
              <div className="text-lg font-bold font-mono text-blue-600 dark:text-blue-400">
                {summary.partiallyPaidCount}
              </div>
              <div className="text-[10px] uppercase tracking-wider text-gray-500">Partially Paid</div>
            </div>
          </div>
        </div>
      </div>

      {/* Table Container */}
      <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl shadow-sm overflow-hidden">
        {isLoading ? (
          <div className="flex items-center justify-center py-16 gap-3 text-sm text-gray-500 dark:text-gray-400">
            <Loader2 className="w-5 h-5 animate-spin text-[#D4AF37]" />
            <span>Loading pending invoices...</span>
          </div>
        ) : errorMsg ? (
          <div className="flex flex-col items-center justify-center py-14 px-6 text-center">
            <AlertCircle className="w-8 h-8 text-rose-500 mb-2" />
            <p className="text-sm font-medium text-gray-900 dark:text-white">{errorMsg}</p>
          </div>
        ) : filteredInvoices.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
            <CheckCircle2 className="w-10 h-10 text-emerald-500 mb-3 opacity-80" />
            <p className="text-sm font-semibold text-gray-900 dark:text-white">
              {invoices.length === 0
                ? 'All caught up — no pending invoices for your clients.'
                : 'No pending invoices match your search.'}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              Only unpaid and partially paid invoices assigned to you appear here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs whitespace-nowrap">
              <thead className="bg-gray-50 dark:bg-[#161616] text-gray-500 dark:text-gray-400 uppercase text-[10px] tracking-wider border-b border-gray-200 dark:border-[#2A2A2A]">
                <tr>
                  <th className="py-3.5 px-4 font-bold">Invoice Number</th>
                  <th className="py-3.5 px-4 font-bold">Invoice Date</th>
                  <th className="py-3.5 px-4 font-bold">Client Name</th>
                  <th className="py-3.5 px-4 font-bold text-right">Amount (₹)</th>
                  <th className="py-3.5 px-4 font-bold text-center">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-[#2A2A2A]">
                {filteredInvoices.map((inv) => {
                  const isGst = isInvoiceGST(inv);
                  const statusUpper = String(inv.status || 'PENDING').toUpperCase();
                  const isPartial = statusUpper === 'PARTIALLY_PAID';
                  const payable = Number(inv.totals?.payable ?? 0) || 0;
                  const received = Math.max(0, Number(inv.amountReceived ?? 0) || 0);
                  const balance = Math.max(0, payable - received);

                  return (
                    <tr
                      key={inv.id}
                      className="hover:bg-gray-50/70 dark:hover:bg-[#252525]/60 transition-colors"
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-gray-900 dark:text-white">
                            {inv.invNo || '—'}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide border ${
                              isGst
                                ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30'
                                : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30'
                            }`}
                          >
                            {isGst ? 'GST' : 'Non-GST'}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-gray-600 dark:text-gray-300">
                        {fmtDateDisplay(inv.invDate)}
                      </td>
                      <td className="py-3.5 px-4 font-medium text-gray-900 dark:text-white">
                        {inv.client?.name || 'Unnamed Client'}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono">
                        <div className="font-bold text-gray-900 dark:text-white">
                          {fmtINR(payable)}
                        </div>
                        {isPartial && (
                          <div className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold mt-0.5">
                            Balance Due: {fmtINR(balance)}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider border ${
                            isPartial
                              ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30'
                              : 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30'
                          }`}
                        >
                          <Clock className="w-3 h-3" />
                          <span>{isPartial ? 'Partially Paid' : 'Pending'}</span>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
