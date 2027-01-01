/**
 * Solarithm Universe - Dynamic Taxonomy Resolution Engine
 * Fulfills Admin Console Firestore Contracts:
 * - Subscribes to dedicated taxonomy documents (/metadata/taxonomies, /config/pricing)
 * - Subscribes to taxonomy collections (/scopes, /pricingCategories, /pricingRules)
 * - Dynamically derives unique canonical scope & category options from live Firestore records
 * - Tokenizes compound scopes (joined by '+') and reassembles with exact taxonomy casing
 */

'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { collection, doc, onSnapshot } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, db } from '@/src/lib/firebase';
import { COLLECTIONS } from '@/src/config/schema';

export interface DynamicTaxonomyState {
  canonicalScopes: string[];
  canonicalCategories: string[];
  canonicalSubServices: string[];
  scopeCanonicalMap: Map<string, string>;
  categoryCanonicalMap: Map<string, string>;
  rules: any[];
  isLoading: boolean;
  resolveScope: (raw: string) => string;
  resolveCategory: (raw: string) => string;
  getScopeBreakdown: (raw: string) => string[];
}

export function normalizeTokenKey(raw: any): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

export function normalizeCategoryKey(raw: any): string {
  let s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  s = s.replace(/^to(\s+[a-z0-9])/i, 't0$1');
  s = s.replace(/^t[\s\-_]+(\d+k?)\b/i, 't$1');
  s = s.replace(/^tier[\s\-_]+(\d+[a-z0-9]*)\b/i, 't$1');
  return s.trim();
}

export function resolveCanonicalCategory(raw: any, knownCategories?: string[]): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const norm = normalizeCategoryKey(trimmed);

  if (Array.isArray(knownCategories) && knownCategories.length > 0) {
    const matched = knownCategories.find((c) => normalizeCategoryKey(c) === norm);
    if (matched) return matched.trim();
  }

  if (norm === 't0 bhimani') return 'T0 Bhimani';
  if (norm === 't7k') return 'T7k';
  const simpleTier = norm.match(/^t(\d+)([a-z]*)$/);
  if (simpleTier) {
    return `T${simpleTier[1]}${simpleTier[2]}`;
  }

  return trimmed.replace(/\b\w+/g, (w) => {
    if (/^t\d+/i.test(w)) return 'T' + w.slice(1).toLowerCase();
    return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  });
}

