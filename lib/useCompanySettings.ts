'use client';

import { useState, useEffect, useCallback } from 'react';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, db } from '@/src/lib/firebase';
import { safeStringIdentifier } from '@/src/lib/projectUtils';

export const COMPANY_STORAGE_KEYS = {
  companySettings: 'solarithm_company_settings_v2',
  settings: 'solarithm_settings_v2',
  clients: 'clients',
  invoices: 'invoices',
} as const;

export interface CompanyBankSettings {
  name: string;
  acc: string;
  accName?: string;
  ifsc: string;
  upi?: string;
  branch?: string;
}

export interface CompanySettings {
  companyName: string;
  tagline: string;
  gstin: string;
  cin?: string;
  pan: string;
  website?: string;
  phone: string;
  email: string;
  address: string;
  signatoryName?: string;
  signatoryDesignation?: string;
  logo: string | null;
  signature: string | null;
  stamp: string | null;
  bank: CompanyBankSettings; // Backward-compatibility fallback
  gstBank: CompanyBankSettings; // Dedicated account for GST Tax Invoices
  nonGstBank: CompanyBankSettings; // Dedicated account for Non-GST Commercial Invoices
  updatedAt?: string;
}

export function defaultCompanySettings(): CompanySettings {
  const defaultGstBank: CompanyBankSettings = {
    name: 'Bank Of Baroda',
    acc: '34670100017957',
    accName: 'Solarithm Consultancy',
    ifsc: 'BARB0KAMREJ',
    upi: 'solarithm@okaxis',
    branch: 'Kamrej Branch',
  };

  const defaultNonGstBank: CompanyBankSettings = {
    name: 'State Bank of India',
    acc: '41238910002134',
    accName: 'Solarithm Design And Engineering',
    ifsc: 'SBIN0001234',
    upi: 'solarithm.commercial@sbi',
    branch: 'Surat Main Branch',
  };

  return {
    companyName: 'Solarithm Design And Engineering',
    tagline: 'Smart Design, Sustainable Power',
    gstin: '24AAECS1234F1Z5',
    cin: 'U74999GJ2024PTC123456',
    pan: 'AAECS1234F',
    website: 'https://solarithmdesign.com',
    phone: '+91 94295 00746 / 63',
    email: 'info.solarithm@gmail.com',
    address: 'Surat, Gujarat, India',
    signatoryName: 'Authorized Signatory',
    signatoryDesignation: 'Managing Partner',
    logo: null,
    signature: null,
    stamp: null,
    bank: defaultGstBank,
    gstBank: defaultGstBank,
    nonGstBank: defaultNonGstBank,
  };
}

/**
 * Normalizes a bank configuration payload into a sanitized CompanyBankSettings object.
 */
export function normalizeCompanyBank(rawBank: any, defaultBank: CompanyBankSettings): CompanyBankSettings {
  if (!rawBank || typeof rawBank !== 'object') return { ...defaultBank };
  const rawIfsc = safeStringIdentifier(rawBank.ifsc ?? defaultBank.ifsc).toUpperCase().trim();
  return {
    name: String(rawBank.name ?? defaultBank.name).trim(),
    acc: safeStringIdentifier(rawBank.acc ?? defaultBank.acc).trim(),
    accName: rawBank.accName
      ? String(rawBank.accName).replace(/solarithhm/gi, 'Solarithm').trim()
      : (defaultBank.accName || '').trim(),
    ifsc: rawIfsc,
    upi: rawBank.upi ? String(rawBank.upi).trim() : (defaultBank.upi || '').trim(),
    branch: rawBank.branch ? String(rawBank.branch).trim() : (defaultBank.branch || '').trim(),
  };
}

/**
 * Normalizes any incoming data payload into canonical CompanySettings
 * with guaranteed string integrity on statutory and banking identifiers.
 * Enforces strict uppercase on IFSC, GSTIN, PAN, and CIN.
 */
