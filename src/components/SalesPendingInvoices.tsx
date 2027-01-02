'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, onSnapshot, query, setDoc, where } from 'firebase/firestore';
import { db } from '@/src/lib/firebase';
import {
  COLLECTIONS,
  INVOICE_FOLLOWUP_DISPOSITIONS,
  InvoiceFollowupDisposition,
  InvoiceFollowupDocument,
  InvoiceFollowupHistoryItem,
} from '@/src/config/schema';
import {
  InvoiceData,
  compareInvoicesDateDesc,
  fmtDateDisplay,
  fmtINR,
  isInvoiceGST,
} from '@/src/lib/invoicePdfEngine';
import { Drawer } from '@/src/modules/reach/components/shared/Drawer';
import {
  Receipt,
  Search,
  Loader2,
  CheckCircle2,
  Clock,
  AlertCircle,
  IndianRupee,
  PhoneCall,
  Calendar,
  ChevronDown,
  ChevronUp,
  X,
  MessageSquare,
  History,
  Users,
  FileText,
} from 'lucide-react';

export interface SalesPendingInvoicesProps {
  userEmail: string;
}

interface ClientInvoiceGroup {
  clientKey: string;
  clientId: string | null;
  clientName: string;
  invoices: InvoiceData[];
  totalPayable: number;
  totalReceived: number;
  totalBalance: number;
  pendingCount: number;
  partialCount: number;
  followup: InvoiceFollowupDocument | null;
}

function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function sanitizeDocKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 160);
}