export function normalizeScopeForComparison(raw: any): string {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (str.includes('+')) {
    return str
      .split('+')
      .map((part) => part.toLowerCase().replace(/[^a-z0-9]/g, ''))
      .filter(Boolean)
      .join('+');
  }
  return str.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const SCOPE_SPECIAL_WORDS: Record<string, string> = {
  cei: 'CEI',
  ceig: 'CEIG',
  ifp: 'IFP',
  pvsyst: 'PVsyst',
  sld: 'SLD',
  bom: 'BOM',
  pe: 'PE',
  ga: 'GA',
  staad: 'STAAD',
  kw: 'kW',
  mw: 'MW',
  bop: 'BOP'
};

function formatSingleScopeCasing(rawPart: string): string {
  const trimmed = rawPart.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  const comp = normalizeTokenKey(trimmed);
  if (comp === 'predesign') return 'Pre-Design';
  if (comp === 'predesignapartment') return 'Pre-Design Apartment';
  if (comp === 'postdesign') return 'Post-Design';
  if (comp === 'pvsyst') return 'PVsyst';
  if (comp === 'ceilayouts' || comp === 'ceilayout') return 'CEI Layouts';
  if (comp === 'ceiglayouts' || comp === 'ceiglayout') return 'CEIG Layouts';
  if (comp === 'ceig') return 'CEIG';
  if (comp === 'ifp') return 'IFP';
  if (comp === 'ifpprocess') return 'IFP Process';
  if (comp === 'galayout' || comp === 'galayouts') return 'GA Layout';
  if (comp === 'detailedengineering' || comp === 'detailengineering') return 'Detailed Engineering';
  if (comp === 'pipecalculation') return 'Pipe Calculation';
  if (comp === 'asbuilt' || comp === 'asbuiltdrawings') return 'As-Built Drawings';

  return trimmed
    .split(/([\s\-_]+)/)
    .map((tok) => {
      if (/^[\s\-_]+$/.test(tok)) return tok === '_' ? ' ' : tok;
      const lower = tok.toLowerCase();
      if (SCOPE_SPECIAL_WORDS[lower]) return SCOPE_SPECIAL_WORDS[lower];
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('');
}

export function toCanonicalScopeDisplay(
  raw: any,
  knownScopes?: Array<string | { name?: string; scope?: string; scopeOfWork?: string }>
): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';

  const knownList: string[] = Array.isArray(knownScopes)
    ? knownScopes
        .map((item) =>
          typeof item === 'string'
            ? item.trim()
            : String(item?.name || item?.scopeOfWork || item?.scope || '').trim()
        )
        .filter(Boolean)
    : [];

  if (knownList.length > 0) {
    const targetComp = normalizeScopeForComparison(trimmed);
    const direct = knownList.find((k) => normalizeScopeForComparison(k) === targetComp);
    if (direct) return direct;
  }

  if (trimmed.includes('+')) {
    return trimmed
      .split('+')
      .map((part) => toCanonicalScopeDisplay(part, knownScopes))
      .filter(Boolean)
      .join(' + ');
  }

  return formatSingleScopeCasing(trimmed);
}

export function resolveCompoundScope(
  raw: string,
  scopeCanonicalMap?: Map<string, string>
): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (scopeCanonicalMap && scopeCanonicalMap.size > 0) {
    const direct =
      scopeCanonicalMap.get(trimmed.toLowerCase()) ||
      scopeCanonicalMap.get(normalizeScopeForComparison(trimmed)) ||
      scopeCanonicalMap.get(normalizeTokenKey(trimmed));
    if (direct) return direct;
  }
  if (trimmed.includes('+')) {
    return trimmed
      .split('+')
      .map((part) => resolveCompoundScope(part, scopeCanonicalMap))
      .filter(Boolean)
      .join(' + ');
  }
  return toCanonicalScopeDisplay(trimmed);
}

export function getCompoundScopeBreakdown(
  raw: string,
  scopeCanonicalMap?: Map<string, string>
): string[] {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return [];
  const separator = trimmed.includes('+') ? '+' : trimmed.includes(',') ? ',' : null;
  if (!separator) {
    return [resolveCompoundScope(trimmed, scopeCanonicalMap)];
  }
  return trimmed
    .split(separator)
    .map((part) => resolveCompoundScope(part, scopeCanonicalMap))
    .filter(Boolean);
}

interface TaxonomyStoreSnapshot {
  dedicatedTaxonomyDoc: any | null;
  dedicatedConfigDoc: any | null;
  firestoreScopes: any[];
  firestoreCategories: any[];
  firestoreRules: any[];
  isLoading: boolean;
}

const initialTaxonomySnapshot: TaxonomyStoreSnapshot = {
  dedicatedTaxonomyDoc: null,
  dedicatedConfigDoc: null,
  firestoreScopes: [],
  firestoreCategories: [],
  firestoreRules: [],
  isLoading: true
};

let taxonomySnapshot: TaxonomyStoreSnapshot = { ...initialTaxonomySnapshot };
const taxonomySubscribers = new Set<() => void>();
let activeFirestoreUnsubs: (() => void)[] = [];
let activeAuthUnsub: (() => void) | null = null;
let currentAuthUid: string | null = null;
let taxonomyOwnerMode = false;

export function setTaxonomyOwnerMode(isOwner: boolean): void {
  if (taxonomyOwnerMode === isOwner) return;
  taxonomyOwnerMode = isOwner;
  if (taxonomySubscribers.size > 0 && auth?.currentUser) {
    attachTaxonomyFirestoreListeners();
  }
}

function notifyTaxonomySubscribers() {
  taxonomySubscribers.forEach((cb) => {
    try {
      cb();
    } catch {}
  });
}

function detachTaxonomyFirestoreListeners() {
  activeFirestoreUnsubs.forEach((u) => {
    try {
      u();
    } catch {}
  });
  activeFirestoreUnsubs = [];
}

function attachTaxonomyFirestoreListeners() {
  detachTaxonomyFirestoreListeners();
  if (!db) {
    taxonomySnapshot = { ...taxonomySnapshot, isLoading: false };
    notifyTaxonomySubscribers();
    return;
  }

  // Shared read collections permitted for all active authenticated staff (/config/pricing, /scopes)
  try {
    const unsubConfig = onSnapshot(
      doc(db, 'config', 'pricing'),
      (snapshot) => {
        if (snapshot.exists()) {
          taxonomySnapshot = { ...taxonomySnapshot, dedicatedConfigDoc: snapshot.data() };
          notifyTaxonomySubscribers();
        }
      },
      () => {}
    );
    activeFirestoreUnsubs.push(unsubConfig);
  } catch {}

  try {
    const unsubScopes = onSnapshot(
      collection(db, COLLECTIONS.SCOPES),
      (snapshot) => {
        const list = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        taxonomySnapshot = { ...taxonomySnapshot, firestoreScopes: list };
        notifyTaxonomySubscribers();
      },
      () => {}
    );
    activeFirestoreUnsubs.push(unsubScopes);
  } catch {}

  // Owner-only commercial taxonomy documents & collections (strictly skipped for non-owners)
  if (!taxonomyOwnerMode) {
    taxonomySnapshot = {
      ...taxonomySnapshot,
      dedicatedTaxonomyDoc: null,
      firestoreCategories: [],
      firestoreRules: [],
      isLoading: false
    };
    notifyTaxonomySubscribers();
    return;
  }

  // 1. Subscribe to /metadata/taxonomies dedicated document (owner-only)
  try {
    const unsubMeta = onSnapshot(
      doc(db, 'metadata', 'taxonomies'),
      (snapshot) => {
        if (snapshot.exists()) {
          taxonomySnapshot = { ...taxonomySnapshot, dedicatedTaxonomyDoc: snapshot.data() };
          notifyTaxonomySubscribers();
        }
      },
      () => {}
    );
    activeFirestoreUnsubs.push(unsubMeta);
  } catch {}

  // 2. Subscribe to /pricingCategories collection (owner-only)
  try {
    const unsubCategories = onSnapshot(
      collection(db, COLLECTIONS.PRICING_CATEGORIES),
      (snapshot) => {
        const list = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        taxonomySnapshot = { ...taxonomySnapshot, firestoreCategories: list };
        notifyTaxonomySubscribers();
      },
      () => {}
    );
    activeFirestoreUnsubs.push(unsubCategories);
  } catch {}

  // 3. Subscribe to /pricingRules collection (owner-only)
  try {
    const unsubRules = onSnapshot(
      collection(db, COLLECTIONS.PRICING_RULES),
      (snapshot) => {
        const list = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        taxonomySnapshot = { ...taxonomySnapshot, firestoreRules: list, isLoading: false };
        notifyTaxonomySubscribers();
      },
      () => {
        taxonomySnapshot = { ...taxonomySnapshot, isLoading: false };
        notifyTaxonomySubscribers();
      }
    );
    activeFirestoreUnsubs.push(unsubRules);
  } catch {
    taxonomySnapshot = { ...taxonomySnapshot, isLoading: false };
    notifyTaxonomySubscribers();
  }
}

function subscribeTaxonomyStore(listener: () => void): () => void {
  taxonomySubscribers.add(listener);

  if (taxonomySubscribers.size === 1) {
    if (!db) {
      taxonomySnapshot = { ...taxonomySnapshot, isLoading: false };
    } else if (auth) {
      if (auth.currentUser) {
        currentAuthUid = auth.currentUser.uid;
        attachTaxonomyFirestoreListeners();
      }
      activeAuthUnsub = onAuthStateChanged(auth, (user) => {
        const nextUid = user?.uid || null;
        if (!nextUid) {
          currentAuthUid = null;
          detachTaxonomyFirestoreListeners();
          taxonomySnapshot = { ...initialTaxonomySnapshot, isLoading: false };
          notifyTaxonomySubscribers();
          return;
        }
        if (nextUid !== currentAuthUid || activeFirestoreUnsubs.length === 0) {
          currentAuthUid = nextUid;
          attachTaxonomyFirestoreListeners();
        }
      });
    } else {
      attachTaxonomyFirestoreListeners();
    }
  }

  return () => {
    taxonomySubscribers.delete(listener);
    if (taxonomySubscribers.size === 0) {
      detachTaxonomyFirestoreListeners();
      if (activeAuthUnsub) {
        activeAuthUnsub();
        activeAuthUnsub = null;
      }
      currentAuthUid = null;
    }
  };
}

export function getSharedPricingCategoriesSnapshot(): any[] {
  return taxonomySnapshot.firestoreCategories;
}

export function getSharedPricingRulesSnapshot(): any[] {
  return taxonomySnapshot.firestoreRules;
}

/**
 * React Hook: Subscribes to shared Firestore taxonomy singleton in real-time
 * - Dedicated documents: /metadata/taxonomies, /config/pricing
 * - Dedicated collections: /scopes, /pricingCategories, /pricingRules
 */
export function useDynamicTaxonomy(externalRules?: any[]): DynamicTaxonomyState {
  const [storeState, setStoreState] = useState<TaxonomyStoreSnapshot>(taxonomySnapshot);

  useEffect(() => {
    const sync = () => setStoreState(taxonomySnapshot);
    sync();
    return subscribeTaxonomyStore(sync);
  }, []);

  const {
    dedicatedTaxonomyDoc,
    dedicatedConfigDoc,
    firestoreScopes,
    firestoreCategories,
    firestoreRules,
    isLoading
  } = storeState;

  const activeRules = useMemo(() => {
    if (firestoreRules.length > 0) return firestoreRules;
    if (externalRules && Array.isArray(externalRules) && externalRules.length > 0) return externalRules;
    return [];
  }, [firestoreRules, externalRules]);

  // Build Dynamic Scope Canonical Map and Array
  const { canonicalScopes, scopeCanonicalMap } = useMemo(() => {
    const map = new Map<string, string>(); // lowercase/normalized key -> exact canonical string

    const registerScope = (raw: any) => {
      if (!raw || typeof raw !== 'string') return;
      const trimmed = toCanonicalScopeDisplay(raw);
      if (!trimmed) return;

      // If compound scope, register individual tokens as well
      if (trimmed.includes('+')) {
        trimmed.split('+').forEach((part) => registerScope(part));
      }

      const lowerKey = trimmed.toLowerCase();
      const compKey = normalizeScopeForComparison(trimmed);
      const strippedKey = normalizeTokenKey(trimmed);

      if (!map.has(lowerKey)) {
        map.set(lowerKey, trimmed);
      }
      if (!map.has(compKey)) {
        map.set(compKey, trimmed);
      }
      if (!map.has(strippedKey)) {
        map.set(strippedKey, trimmed);
      }
    };

    // A. From /metadata/taxonomies dedicated document
    if (dedicatedTaxonomyDoc) {
      const scopes = dedicatedTaxonomyDoc.scopes || dedicatedTaxonomyDoc.scopeList || dedicatedTaxonomyDoc.taxonomy?.scopes;
      if (Array.isArray(scopes)) {
        scopes.forEach(registerScope);
      } else if (typeof scopes === 'object' && scopes !== null) {
        Object.values(scopes).forEach(registerScope);
      }
    }

    // B. From /config/pricing dedicated document
    if (dedicatedConfigDoc) {
      const scopes = dedicatedConfigDoc.scopes || dedicatedConfigDoc.scopeOfWork || dedicatedConfigDoc.scopeList;
      if (Array.isArray(scopes)) {
        scopes.forEach(registerScope);
      } else if (typeof scopes === 'object' && scopes !== null) {
        Object.values(scopes).forEach(registerScope);
      }
    }

    // C. From /scopes collection
    firestoreScopes.forEach((s) => {
      const val = s.name || s.scopeOfWork || s.scope || s.label || s.title || s.id;
      registerScope(val);
    });

    // D. From active rules in /pricingRules (derived dynamically)
    activeRules.forEach((r) => {
      const val = r.scopeOfWork || r.scope || r.scopeName || r.name;
      registerScope(val);
    });

    // Extract unique canonical scope names sorted alphabetically
    const uniqueValues = Array.from(new Set(map.values())).sort((a, b) => a.localeCompare(b));

    return {
      canonicalScopes: uniqueValues,
      scopeCanonicalMap: map
    };
  }, [dedicatedTaxonomyDoc, dedicatedConfigDoc, firestoreScopes, activeRules]);

  // Build Dynamic Category Canonical Map and Array
  const { canonicalCategories, categoryCanonicalMap } = useMemo(() => {
    const adminCanonicalList: string[] = [];

    // Helper to register official canonical entries defined in Admin Console
    const registerAdminCanonical = (raw: any) => {
      if (!raw || typeof raw !== 'string') return;
      const trimmed = raw.trim();
      if (!trimmed) return;
      if (!adminCanonicalList.some((existing) => normalizeCategoryKey(existing) === normalizeCategoryKey(trimmed))) {
        adminCanonicalList.push(trimmed);
      }
    };

    // A. From /metadata/taxonomies dedicated doc (Admin Console source of truth)
    if (dedicatedTaxonomyDoc) {
      const cats = dedicatedTaxonomyDoc.categories || dedicatedTaxonomyDoc.tiers || dedicatedTaxonomyDoc.pricingCategories;
      if (Array.isArray(cats)) cats.forEach(registerAdminCanonical);
    }

    // B. From /config/pricing dedicated doc (Admin Console config)
    if (dedicatedConfigDoc) {
      const cats = dedicatedConfigDoc.categories || dedicatedConfigDoc.tiers || dedicatedConfigDoc.pricingCategories;
      if (Array.isArray(cats)) cats.forEach(registerAdminCanonical);
    }

    // C. From /pricingCategories collection (Admin Console taxonomy)
    firestoreCategories.forEach((c) => {
      const val = c.name || c.category || c.tier || c.code || c.id;
      registerAdminCanonical(val);
    });

    const map = new Map<string, string>(); // normalizedKey -> exact canonical string

    // First, map all defined Admin Console canonical categories
    adminCanonicalList.forEach((cat) => {
      const normKey = normalizeCategoryKey(cat);
      if (!map.has(normKey)) {
        const canonical = resolveCanonicalCategory(cat);
        map.set(normKey, canonical);
      }
    });

    // Second, register unique categories present in active pricingRules
    // Grouping case-insensitive and typographical duplicates under the canonical entry
    activeRules.forEach((r) => {
      const val = r.category || r.pricingCategory || r.tier;
      if (val && typeof val === 'string' && val.trim()) {
        const normKey = normalizeCategoryKey(val);
        if (!map.has(normKey)) {
          // Resolve using canonical rules (e.g., merging T0 BHIMANI / TO Bhimani -> T0 Bhimani, T7K -> T7k)
          const canonical = resolveCanonicalCategory(val, adminCanonicalList);
          map.set(normKey, canonical);
        }
      }
    });

    const uniqueValues = Array.from(new Set(map.values())).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    );

    return {
      canonicalCategories: uniqueValues,
      categoryCanonicalMap: map
    };
  }, [dedicatedTaxonomyDoc, dedicatedConfigDoc, firestoreCategories, activeRules]);

  // Dynamic Sub-Services
  const canonicalSubServices = useMemo(() => {
    const set = new Set<string>();
    activeRules.forEach((r) => {
      const raw = r.subService || r.service || r.subServiceName;
      if (raw && typeof raw === 'string' && raw.trim()) {
        set.add(raw.trim());
      }
    });
    if (set.size === 0) {
      set.add('Standard');
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [activeRules]);

  // Memoized resolution helpers
  const resolveScope = useCallback(
    (raw: string) => resolveCompoundScope(raw, scopeCanonicalMap),
    [scopeCanonicalMap]
  );

  const resolveCategory = useCallback(
    (raw: string) => {
      const norm = normalizeCategoryKey(raw);
      return categoryCanonicalMap.get(norm) || resolveCanonicalCategory(raw, canonicalCategories);
    },
    [categoryCanonicalMap, canonicalCategories]
  );

  const getScopeBreakdownHelper = useCallback(
    (raw: string) => getCompoundScopeBreakdown(raw, scopeCanonicalMap),
    [scopeCanonicalMap]
  );

  return {
    canonicalScopes,
    canonicalCategories,
    canonicalSubServices,
    scopeCanonicalMap,
    categoryCanonicalMap,
    rules: activeRules,
    isLoading,
    resolveScope,
    resolveCategory,
    getScopeBreakdown: getScopeBreakdownHelper
  };
}