export function normalizeCompanySettings(raw: any): CompanySettings {
  const defaults = defaultCompanySettings();
  if (!raw || typeof raw !== 'object') return defaults;

  const rawGstin = safeStringIdentifier(raw.gstin ?? defaults.gstin).toUpperCase().trim();
  const rawPan = safeStringIdentifier(raw.pan ?? defaults.pan).toUpperCase().trim();
  const rawCin = raw.cin !== undefined && raw.cin !== null
    ? safeStringIdentifier(raw.cin).toUpperCase().trim()
    : defaults.cin;

  // Backward compatibility: If gstBank is missing, use legacy raw.bank or default
  const legacyBank = raw.bank || defaults.bank;
  const gstBank = normalizeCompanyBank(raw.gstBank || legacyBank, defaults.gstBank);
  const nonGstBank = normalizeCompanyBank(raw.nonGstBank || defaults.nonGstBank, defaults.nonGstBank);

  return {
    ...defaults,
    ...raw,
    companyName: String(raw.companyName ?? defaults.companyName).replace(/solarithhm/gi, 'Solarithm').trim(),
    tagline: String(raw.tagline ?? defaults.tagline).replace(/solarithhm/gi, 'Solarithm').trim(),
    // Enforce string integrity & uppercase on statutory fields
    gstin: rawGstin,
    cin: rawCin,
    pan: rawPan,
    website: raw.website ? String(raw.website).trim() : defaults.website,
    phone: String(raw.phone ?? defaults.phone).trim(),
    email: String(raw.email ?? defaults.email).trim(),
    address: String(raw.address ?? defaults.address).trim(),
    signatoryName: raw.signatoryName ? String(raw.signatoryName).trim() : defaults.signatoryName,
    signatoryDesignation: raw.signatoryDesignation ? String(raw.signatoryDesignation).trim() : defaults.signatoryDesignation,
    logo: raw.logo ?? null,
    signature: raw.signature ?? null,
    stamp: raw.stamp ?? null,
    bank: gstBank, // Keep legacy bank in sync with gstBank
    gstBank,
    nonGstBank,
    updatedAt: raw.updatedAt ? String(raw.updatedAt) : undefined,
  };
}

export function getInitialCompanySettings(): CompanySettings {
  const defaults = defaultCompanySettings();
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = localStorage.getItem(COMPANY_STORAGE_KEYS.companySettings);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return normalizeCompanySettings(parsed);
  } catch (err) {
    console.warn('Failed to parse company settings from localStorage:', err);
    return defaults;
  }
}

interface CompanySettingsStoreState {
  companySettings: CompanySettings;
  isLoading: boolean;
}

let companySettingsStore: CompanySettingsStoreState = {
  companySettings: getInitialCompanySettings(),
  isLoading: true
};

const companySettingsSubscribers = new Set<() => void>();
let companyDocUnsub: (() => void) | null = null;
let companyAuthUnsub: (() => void) | null = null;
let companyCurrentUid: string | null = null;

function notifyCompanySettingsSubscribers() {
  companySettingsSubscribers.forEach((cb) => {
    try {
      cb();
    } catch {}
  });
}

function detachCompanySettingsListener() {
  if (companyDocUnsub) {
    companyDocUnsub();
    companyDocUnsub = null;
  }
}

function attachCompanySettingsListener() {
  detachCompanySettingsListener();
  if (!db) {
    companySettingsStore = { ...companySettingsStore, isLoading: false };
    notifyCompanySettingsSubscribers();
    return;
  }
  try {
    const docRef = doc(db, 'metadata', 'companySettings');
    companyDocUnsub = onSnapshot(
      docRef,
      (snap) => {
        if (snap.exists()) {
          const normalized = normalizeCompanySettings(snap.data());
          companySettingsStore = { companySettings: normalized, isLoading: false };
          try {
            localStorage.setItem(COMPANY_STORAGE_KEYS.companySettings, JSON.stringify(normalized));
          } catch {}
        } else {
          companySettingsStore = { ...companySettingsStore, isLoading: false };
        }
        notifyCompanySettingsSubscribers();
      },
      () => {
        companySettingsStore = { ...companySettingsStore, isLoading: false };
        notifyCompanySettingsSubscribers();
      }
    );
  } catch {
    companySettingsStore = { ...companySettingsStore, isLoading: false };
    notifyCompanySettingsSubscribers();
  }
}

