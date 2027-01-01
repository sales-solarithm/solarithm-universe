import { useState, useEffect, useCallback } from 'react';
import {
  collection,
  onSnapshot,
  doc,
  setDoc,
  getDocs,
  deleteDoc,
  updateDoc,
  runTransaction,
  writeBatch
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, db } from './firebase';
import { COLLECTIONS } from '@/src/config/schema';
import { sanitizeFirestorePayload } from './firestoreSanitizer';
import {
  InvoiceData,
  InvoiceSettings,
  InvoiceRow,
  defaultSettings,
  todayISO,
  addDaysISO,
  uid,
  calculateInvoiceTotals,
  generateNextInvoiceNumber,
  resolveNextInvoiceNumberForYear,
  extractInvoiceSequenceNumber,
  compareInvoicesDateDesc,
  isInvoiceGST,
  canonicalInvoiceStatus
} from './invoicePdfEngine';
import {
  CompanySettings,
  getInitialCompanySettings,
  defaultCompanySettings
} from './useCompanySettings';
import { syncInvoiceProjectsToFirestore } from './projectSync';
import { findMatchingInvoicesForProject } from './projectUtils';

export function blankInvoice(
  settings: InvoiceSettings,
  companyOverride?: CompanySettings,
  isGst: boolean = true
): InvoiceData {
  const company = companyOverride || (typeof window !== 'undefined' ? getInitialCompanySettings() : defaultCompanySettings());
  const targetBank = isGst ? (company.gstBank || company.bank) : (company.nonGstBank || company.bank);
  const effectiveBank = {
    name: (targetBank?.name || (isGst ? settings.bank?.name : '') || '').trim(),
    acc: (targetBank?.acc || (isGst ? settings.bank?.acc : '') || '').trim(),
    accName: (targetBank?.accName || (isGst ? settings.bank?.accName : '') || '').trim(),
    ifsc: (targetBank?.ifsc || (isGst ? settings.bank?.ifsc : '') || '').toUpperCase().trim(),
    upi: (targetBank?.upi || (isGst ? settings.bank?.upi : '') || '').trim(),
    branch: (targetBank?.branch || (isGst ? settings.bank?.branch : '') || '').trim()
  };

  const invDateStr = todayISO();
  const rawInvNo = isGst
    ? (settings.nextGstInvNo || settings.nextInvNo || `IN-SRD-${invDateStr.slice(0, 4)}-01`)
    : (settings.nextNonGstInvNo || `BILL-SRD-${invDateStr.slice(0, 4)}-01`);
  const invNo = resolveNextInvoiceNumberForYear(rawInvNo, isGst, invDateStr, billingStoreSnapshot?.invoices);

  return {
    id: uid('inv'),
    _isNew: true,
    isGstInvoice: isGst,
    invNo,
    invDate: invDateStr,
    invDue: addDaysISO(todayISO(), 7),
    quotNo: '',
    status: 'PENDING',
    amountReceived: 0,
    clientId: null,
    client: { name: '', phone: '', gstin: '', address: '' },
    rows: [
      { id: uid('row'), desc: '', scope: 'Pre Design', kw: 0, charge: 0 },
      { id: uid('row'), desc: '', scope: 'Pre Design', kw: 0, charge: 0 },
      { id: uid('row'), desc: '', scope: 'Pre Design', kw: 0, charge: 0 }
    ],
    sgst: isGst ? settings.defaultGST.sgst : 0,
    cgst: isGst ? settings.defaultGST.cgst : 0,
    igst: isGst ? settings.defaultGST.igst : 0,
    advance: 0,
    bank: effectiveBank,
    terms: settings.terms.slice(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

export function blankLineItem(): InvoiceRow {
  return { id: uid('row'), desc: '', scope: 'Pre Design', kw: 0, charge: 0 };
}

function getInitialSettings(): InvoiceSettings {
  const company = typeof window !== 'undefined' ? getInitialCompanySettings() : defaultCompanySettings();
  const def = defaultSettings();
  return {
    ...def,
    companyName: company.companyName,
    tagline: company.tagline,
    gstin: company.gstin,
    phone: company.phone,
    email: company.email,
    address: company.address,
    logo: company.logo,
    bank: {
      name: company.bank.name,
      acc: company.bank.acc,
      accName: company.bank.accName,
      ifsc: company.bank.ifsc,
      upi: company.bank.upi,
      branch: company.bank.branch
    }
  };
}

function getInitialInvoices(): InvoiceData[] {
  return [];
}

function computeMaxSequenceNext(
  invoicesList: InvoiceData[],
  isGstStream: boolean,
  fallbackNextInvNo: string
): string {
  const activeYear = new Date().getFullYear();
  const targetPrefix = isGstStream ? `IN-SRD-${activeYear}-` : `BILL-SRD-${activeYear}-`;
  const candidates = invoicesList
    .filter(
      (inv) =>
        isInvoiceGST(inv) === isGstStream &&
        typeof inv.invNo === 'string' &&
        inv.invNo.trim().toUpperCase().startsWith(targetPrefix)
    )
    .map((inv) => ({
      invNo: inv.invNo.trim(),
      seq: extractInvoiceSequenceNumber(inv.invNo)
    }))
    .filter((x) => x.seq > 0);

  let highestNext = resolveNextInvoiceNumberForYear(fallbackNextInvNo, isGstStream, activeYear, invoicesList);
  let highestSeq = extractInvoiceSequenceNumber(highestNext);

  for (const item of candidates) {
    const nextFromInv = generateNextInvoiceNumber(item.invNo, activeYear, invoicesList);
    const nextSeq = extractInvoiceSequenceNumber(nextFromInv);
    if (nextSeq > highestSeq) {
      highestSeq = nextSeq;
      highestNext = nextFromInv;
    }
  }

  return highestNext;
}

/**
 * Lightweight Owner-only backfill: stamps lowercase `salesPersonEmail` on any existing
 * `/invoices` document missing it (matching by clientId first, then normalized client.name).
 */
export async function backfillInvoiceSalesPersonEmails(
  invoicesList: InvoiceData[],
  clientsList: any[]
): Promise<number> {
  if (!db || !Array.isArray(invoicesList) || !Array.isArray(clientsList)) return 0;
  if (invoicesList.length === 0 || clientsList.length === 0) return 0;

  const byId = new Map<string, string>();
  const byName = new Map<string, string>();

  clientsList.forEach((c) => {
    if (!c) return;
    const email = String(c.salesPersonEmail || c.salesEmail || c.registeredBy || '').trim().toLowerCase();
    if (!email || !email.includes('@')) return;
    if (c.id) byId.set(String(c.id).trim(), email);
    const nameKey = String(c.companyName || c.name || '').trim().toLowerCase();
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, email);
  });

  if (byId.size === 0 && byName.size === 0) return 0;

  try {
    const batch = writeBatch(db);
    let writeCount = 0;

    for (const inv of invoicesList) {
      if (!inv?.id) continue;
      const existing = String(inv.salesPersonEmail || '').trim();
      if (existing && existing === existing.toLowerCase() && existing.includes('@')) continue;

      let resolved = existing && existing.includes('@') ? existing.toLowerCase() : '';
      if (!resolved && inv.clientId) {
        resolved = byId.get(String(inv.clientId).trim()) || '';
      }
      if (!resolved && inv.client?.name) {
        resolved = byName.get(String(inv.client.name).trim().toLowerCase()) || '';
      }

      if (resolved && resolved !== existing && writeCount < 450) {
        batch.update(doc(db, COLLECTIONS.INVOICES, inv.id), { salesPersonEmail: resolved });
        writeCount += 1;
      }
    }

    if (writeCount > 0) {
      await batch.commit();
      console.info(`[useBillingState] Backfilled salesPersonEmail on ${writeCount} invoice(s).`);
    }
    return writeCount;
  } catch (err) {
    console.warn('[useBillingState] Invoice salesPersonEmail backfill warning:', err);
    return 0;
  }
}

interface BillingSharedSnapshot {
  settings: InvoiceSettings;
  invoices: InvoiceData[];
  isLoaded: boolean;
}

let billingStoreSnapshot: BillingSharedSnapshot = {
  settings: getInitialSettings(),
  invoices: getInitialInvoices(),
  isLoaded: false
};

const billingStoreSubscribers = new Set<() => void>();
let billingSettingsUnsub: (() => void) | null = null;
let billingInvoicesUnsub: (() => void) | null = null;
let billingAuthUnsub: (() => void) | null = null;
let billingSafetyTimer: ReturnType<typeof setTimeout> | null = null;
let billingCurrentUid: string | null = null;
let billingSettingsExists: boolean | null = null;
let invoicesLoadedFromFirestore = false;
let hasAttemptedSeed = false;

function notifyBillingSubscribers() {
  billingStoreSubscribers.forEach((cb) => {
    try {
      cb();
    } catch {}
  });
}

function updateBillingStore(patch: Partial<BillingSharedSnapshot>) {
  billingStoreSnapshot = { ...billingStoreSnapshot, ...patch };
  notifyBillingSubscribers();
}

async function trySeedBillingSettingsOnce(firestoreInvoices: InvoiceData[]) {
  if (!db) return;
  if (hasAttemptedSeed) return;
  if (billingSettingsExists !== false) return;
  if (!invoicesLoadedFromFirestore) return;

  hasAttemptedSeed = true;
  const billingSettingsRef = doc(db, 'metadata', 'billingSettings');
  const cur = billingStoreSnapshot.settings;

  const seededNextGst = computeMaxSequenceNext(
    firestoreInvoices,
    true,
    cur.nextGstInvNo || cur.nextInvNo || 'IN-SRD-2026-38'
  );
  const seededNextNonGst = computeMaxSequenceNext(
    firestoreInvoices,
    false,
    cur.nextNonGstInvNo || 'BILL-SRD-2026-01'
  );

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(billingSettingsRef);
      if (snap.exists()) return;
      const seedPayload = sanitizeFirestorePayload({
        nextGstInvNo: seededNextGst,
        nextInvNo: seededNextGst,
        nextNonGstInvNo: seededNextNonGst,
        terms: Array.isArray(cur.terms) && cur.terms.length ? cur.terms : defaultSettings().terms,
        defaultGST: cur.defaultGST || defaultSettings().defaultGST,
        updatedAt: new Date().toISOString()
      });
      tx.set(billingSettingsRef, seedPayload, { merge: true });
    });
  } catch (err) {
    console.warn('[useBillingState] Failed seeding /metadata/billingSettings:', err);
    hasAttemptedSeed = false;
  }
}

