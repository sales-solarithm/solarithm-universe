import type { InvoiceFollowupDocument } from '@/src/config/schema';
import { canonicalInvoiceStatus } from '@/src/lib/invoicePdfEngine';

export interface UnpaidClientCollectionGroup {
  clientKey: string;
  clientId: string | null;
  clientName: string;
  salesPersonEmail: string;
  salesPersonName: string;
  invoices: any[];
  totalPayable: number;
  totalReceived: number;
  totalBalance: number;
  pendingCount: number;
  partialCount: number;
  followup: InvoiceFollowupDocument | null;
}

export function normalizeCollectionName(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function sanitizeFollowupKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 160);
}

export function isInvoiceUnpaidStatus(status: unknown): boolean {
  const c = canonicalInvoiceStatus(String(status || ''));
  return c === 'PENDING' || c === 'PARTIALLY_PAID';
}

export function getInvoiceNumberText(inv: any): string {
  return String(inv?.invNo || inv?.invoiceNumber || inv?.id || '—');
}

export function getInvoiceClientNameText(inv: any): string {
  return String(inv?.client?.name || inv?.clientName || 'Unnamed Client').trim() || 'Unnamed Client';
}

export function getInvoiceBalanceFigures(inv: any): {
  payable: number;
  received: number;
  balance: number;
} {
  const payable = Number(inv?.totals?.payable ?? inv?.payable ?? inv?.total ?? 0) || 0;
  const received = Math.max(0, Number(inv?.amountReceived ?? inv?.totals?.advance ?? 0) || 0);
  const balance = Math.max(0, payable - received);
  return { payable, received, balance };
}

export function indexFollowups(followups: any[] | undefined | null): {
  byDocId: Map<string, InvoiceFollowupDocument>;
  byClientId: Map<string, InvoiceFollowupDocument>;
  byClientName: Map<string, InvoiceFollowupDocument>;
} {
  const byDocId = new Map<string, InvoiceFollowupDocument>();
  const byClientId = new Map<string, InvoiceFollowupDocument>();
  const byClientName = new Map<string, InvoiceFollowupDocument>();

  const pickNewer = (
    existing: InvoiceFollowupDocument | undefined,
    candidate: InvoiceFollowupDocument
  ): InvoiceFollowupDocument => {
    if (!existing) return candidate;
    const tExisting = new Date(existing.lastCalledAt || existing.updatedAt || 0).getTime() || 0;
    const tCandidate = new Date(candidate.lastCalledAt || candidate.updatedAt || 0).getTime() || 0;
    return tCandidate >= tExisting ? candidate : existing;
  };

  (followups || []).forEach((raw) => {
    if (!raw || typeof raw !== 'object') return;
    const fu = raw as InvoiceFollowupDocument;
    if (fu.id) {
      byDocId.set(String(fu.id).trim().toLowerCase(), fu);
    }
    if (fu.clientId) {
      const cidKey = String(fu.clientId).trim().toLowerCase();
      byClientId.set(cidKey, pickNewer(byClientId.get(cidKey), fu));
    }
    const nameKey = normalizeCollectionName(fu.clientName);
    if (nameKey) {
      byClientName.set(nameKey, pickNewer(byClientName.get(nameKey), fu));
    }
  });

  return { byDocId, byClientId, byClientName };
}

export function findFollowupForInvoice(
  inv: any,
  followupsIndex: ReturnType<typeof indexFollowups>
): InvoiceFollowupDocument | null {
  if (!inv) return null;
  const cid = String(inv.clientId || '').trim();
  if (cid) {
    const idDocKey = `id_${sanitizeFollowupKey(cid)}`;
    const exactIdDoc = followupsIndex.byDocId.get(idDocKey);
    if (exactIdDoc) return exactIdDoc;
    const byCid = followupsIndex.byClientId.get(cid.toLowerCase());
    if (byCid) return byCid;
  }

  const normName = normalizeCollectionName(getInvoiceClientNameText(inv));
  if (normName) {
    const nameDocKey = `name_${sanitizeFollowupKey(normName)}`;
    const exactNameDoc = followupsIndex.byDocId.get(nameDocKey);
    if (exactNameDoc) return exactNameDoc;
    const byName = followupsIndex.byClientName.get(normName);
    if (byName) return byName;
  }

  return null;
}