function subscribeCompanySettingsStore(listener: () => void): () => void {
  companySettingsSubscribers.add(listener);

  if (companySettingsSubscribers.size === 1) {
    if (!db) {
      companySettingsStore = { ...companySettingsStore, isLoading: false };
    } else if (auth) {
      if (auth.currentUser) {
        companyCurrentUid = auth.currentUser.uid;
        attachCompanySettingsListener();
      }
      companyAuthUnsub = onAuthStateChanged(auth, (user) => {
        const nextUid = user?.uid || null;
        if (!nextUid) {
          companyCurrentUid = null;
          detachCompanySettingsListener();
          companySettingsStore = { ...companySettingsStore, isLoading: false };
          notifyCompanySettingsSubscribers();
          return;
        }
        if (nextUid !== companyCurrentUid || !companyDocUnsub) {
          companyCurrentUid = nextUid;
          attachCompanySettingsListener();
        }
      });
    } else {
      attachCompanySettingsListener();
    }
  }

  return () => {
    companySettingsSubscribers.delete(listener);
    if (companySettingsSubscribers.size === 0) {
      detachCompanySettingsListener();
      if (companyAuthUnsub) {
        companyAuthUnsub();
        companyAuthUnsub = null;
      }
      companyCurrentUid = null;
    }
  };
}

export function useCompanySettings() {
  const [storeState, setStoreState] = useState<CompanySettingsStoreState>(companySettingsStore);

  // 1. Subscribe to shared real-time Firestore singleton for /metadata/companySettings
  useEffect(() => {
    const sync = () => setStoreState(companySettingsStore);
    sync();
    return subscribeCompanySettingsStore(sync);
  }, []);

  // 2. Local window storage synchronization across tabs
  useEffect(() => {
    const handleStorageChange = (e: any) => {
      if (e?.detail) {
        const normalized = normalizeCompanySettings(e.detail);
        companySettingsStore = { ...companySettingsStore, companySettings: normalized };
        notifyCompanySettingsSubscribers();
      }
    };
    window.addEventListener('solarithm_company_settings_changed', handleStorageChange);
    return () => {
      window.removeEventListener('solarithm_company_settings_changed', handleStorageChange);
    };
  }, []);

  // 3. Save company settings to BOTH Firestore (/metadata/companySettings) and localStorage
  const saveCompanySettings = useCallback(async (newSettings: CompanySettings) => {
    const sanitized = normalizeCompanySettings({
      ...newSettings,
      updatedAt: new Date().toISOString()
    });

    companySettingsStore = { ...companySettingsStore, companySettings: sanitized };
    notifyCompanySettingsSubscribers();

    try {
      localStorage.setItem(COMPANY_STORAGE_KEYS.companySettings, JSON.stringify(sanitized));
      window.dispatchEvent(new CustomEvent('solarithm_company_settings_changed', { detail: sanitized }));
    } catch {}

    if (db) {
      try {
        const docRef = doc(db, 'metadata', 'companySettings');
        await setDoc(docRef, sanitized, { merge: true });
      } catch (err) {
        console.error('[useCompanySettings] Failed to persist settings to Firestore:', err);
        throw err;
      }
    }
  }, []);

  const safeSettings = storeState.companySettings || defaultCompanySettings();

  return {
    companySettings: safeSettings,
    saveCompanySettings,
    isLoading: storeState.isLoading
  };
}