function detachBillingFirestoreListeners() {
  if (billingSafetyTimer) {
    clearTimeout(billingSafetyTimer);
    billingSafetyTimer = null;
  }
  if (billingSettingsUnsub) {
    billingSettingsUnsub();
    billingSettingsUnsub = null;
  }
  if (billingInvoicesUnsub) {
    billingInvoicesUnsub();
    billingInvoicesUnsub = null;
  }
}

function attachBillingFirestoreListeners() {
  detachBillingFirestoreListeners();
  if (!db) {
    updateBillingStore({ isLoaded: true });
    return;
  }

  billingSafetyTimer = setTimeout(() => {
    updateBillingStore({ isLoaded: true });
  }, 8000);

  // 1. /metadata/billingSettings (owner-only per rules; permission denied gracefully ignored)
  try {
    const billingSettingsRef = doc(db, 'metadata', 'billingSettings');
    billingSettingsUnsub = onSnapshot(
      billingSettingsRef,
      (snap) => {
        if (snap.exists()) {
          billingSettingsExists = true;
          const remote = snap.data() as Partial<InvoiceSettings>;
          const prev = billingStoreSnapshot.settings;
          const nextGst = remote.nextGstInvNo || remote.nextInvNo || prev.nextGstInvNo || prev.nextInvNo;
          const nextNonGst = remote.nextNonGstInvNo || prev.nextNonGstInvNo;
          const merged: InvoiceSettings = {
            ...prev,
            terms: Array.isArray(remote.terms) && remote.terms.length ? remote.terms : prev.terms,
            defaultGST: remote.defaultGST ? { ...prev.defaultGST, ...remote.defaultGST } : prev.defaultGST,
            nextInvNo: nextGst,
            nextGstInvNo: nextGst,
            nextNonGstInvNo: nextNonGst
          };
          updateBillingStore({ settings: merged });
        } else {
          billingSettingsExists = false;
          if (invoicesLoadedFromFirestore) {
            void trySeedBillingSettingsOnce(billingStoreSnapshot.invoices);
          }
        }
      },
      () => {
        // Graceful fallback on permission-pending or employee views
      }
    );
  } catch {}

  // 2. /invoices collection (single authoritative real-time subscription)
  try {
    const invoicesCollRef = collection(db, COLLECTIONS.INVOICES);
    billingInvoicesUnsub = onSnapshot(
      invoicesCollRef,
      (snapshot) => {
        if (billingSafetyTimer) {
          clearTimeout(billingSafetyTimer);
          billingSafetyTimer = null;
        }
        const firestoreInvoices = snapshot.docs.map((d) => {
          const raw = d.data() as InvoiceData;
          return {
            ...raw,
            id: d.id || raw.id
          };
        });

        const sortedInvoices = [...firestoreInvoices].sort(compareInvoicesDateDesc);
        invoicesLoadedFromFirestore = true;
        updateBillingStore({ invoices: sortedInvoices, isLoaded: true });

        if (billingSettingsExists === false) {
          void trySeedBillingSettingsOnce(sortedInvoices);
        }
      },
      (err) => {
        if (billingSafetyTimer) {
          clearTimeout(billingSafetyTimer);
          billingSafetyTimer = null;
        }
        console.warn('[useBillingState] Invoices listener notice:', err?.message || err);
        updateBillingStore({ isLoaded: true });
      }
    );
  } catch {
    updateBillingStore({ isLoaded: true });
  }
}