function normalizeClientName(name: string | undefined | null): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function fmtShortTimestamp(iso: string | undefined | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getDispositionTone(disposition: string | undefined | null): string {
  switch (disposition) {
    case 'Promised to Pay':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'In Discussion':
      return 'text-sky-700 dark:text-sky-400';
    case 'Call Back Later':
      return 'text-amber-700 dark:text-amber-400';
    case 'Payment Dispute / Query':
      return 'text-rose-700 dark:text-rose-400';
    case 'Switched Off':
    case "Didn't Receive":
    default:
      return 'text-gray-600 dark:text-gray-300';
  }
}

function getDispositionButtonStyle(
  option: InvoiceFollowupDisposition,
  isSelected: boolean
): string {
  if (!isSelected) {
    return 'bg-gray-50 dark:bg-[#191D26] border-gray-200 dark:border-white/10 text-gray-700 dark:text-gray-300 hover:border-[#D4AF37]/60';
  }
  switch (option) {
    case 'Promised to Pay':
      return 'bg-emerald-500/15 border-emerald-500/60 text-emerald-700 dark:text-emerald-300';
    case 'In Discussion':
      return 'bg-sky-500/15 border-sky-500/60 text-sky-700 dark:text-sky-300';
    case 'Call Back Later':
      return 'bg-amber-500/15 border-amber-500/60 text-amber-700 dark:text-amber-300';
    case 'Payment Dispute / Query':
      return 'bg-rose-500/15 border-rose-500/60 text-rose-700 dark:text-rose-300';
    case 'Switched Off':
    case "Didn't Receive":
    default:
      return 'bg-[#D4AF37]/15 border-[#D4AF37] text-[#8F6D0F] dark:text-[#F2D16B]';
  }
}

export default function SalesPendingInvoices({ userEmail }: SalesPendingInvoicesProps) {
  const [invoices, setInvoices] = useState<InvoiceData[]>([]);
  const [followupsMap, setFollowupsMap] = useState<Record<string, InvoiceFollowupDocument>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [viewMode, setViewMode] = useState<'clients' | 'invoices'>('clients');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  // Call / Update Drawer state
  const [activeClientKey, setActiveClientKey] = useState<string | null>(null);
  const [drawerDisposition, setDrawerDisposition] =
    useState<InvoiceFollowupDisposition>('In Discussion');
  const [drawerNote, setDrawerNote] = useState('');
  const [drawerNextDate, setDrawerNextDate] = useState('');
  const [drawerValidationError, setDrawerValidationError] = useState<string | null>(null);
  const [isSavingFollowup, setIsSavingFollowup] = useState(false);

  // Toast notice (non-blocking)
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 4000);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const normalizedEmail = useMemo(
    () => String(userEmail || '').trim().toLowerCase(),
    [userEmail]
  );

  // 1. Live listener on Sales Rep's pending / partially paid invoices (READ-ONLY)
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

  // 2. Live listener on shared client-level follow-ups (separate collection, never touches /invoices)
  useEffect(() => {
    if (!db || !normalizedEmail) {
      setFollowupsMap({});
      return;
    }

    const followupsQuery = query(
      collection(db, COLLECTIONS.INVOICE_FOLLOWUPS),
      where('salesPersonEmail', '==', normalizedEmail)
    );

    const unsub = onSnapshot(
      followupsQuery,
      (snapshot) => {
        const nextMap: Record<string, InvoiceFollowupDocument> = {};
        snapshot.docs.forEach((d) => {
          const data = d.data() as InvoiceFollowupDocument;
          nextMap[d.id] = { ...data, id: d.id };
        });
        setFollowupsMap(nextMap);
      },
      (err) => {
        console.warn('[SalesPendingInvoices] Follow-ups listener notice:', err?.message || err);
      }
    );

    return () => unsub();
  }, [normalizedEmail]);

  // Resolve consistent client key across all invoices of the same client
  const { clientGroups, invoiceToClientKey } = useMemo(() => {
    // First pass: map normalized client names that have a real clientId so null-clientId bills merge cleanly
    const nameToIdKey = new Map<string, string>();
    invoices.forEach((inv) => {
      const cid = String(inv.clientId || '').trim();
      const normName = normalizeClientName(inv.client?.name);
      if (cid && normName && !nameToIdKey.has(normName)) {
        nameToIdKey.set(normName, `id_${sanitizeDocKey(cid)}`);
      }
    });

    const groupsMap = new Map<string, ClientInvoiceGroup>();
    const invKeyMap = new Map<string, string>();

    invoices.forEach((inv) => {
      const cid = String(inv.clientId || '').trim() || null;
      const displayName = String(inv.client?.name || '').trim() || 'Unnamed Client';
      const normName = normalizeClientName(displayName);

      let clientKey = '';
      if (cid) {
        clientKey = `id_${sanitizeDocKey(cid)}`;
      } else if (normName && nameToIdKey.has(normName)) {
        clientKey = nameToIdKey.get(normName)!;
      } else {
        clientKey = `name_${sanitizeDocKey(normName || 'unnamed_client')}`;
      }

      invKeyMap.set(inv.id, clientKey);

      const payable = Number(inv.totals?.payable ?? 0) || 0;
      const received = Math.max(0, Number(inv.amountReceived ?? 0) || 0);
      const balance = Math.max(0, payable - received);
      const isPartial = String(inv.status || '').toUpperCase() === 'PARTIALLY_PAID';

      let group = groupsMap.get(clientKey);
      if (!group) {
        group = {
          clientKey,
          clientId: cid,
          clientName: displayName,
          invoices: [],
          totalPayable: 0,
          totalReceived: 0,
          totalBalance: 0,
          pendingCount: 0,
          partialCount: 0,
          followup: followupsMap[clientKey] || null,
        };
        groupsMap.set(clientKey, group);
      }

      if (!group.clientId && cid) group.clientId = cid;
      group.invoices.push(inv);
      group.totalPayable += payable;
      group.totalReceived += received;
      group.totalBalance += balance;
      if (isPartial) group.partialCount += 1;
      else group.pendingCount += 1;
    });

    const sortedGroups = Array.from(groupsMap.values()).sort(
      (a, b) => b.totalBalance - a.totalBalance || a.clientName.localeCompare(b.clientName)
    );

    return { clientGroups: sortedGroups, invoiceToClientKey: invKeyMap };
  }, [invoices, followupsMap]);

  // Search filtering for both Client view and Flat Invoice view
  const filteredClientGroups = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return clientGroups;
    return clientGroups.filter((group) => {
      if (group.clientName.toLowerCase().includes(q)) return true;
      if (String(group.followup?.lastDisposition || '').toLowerCase().includes(q)) return true;
      if (String(group.followup?.lastNote || '').toLowerCase().includes(q)) return true;
      return group.invoices.some((inv) => String(inv.invNo || '').toLowerCase().includes(q));
    });
  }, [clientGroups, searchTerm]);

  const filteredInvoices = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return invoices;
    return invoices.filter((inv) => {
      const key = invoiceToClientKey.get(inv.id);
      const fu = key ? followupsMap[key] : null;
      const invNo = String(inv.invNo || '').toLowerCase();
      const clientName = String(inv.client?.name || '').toLowerCase();
      const disp = String(fu?.lastDisposition || '').toLowerCase();
      const note = String(fu?.lastNote || '').toLowerCase();
      return invNo.includes(q) || clientName.includes(q) || disp.includes(q) || note.includes(q);
    });
  }, [invoices, searchTerm, invoiceToClientKey, followupsMap]);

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

    const todayStr = getTodayIsoDate();
    let clientsFollowedUp = 0;
    let callsLoggedToday = 0;
    clientGroups.forEach((g) => {
      if (g.followup && g.followup.totalCalls > 0) {
        clientsFollowedUp += 1;
        if (g.followup.lastCalledDate === todayStr) {
          callsLoggedToday += g.followup.todayCallsCount || 0;
        }
      }
    });

    return {
      count: invoices.length,
      clientCount: clientGroups.length,
      partiallyPaidCount,
      pendingCount: invoices.length - partiallyPaidCount,
      totalInvoiced,
      totalReceived,
      totalBalance,
      clientsFollowedUp,
      callsLoggedToday,
    };
  }, [invoices, clientGroups]);

  const activeGroup = useMemo(
    () => (activeClientKey ? clientGroups.find((g) => g.clientKey === activeClientKey) || null : null),
    [activeClientKey, clientGroups]
  );

  const openCallDrawer = (clientKey: string) => {
    const group = clientGroups.find((g) => g.clientKey === clientKey);
    if (!group) return;
    const existing = group.followup;
    const validDisposition = INVOICE_FOLLOWUP_DISPOSITIONS.includes(
      existing?.lastDisposition as InvoiceFollowupDisposition
    )
      ? (existing!.lastDisposition as InvoiceFollowupDisposition)
      : 'In Discussion';

    setActiveClientKey(clientKey);
    setDrawerDisposition(validDisposition);
    setDrawerNote('');
    setDrawerNextDate(existing?.nextFollowUpDate || '');
    setDrawerValidationError(null);
  };

  const closeCallDrawer = () => {
    if (isSavingFollowup) return;
    setActiveClientKey(null);
    setDrawerValidationError(null);
  };

  const toggleGroupExpand = (clientKey: string) => {
    setExpandedKeys((prev) => ({ ...prev, [clientKey]: !prev[clientKey] }));
  };

  const handleSaveFollowup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeGroup || !normalizedEmail) return;

    const trimmedNote = drawerNote.trim();
    if (!trimmedNote) {
      setDrawerValidationError('Please enter a conversation note before saving.');
      return;
    }

    setDrawerValidationError(null);
    setIsSavingFollowup(true);

    try {
      const todayStr = getTodayIsoDate();
      const nowIso = new Date().toISOString();
      const existing = followupsMap[activeGroup.clientKey] || activeGroup.followup;

      const prevTotalCalls = Number(existing?.totalCalls ?? 0) || 0;
      const prevTodayCalls =
        existing?.lastCalledDate === todayStr ? Number(existing?.todayCallsCount ?? 0) || 0 : 0;

      const newEntry: InvoiceFollowupHistoryItem = {
        calledAt: nowIso,
        calledDate: todayStr,
        disposition: drawerDisposition,
        note: trimmedNote,
        calledBy: normalizedEmail,
      };

      const existingHistory = Array.isArray(existing?.history) ? existing!.history : [];
      // Keep last 100 entries so frequently updated client docs stay compact
      const updatedHistory = [...existingHistory, newEntry].slice(-100);

      const payload: InvoiceFollowupDocument = {
        clientId: activeGroup.clientId,
        clientName: activeGroup.clientName,
        salesPersonEmail: normalizedEmail,
        totalCalls: prevTotalCalls + 1,
        todayCallsCount: prevTodayCalls + 1,
        lastCalledDate: todayStr,
        lastCalledAt: nowIso,
        lastDisposition: drawerDisposition,
        lastNote: trimmedNote,
        nextFollowUpDate: drawerNextDate ? drawerNextDate : null,
        history: updatedHistory,
        updatedAt: nowIso,
      };

      await setDoc(doc(db, COLLECTIONS.INVOICE_FOLLOWUPS, activeGroup.clientKey), payload);

      // Update local map immediately for zero-lag UI sync across all bills of this client
      setFollowupsMap((prev) => ({
        ...prev,
        [activeGroup.clientKey]: { ...payload, id: activeGroup.clientKey },
      }));

      setDrawerNote('');
      showToast(
        `Saved follow-up for ${activeGroup.clientName} across ${activeGroup.invoices.length} ${
          activeGroup.invoices.length === 1 ? 'invoice' : 'invoices'
        }.`,
        'success'
      );
      setActiveClientKey(null);
    } catch (err: any) {
      console.error('[SalesPendingInvoices] Save follow-up failed:', err);
      showToast('Could not save follow-up update. Please check permissions and retry.', 'error');
    } finally {
      setIsSavingFollowup(false);
    }
  };

  const todayStr = getTodayIsoDate();

  return (
    <div className="space-y-6">
      {/* Non-blocking Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-6 right-6 z-[60] flex items-center gap-2.5 px-4 py-3 rounded-xl shadow-2xl border text-xs font-medium backdrop-blur-xs ${
            toast.type === 'success'
              ? 'bg-white dark:bg-emerald-950/95 text-emerald-700 dark:text-emerald-300 border-emerald-500/40'
              : 'bg-white dark:bg-rose-950/95 text-rose-700 dark:text-rose-300 border-rose-500/40'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss message"
            className="ml-1 p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <Receipt className="w-5 h-5 text-[#D4AF37]" />
            <span>Pending Invoices</span>
          </h2>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
            Track follow-up calls per client. One update syncs across every unpaid or partially paid bill for that client.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          {/* View Toggle */}
          <div className="flex items-center p-1 rounded-xl bg-gray-100 dark:bg-[#161616] border border-gray-200 dark:border-[#2C2C2C]">
            <button
              type="button"
              onClick={() => setViewMode('clients')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'clients'
                  ? 'bg-white dark:bg-[#262626] text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>By Client</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('invoices')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'invoices'
                  ? 'bg-white dark:bg-[#262626] text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>All Invoices</span>
            </button>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search client, invoice # or note..."
              className="w-full pl-9 pr-3 py-2 text-xs rounded-xl bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white placeholder:text-gray-400 focus:outline-none focus:border-[#D4AF37]"
            />
          </div>
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl p-4 shadow-sm">
          <div className="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
            Total Pending Amount
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-[#B8890D] dark:text-[#D4AF37] mt-1 flex items-center gap-1">
            <IndianRupee className="w-5 h-5 shrink-0" />
            <span>{fmtINR(summary.totalBalance).replace(/^₹\s*/, '')}</span>
          </div>
          <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-1 tabular-nums">
            {summary.clientCount} {summary.clientCount === 1 ? 'client' : 'clients'} · {summary.count}{' '}
            {summary.count === 1 ? 'invoice' : 'invoices'}
          </div>
        </div>

        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl p-4 shadow-sm">
          <div className="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
            Total Invoiced Value
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-gray-900 dark:text-white mt-1">
            {fmtINR(summary.totalInvoiced)}
          </div>
          <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-1 tabular-nums">
            {summary.totalReceived > 0
              ? `${fmtINR(summary.totalReceived)} received so far`
              : 'No partial payments logged yet'}
          </div>
        </div>

        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl p-4 shadow-sm">
          <div className="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
            Invoice Status Breakdown
          </div>
          <div className="flex items-center gap-4 mt-2 tabular-nums">
            <div>
              <div className="text-lg font-bold font-mono text-amber-600 dark:text-amber-400">
                {summary.pendingCount}
              </div>
              <div className="text-[11px] text-gray-500">Pending</div>
            </div>
            <div className="w-px h-8 bg-gray-200 dark:bg-[#333333]" />
            <div>
              <div className="text-lg font-bold font-mono text-sky-600 dark:text-sky-400">
                {summary.partiallyPaidCount}
              </div>
              <div className="text-[11px] text-gray-500">Partially Paid</div>
            </div>
          </div>
        </div>

        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl p-4 shadow-sm">
          <div className="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
            Follow-Up Activity
          </div>
          <div className="flex items-center gap-4 mt-2 tabular-nums">
            <div>
              <div className="text-lg font-bold font-mono text-emerald-600 dark:text-emerald-400">
                {summary.callsLoggedToday}
              </div>
              <div className="text-[11px] text-gray-500">Calls Today</div>
            </div>
            <div className="w-px h-8 bg-gray-200 dark:bg-[#333333]" />
            <div>
              <div className="text-lg font-bold font-mono text-gray-900 dark:text-white">
                {summary.clientsFollowedUp}/{summary.clientCount}
              </div>
              <div className="text-[11px] text-gray-500">Clients Called</div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content Container */}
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
        ) : viewMode === 'clients' ? (
          filteredClientGroups.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
              <CheckCircle2 className="w-10 h-10 text-emerald-500 mb-3 opacity-80" />
              <p className="text-sm font-semibold text-gray-900 dark:text-white">
                {invoices.length === 0
                  ? 'All caught up — no pending invoices for your clients.'
                  : 'No clients match your search.'}
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                Only unpaid and partially paid invoices assigned to you appear here.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-gray-100 dark:divide-[#2A2A2A]">
              {filteredClientGroups.map((group) => {
                const fu = group.followup;
                const isExpanded = Boolean(expandedKeys[group.clientKey]);
                const todayCalls =
                  fu && fu.lastCalledDate === todayStr ? fu.todayCallsCount || 0 : 0;

                return (
                  <div key={group.clientKey} className="transition-colors">
                    <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-gray-50/70 dark:hover:bg-[#242424]/60 transition-colors">
                      {/* Client Identity + Shared Follow-Up Preview */}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <h3 className="text-sm font-bold text-gray-900 dark:text-white truncate">
                            {group.clientName}
                          </h3>
                          <span className="text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                            {group.invoices.length}{' '}
                            {group.invoices.length === 1 ? 'bill' : 'bills'}
                            {group.partialCount > 0 ? ` · ${group.partialCount} partial` : ''}
                          </span>
                          {fu && fu.totalCalls > 0 && (
                            <span className="text-xs font-medium text-[#9A740E] dark:text-[#D4AF37] tabular-nums">
                              · {fu.totalCalls} {fu.totalCalls === 1 ? 'call' : 'calls'}
                              {todayCalls > 0 ? ` (${todayCalls} today)` : ''}
                            </span>
                          )}
                        </div>

                        {fu ? (
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs">
                              <span
                                className={`font-semibold ${getDispositionTone(fu.lastDisposition)}`}
                              >
                                {fu.lastDisposition}
                              </span>
                              <span className="text-gray-400" aria-hidden="true">
                                ·
                              </span>
                              <span className="text-gray-500 dark:text-gray-400 tabular-nums">
                                Updated {fmtDateDisplay(fu.lastCalledDate)}
                              </span>
                              {fu.nextFollowUpDate && (
                                <>
                                  <span className="text-gray-400" aria-hidden="true">
                                    ·
                                  </span>
                                  <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium tabular-nums">
                                    <Calendar className="w-3 h-3" />
                                    Next: {fmtDateDisplay(fu.nextFollowUpDate)}
                                  </span>
                                </>
                              )}
                            </div>
                            {fu.lastNote && (
                              <p className="text-xs text-gray-600 dark:text-gray-300 line-clamp-2 max-w-2xl">
                                <span className="text-gray-400 mr-1">Note:</span>
                                {fu.lastNote}
                              </p>
                            )}
                          </div>
                        ) : (
                          <p className="text-xs text-gray-400 dark:text-gray-500">
                            No follow-up logged yet
                          </p>
                        )}
                      </div>

                      {/* Balance Due + Actions */}
                      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-4 shrink-0">
                        <div className="text-left lg:text-right tabular-nums">
                          <div className="text-[11px] text-gray-500 dark:text-gray-400">
                            Total Balance Due
                          </div>
                          <div className="text-base font-bold font-mono text-gray-900 dark:text-white">
                            {fmtINR(group.totalBalance)}
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openCallDrawer(group.clientKey)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#D4AF37] hover:bg-[#E0BE4D] text-[#121212] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <PhoneCall className="w-3.5 h-3.5" />
                            <span>Call / Update</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => toggleGroupExpand(group.clientKey)}
                            aria-expanded={isExpanded}
                            aria-label={`Toggle pending invoices for ${group.clientName}`}
                            className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl text-xs font-medium bg-gray-100 dark:bg-[#262626] hover:bg-gray-200 dark:hover:bg-[#303030] text-gray-700 dark:text-gray-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <span>Bills</span>
                            {isExpanded ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Expanded Client Invoices Table */}
                    {isExpanded && (
                      <div className="bg-gray-50/70 dark:bg-[#161616] border-t border-gray-100 dark:border-[#2A2A2A] overflow-x-auto">
                        <table className="w-full text-left text-xs whitespace-nowrap">
                          <thead className="text-gray-500 dark:text-gray-400 text-[11px] border-b border-gray-200/70 dark:border-[#262626]">
                            <tr>
                              <th className="py-2.5 pl-6 pr-4 font-semibold">Invoice Number</th>
                              <th className="py-2.5 px-4 font-semibold">Date</th>
                              <th className="py-2.5 px-4 font-semibold">Type</th>
                              <th className="py-2.5 px-4 font-semibold text-right">Invoiced</th>
                              <th className="py-2.5 px-4 font-semibold text-right">Balance Due</th>
                              <th className="py-2.5 pl-4 pr-6 font-semibold text-center">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200/50 dark:divide-[#242424] tabular-nums">
                            {group.invoices.map((inv) => {
                              const isGst = isInvoiceGST(inv);
                              const isPartial =
                                String(inv.status || '').toUpperCase() === 'PARTIALLY_PAID';
                              const payable = Number(inv.totals?.payable ?? 0) || 0;
                              const received = Math.max(0, Number(inv.amountReceived ?? 0) || 0);
                              const balance = Math.max(0, payable - received);

                              return (
                                <tr key={inv.id}>
                                  <td className="py-2.5 pl-6 pr-4 font-mono font-semibold text-gray-900 dark:text-white">
                                    {inv.invNo || '—'}
                                  </td>
                                  <td className="py-2.5 px-4 text-gray-600 dark:text-gray-300">
                                    {fmtDateDisplay(inv.invDate)}
                                  </td>
                                  <td className="py-2.5 px-4 text-gray-500 dark:text-gray-400">
                                    {isGst ? 'GST' : 'Non-GST'}
                                  </td>
                                  <td className="py-2.5 px-4 text-right font-mono text-gray-700 dark:text-gray-300">
                                    {fmtINR(payable)}
                                  </td>
                                  <td className="py-2.5 px-4 text-right font-mono font-semibold text-gray-900 dark:text-white">
                                    {fmtINR(balance)}
                                  </td>
                                  <td className="py-2.5 pl-4 pr-6 text-center">
                                    <span
                                      className={`font-semibold ${
                                        isPartial
                                          ? 'text-sky-600 dark:text-sky-400'
                                          : 'text-amber-700 dark:text-amber-400'
                                      }`}
                                    >
                                      {isPartial ? 'Partially Paid' : 'Pending'}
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
                );
              })}
            </div>
          )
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
              <thead className="bg-gray-50 dark:bg-[#161616] text-gray-500 dark:text-gray-400 text-[11px] border-b border-gray-200 dark:border-[#2A2A2A]">
                <tr>
                  <th className="py-3.5 px-4 font-semibold">Invoice Number</th>
                  <th className="py-3.5 px-4 font-semibold">Date</th>
                  <th className="py-3.5 px-4 font-semibold">Client Name</th>
                  <th className="py-3.5 px-4 font-semibold text-right">Amount (₹)</th>
                  <th className="py-3.5 px-4 font-semibold text-center">Status</th>
                  <th className="py-3.5 px-4 font-semibold">Latest Follow-Up</th>
                  <th className="py-3.5 px-4 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-[#2A2A2A] tabular-nums">
                {filteredInvoices.map((inv) => {
                  const isGst = isInvoiceGST(inv);
                  const isPartial = String(inv.status || '').toUpperCase() === 'PARTIALLY_PAID';
                  const payable = Number(inv.totals?.payable ?? 0) || 0;
                  const received = Math.max(0, Number(inv.amountReceived ?? 0) || 0);
                  const balance = Math.max(0, payable - received);
                  const cKey = invoiceToClientKey.get(inv.id) || '';
                  const fu = cKey ? followupsMap[cKey] : null;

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
                          <span className="text-[11px] text-gray-400">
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
                          <div className="text-[11px] text-amber-600 dark:text-amber-400 font-semibold mt-0.5">
                            Due: {fmtINR(balance)}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <span
                          className={`inline-flex items-center gap-1 font-semibold ${
                            isPartial
                              ? 'text-sky-600 dark:text-sky-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          <Clock className="w-3 h-3" />
                          <span>{isPartial ? 'Partially Paid' : 'Pending'}</span>
                        </span>
                      </td>
                      <td className="py-3.5 px-4 max-w-[260px]">
                        {fu ? (
                          <div className="truncate">
                            <span className={`font-semibold ${getDispositionTone(fu.lastDisposition)}`}>
                              {fu.lastDisposition}
                            </span>
                            <span className="text-gray-400 mx-1.5" aria-hidden="true">·</span>
                            <span className="text-gray-500 dark:text-gray-400">
                              {fu.totalCalls} {fu.totalCalls === 1 ? 'call' : 'calls'}
                            </span>
                            {fu.lastNote && (
                              <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate mt-0.5">
                                {fu.lastNote}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-gray-400">Not called yet</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => cKey && openCallDrawer(cKey)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#D4AF37] hover:bg-[#E0BE4D] text-[#121212] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <PhoneCall className="w-3 h-3" />
                          <span>Call / Update</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Shared Client Call / Update Drawer (Matches Reach's Drawer UX) */}
      <Drawer
        isOpen={Boolean(activeGroup)}
        onClose={closeCallDrawer}
        ariaLabel="Log client payment follow-up"
        testId="invoice-followup-drawer"
        maxWidthClass="sm:max-w-lg"
      >
        {activeGroup && (
          <div className="flex flex-col h-full gap-5">
            {/* Drawer Header */}
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-gray-200 dark:border-white/10 pb-3.5">
                <div className="min-w-0">
                  <p className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
                    Client Payment Follow-Up
                  </p>
                  <h3 className="text-lg font-bold text-gray-900 dark:text-white truncate mt-0.5">
                    {activeGroup.clientName}
                  </h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 tabular-nums">
                    {activeGroup.invoices.length} pending{' '}
                    {activeGroup.invoices.length === 1 ? 'bill' : 'bills'}
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    Total due:{' '}
                    <strong className="text-[#B8890D] dark:text-[#D4AF37]">
                      {fmtINR(activeGroup.totalBalance)}
                    </strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeCallDrawer}
                  aria-label="Close drawer"
                  className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-white/10 transition-colors shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Linked Pending Bills Summary */}
              <div className="rounded-xl border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#171B24] p-3 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-gray-500 dark:text-gray-400">
                  <span className="font-semibold">
                    Syncs across all pending bills of this client
                  </span>
                  {activeGroup.followup && (
                    <span className="tabular-nums">
                      Total calls: {activeGroup.followup.totalCalls}
                      {activeGroup.followup.lastCalledDate === todayStr
                        ? ` · Today: ${activeGroup.followup.todayCallsCount || 0}`
                        : ''}
                    </span>
                  )}
                </div>
                <div className="max-h-32 overflow-y-auto divide-y divide-gray-200/70 dark:divide-white/10">
                  {activeGroup.invoices.map((inv) => {
                    const payable = Number(inv.totals?.payable ?? 0) || 0;
                    const received = Math.max(0, Number(inv.amountReceived ?? 0) || 0);
                    const balance = Math.max(0, payable - received);
                    const isPartial = String(inv.status || '').toUpperCase() === 'PARTIALLY_PAID';
                    return (
                      <div
                        key={inv.id}
                        className="py-1.5 flex items-center justify-between gap-3 text-xs tabular-nums"
                      >
                        <div className="min-w-0">
                          <span className="font-mono font-semibold text-gray-900 dark:text-white">
                            {inv.invNo || '—'}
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
                            className={`ml-2 text-[11px] ${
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

              {/* Update Form */}
              <form id="invoice-followup-form" onSubmit={handleSaveFollowup} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-200 mb-2">
                    Call Status / Disposition
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {INVOICE_FOLLOWUP_DISPOSITIONS.map((opt) => {
                      const active = drawerDisposition === opt;
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => setDrawerDisposition(opt)}
                          aria-pressed={active}
                          className={`px-3 py-2 rounded-lg border text-xs font-medium text-left transition-colors cursor-pointer ${getDispositionButtonStyle(
                            opt,
                            active
                          )}`}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="followup-note-input"
                    className="flex items-center gap-1.5 text-xs font-semibold text-gray-700 dark:text-gray-200 mb-1.5"
                  >
                    <MessageSquare className="w-3.5 h-3.5 text-[#D4AF37]" />
                    <span>Conversation Notes / Reason *</span>
                  </label>
                  <textarea
                    id="followup-note-input"
                    rows={3}
                    value={drawerNote}
                    onChange={(e) => {
                      setDrawerNote(e.target.value);
                      if (drawerValidationError) setDrawerValidationError(null);
                    }}
                    placeholder="What was discussed with the client? Mention payment commitment, query, or callback timing..."
                    className={`w-full rounded-xl px-3 py-2.5 text-xs bg-white dark:bg-[#191D26] border text-gray-900 dark:text-white placeholder:text-gray-400 focus:outline-none focus:border-[#D4AF37] ${
                      drawerValidationError
                        ? 'border-rose-500'
                        : 'border-gray-200 dark:border-white/10'
                    }`}
                  />
                  {drawerValidationError && (
                    <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-1">
                      {drawerValidationError}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="followup-next-date"
                    className="flex items-center gap-1.5 text-xs font-semibold text-gray-700 dark:text-gray-200 mb-1.5"
                  >
                    <Calendar className="w-3.5 h-3.5 text-[#D4AF37]" />
                    <span>Next Follow-Up Date (optional)</span>
                  </label>
                  <input
                    id="followup-next-date"
                    type="date"
                    value={drawerNextDate}
                    onChange={(e) => setDrawerNextDate(e.target.value)}
                    className="w-full rounded-xl px-3 py-2 text-xs bg-white dark:bg-[#191D26] border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                  />
                </div>
              </form>

              {/* Recent Call History Timeline */}
              {activeGroup.followup?.history && activeGroup.followup.history.length > 0 && (
                <div className="pt-2 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-700 dark:text-gray-200">
                    <History className="w-3.5 h-3.5 text-gray-400" />
                    <span>Call History ({activeGroup.followup.history.length})</span>
                  </div>
                  <div className="max-h-48 overflow-y-auto space-y-2 pr-1">
                    {[...activeGroup.followup.history].reverse().map((entry, idx) => (
                      <div
                        key={`${entry.calledAt}-${idx}`}
                        className="rounded-lg border border-gray-200/80 dark:border-white/10 bg-gray-50/70 dark:bg-[#161A23] px-3 py-2 text-xs space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className={`font-semibold ${getDispositionTone(entry.disposition)}`}>
                            {entry.disposition}
                          </span>
                          <span className="text-[11px] text-gray-500 dark:text-gray-400 tabular-nums">
                            {fmtShortTimestamp(entry.calledAt)}
                          </span>
                        </div>
                        <p className="text-gray-700 dark:text-gray-300 leading-relaxed">
                          {entry.note}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Sticky Footer Buttons */}
            <div className="pt-4 mt-4 border-t border-gray-200 dark:border-white/10 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={closeCallDrawer}
                disabled={isSavingFollowup}
                className="px-4 py-2 rounded-xl text-xs font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-white/10 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="invoice-followup-form"
                disabled={isSavingFollowup}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-[#D4AF37] hover:bg-[#E0BE4D] text-[#121212] disabled:opacity-60 transition-colors cursor-pointer"
              >
                {isSavingFollowup ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <PhoneCall className="w-3.5 h-3.5" />
                    <span>Save Update</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