export function buildUnpaidCollectionGroups(
  invoices: any[],
  followups: any[] | undefined,
  clients: any[] = [],
  resolveEmployeeName?: (email: string | undefined | null) => string
): UnpaidClientCollectionGroup[] {
  const fuIndex = indexFollowups(followups);

  const clientById = new Map<string, any>();
  const clientByName = new Map<string, any>();
  (clients || []).forEach((c) => {
    if (!c) return;
    if (c.id) clientById.set(String(c.id).trim().toLowerCase(), c);
    const n = normalizeCollectionName(c.companyName || c.name);
    if (n && !clientByName.has(n)) clientByName.set(n, c);
  });

  const unpaidInvoices = (invoices || []).filter((inv) => inv && isInvoiceUnpaidStatus(inv.status));

  // Merge null-clientId invoices with same normalized clientName into the clientId group
  const nameToIdKey = new Map<string, string>();
  unpaidInvoices.forEach((inv) => {
    const cid = String(inv.clientId || '').trim();
    const normName = normalizeCollectionName(getInvoiceClientNameText(inv));
    if (cid && normName && !nameToIdKey.has(normName)) {
      nameToIdKey.set(normName, `id_${sanitizeFollowupKey(cid)}`);
    }
  });

  const groupsMap = new Map<string, UnpaidClientCollectionGroup>();

  unpaidInvoices.forEach((inv) => {
    const cid = String(inv.clientId || '').trim() || null;
    const clientName = getInvoiceClientNameText(inv);
    const normName = normalizeCollectionName(clientName);

    let clientKey = '';
    if (cid) {
      clientKey = `id_${sanitizeFollowupKey(cid)}`;
    } else if (normName && nameToIdKey.has(normName)) {
      clientKey = nameToIdKey.get(normName)!;
    } else {
      clientKey = `name_${sanitizeFollowupKey(normName || 'unnamed_client')}`;
    }

    const matchedClient =
      (cid ? clientById.get(cid.toLowerCase()) : null) ||
      (normName ? clientByName.get(normName) : null) ||
      null;

    const rawRepEmail = String(
      inv.salesPersonEmail ||
        inv.client?.salesPersonEmail ||
        matchedClient?.salesPersonEmail ||
        matchedClient?.salesEmail ||
        ''
    )
      .trim()
      .toLowerCase();

    const matchedFollowup =
      fuIndex.byDocId.get(clientKey) || findFollowupForInvoice(inv, fuIndex);

    const effectiveRepEmail = rawRepEmail || String(matchedFollowup?.salesPersonEmail || '').trim().toLowerCase();
    const resolvedRepName = effectiveRepEmail
      ? (resolveEmployeeName ? resolveEmployeeName(effectiveRepEmail) : '') ||
        matchedClient?.salesPersonName ||
        matchedClient?.salesPerson ||
        effectiveRepEmail
      : matchedClient?.salesPersonName || matchedClient?.salesPerson || 'Unassigned';

    const { payable, received, balance } = getInvoiceBalanceFigures(inv);
    const isPartial = canonicalInvoiceStatus(String(inv.status || '')) === 'PARTIALLY_PAID';

    let group = groupsMap.get(clientKey);
    if (!group) {
      group = {
        clientKey,
        clientId: cid,
        clientName,
        salesPersonEmail: effectiveRepEmail,
        salesPersonName: resolvedRepName,
        invoices: [],
        totalPayable: 0,
        totalReceived: 0,
        totalBalance: 0,
        pendingCount: 0,
        partialCount: 0,
        followup: matchedFollowup,
      };
      groupsMap.set(clientKey, group);
    }

    if (!group.clientId && cid) group.clientId = cid;
    if (!group.followup && matchedFollowup) group.followup = matchedFollowup;
    if (!group.salesPersonEmail && effectiveRepEmail) {
      group.salesPersonEmail = effectiveRepEmail;
      group.salesPersonName = resolvedRepName;
    }

    group.invoices.push(inv);
    group.totalPayable += payable;
    group.totalReceived += received;
    group.totalBalance += balance;
    if (isPartial) group.partialCount += 1;
    else group.pendingCount += 1;
  });

  return Array.from(groupsMap.values()).sort(
    (a, b) => b.totalBalance - a.totalBalance || a.clientName.localeCompare(b.clientName)
  );
}

export function getFollowupDispositionTextClass(disposition: string | undefined | null): string {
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

export function getFollowupBadgeClass(followup: InvoiceFollowupDocument | null): string {
  if (!followup || !followup.totalCalls) {
    return 'bg-gray-100 dark:bg-[#252525] text-gray-500 dark:text-gray-400 border-gray-200 dark:border-[#383838] hover:border-[#D4AF37]/60 hover:text-gray-800 dark:hover:text-gray-200';
  }
  switch (followup.lastDisposition) {
    case 'Promised to Pay':
      return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/20';
    case 'In Discussion':
      return 'bg-sky-500/10 text-sky-700 dark:text-sky-400 border-sky-500/30 hover:bg-sky-500/20';
    case 'Call Back Later':
      return 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/20';
    case 'Payment Dispute / Query':
      return 'bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/30 hover:bg-rose-500/20';
    default:
      return 'bg-[#D4AF37]/10 text-[#8F6D0F] dark:text-[#E5C158] border-[#D4AF37]/30 hover:bg-[#D4AF37]/20';
  }
}

export function formatFollowupTimestamp(iso: string | undefined | null): string {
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