function subscribeBillingStore(listener: () => void): () => void {
  billingStoreSubscribers.add(listener);

  if (billingStoreSubscribers.size === 1) {
    if (!db) {
      updateBillingStore({ isLoaded: true });
    } else if (auth) {
      if (auth.currentUser) {
        billingCurrentUid = auth.currentUser.uid;
        attachBillingFirestoreListeners();
      }
      billingAuthUnsub = onAuthStateChanged(auth, (user) => {
        const nextUid = user?.uid || null;
        if (!nextUid) {
          billingCurrentUid = null;
          billingSettingsExists = null;
          invoicesLoadedFromFirestore = false;
          hasAttemptedSeed = false;
          detachBillingFirestoreListeners();
          updateBillingStore({ settings: getInitialSettings(), invoices: [], isLoaded: false });
          return;
        }
        if (nextUid !== billingCurrentUid || !billingInvoicesUnsub) {
          billingCurrentUid = nextUid;
          attachBillingFirestoreListeners();
        }
      });
    } else {
      attachBillingFirestoreListeners();
    }
  }

  return () => {
    billingStoreSubscribers.delete(listener);
    if (billingStoreSubscribers.size === 0) {
      detachBillingFirestoreListeners();
      if (billingAuthUnsub) {
        billingAuthUnsub();
        billingAuthUnsub = null;
      }
      billingCurrentUid = null;
    }
  };
}

/**
 * Shared read-only hook for consuming the single authoritative `/invoices` Firestore subscription
 * (used by app/page.tsx so Universe + Billing share 1 live listener).
 */
export function useSharedInvoices(enabled: boolean = true): {
  invoices: InvoiceData[];
  isLoaded: boolean;
} {
  const [storeState, setStoreState] = useState<BillingSharedSnapshot>(billingStoreSnapshot);

  useEffect(() => {
    if (!enabled) return;
    const sync = () => setStoreState(billingStoreSnapshot);
    sync();
    return subscribeBillingStore(sync);
  }, [enabled]);

  return {
    invoices: enabled ? storeState.invoices : [],
    isLoaded: enabled ? storeState.isLoaded : false
  };
}

export function useBillingState() {
  const [storeState, setStoreState] = useState<BillingSharedSnapshot>(billingStoreSnapshot);
  const { settings, invoices, isLoaded } = storeState;
  const [currentInvoice, setCurrentInvoice] = useState<InvoiceData>(() => blankInvoice(settings));
  const [isDirty, setIsDirty] = useState<boolean>(false);

  useEffect(() => {
    const sync = () => setStoreState(billingStoreSnapshot);
    sync();
    return subscribeBillingStore(sync);
  }, []);

  // Auto-refresh untouched new drafts when another owner advances nextGstInvNo / nextNonGstInvNo
  useEffect(() => {
    setCurrentInvoice((prev) => {
      if (!prev._isNew || isDirty) return prev;
      const isGst = typeof prev.isGstInvoice === 'boolean' ? prev.isGstInvoice : isInvoiceGST(prev);
      const rawLatestInvNo = isGst
        ? (settings.nextGstInvNo || settings.nextInvNo || prev.invNo)
        : (settings.nextNonGstInvNo || prev.invNo);
      const latestInvNo = resolveNextInvoiceNumberForYear(rawLatestInvNo, isGst, prev.invDate, invoices);
      if (!latestInvNo || prev.invNo === latestInvNo) return prev;
      return {
        ...prev,
        invNo: latestInvNo
      };
    });
  }, [settings.nextGstInvNo, settings.nextNonGstInvNo, settings.nextInvNo, isDirty, invoices]);

  // Sync with global company settings updates
  useEffect(() => {
    const handleCompanyUpdate = (e: any) => {
      if (e.detail) {
        const updatedComp: CompanySettings = e.detail;
        const prev = billingStoreSnapshot.settings;
        updateBillingStore({
          settings: {
            ...prev,
            companyName: updatedComp.companyName,
            tagline: updatedComp.tagline,
            gstin: updatedComp.gstin,
            phone: updatedComp.phone,
            email: updatedComp.email,
            address: updatedComp.address,
            logo: updatedComp.logo,
            bank: {
              name: updatedComp.bank.name,
              acc: updatedComp.bank.acc,
              accName: updatedComp.bank.accName,
              ifsc: updatedComp.bank.ifsc,
              upi: updatedComp.bank.upi,
              branch: updatedComp.bank.branch
            }
          }
        });
      }
    };
    window.addEventListener('solarithm_company_settings_changed', handleCompanyUpdate);
    return () => window.removeEventListener('solarithm_company_settings_changed', handleCompanyUpdate);
  }, []);

  const saveSettings = useCallback(async (newSettings: InvoiceSettings) => {
    const normalizedSettings: InvoiceSettings = {
      ...newSettings,
      nextInvNo: newSettings.nextGstInvNo || newSettings.nextInvNo,
      nextGstInvNo: newSettings.nextGstInvNo || newSettings.nextInvNo
    };

    if (db) {
      await setDoc(
        doc(db, 'metadata', 'billingSettings'),
        sanitizeFirestorePayload({
          ...normalizedSettings,
          updatedAt: new Date().toISOString()
        }),
        { merge: true }
      );
    }

    updateBillingStore({ settings: normalizedSettings });
  }, []);

  const saveInvoices = useCallback(
    (newInvoices: InvoiceData[]) => {
      const sorted = [...newInvoices].sort(compareInvoicesDateDesc);
      updateBillingStore({ invoices: sorted });
      // Note: Targeted Firestore updates are executed by saveCurrentDraft, updateInvoiceStatus,
      // and deleteInvoice. Full-collection batch overwrites and browser disk caching are disabled.
    },
    []
  );

  const startNewInvoice = useCallback((isGst: boolean = true) => {
    const company = typeof window !== 'undefined' ? getInitialCompanySettings() : defaultCompanySettings();
    const fresh = blankInvoice(billingStoreSnapshot.settings, company, isGst);
    setCurrentInvoice(fresh);
    setIsDirty(false);
    return fresh;
  }, []);

  const loadInvoice = useCallback((id: string) => {
    const found = billingStoreSnapshot.invoices.find((x) => x.id === id);
    if (!found) return null;
    const copy: InvoiceData = JSON.parse(JSON.stringify(found));
    copy._isNew = false;
    const isGst = isInvoiceGST(copy);
    copy.isGstInvoice = isGst;
    const company = typeof window !== 'undefined' ? getInitialCompanySettings() : defaultCompanySettings();
    const targetBank = isGst ? (company.gstBank || company.bank) : (company.nonGstBank || company.bank);
    if (targetBank) {
      copy.bank = {
        name: (targetBank.name || copy.bank?.name || '').trim(),
        acc: (targetBank.acc || copy.bank?.acc || '').trim(),
        accName: (targetBank.accName || copy.bank?.accName || '').trim(),
        ifsc: (targetBank.ifsc || copy.bank?.ifsc || '').toUpperCase().trim(),
        upi: (targetBank.upi || copy.bank?.upi || '').trim(),
        branch: (targetBank.branch || copy.bank?.branch || '').trim()
      };
    }
    setCurrentInvoice(copy);
    setIsDirty(false);
    return copy;
  }, []);

  const duplicateInvoice = useCallback(() => {
    if (currentInvoice._isNew) return null;
    const isGst = isInvoiceGST(currentInvoice);
    const curSettings = billingStoreSnapshot.settings;
    const copy: InvoiceData = JSON.parse(JSON.stringify(currentInvoice));
    copy.id = uid('inv');
    copy._isNew = true;
    copy.isGstInvoice = isGst;
    copy.invNo = isGst
      ? (curSettings.nextGstInvNo || curSettings.nextInvNo || 'IN-SRD-2026-38')
      : (curSettings.nextNonGstInvNo || 'BILL-SRD-2026-01');
    copy.status = 'PENDING';
    copy.amountReceived = 0;
    copy.invDate = todayISO();
    copy.invDue = addDaysISO(todayISO(), 7);
    copy.rows = copy.rows.map((r) => ({ ...r, id: uid('row') }));
    copy.createdAt = new Date().toISOString();
    copy.updatedAt = new Date().toISOString();
    setCurrentInvoice(copy);
    setIsDirty(true);
    return copy;
  }, [currentInvoice]);

  const saveCurrentDraft = useCallback(
    async (invoiceToSave: InvoiceData) => {
      const totals = calculateInvoiceTotals(
        invoiceToSave.rows,
        invoiceToSave.sgst,
        invoiceToSave.cgst,
        invoiceToSave.igst,
        invoiceToSave.advance
      );

      const currentList = billingStoreSnapshot.invoices;
      const isNewDraft = Boolean(invoiceToSave._isNew);
      const isExistingInvoice =
        !isNewDraft &&
        Boolean(invoiceToSave.id) &&
        currentList.some((inv) => inv.id === invoiceToSave.id);

      const effectiveId = isExistingInvoice ? invoiceToSave.id : (invoiceToSave.id || uid('inv'));
      const isGst =
        typeof invoiceToSave.isGstInvoice === 'boolean'
          ? invoiceToSave.isGstInvoice
          : isInvoiceGST(invoiceToSave);

      const nowIso = new Date().toISOString();
      const normalizedSalesEmail = String(invoiceToSave.salesPersonEmail || '').trim().toLowerCase();
      const baseData: InvoiceData = {
        ...invoiceToSave,
        id: effectiveId,
        isGstInvoice: isGst,
        salesPersonEmail: normalizedSalesEmail || invoiceToSave.salesPersonEmail || '',
        totals,
        updatedAt: nowIso
      };

      let finalSavedData: InvoiceData;
      let updatedSettingsSnapshot: InvoiceSettings | null = null;

      if (db) {
        if (isNewDraft) {
          const billingSettingsRef = doc(db, 'metadata', 'billingSettings');
          const invoiceDocRef = doc(db, COLLECTIONS.INVOICES, effectiveId);

          // Fetch all existing invoice numbers from Firestore to detect collisions before and across concurrent saves
          const existingSnap = await getDocs(collection(db, COLLECTIONS.INVOICES));
          const takenInvNos = new Set<string>();
          existingSnap.forEach((d) => {
            if (d.id === effectiveId) return;
            const raw = d.data() as Partial<InvoiceData>;
            if (raw?.invNo && typeof raw.invNo === 'string') {
              takenInvNos.add(raw.invNo.trim().toUpperCase());
            }
          });
          currentList.forEach((inv) => {
            if (inv.id !== effectiveId && inv.invNo) {
              takenInvNos.add(inv.invNo.trim().toUpperCase());
            }
          });

          const curSettings = billingStoreSnapshot.settings;
          const localCounterAtStart = isGst
            ? String(curSettings.nextGstInvNo || curSettings.nextInvNo || 'IN-SRD-2026-38').trim()
            : String(curSettings.nextNonGstInvNo || 'BILL-SRD-2026-01').trim();

          const txResult = await runTransaction(db, async (tx) => {
            const [settingsSnap, existingInvDoc] = await Promise.all([
              tx.get(billingSettingsRef),
              tx.get(invoiceDocRef)
            ]);

            if (existingInvDoc.exists()) {
              throw new Error('Invoice document ID collision detected. Please start a fresh draft or retry saving.');
            }

            const remoteSettings = settingsSnap.exists() ? (settingsSnap.data() as Partial<InvoiceSettings>) : {};
            const liveCounter = isGst
              ? String(remoteSettings.nextGstInvNo || remoteSettings.nextInvNo || localCounterAtStart).trim()
              : String(remoteSettings.nextNonGstInvNo || localCounterAtStart).trim();

            const norm = (val: string) => String(val || '').trim().toUpperCase();
            const submittedNo = String(baseData.invNo || '').trim();
            const submittedMatchedLocal = norm(submittedNo) === norm(localCounterAtStart);
            const submittedMatchedLive = norm(submittedNo) === norm(liveCounter);
            const isSubmittedTaken = !submittedNo || takenInvNos.has(norm(submittedNo));

            let assignedInvNo = resolveNextInvoiceNumberForYear(
              submittedNo || liveCounter,
              isGst,
              baseData.invDate,
              currentList
            );
            if (
              isSubmittedTaken ||
              (submittedMatchedLocal && norm(liveCounter) !== norm(localCounterAtStart))
            ) {
              assignedInvNo = resolveNextInvoiceNumberForYear(liveCounter, isGst, baseData.invDate, currentList);
            }

            let guard = 0;
            while (takenInvNos.has(norm(assignedInvNo)) && guard < 200) {
              assignedInvNo = generateNextInvoiceNumber(assignedInvNo, baseData.invDate, currentList);
              guard++;
            }

            const txNow = new Date().toISOString();
            const invoicePayload = sanitizeFirestorePayload({
              ...baseData,
              invNo: assignedInvNo,
              createdAt: existingInvDoc.exists()
                ? (existingInvDoc.data()?.createdAt || baseData.createdAt || txNow)
                : (baseData.createdAt || txNow),
              updatedAt: txNow
            }) as InvoiceData;
            delete invoicePayload._isNew;

            tx.set(invoiceDocRef, invoicePayload, { merge: true });

            const nextCounterValue = generateNextInvoiceNumber(assignedInvNo, baseData.invDate, currentList);
            const shouldIncrementCounter =
              norm(assignedInvNo) === norm(liveCounter) ||
              submittedMatchedLive ||
              submittedMatchedLocal ||
              isSubmittedTaken;

            let nextMergedSettings: InvoiceSettings = {
              ...curSettings,
              terms: Array.isArray(remoteSettings.terms) && remoteSettings.terms.length
                ? remoteSettings.terms
                : curSettings.terms,
              defaultGST: remoteSettings.defaultGST
                ? { ...curSettings.defaultGST, ...remoteSettings.defaultGST }
                : curSettings.defaultGST,
              nextGstInvNo: remoteSettings.nextGstInvNo || remoteSettings.nextInvNo || curSettings.nextGstInvNo,
              nextInvNo: remoteSettings.nextGstInvNo || remoteSettings.nextInvNo || curSettings.nextInvNo,
              nextNonGstInvNo: remoteSettings.nextNonGstInvNo || curSettings.nextNonGstInvNo
            };

            if (shouldIncrementCounter) {
              const settingsPatch: Record<string, any> = {
                updatedAt: txNow
              };
              if (!settingsSnap.exists()) {
                settingsPatch.terms = nextMergedSettings.terms;
                settingsPatch.defaultGST = nextMergedSettings.defaultGST;
              }
              if (isGst) {
                settingsPatch.nextGstInvNo = nextCounterValue;
                settingsPatch.nextInvNo = nextCounterValue;
                if (!settingsSnap.exists()) {
                  settingsPatch.nextNonGstInvNo = nextMergedSettings.nextNonGstInvNo || 'BILL-SRD-2026-01';
                }
                nextMergedSettings = {
                  ...nextMergedSettings,
                  nextGstInvNo: nextCounterValue,
                  nextInvNo: nextCounterValue
                };
              } else {
                settingsPatch.nextNonGstInvNo = nextCounterValue;
                if (!settingsSnap.exists()) {
                  const gstCurr = nextMergedSettings.nextGstInvNo || nextMergedSettings.nextInvNo || 'IN-SRD-2026-38';
                  settingsPatch.nextGstInvNo = gstCurr;
                  settingsPatch.nextInvNo = gstCurr;
                }
                nextMergedSettings = {
                  ...nextMergedSettings,
                  nextNonGstInvNo: nextCounterValue
                };
              }
              tx.set(billingSettingsRef, sanitizeFirestorePayload(settingsPatch), { merge: true });
            }

            return {
              savedInvoice: invoicePayload,
              updatedSettings: nextMergedSettings
            };
          });

          finalSavedData = txResult.savedInvoice;
          updatedSettingsSnapshot = txResult.updatedSettings;
        } else {
          // Existing invoice edit: persist directly to /invoices/{data.id} so all owners see changes immediately
          const cleanPayload = sanitizeFirestorePayload({ ...baseData }) as InvoiceData;
          delete cleanPayload._isNew;
          await setDoc(doc(db, COLLECTIONS.INVOICES, effectiveId), cleanPayload, { merge: true });
          finalSavedData = cleanPayload;
        }
      } else {
        // Offline / no-db fallback
        const localPayload = sanitizeFirestorePayload({ ...baseData }) as InvoiceData;
        if (isNewDraft) {
          const curSettings = billingStoreSnapshot.settings;
          if (isGst) {
            const currentGstCounter = curSettings.nextGstInvNo || curSettings.nextInvNo;
            if (localPayload.invNo === currentGstCounter) {
              const nextGst = generateNextInvoiceNumber(localPayload.invNo, baseData.invDate, currentList);
              updatedSettingsSnapshot = { ...curSettings, nextGstInvNo: nextGst, nextInvNo: nextGst };
            }
          } else if (localPayload.invNo === curSettings.nextNonGstInvNo) {
            const nextNonGst = generateNextInvoiceNumber(localPayload.invNo, baseData.invDate, currentList);
            updatedSettingsSnapshot = { ...curSettings, nextNonGstInvNo: nextNonGst };
          }
        }
        delete localPayload._isNew;
        finalSavedData = localPayload;
      }

      if (updatedSettingsSnapshot) {
        updateBillingStore({ settings: updatedSettingsSnapshot });
      }

      const updatedInvoices = [...currentList];
      const idx = updatedInvoices.findIndex((inv) => inv.id === finalSavedData.id);
      if (idx >= 0) {
        updatedInvoices[idx] = finalSavedData;
      } else {
        updatedInvoices.push(finalSavedData);
      }
      updatedInvoices.sort(compareInvoicesDateDesc);
      updateBillingStore({ invoices: updatedInvoices });

      setCurrentInvoice(finalSavedData);
      setIsDirty(false);
      return finalSavedData;
    },
    []
  );

  const deleteInvoice = useCallback(
    async (id: string, knownProjects: any[] = []) => {
      const deletedInv = billingStoreSnapshot.invoices.find((x) => x.id === id);
      const remainingActiveInvoices = billingStoreSnapshot.invoices.filter(
        (x) => x.id !== id && canonicalInvoiceStatus(x.status) !== 'CANCELLED'
      );

      // Mutate ONLY the single deleted document in Firestore first
      if (db && id) {
        try {
          await deleteDoc(doc(db, COLLECTIONS.INVOICES, id));
        } catch (err) {
          console.error('[useBillingState] Error deleting invoice doc:', err);
          throw err;
        }

        // Clean billing flags on linked projects (unless another active non-cancelled invoice covers them)
        if (deletedInv) {
          try {
            const linkedProjectIds = new Set<string>();
            const anyDeleted = deletedInv as any;
            if (anyDeleted?.projectId) linkedProjectIds.add(String(anyDeleted.projectId).trim());
            if (Array.isArray(anyDeleted?.projectIds)) {
              anyDeleted.projectIds.forEach((pid: any) => {
                if (pid) linkedProjectIds.add(String(pid).trim());
              });
            }
            if (Array.isArray(deletedInv.rows)) {
              deletedInv.rows.forEach((row: any) => {
                if (row?.projectId) linkedProjectIds.add(String(row.projectId).trim());
              });
            }

            if (Array.isArray(knownProjects) && knownProjects.length > 0) {
              knownProjects.forEach((p) => {
                if (!p || !p.id) return;
                if (findMatchingInvoicesForProject(p, [deletedInv]).length > 0) {
                  linkedProjectIds.add(String(p.id).trim());
                }
              });
            }

            const targetIds = Array.from(linkedProjectIds).filter(Boolean);
            if (targetIds.length > 0) {
              const deletedInvNo = String(deletedInv.invNo || '').trim();
              const deletedInvNoNorm = deletedInvNo.toLowerCase();
              const statusPriority: Record<string, number> = {
                PAID: 3,
                PARTIALLY_PAID: 2,
                PENDING: 1,
                CANCELLED: 0
              };
              const nowIso = new Date().toISOString();
              const batch = writeBatch(db);
              let queuedWrites = 0;

              targetIds.forEach((projectId) => {
                const proj = Array.isArray(knownProjects)
                  ? knownProjects.find((p) => String(p?.id || '').trim() === projectId)
                  : undefined;

                // Find remaining active (non-cancelled) invoices covering this project
                const coveringActiveInvoices = remainingActiveInvoices.filter((otherInv) => {
                  const rowHit = Array.isArray(otherInv.rows) && otherInv.rows.some(
                    (r: any) => String(r?.projectId || '').trim() === projectId
                  );
                  if (rowHit) return true;
                  if (proj && findMatchingInvoicesForProject(proj, [otherInv]).length > 0) {
                    return true;
                  }
                  return false;
                });

                const patch: Record<string, any> = {};

                // Clear upgradeHistory entries tied to the deleted invoice number
                if (proj && Array.isArray(proj.upgradeHistory) && proj.upgradeHistory.length > 0 && deletedInvNoNorm) {
                  let historyChanged = false;
                  const cleanedHistory = proj.upgradeHistory.map((u: any) => {
                    const entryInvNo = String(u?.invoicedInInvoiceNo || '').trim().toLowerCase();
                    if (entryInvNo && entryInvNo === deletedInvNoNorm) {
                      historyChanged = true;
                      return {
                        ...u,
                        invoicedInPeriod: null,
                        invoicedInInvoiceNo: ''
                      };
                    }
                    return u;
                  });
                  if (historyChanged) {
                    patch.upgradeHistory = cleanedHistory;
                  }
                }

                if (coveringActiveInvoices.length === 0) {
                  // No other active non-cancelled invoice covers this project — restore to billable
                  patch.invoiceId = '';
                  patch.invoiceNo = '';
                  patch.invoiceStatus = 'PENDING';
                  patch.paymentStatus = 'pending';
                  patch.payment_status = 'pending';
                } else if (
                  !proj ||
                  String(proj.invoiceId || '').trim() === id ||
                  (deletedInvNoNorm && String(proj.invoiceNo || '').trim().toLowerCase() === deletedInvNoNorm)
                ) {
                  // Re-point dangling invoice pointer to highest-priority remaining active invoice
                  const bestInv = [...coveringActiveInvoices].sort((a, b) => {
                    const pa = statusPriority[canonicalInvoiceStatus(a.status)] ?? 0;
                    const pb = statusPriority[canonicalInvoiceStatus(b.status)] ?? 0;
                    return pb - pa;
                  })[0];
                  const bestCanonical = canonicalInvoiceStatus(bestInv.status);
                  const bestPayStatus =
                    bestCanonical === 'PAID'
                      ? 'paid'
                      : bestCanonical === 'PARTIALLY_PAID'
                      ? 'partially_paid'
                      : 'pending';
                  patch.invoiceId = bestInv.id || '';
                  patch.invoiceNo = bestInv.invNo || '';
                  patch.invoiceStatus = bestCanonical;
                  patch.paymentStatus = bestPayStatus;
                  patch.payment_status = bestPayStatus;
                }

                if (Object.keys(patch).length > 0) {
                  patch.updatedAt = nowIso;
                  batch.update(doc(db, COLLECTIONS.PROJECTS, projectId), patch);
                  queuedWrites++;
                }
              });

              if (queuedWrites > 0) {
                await batch.commit();
              }
            }
          } catch (cleanupErr) {
            console.warn('[useBillingState] Failed cleaning linked project flags after invoice delete:', cleanupErr);
          }
        }
      }

      const updated = billingStoreSnapshot.invoices.filter((x) => x.id !== id).sort(compareInvoicesDateDesc);
      updateBillingStore({ invoices: updated });

      if (currentInvoice.id === id) {
        setCurrentInvoice(blankInvoice(billingStoreSnapshot.settings));
        setIsDirty(false);
      }
    },
    [currentInvoice.id]
  );

  const updateInvoiceStatus = useCallback(
    async (id: string, newStatus: string, amountReceived?: number, knownProjects: any[] = []) => {
      const nowIsoStr = new Date().toISOString();
      const firestoreUpdate: Record<string, any> = { status: newStatus, updatedAt: nowIsoStr };
      if (amountReceived !== undefined && !isNaN(amountReceived)) {
        firestoreUpdate.amountReceived = amountReceived;
      }
      if (newStatus === 'PAID') {
        firestoreUpdate.paymentDate = nowIsoStr;
        firestoreUpdate.salesIncentiveStatus = 'ELIGIBLE';
      } else {
        firestoreUpdate.salesIncentiveStatus = 'PENDING';
      }

      if (db) {
        await updateDoc(doc(db, COLLECTIONS.INVOICES, id), sanitizeFirestorePayload(firestoreUpdate));
      }

      const updatedInvoices = billingStoreSnapshot.invoices.map((inv) => {
        if (inv.id === id) {
          const updated: InvoiceData = {
            ...inv,
            status: newStatus,
            updatedAt: nowIsoStr
          };
          if (amountReceived !== undefined && !isNaN(amountReceived)) {
            updated.amountReceived = amountReceived;
          }
          return updated;
        }
        return inv;
      });
      updatedInvoices.sort(compareInvoicesDateDesc);
      updateBillingStore({ invoices: updatedInvoices });

      const matchingInv = updatedInvoices.find((x) => x.id === id);
      if (matchingInv && knownProjects.length > 0) {
        await syncInvoiceProjectsToFirestore({ ...matchingInv, status: newStatus }, newStatus, knownProjects).catch((e) =>
          console.warn('Error syncing projects in updateInvoiceStatus:', e)
        );
      }

      setCurrentInvoice((curr) => {
        if (curr.id === id) {
          const copy = { ...curr, status: newStatus };
          if (amountReceived !== undefined && !isNaN(amountReceived)) {
            copy.amountReceived = amountReceived;
          }
          return copy;
        }
        return curr;
      });
    },
    []
  );

  /**
   * Atomic two-way sync: logs a payment against an invoice and updates that
   * invoice's status/amountReceived in a single Firestore transaction.
   */
  const logRevenueForInvoice = useCallback(
    async (
      invoiceId: string,
      newAmountReceivedTotal: number,
      meta?: { note?: string; loggedBy?: string },
      knownProjects: any[] = []
    ) => {
      if (!invoiceId || isNaN(newAmountReceivedTotal) || newAmountReceivedTotal < 0) {
        throw new Error('A valid invoice and a non-negative amount received are required to log revenue.');
      }

      const invoiceRef = doc(db, COLLECTIONS.INVOICES, invoiceId);
      const incomeRef = doc(collection(db, COLLECTIONS.INCOMES));

      const result = await runTransaction(db, async (tx) => {
        const invoiceSnap = await tx.get(invoiceRef);
        if (!invoiceSnap.exists()) {
          throw new Error("Invoice not found in Firestore yet -- it may still be syncing. Please try again shortly.");
        }
        const invoiceData = invoiceSnap.data() as InvoiceData;
        const payable = Number(invoiceData.totals?.payable || 0);
        const previouslyReceived = Number(invoiceData.amountReceived || 0);
        const delta = Math.max(0, newAmountReceivedTotal - previouslyReceived);
        const newStatus = payable > 0 && newAmountReceivedTotal >= payable ? 'PAID' : 'PARTIALLY_PAID';
        const nowIso = new Date().toISOString();

        const invoiceUpdates: Record<string, any> = {
          amountReceived: newAmountReceivedTotal,
          status: newStatus,
          updatedAt: nowIso
        };
        if (newStatus === 'PAID') {
          invoiceUpdates.paymentDate = nowIso;
          if (invoiceData.salesPersonEmail && (invoiceData.invoiceType === 'PACKAGE_RETAINER' || invoiceData.invoiceType === 'PACKAGE_RENEWAL' || invoiceData.salesIncentiveAmount)) {
            invoiceUpdates.salesIncentiveStatus = 'ELIGIBLE';
          }
        } else {
          if (invoiceData.salesIncentiveAmount) {
            invoiceUpdates.salesIncentiveStatus = 'PENDING';
          }
        }
        tx.update(invoiceRef, invoiceUpdates);

        tx.set(incomeRef, {
          id: incomeRef.id,
          invoiceId,
          invoiceNo: invoiceData.invNo || null,
          clientName: invoiceData.client?.name || null,
          amount: delta,
          runningAmountReceived: newAmountReceivedTotal,
          loggedAt: nowIso,
          note: meta?.note || '',
          loggedBy: meta?.loggedBy || null
        });

        return { newStatus, newAmountReceived: newAmountReceivedTotal };
      });

      const updatedInvoices = billingStoreSnapshot.invoices.map((inv) =>
        inv.id === invoiceId
          ? { ...inv, status: result.newStatus, amountReceived: result.newAmountReceived }
          : inv
      );
      updateBillingStore({ invoices: updatedInvoices });

      setCurrentInvoice((curr) =>
        curr.id === invoiceId ? { ...curr, status: result.newStatus, amountReceived: result.newAmountReceived } : curr
      );

      const invToSync = updatedInvoices.find((x) => x.id === invoiceId);
      if (invToSync && knownProjects.length > 0) {
        syncInvoiceProjectsToFirestore({ ...invToSync, status: result.newStatus }, result.newStatus, knownProjects).catch((e) =>
          console.warn('Error syncing projects in logRevenueForInvoice:', e)
        );
      }

      return result;
    },
    []
  );

  return {
    isLoaded,
    settings,
    invoices,
    currentInvoice,
    isDirty,
    setCurrentInvoice,
    setIsDirty,
    saveSettings,
    saveInvoices,
    saveCurrentDraft,
    deleteInvoice,
    startNewInvoice,
    loadInvoice,
    duplicateInvoice,
    updateInvoiceStatus,
    logRevenueForInvoice
  };
}
