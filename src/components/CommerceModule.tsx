'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  collection,
  addDoc,
  getDocs,
  serverTimestamp
} from 'firebase/firestore';
import { db } from '@/src/lib/firebase';
import {
  COLLECTIONS,
  CLIENT_FIELDS,
  PROJECT_FIELDS,
  CANONICAL_STATUS_LABELS,
  CanonicalModulePhase,
  PackagePlanDocument,
  formatCapacity,
  formatProjectSrNo,
  generateProjectCode,
  normalizeProjectStatus
} from '@/src/config/schema';
import {
  toCanonicalScopeKey,
  formatScopeDisplay,
  getEmployeeNameEnhanced,
  formatTwoPartName,
  resolveClientSalesName,
  findMatchingCapacityRow,
  calculateSlabCost,
  calculateCompoundPackagePrice,
  normalizeSubService,
  evaluateSubscriptionCoverage,
  isGSTIN,
  sanitizeGSTIN,
  sanitizePhone,
  formatCurrency,
  safeNumber,
  MONTH_OPTIONS
} from '@/src/lib/projectUtils';
import { sanitizeFirestorePayload } from '@/src/lib/firestoreSanitizer';
import { syncClientDirectoryRecord } from '@/src/lib/userService';
import {
  getTodayDateString,
  generateClientInitials,
  getStatusColor,
  normalizeScopeDeduplicationKey,
  isScopeVisibleInAdmin,
  parsePackageScopes,
  getProjectTimestampMillis,
  getProjectDisplayDate,
  filterAndDeduplicateDesigners,
  DesignerPerson
} from '@/src/lib/commerceUtils';
import {
  CANONICAL_DEFAULT_PACKAGE_PLANS,
  computeTotalAllowed,
  generatePlanDocId
} from '@/src/components/CommercialHub/PackagePlansMatrix';
import { resolveCanonicalCategory } from '@/src/lib/taxonomyService';
import { useDataCache } from '@/src/components/DataCacheContext';
import { useDebounce } from '@/src/hooks/useDebounce';
import SearchableSelect, { SearchableSelectOption } from '@/src/components/SearchableSelect';
import UpgradeProjectModal from '@/src/components/UpgradeProjectModal';
import {
  UserPlus,
  FolderPlus,
  FolderKanban,
  Search,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  ArrowUpRight,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  Loader2,
  Building2,
  Layers,
  Package,
  X
} from 'lucide-react';

export interface CommerceModuleProps {
  lockedEmail?: string;
  currentUser?: any;
  clients?: any[];
  projects?: any[];
  users?: any[];
  proposals?: any[];
  pricingRules?: any[];
}

type CommerceSubTab = 'register_client' | 'new_project' | 'my_projects';
type ProjectOwnershipScope = 'mine' | 'all';
type SortField = 'date' | 'client' | 'project' | 'capacity' | 'status';
type SortDirection = 'asc' | 'desc';

const PAGE_SIZE = 15;

const DEFAULT_SCOPE_SUGGESTIONS = [
  'Pre-Design',
  'Post-Design',
  'PVsyst',
  'CEI Layouts',
  'IFP Process',
  'Detailed Engineering',
  'As-Built Drawings',
  'SLD',
  'Bill of Materials',
  'GA Layout',
  'Pipe Calculation',
  'PE Stamping',
  'Interconnection Package'
];

const SUB_SERVICE_OPTIONS = ['Standard', 'Complex', 'Express', 'Residential', 'Commercial', 'Utility'];

function computeEstimatedCostFromRules(
  scopeText: string,
  capacityInKw: number,
  pricingCategory: string,
  subService: string,
  pricingRules: any[]
): number {
  if (!scopeText || capacityInKw <= 0 || !Array.isArray(pricingRules) || pricingRules.length === 0) {
    return 0;
  }

  const targetKey = normalizeScopeDeduplicationKey(scopeText);
  const normCat = String(pricingCategory || 'T1').toLowerCase().replace(/[^a-z0-9]/g, '');
  const normSub = normalizeSubService(subService);

  const scopeMatches = (ruleScope: any) =>
    normalizeScopeDeduplicationKey(String(ruleScope || '')) === targetKey;

  const catMatches = (ruleCat: any) =>
    String(ruleCat || '').toLowerCase().replace(/[^a-z0-9]/g, '') === normCat;

  const matchedRule =
    pricingRules.find((r: any) => {
      const rSub = normalizeSubService(r.subService || 'standard');
      return (
        catMatches(r.category || r.pricingCategory || r.tier) &&
        scopeMatches(r.scope || r.scopeOfWork || r.name) &&
        (rSub === normSub || rSub === 'standard')
      );
    }) ||
    pricingRules.find(
      (r: any) =>
        catMatches(r.category || r.pricingCategory || r.tier) &&
        scopeMatches(r.scope || r.scopeOfWork || r.name)
    ) ||
    pricingRules.find((r: any) => scopeMatches(r.scope || r.scopeOfWork || r.name));

  if (matchedRule) {
    const rows = matchedRule.capacityRows || matchedRule.slabs || matchedRule.rows;
    if (Array.isArray(rows) && rows.length > 0) {
      const row = findMatchingCapacityRow(rows, capacityInKw);
      if (row) {
        return Math.round(calculateSlabCost(row, capacityInKw) * 100) / 100;
      }
    }
    const rate = Number(
      matchedRule.ratePerKw ?? matchedRule.pricePerKw ?? matchedRule.basePrice ?? matchedRule.price ?? matchedRule.rate ?? 0
    );
    const pType = String(matchedRule.priceType || '').toLowerCase();
    const isPerKw =
      pType.includes('kw') || matchedRule.ratePerKw !== undefined || matchedRule.pricePerKw !== undefined;
    return Math.round((isPerKw ? rate * capacityInKw : rate) * 100) / 100;
  }

  if (scopeText.includes('+')) {
    return (
      Math.round(
        calculateCompoundPackagePrice(scopeText, capacityInKw, pricingCategory, subService, pricingRules) * 100
      ) / 100
    );
  }

  return 0;
}

export default function CommerceModule({
  lockedEmail = '',
  currentUser = null,
  clients = [],
  projects = [],
  users = [],
  proposals = [],
  pricingRules = []
}: CommerceModuleProps) {
  const {
    scopes: cachedScopes,
    packagePlans: cachedPackagePlans,
    employees: cachedEmployees
  } = useDataCache();
  const [fallbackStaffDirectory, setFallbackStaffDirectory] = useState<any[]>([]);

  const usersCount = Array.isArray(users) ? users.length : 0;
  const cachedEmployeesCount = Array.isArray(cachedEmployees) ? cachedEmployees.length : 0;
  useEffect(() => {
    if (!db || (usersCount > 1 && cachedEmployeesCount > 1)) return;
    let active = true;
    getDocs(collection(db, COLLECTIONS.STAFF_DIRECTORY))
      .then((snap) => {
        if (!active) return;
        const rows = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((d: any) => {
            const st = String(d?.status || '').toLowerCase().trim();
            return st !== 'inactive' && st !== 'disabled' && d?.active !== false;
          });
        setFallbackStaffDirectory(rows);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [usersCount, cachedEmployeesCount]);

  const availablePackages = useMemo<PackagePlanDocument[]>(() => {
    if (cachedPackagePlans && cachedPackagePlans.length > 0) {
      return cachedPackagePlans.filter((p) => p.status !== 'inactive');
    }
    return CANONICAL_DEFAULT_PACKAGE_PLANS.filter((p) => p.status !== 'inactive');
  }, [cachedPackagePlans]);

  // Sub-tab & toast state
  const [activeSubTab, setActiveSubTab] = useState<CommerceSubTab>('my_projects');
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);

  const showToast = useCallback((text: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ text, type });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  // Identity & Role resolution
  const activeEmail = useMemo(() => {
    return String(
      lockedEmail ||
        currentUser?.email ||
        currentUser?.officialWorkEmail ||
        currentUser?.workEmail ||
        ''
    )
      .trim()
      .toLowerCase();
  }, [lockedEmail, currentUser]);

  const activeUserName = useMemo(() => {
    if (currentUser?.name || currentUser?.displayName) {
      return String(currentUser.name || currentUser.displayName).trim();
    }
    if (activeEmail) {
      const resolved = getEmployeeNameEnhanced(activeEmail, users);
      if (resolved && resolved !== 'Unassigned' && resolved !== activeEmail) {
        return resolved;
      }
    }
    return activeEmail || 'Team Member';
  }, [currentUser, activeEmail, users]);

  const userRole = useMemo(() => {
    const direct = String(
      currentUser?.role || currentUser?.assignedRole || currentUser?.systemRole || ''
    )
      .trim()
      .toLowerCase();
    if (direct) return direct;
    if (activeEmail) {
      const matched = (users || []).find((u) => {
        const em = String(u?.email || u?.officialWorkEmail || u?.workEmail || '')
          .trim()
          .toLowerCase();
        return em === activeEmail;
      });
      if (matched) {
        return String(matched.role || matched.assignedRole || matched.systemRole || 'employee')
          .trim()
          .toLowerCase();
      }
    }
    return 'employee';
  }, [currentUser, activeEmail, users]);

  const isOwnerOrAdmin = useMemo(() => {
    return (
      userRole === 'owner' ||
      userRole === 'admin' ||
      userRole === 'super_admin' ||
      userRole === 'superadmin' ||
      Boolean(currentUser?.isPartner)
    );
  }, [userRole, currentUser]);

  // Shared derived catalogs (zero extra Firestore reads)
  const availableTiers = useMemo<string[]>(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const register = (raw?: string) => {
      if (!raw || !String(raw).trim()) return;
      const canonical = resolveCanonicalCategory(raw, list) || String(raw).trim();
      const key = canonical.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (key && !seen.has(key)) {
        seen.add(key);
        list.push(canonical);
      }
    };
    (pricingRules || []).forEach((r) => register(r?.category || r?.pricingCategory || r?.tier));
    (proposals || []).forEach((p) => register(p?.pricingCategory || p?.category));
    if (list.length === 0) return ['T1', 'T2', 'T3', 'T4'];
    return list.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  }, [pricingRules, proposals]);

  const availableScopesList = useMemo<string[]>(() => {
    const seen = new Set<string>();
    const result: string[] = [];
    const register = (raw: string) => {
      const display = formatScopeDisplay(raw);
      if (!display || display.includes('+')) return;
      const key = normalizeScopeDeduplicationKey(display);
      if (key && !seen.has(key)) {
        seen.add(key);
        result.push(display);
      }
    };

    (cachedScopes || []).forEach((s: any) => {
      if (!isScopeVisibleInAdmin(s)) return;
      const label = typeof s === 'string' ? s : s?.name || s?.label || s?.scopeOfWork || s?.scope || '';
      if (label) register(String(label));
    });

    if (result.length === 0) {
      DEFAULT_SCOPE_SUGGESTIONS.forEach(register);
    }

    return result;
  }, [cachedScopes]);

  const activeDesigners = useMemo<DesignerPerson[]>(() => {
    const directorySource = [
      ...(Array.isArray(users) ? users : []),
      ...(Array.isArray(cachedEmployees) ? cachedEmployees : []),
      ...fallbackStaffDirectory
    ];
    return filterAndDeduplicateDesigners(directorySource, { includeOwners: true });
  }, [users, cachedEmployees, fallbackStaffDirectory]);

  const designerOptions = useMemo<SearchableSelectOption[]>(() => {
    return activeDesigners.map((d) => ({
      value: d.email,
      label: d.name,
      subLabel: d.role || d.department,
      badge: d.isOwner ? 'Partner' : undefined
    }));
  }, [activeDesigners]);

  const proposalOptions = useMemo<SearchableSelectOption[]>(() => {
    return (proposals || []).map((p) => {
      const pNo = String(p.proposalNumber || p.id || '');
      const tier = p.pricingCategory || p.category || '';
      return {
        value: pNo,
        label: pNo,
        subLabel: p.clientName || p.title || undefined,
        badge: tier ? String(tier) : undefined
      };
    });
  }, [proposals]);

  // Current user email & name aliases for strict salesperson ownership matching
  const currentUserAliases = useMemo(() => {
    const emailSet = new Set<string>();
    const nameSet = new Set<string>();
    const addEmail = (val: unknown) => {
      const clean = String(val || '').trim().toLowerCase();
      if (clean && clean.includes('@')) emailSet.add(clean);
    };
    const addName = (val: unknown) => {
      const clean = String(val || '').trim().toLowerCase();
      if (clean && !clean.includes('@')) nameSet.add(clean);
    };

    addEmail(activeEmail);
    addEmail(lockedEmail);
    if (currentUser && typeof currentUser === 'object') {
      addEmail(currentUser.email);
      addEmail(currentUser.officialWorkEmail);
      addEmail(currentUser.workEmail);
      addEmail(currentUser.officialEmail);
      addEmail(currentUser.personalEmail);
      addEmail(currentUser.personalEmailAddress);
      addEmail(currentUser.authEmail);
      addName(currentUser.name);
      addName(currentUser.displayName);
      addName(currentUser.fullName);
      addName(currentUser.employeeName);
    }
    addName(activeUserName);

    // Include aliases from matching user record in /employees or /users
    (users || []).forEach((u) => {
      if (!u) return;
      const uEmails = [
        u.email,
        u.officialWorkEmail,
        u.workEmail,
        u.officialEmail,
        u.personalEmail,
        u.personalEmailAddress,
        u.authEmail
      ]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean);
      if (uEmails.some((em) => emailSet.has(em))) {
        uEmails.forEach(addEmail);
        addName(u.name);
        addName(u.displayName);
        addName(u.fullName);
        addName(u.employeeName);
      }
    });

    return { emailSet, nameSet };
  }, [activeEmail, lockedEmail, currentUser, activeUserName, users]);

  const isClientOwnedByCurrentUser = useCallback(
    (c: any): boolean => {
      if (!c) return false;
      const { emailSet, nameSet } = currentUserAliases;
      if (emailSet.size === 0 && nameSet.size === 0) return false;

      const emailCandidates = [
        c.salesPersonEmail,
        c.salesEmail,
        c.assignedSales,
        c.registeredBy,
        c.registeredByEmail,
        c.createdBy,
        c.createdByEmail
      ];
      for (const raw of emailCandidates) {
        const clean = String(raw || '').trim().toLowerCase();
        if (clean && emailSet.has(clean)) return true;
      }

      const nameCandidates = [
        c.salesPerson,
        c.salesPersonName,
        c.assignedSales,
        c.registeredBy
      ];
      for (const raw of nameCandidates) {
        const clean = String(raw || '').trim().toLowerCase();
        if (clean && nameSet.has(clean)) return true;
      }

      return false;
    },
    [currentUserAliases]
  );

  // Active/approved clients visible based on role:
  // - Owners / Admins: ALL active/approved clients across the company
  // - Sales Employees: ONLY clients registered by or assigned to the logged-in user
  const visibleApprovedClients = useMemo<any[]>(() => {
    const blockedStatuses = new Set([
      'pending_approval',
      'pending',
      'rejected',
      'inactive',
      'disabled',
      'deleted',
      'archived'
    ]);
    return (clients || []).filter((c) => {
      if (!c || !(c.companyName || c.name)) return false;
      if (c.active === false) return false;
      const status = String(c.status || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
      if (status && blockedStatuses.has(status)) return false;
      if (isOwnerOrAdmin) return true;
      return isClientOwnedByCurrentUser(c);
    });
  }, [clients, isOwnerOrAdmin, isClientOwnedByCurrentUser]);

  // Registered Clients table search state
  const [registeredClientSearch, setRegisteredClientSearch] = useState('');
  const debouncedRegisteredClientSearch = useDebounce(registeredClientSearch, 200);
  const effectiveRegisteredClientSearch =
    registeredClientSearch.trim() === '' ? '' : debouncedRegisteredClientSearch;

  const filteredRegisteredClients = useMemo<any[]>(() => {
    const q = effectiveRegisteredClientSearch.trim().toLowerCase();
    const list = visibleApprovedClients.slice().sort((a, b) => {
      const nameA = String(a.companyName || a.name || '').trim();
      const nameB = String(b.companyName || b.name || '').trim();
      return nameA.localeCompare(nameB);
    });
    if (!q) return list;
    return list.filter((c) => {
      const rawSales = c.salesPersonName || c.salesPerson || c.salesPersonEmail || c.registeredBy || '';
      const resolvedSales = resolveClientSalesName(rawSales, users);
      const haystack = [
        c.companyName,
        c.name,
        c.contactPerson,
        c.city,
        c.gstin,
        c.clientEmail,
        c.email,
        c.contactNumber,
        c.phone,
        c.pricingCategory,
        c.salesPersonEmail,
        c.salesPersonName,
        c.salesPerson,
        resolvedSales
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [visibleApprovedClients, effectiveRegisteredClientSearch, users]);

  const clientOptions = useMemo<SearchableSelectOption[]>(() => {
    return visibleApprovedClients
      .map((c) => {
        const company = String(c.companyName || c.name || '').trim();
        return {
          value: String(c.id || company),
          label: company,
          subLabel: c.city ? String(c.city) : undefined,
          badge: c.commercialModel === 'FIXED_PACKAGE' ? 'PKG' : c.pricingCategory || undefined
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [visibleApprovedClients]);

  // Combined searchable Scope of Work / Package options from /scopes, /packages, and /pricingRules
  const scopeAndPackageOptions = useMemo<SearchableSelectOption[]>(() => {
    const seen = new Set<string>();
    const singleOpts: SearchableSelectOption[] = [];
    const packageOpts: SearchableSelectOption[] = [];

    const buildDedupeKey = (label: string, isPackageSource = false): string => {
      const parts = parsePackageScopes(label);
      if (parts.length <= 1) {
        const base = normalizeScopeDeduplicationKey(parts[0] || label);
        return isPackageSource ? `pkg-single:${base}` : `single:${base}`;
      }
      return `multi:${parts
        .map((p) => normalizeScopeDeduplicationKey(p) || p.toLowerCase())
        .sort()
        .join('+')}`;
    };

    const register = (rawLabel: unknown, source: 'scope' | 'package' | 'rule') => {
      const raw = String(rawLabel || '').trim();
      if (!raw) return;
      const parsed = parsePackageScopes(raw);
      if (parsed.length === 0) return;

      const isMulti = parsed.length > 1;
      const displayLabel = isMulti
        ? parsed.map((p) => formatScopeDisplay(p)).join(' + ')
        : formatScopeDisplay(parsed[0]);
      if (!displayLabel) return;

      const key = buildDedupeKey(displayLabel, false);
      if (seen.has(key)) return;
      seen.add(key);

      if (isMulti) {
        packageOpts.push({
          value: displayLabel,
          label: displayLabel,
          subLabel: parsed.map((p) => formatScopeDisplay(p)).join(' · '),
          badge: 'Package',
          group: 'Packages'
        });
      } else {
        singleOpts.push({
          value: displayLabel,
          label: displayLabel,
          subLabel: source === 'package' ? 'Active Retainer Scope' : undefined,
          group: 'Scopes'
        });
      }
    };

    // 1. Active /scopes
    (cachedScopes || []).forEach((s: any) => {
      if (!isScopeVisibleInAdmin(s)) return;
      const label = typeof s === 'string' ? s : s?.name || s?.label || s?.scopeOfWork || s?.scope || '';
      if (label) register(label, 'scope');
    });

    // 2. Active /packages
    availablePackages.forEach((pkg) => {
      if (pkg?.scope) register(pkg.scope, 'package');
    });

    // 3. Active /pricingRules
    (pricingRules || []).forEach((rule: any) => {
      if (!rule || rule.active === false) return;
      const status = String(rule.status || '').trim().toLowerCase();
      if (status === 'inactive' || status === 'archived' || status === 'deleted') return;
      const label = rule.scope || rule.scopeOfWork || rule.name || '';
      if (label) register(label, 'rule');
    });

    if (singleOpts.length === 0 && packageOpts.length === 0) {
      DEFAULT_SCOPE_SUGGESTIONS.forEach((s) => register(s, 'scope'));
    }

    singleOpts.sort((a, b) => a.label.localeCompare(b.label));
    packageOpts.sort((a, b) => a.label.localeCompare(b.label));

    return [...singleOpts, ...packageOpts];
  }, [cachedScopes, availablePackages, pricingRules]);

  // ============================================================================
  // SUB-TAB 1: REGISTER CLIENT STATE & VALIDATION (NATIVE REACT)
  // ============================================================================
  const [cCompanyName, setCCompanyName] = useState('');
  const [cContactPerson, setCContactPerson] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cPhone, setCPhone] = useState('');
  const [cCity, setCCity] = useState('');
  const [cPincode, setCPincode] = useState('');
  const [cGstin, setCGstin] = useState('');
  const [cBillingAddress, setCBillingAddress] = useState('');
  const [cProposalNumber, setCProposalNumber] = useState('');
  const [cCommercialModel, setCCommercialModel] = useState<'PER_KW' | 'FIXED_PACKAGE'>('PER_KW');
  const [cPricingCategory, setCPricingCategory] = useState('T1');
  const [cSelectedPackageId, setCSelectedPackageId] = useState('');
  const [cPkgScope, setCPkgScope] = useState('Pre-Design');
  const [cPkgPpm, setCPkgPpm] = useState<number>(100);
  const [cPkgDuration, setCPkgDuration] = useState<number>(3);
  const [cPkgBonus, setCPkgBonus] = useState<number>(10);
  const [cPkgPrice, setCPkgPrice] = useState<number>(135000);
  const [cPkgStartDate, setCPkgStartDate] = useState<string>(() => getTodayDateString());
  const [cFallbackTier, setCFallbackTier] = useState('T1');
  const [cErrors, setCErrors] = useState<Record<string, string>>({});
  const [cSaving, setCSaving] = useState(false);

  const cTotalAllowed = useMemo(() => {
    return computeTotalAllowed(cPkgPpm, cPkgDuration, cPkgBonus);
  }, [cPkgPpm, cPkgDuration, cPkgBonus]);

  const cComputedEndDate = useMemo(() => {
    if (!cPkgStartDate) return '';
    const d = new Date(cPkgStartDate);
    if (isNaN(d.getTime())) return '';
    d.setMonth(d.getMonth() + Number(cPkgDuration || 1));
    return d.toISOString().split('T')[0];
  }, [cPkgStartDate, cPkgDuration]);

  const handlePackageTemplateSelect = (pkgId: string) => {
    setCSelectedPackageId(pkgId);
    const matched = availablePackages.find((p) => p.id === pkgId);
    if (matched) {
      setCPkgScope(matched.scope || 'Pre-Design');
      setCPkgPpm(matched.projectsPerMonth);
      setCPkgDuration(matched.durationMonths);
      setCPkgBonus(matched.bonusProjects);
      setCPkgPrice(matched.upfrontPrice);
    }
  };

  const handleProposalChange = (propVal: string) => {
    setCProposalNumber(propVal);
    if (!propVal) return;
    const match = (proposals || []).find((p) => String(p.proposalNumber || p.id) === propVal);
    const tier = match?.pricingCategory || match?.category;
    if (tier) {
      const canonical = resolveCanonicalCategory(String(tier), availableTiers) || String(tier);
      setCPricingCategory(canonical);
      setCFallbackTier(canonical);
    }
  };

  const duplicateClientMatch = useMemo(() => {
    const cleanName = cCompanyName.trim().toLowerCase();
    const cleanGstin = sanitizeGSTIN(cGstin);
    if (!cleanName && !cleanGstin) return null;

    return (clients || []).find((c) => {
      if (!c) return false;
      const existingName = String(c.companyName || c.name || '').trim().toLowerCase();
      const existingGstin = sanitizeGSTIN(c.gstin);
      if (cleanName && existingName === cleanName) return true;
      if (cleanGstin && cleanGstin.length === 15 && existingGstin === cleanGstin) return true;
      return false;
    });
  }, [clients, cCompanyName, cGstin]);

  const handleRegisterClientSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const nextErrors: Record<string, string> = {};

    if (!cCompanyName.trim()) {
      nextErrors.companyName = 'Company / Client Name is required.';
    }
    if (!cContactPerson.trim()) {
      nextErrors.contactPerson = 'Contact Person is required.';
    }
    const cleanPhone = sanitizePhone(cPhone);
    if (!cleanPhone || cleanPhone.length < 10) {
      nextErrors.contactNumber = 'Valid 10+ digit contact number is required.';
    }
    if (cEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cEmail.trim())) {
      nextErrors.clientEmail = 'Enter a valid email address.';
    }
    const cleanGstin = sanitizeGSTIN(cGstin);
    if (cGstin.trim() && !isGSTIN(cleanGstin)) {
      nextErrors.gstin = 'Invalid 15-character GSTIN format.';
    }
    if (cGstin.trim() && !cBillingAddress.trim()) {
      nextErrors.billingAddress = 'Billing Address is required when GSTIN is provided.';
    }
    if (cPincode.trim() && !/^\d{6}$/.test(cPincode.trim())) {
      nextErrors.pincode = 'Pincode must be 6 digits.';
    }
    if (duplicateClientMatch) {
      nextErrors.companyName = `Client "${duplicateClientMatch.companyName || duplicateClientMatch.name}" already exists.`;
    }

    if (Object.keys(nextErrors).length > 0) {
      setCErrors(nextErrors);
      showToast('Please fix highlighted client registration errors.', 'error');
      return;
    }

    if (!db) {
      showToast('Database connection is unavailable.', 'error');
      return;
    }

    setCSaving(true);
    try {
      const cleanEmail = cEmail.trim().toLowerCase();
      const chosenTier =
        cCommercialModel === 'FIXED_PACKAGE'
          ? cFallbackTier || availableTiers[0] || 'T1'
          : cPricingCategory || availableTiers[0] || 'T1';
      const nowIso = new Date().toISOString();
      const initialStatus = isOwnerOrAdmin ? 'approved' : 'pending_approval';

      const clientPayload: Record<string, any> = {
        [CLIENT_FIELDS.COMPANY_NAME]: cCompanyName.trim(),
        name: cCompanyName.trim(),
        [CLIENT_FIELDS.CONTACT_PERSON]: cContactPerson.trim(),
        [CLIENT_FIELDS.EMAIL]: cleanEmail,
        [CLIENT_FIELDS.CLIENT_EMAIL]: cleanEmail,
        [CLIENT_FIELDS.PHONE]: cleanPhone,
        [CLIENT_FIELDS.CONTACT_NUMBER]: cleanPhone,
        [CLIENT_FIELDS.CITY]: cCity.trim(),
        [CLIENT_FIELDS.PINCODE]: cPincode.trim(),
        [CLIENT_FIELDS.GSTIN]: cleanGstin,
        [CLIENT_FIELDS.BILLING_ADDRESS]: cBillingAddress.trim(),
        address: cBillingAddress.trim(),
        [CLIENT_FIELDS.PROPOSAL_NUMBER]: cProposalNumber.trim(),
        [CLIENT_FIELDS.PRICING_CATEGORY]: chosenTier,
        commercialModel: cCommercialModel,
        [CLIENT_FIELDS.SALES_PERSON_EMAIL]: activeEmail,
        salesPersonName: activeUserName,
        [CLIENT_FIELDS.STATUS]: initialStatus,
        [CLIENT_FIELDS.CREATED_AT]: nowIso,
        createdBy: activeEmail || activeUserName,
        updatedAt: serverTimestamp(),
        pricingCategoryHistory: [
          {
            tier: chosenTier,
            effectiveFrom: getTodayDateString(),
            effectiveTo: null,
            reason: 'Commerce Client Registration',
            updatedBy: activeEmail || activeUserName
          }
        ]
      };

      if (cCommercialModel === 'FIXED_PACKAGE') {
        const planDocId = cSelectedPackageId || generatePlanDocId(cPkgScope, cPkgPpm, cPkgDuration);
        clientPayload.subscriptionPlan = {
          planId: planDocId,
          planName: `${cPkgScope} ${cPkgDuration}M Retainer`,
          scopeCovered: cPkgScope,
          projectsPerMonth: Number(cPkgPpm) || 0,
          durationMonths: Number(cPkgDuration) || 1,
          bonusProjects: Number(cPkgBonus) || 0,
          totalAllowedProjects: cTotalAllowed,
          upfrontPrice: Number(cPkgPrice) || 0,
          effectiveCostPerProject:
            cTotalAllowed > 0 ? Math.round((Number(cPkgPrice) / cTotalAllowed) * 100) / 100 : 0,
          startDate: cPkgStartDate,
          endDate: cComputedEndDate,
          fallbackTier: chosenTier,
          active: true
        };
      }

      const sanitized = sanitizeFirestorePayload(clientPayload);
      const docRef = await addDoc(collection(db, COLLECTIONS.CLIENTS), sanitized);
      void syncClientDirectoryRecord(db, docRef.id, { ...sanitized, id: docRef.id });

      try {
        await addDoc(
          collection(db, COLLECTIONS.AUDIT_LOGS),
          sanitizeFirestorePayload({
            action: 'CLIENT_REGISTERED_COMMERCE',
            target: docRef.id,
            actor: activeEmail || activeUserName,
            details: {
              companyName: cCompanyName.trim(),
              commercialModel: cCommercialModel,
              pricingCategory: chosenTier,
              status: initialStatus
            },
            timestamp: nowIso
          })
        );
      } catch (auditErr) {
        console.warn('[CommerceModule] Client audit log warning:', auditErr);
      }

      showToast(
        isOwnerOrAdmin
          ? `Client "${cCompanyName.trim()}" registered and approved.`
          : `Client "${cCompanyName.trim()}" submitted for Executive Approval.`,
        'success'
      );

      // Reset registration form
      setCCompanyName('');
      setCContactPerson('');
      setCEmail('');
      setCPhone('');
      setCCity('');
      setCPincode('');
      setCGstin('');
      setCBillingAddress('');
      setCProposalNumber('');
      setCErrors({});
    } catch (err: any) {
      console.error('[CommerceModule] Register client error:', err);
      showToast(err?.message || 'Could not register client.', 'error');
    } finally {
      setCSaving(false);
    }
  };

  // ============================================================================
  // SUB-TAB 2: NEW PROJECT STATE, MULTI-SCOPE DESIGNER ALLOCATION & DUPLICATE GUARD
  // ============================================================================
  const [pClientId, setPClientId] = useState('');
  const [pProjectName, setPProjectName] = useState('');
  const [pCapacity, setPCapacity] = useState('');
  const [pCapacityUnit, setPCapacityUnit] = useState<'KW' | 'MW'>('KW');
  const [pProjectDate, setPProjectDate] = useState<string>(() => getTodayDateString());
  const [pLocation, setPLocation] = useState('Gujarat');
  const [pSubService, setPSubService] = useState('Standard');
  const [pSelectedScopeValue, setPSelectedScopeValue] = useState('');
  const [pScopeDesigners, setPScopeDesigners] = useState<Record<string, string>>({});
  const [pConfirmDuplicate, setPConfirmDuplicate] = useState(false);
  const [pErrors, setPErrors] = useState<Record<string, string>>({});
  const [pSaving, setPSaving] = useState(false);

  const pSelectedScopes = useMemo<string[]>(() => {
    return parsePackageScopes(pSelectedScopeValue);
  }, [pSelectedScopeValue]);

  const selectedClientObj = useMemo(() => {
    if (!pClientId) return null;
    return (
      visibleApprovedClients.find(
        (c) => String(c.id || c.companyName || c.name) === String(pClientId)
      ) || null
    );
  }, [visibleApprovedClients, pClientId]);

  const handleSelectProjectClient = (clientVal: string) => {
    setPClientId(clientVal);
    setPConfirmDuplicate(false);
    setPErrors((prev) => ({ ...prev, clientId: '' }));
    const matched = visibleApprovedClients.find(
      (c) => String(c.id || c.companyName || c.name) === String(clientVal)
    );
    if (matched) {
      if (matched.city) setPLocation(String(matched.city));
    }
  };

  const getSubServicesForScopes = useCallback(
    (scopeNames: string[]): string[] => {
      const subSet = new Set<string>(['Standard']);
      let foundCustom = false;
      const scopeList = Array.isArray(cachedScopes) ? cachedScopes : [];

      for (const scName of scopeNames) {
        const targetKey = normalizeScopeDeduplicationKey(scName);
        if (!targetKey) continue;
        const matched = scopeList.find((s: any) => {
          const sLabel =
            typeof s === 'string' ? s : s?.name || s?.label || s?.scopeOfWork || s?.scope || '';
          return normalizeScopeDeduplicationKey(sLabel) === targetKey;
        });
        if (matched && Array.isArray(matched.subServices) && matched.subServices.length > 0) {
          foundCustom = true;
          matched.subServices.forEach((sub: any) => {
            const clean = String(sub || '').trim();
            if (clean) subSet.add(clean);
          });
        }
      }

      if (foundCustom) {
        return Array.from(subSet);
      }
      return SUB_SERVICE_OPTIONS;
    },
    [cachedScopes]
  );

  const availableSubServices = useMemo<string[]>(() => {
    return getSubServicesForScopes(pSelectedScopes);
  }, [getSubServicesForScopes, pSelectedScopes]);

  const handleScopePackageChange = (val: string) => {
    setPSelectedScopeValue(val);
    setPConfirmDuplicate(false);
    setPErrors((prev) => ({ ...prev, scopes: '', designers: '' }));
    const parsed = parsePackageScopes(val);
    const nextSubs = getSubServicesForScopes(parsed);
    if (!nextSubs.includes(pSubService)) {
      setPSubService('Standard');
    }
    if (parsed.length > 0 && activeDesigners.length > 0) {
      setPScopeDesigners((prev) => {
        const next = { ...prev };
        parsed.forEach((sc) => {
          const cKey = toCanonicalScopeKey(sc);
          if (!next[cKey]) {
            next[cKey] = activeDesigners[0].email;
          }
        });
        return next;
      });
    }
  };

  const pCombinedScopeString = useMemo(() => {
    return pSelectedScopes.join(' + ');
  }, [pSelectedScopes]);

  const pCapacityKw = useMemo(() => {
    const num = Number(pCapacity);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return pCapacityUnit === 'MW' ? num * 1000 : num;
  }, [pCapacity, pCapacityUnit]);

  const pEffectiveTier = useMemo(() => {
    return String(selectedClientObj?.pricingCategory || 'T1');
  }, [selectedClientObj]);

  const pEstimatedCost = useMemo(() => {
    return computeEstimatedCostFromRules(
      pCombinedScopeString,
      pCapacityKw,
      pEffectiveTier,
      pSubService,
      pricingRules
    );
  }, [pCombinedScopeString, pCapacityKw, pEffectiveTier, pSubService, pricingRules]);

  const pSubscriptionStatus = useMemo(() => {
    if (!selectedClientObj || selectedClientObj.commercialModel !== 'FIXED_PACKAGE') return null;
    const clientProjectsCount = (projects || []).filter(
      (pr) =>
        pr.clientId === selectedClientObj.id ||
        String(pr.clientName || '').toLowerCase() ===
          String(selectedClientObj.companyName || selectedClientObj.name || '').toLowerCase()
    ).length;
    return evaluateSubscriptionCoverage(
      selectedClientObj,
      { scopeOfWork: pCombinedScopeString, projectDate: pProjectDate },
      clientProjectsCount
    );
  }, [selectedClientObj, projects, pCombinedScopeString, pProjectDate]);

  const previewProjectCode = useMemo(() => {
    const clientLabel = selectedClientObj?.companyName || selectedClientObj?.name || 'SOL';
    const nextSequence = (projects || []).length + 1;
    return generateProjectCode(clientLabel, nextSequence, pProjectDate);
  }, [selectedClientObj, projects, pProjectDate]);

  // Duplicate Project Detection (same client + matching project name, or same client + capacity + scope)
  const potentialDuplicates = useMemo(() => {
    if (!selectedClientObj) return [];
    const targetClientId = String(selectedClientObj.id || '').trim();
    const targetClientName = String(selectedClientObj.companyName || selectedClientObj.name || '')
      .trim()
      .toLowerCase();
    const cleanProjName = pProjectName.trim().toLowerCase();
    const targetScopeKey = normalizeScopeDeduplicationKey(pCombinedScopeString);

    return (projects || []).filter((pr) => {
      if (!pr) return false;
      const sameClient =
        (targetClientId && pr.clientId === targetClientId) ||
        (targetClientName && String(pr.clientName || '').trim().toLowerCase() === targetClientName);
      if (!sameClient) return false;

      const existingName = String(pr.projectName || pr.name || '').trim().toLowerCase();
      if (cleanProjName && existingName && existingName === cleanProjName) {
        return true;
      }

      if (pCapacityKw > 0 && targetScopeKey) {
        const existingCap = safeNumber(pr.plantCapacity ?? pr.systemCapacity ?? pr.capacity, 0);
        const existingUnit = String(pr.capacityUnit || 'KW').toUpperCase() === 'MW' ? 1000 : 1;
        const existingKw = existingCap * existingUnit;
        const existingScopeKey = normalizeScopeDeduplicationKey(pr.scopeOfWork || pr.scope || '');
        if (Math.abs(existingKw - pCapacityKw) < 0.01 && existingScopeKey === targetScopeKey) {
          return true;
        }
      }

      return false;
    });
  }, [selectedClientObj, projects, pProjectName, pCapacityKw, pCombinedScopeString]);

  // (Scope selection is now handled via searchable dropdown `handleScopePackageChange`)

  const applyDesignerToAllSelectedScopes = (designerEmail: string) => {
    if (!designerEmail) return;
    setPScopeDesigners((prev) => {
      const next = { ...prev };
      pSelectedScopes.forEach((sc) => {
        next[toCanonicalScopeKey(sc)] = designerEmail;
      });
      return next;
    });
  };

  const handleCreateProjectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const nextErrors: Record<string, string> = {};

    if (!selectedClientObj) {
      nextErrors.clientId = 'Please select a client.';
    }
    if (!pProjectName.trim()) {
      nextErrors.projectName = 'Project / Site Name is required.';
    }
    const numCap = Number(pCapacity);
    if (!Number.isFinite(numCap) || numCap <= 0) {
      nextErrors.capacity = 'Enter a valid plant capacity greater than 0.';
    }
    if (pSelectedScopes.length === 0) {
      nextErrors.scopes = 'Select at least one engineering scope.';
    }
    if (activeDesigners.length > 0) {
      const unassignedScope = pSelectedScopes.find((sc) => {
        const cKey = toCanonicalScopeKey(sc);
        return !pScopeDesigners[cKey];
      });
      if (unassignedScope) {
        nextErrors.designers = `Assign a designer for "${unassignedScope}".`;
      }
    }
    if (potentialDuplicates.length > 0 && !pConfirmDuplicate) {
      nextErrors.duplicate = 'Potential duplicate detected. Confirm checkbox below to proceed.';
    }

    if (Object.keys(nextErrors).length > 0) {
      setPErrors(nextErrors);
      showToast('Please complete all required project fields.', 'error');
      return;
    }

    if (!db || !selectedClientObj) {
      showToast('Database connection is unavailable.', 'error');
      return;
    }

    setPSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const clientName = String(selectedClientObj.companyName || selectedClientObj.name || 'Client').trim();
      const assignedScopesMap: Record<string, string> = {};
      const modulesList: CanonicalModulePhase[] = [];

      pSelectedScopes.forEach((sc) => {
        const cKey = toCanonicalScopeKey(sc);
        const email = String(pScopeDesigners[cKey] || activeDesigners[0]?.email || '')
          .trim()
          .toLowerCase();
        const designerObj = activeDesigners.find((d) => d.email.toLowerCase() === email);
        assignedScopesMap[cKey] = email;
        modulesList.push({
          phaseKey: cKey,
          phaseName: sc,
          status: 'not_started',
          assignedDesignerEmail: email,
          assignedDesignerName: designerObj?.name || email,
          startedAt: null,
          completedAt: null
        });
      });

      const primaryModule = modulesList[0];
      const primaryDesignerEmail = primaryModule?.assignedDesignerEmail || '';
      const primaryDesignerName = primaryModule?.assignedDesignerName || '';

      const projectPayload: Record<string, any> = {
        [PROJECT_FIELDS.PROJECT_NUMBER]: previewProjectCode,
        [PROJECT_FIELDS.SR_NUMBER]: previewProjectCode,
        [PROJECT_FIELDS.SR_NO]: previewProjectCode,
        [PROJECT_FIELDS.PROJECT_NAME]: pProjectName.trim(),
        [PROJECT_FIELDS.CLIENT_ID]: selectedClientObj.id || '',
        [PROJECT_FIELDS.CLIENT_NAME]: clientName,
        client: clientName,
        [PROJECT_FIELDS.SCOPE_OF_WORK]: pCombinedScopeString,
        scope: pCombinedScopeString,
        [PROJECT_FIELDS.SUB_SERVICE]: pSubService || 'Standard',
        [PROJECT_FIELDS.PLANT_CAPACITY]: numCap,
        systemCapacity: numCap,
        capacity: numCap,
        [PROJECT_FIELDS.CAPACITY_UNIT]: pCapacityUnit,
        [PROJECT_FIELDS.LOCATION]: pLocation.trim() || 'Gujarat',
        [PROJECT_FIELDS.PROJECT_DATE]: pProjectDate,
        [PROJECT_FIELDS.DATE]: pProjectDate,
        [PROJECT_FIELDS.ASSIGNED_SCOPES]: assignedScopesMap,
        [PROJECT_FIELDS.MODULES]: modulesList,
        [PROJECT_FIELDS.DESIGNER_EMAIL]: primaryDesignerEmail,
        [PROJECT_FIELDS.DESIGNER_NAME]: primaryDesignerName,
        assignedDesigner: primaryDesignerName,
        [PROJECT_FIELDS.SALES_PERSON_EMAIL]:
          selectedClientObj.salesPersonEmail || activeEmail,
        [PROJECT_FIELDS.SALES_PERSON]:
          selectedClientObj.salesPersonName || activeUserName,
        [PROJECT_FIELDS.SALES_PERSON_NAME]:
          selectedClientObj.salesPersonName || activeUserName,
        [PROJECT_FIELDS.PRICING_CATEGORY]: pEffectiveTier,
        [PROJECT_FIELDS.STATUS]: 'not_started',
        [PROJECT_FIELDS.PAYMENT_STATUS]: 'UNPAID',
        ...(isOwnerOrAdmin
          ? {
              calculatedCost: pEstimatedCost,
              finalCost: pEstimatedCost,
              cost: pEstimatedCost,
              amount: pEstimatedCost,
              totalCost: pEstimatedCost,
              price: pEstimatedCost
            }
          : {}),
        [PROJECT_FIELDS.UPGRADE_HISTORY]: [],
        createdBy: activeEmail || activeUserName,
        [PROJECT_FIELDS.CREATED_AT]: nowIso,
        [PROJECT_FIELDS.UPDATED_AT]: serverTimestamp()
      };

      const sanitized = sanitizeFirestorePayload(projectPayload);
      const docRef = await addDoc(collection(db, COLLECTIONS.PROJECTS), sanitized);

      try {
        await addDoc(
          collection(db, COLLECTIONS.AUDIT_LOGS),
          sanitizeFirestorePayload({
            action: 'PROJECT_CREATED_COMMERCE',
            target: docRef.id,
            actor: activeEmail || activeUserName,
            details: {
              projectNumber: previewProjectCode,
              projectName: pProjectName.trim(),
              clientName,
              scopeOfWork: pCombinedScopeString,
              capacity: `${numCap} ${pCapacityUnit}`
            },
            timestamp: nowIso
          })
        );
      } catch (auditErr) {
        console.warn('[CommerceModule] Project audit log warning:', auditErr);
      }

      showToast(`Project ${previewProjectCode} created successfully.`, 'success');
      setPProjectName('');
      setPCapacity('');
      setPSelectedScopeValue('');
      setPScopeDesigners({});
      setPConfirmDuplicate(false);
      setPErrors({});
      setActiveSubTab('my_projects');
    } catch (err: any) {
      console.error('[CommerceModule] Create project error:', err);
      showToast(err?.message || 'Could not create project.', 'error');
    } finally {
      setPSaving(false);
    }
  };

  // ============================================================================
  // SUB-TAB 3: MY PROJECTS (SEARCH, FILTERS, SORTING, 15/PAGE, TOGGLE, UPGRADE)
  // ============================================================================
  const [ownershipScope, setOwnershipScope] = useState<ProjectOwnershipScope>(
    isOwnerOrAdmin ? 'all' : 'mine'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebounce(searchQuery, 200);
  const effectiveSearch = searchQuery.trim() === '' ? '' : debouncedSearch;

  const [statusFilter, setStatusFilter] = useState('');
  const [clientFilter, setClientFilter] = useState('');
  const [scopeFilter, setScopeFilter] = useState('');
  const [monthFilter, setMonthFilter] = useState('all');
  const [yearFilter, setYearFilter] = useState('all');

  const [sortField, setSortField] = useState<SortField>('date');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [currentPage, setCurrentPage] = useState(1);

  const [upgradeModalProject, setUpgradeModalProject] = useState<any | null>(null);

  // Set of client IDs / names owned by the current salesperson
  const myClientIds = useMemo(() => {
    const ids = new Set<string>();
    const names = new Set<string>();
    (clients || []).forEach((c) => {
      if (isClientOwnedByCurrentUser(c)) {
        if (c.id) ids.add(String(c.id));
        const cn = String(c.companyName || c.name || '').trim().toLowerCase();
        if (cn) names.add(cn);
      }
    });
    return { ids, names };
  }, [clients, isClientOwnedByCurrentUser]);

  const scopeBaseProjects = useMemo(() => {
    const effectiveMode = isOwnerOrAdmin ? ownershipScope : 'mine';
    if (effectiveMode === 'all' || !activeEmail) {
      return projects || [];
    }
    return (projects || []).filter((p) => {
      if (!p) return false;
      const salesEm = String(p.salesPersonEmail || '').trim().toLowerCase();
      const createdEm = String(p.createdBy || '').trim().toLowerCase();
      if (salesEm === activeEmail || createdEm === activeEmail) return true;
      if (p.clientId && myClientIds.ids.has(String(p.clientId))) return true;
      const cn = String(p.clientName || p.client || '').trim().toLowerCase();
      if (cn && myClientIds.names.has(cn)) return true;
      return false;
    });
  }, [projects, isOwnerOrAdmin, ownershipScope, activeEmail, myClientIds]);

  const availableYears = useMemo(() => {
    const yrs = new Set<string>();
    (projects || []).forEach((p) => {
      const ms = getProjectTimestampMillis(p);
      if (ms > 0) {
        yrs.add(String(new Date(ms).getFullYear()));
      }
    });
    return Array.from(yrs).sort((a, b) => Number(b) - Number(a));
  }, [projects]);

  const filterClientOptions = useMemo<SearchableSelectOption[]>(() => {
    const seen = new Set<string>();
    const opts: SearchableSelectOption[] = [];
    scopeBaseProjects.forEach((p) => {
      const name = String(p.clientName || p.client || '').trim();
      if (!name) return;
      const key = name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        opts.push({ value: name, label: name });
      }
    });
    return opts.sort((a, b) => a.label.localeCompare(b.label));
  }, [scopeBaseProjects]);

  const filterScopeOptions = useMemo<SearchableSelectOption[]>(() => {
    return availableScopesList.map((sc) => ({ value: sc, label: sc }));
  }, [availableScopesList]);

  const filteredAndSortedProjects = useMemo(() => {
    const q = effectiveSearch.trim().toLowerCase();

    const filtered = scopeBaseProjects.filter((p) => {
      if (statusFilter) {
        const norm = normalizeProjectStatus(p.status);
        if (norm !== statusFilter) return false;
      }

      if (clientFilter) {
        const cn = String(p.clientName || p.client || '').trim().toLowerCase();
        if (cn !== clientFilter.toLowerCase()) return false;
      }

      if (scopeFilter) {
        const targetKey = normalizeScopeDeduplicationKey(scopeFilter);
        const rawScope = String(p.scopeOfWork || p.scope || '');
        const parts = rawScope.split('+').map((s) => normalizeScopeDeduplicationKey(s));
        if (!parts.includes(targetKey) && normalizeScopeDeduplicationKey(rawScope) !== targetKey) {
          return false;
        }
      }

      if (monthFilter !== 'all' || yearFilter !== 'all') {
        const ms = getProjectTimestampMillis(p);
        if (ms <= 0) return false;
        const d = new Date(ms);
        if (monthFilter !== 'all' && String(d.getMonth()) !== monthFilter) return false;
        if (yearFilter !== 'all' && String(d.getFullYear()) !== yearFilter) return false;
      }

      if (q) {
        const srNo = formatProjectSrNo(p).toLowerCase();
        const name = String(p.projectName || p.name || '').toLowerCase();
        const client = String(p.clientName || p.client || '').toLowerCase();
        const scope = String(p.scopeOfWork || p.scope || '').toLowerCase();
        const loc = String(p.location || '').toLowerCase();
        const des = getEmployeeNameEnhanced(p.designerEmail, users).toLowerCase();
        if (
          !srNo.includes(q) &&
          !name.includes(q) &&
          !client.includes(q) &&
          !scope.includes(q) &&
          !loc.includes(q) &&
          !des.includes(q)
        ) {
          return false;
        }
      }

      return true;
    });

    const sorted = [...filtered].sort((a, b) => {
      let cmp = 0;
      if (sortField === 'date') {
        cmp = getProjectTimestampMillis(a) - getProjectTimestampMillis(b);
      } else if (sortField === 'client') {
        cmp = String(a.clientName || '').localeCompare(String(b.clientName || ''));
      } else if (sortField === 'project') {
        cmp = String(a.projectName || '').localeCompare(String(b.projectName || ''));
      } else if (sortField === 'capacity') {
        const capA =
          safeNumber(a.plantCapacity ?? a.capacity, 0) *
          (String(a.capacityUnit || 'KW').toUpperCase() === 'MW' ? 1000 : 1);
        const capB =
          safeNumber(b.plantCapacity ?? b.capacity, 0) *
          (String(b.capacityUnit || 'KW').toUpperCase() === 'MW' ? 1000 : 1);
        cmp = capA - capB;
      } else if (sortField === 'status') {
        cmp = normalizeProjectStatus(a.status).localeCompare(normalizeProjectStatus(b.status));
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });

    return sorted;
  }, [
    scopeBaseProjects,
    effectiveSearch,
    statusFilter,
    clientFilter,
    scopeFilter,
    monthFilter,
    yearFilter,
    sortField,
    sortDir,
    users
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredAndSortedProjects.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedProjects = useMemo(() => {
    const startIdx = (safePage - 1) * PAGE_SIZE;
    return filteredAndSortedProjects.slice(startIdx, startIdx + PAGE_SIZE);
  }, [filteredAndSortedProjects, safePage]);

  // Reset pagination when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [effectiveSearch, statusFilter, clientFilter, scopeFilter, monthFilter, yearFilter, ownershipScope]);

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'date' || field === 'capacity' ? 'desc' : 'asc');
    }
  };

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return <ArrowUpDown className="w-3 h-3 opacity-40" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-[#D4AF37]" />
    ) : (
      <ArrowDown className="w-3 h-3 text-[#D4AF37]" />
    );
  };

  const resetProjectFilters = () => {
    setSearchQuery('');
    setStatusFilter('');
    setClientFilter('');
    setScopeFilter('');
    setMonthFilter('all');
    setYearFilter('all');
  };

  const resolveProjectDesignerLabel = (project: any): string => {
    const scopeEmails =
      project?.assignedScopes && typeof project.assignedScopes === 'object'
        ? Array.from(
            new Set(
              Object.values(project.assignedScopes)
                .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
                .map((v) => v.trim().toLowerCase())
            )
          )
        : [];

    const primaryEmail = project?.designerEmail || scopeEmails[0] || '';
    const rawName = project?.designerName || getEmployeeNameEnhanced(primaryEmail, users);
    const resolved =
      rawName && rawName !== 'Unassigned' && !rawName.includes('@')
        ? formatTwoPartName(rawName)
        : primaryEmail
          ? formatTwoPartName(getEmployeeNameEnhanced(primaryEmail, users))
          : 'Unassigned';

    if (scopeEmails.length > 1) {
      return `${resolved} +${scopeEmails.length - 1}`;
    }
    return resolved || 'Unassigned';
  };

  return (
    <div className="w-full max-w-none space-y-6">
      {/* Header & Sub-Tab Navigation */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-gray-200 dark:border-[#242424]">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white tracking-tight">
            Commerce & Sales Operations
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Client onboarding, multi-scope project creation, and active deal upgrades
          </p>
        </div>

        {/* 3 Sub-Tabs */}
        <div className="flex flex-wrap items-center gap-2 p-1.5 rounded-xl bg-gray-100 dark:bg-[#171717] border border-gray-200 dark:border-[#262626]">
          <button
            type="button"
            onClick={() => setActiveSubTab('register_client')}
            className={`px-5 py-2.5 rounded-lg text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              activeSubTab === 'register_client'
                ? 'bg-[#D4AF37] text-black shadow-xs'
                : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
            }`}
          >
            <UserPlus className="w-4 h-4" />
            <span>Register Client</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('new_project')}
            className={`px-5 py-2.5 rounded-lg text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              activeSubTab === 'new_project'
                ? 'bg-[#D4AF37] text-black shadow-xs'
                : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
            }`}
          >
            <FolderPlus className="w-4 h-4" />
            <span>New Project</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('my_projects')}
            className={`px-5 py-2.5 rounded-lg text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              activeSubTab === 'my_projects'
                ? 'bg-[#D4AF37] text-black shadow-xs'
                : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
            }`}
          >
            <FolderKanban className="w-4 h-4" />
            <span className="tabular-nums">My Projects ({scopeBaseProjects.length})</span>
          </button>
        </div>
      </div>

      {/* Inline Toast Feedback */}
      {toast && (
        <div
          className={`px-4 py-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
            toast.type === 'error'
              ? 'bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-300'
              : toast.type === 'info'
                ? 'bg-sky-500/10 border-sky-500/30 text-sky-700 dark:text-sky-300'
                : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="p-1 rounded hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ====================================================================== */}
      {/* SUB-TAB 1: REGISTER CLIENT                                             */}
      {/* ====================================================================== */}
      {activeSubTab === 'register_client' && (
        <div className="space-y-6">
        <form
          onSubmit={handleRegisterClientSubmit}
          className="w-full max-w-none bg-white dark:bg-[#141414] border border-gray-200 dark:border-[#262626] rounded-2xl p-6 sm:p-8 space-y-8"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-5 border-b border-gray-200 dark:border-[#242424]">
            <div className="flex items-center gap-3">
              <Building2 className="w-6 h-6 text-[#D4AF37]" />
              <div>
                <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                  Enterprise Client Registration & KYC
                </h2>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {isOwnerOrAdmin
                    ? 'Direct approved registration with pricing tier or retainer assignment'
                    : 'New client submissions enter the Executive Approval queue'}
                </p>
              </div>
            </div>
            <div className="text-sm text-gray-500 dark:text-gray-400">
              Sales Lead: <span className="font-semibold text-gray-900 dark:text-gray-200">{activeUserName}</span>
            </div>
          </div>

          {duplicateClientMatch && (
            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-sm flex items-center gap-2.5">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <span>
                Existing client match found: <strong>{duplicateClientMatch.companyName || duplicateClientMatch.name}</strong>
                {duplicateClientMatch.gstin ? ` (GSTIN: ${duplicateClientMatch.gstin})` : ''}.
              </span>
            </div>
          )}

          {/* KYC Identity Grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 sm:gap-6 text-sm">
            <div>
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                Company / Client Name *
              </label>
              <input
                type="text"
                value={cCompanyName}
                onChange={(e) => {
                  setCCompanyName(e.target.value);
                  setCErrors((prev) => ({ ...prev, companyName: '' }));
                }}
                placeholder="e.g., SunGrid Energy Pvt Ltd"
                className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
              />
              {cErrors.companyName && <p className="text-rose-500 text-xs mt-1.5">{cErrors.companyName}</p>}
            </div>

            <div>
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                Primary Contact Person *
              </label>
              <input
                type="text"
                value={cContactPerson}
                onChange={(e) => {
                  setCContactPerson(e.target.value);
                  setCErrors((prev) => ({ ...prev, contactPerson: '' }));
                }}
                placeholder="e.g., Rajesh Patel"
                className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
              />
              {cErrors.contactPerson && <p className="text-rose-500 text-xs mt-1.5">{cErrors.contactPerson}</p>}
            </div>

            <div>
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                Contact Number *
              </label>
              <input
                type="tel"
                value={cPhone}
                onChange={(e) => {
                  setCPhone(e.target.value);
                  setCErrors((prev) => ({ ...prev, contactNumber: '' }));
                }}
                placeholder="10-digit mobile number"
                className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white tabular-nums focus:outline-none focus:border-[#D4AF37]"
              />
              {cErrors.contactNumber && <p className="text-rose-500 text-xs mt-1.5">{cErrors.contactNumber}</p>}
            </div>

            <div>
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                Client Email
              </label>
              <input
                type="email"
                value={cEmail}
                onChange={(e) => {
                  setCEmail(e.target.value);
                  setCErrors((prev) => ({ ...prev, clientEmail: '' }));
                }}
                placeholder="contact@clientdomain.com"
                className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
              />
              {cErrors.clientEmail && <p className="text-rose-500 text-xs mt-1.5">{cErrors.clientEmail}</p>}
            </div>

            <div>
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                City
              </label>
              <input
                type="text"
                value={cCity}
                onChange={(e) => setCCity(e.target.value)}
                placeholder="e.g., Ahmedabad"
                className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            <div>
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                Pincode
              </label>
              <input
                type="text"
                maxLength={6}
                value={cPincode}
                onChange={(e) => {
                  setCPincode(e.target.value.replace(/\D/g, ''));
                  setCErrors((prev) => ({ ...prev, pincode: '' }));
                }}
                placeholder="6-digit PIN"
                className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white tabular-nums focus:outline-none focus:border-[#D4AF37]"
              />
              {cErrors.pincode && <p className="text-rose-500 text-xs mt-1.5">{cErrors.pincode}</p>}
            </div>

            <div>
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                GSTIN <span className="font-normal text-gray-400">(optional)</span>
              </label>
              <input
                type="text"
                maxLength={15}
                value={cGstin}
                onChange={(e) => {
                  const next = e.target.value.toUpperCase();
                  setCGstin(next);
                  setCErrors((prev) => ({
                    ...prev,
                    gstin: '',
                    ...(next.trim() ? {} : { billingAddress: '' })
                  }));
                }}
                placeholder="24ABCDE1234F1Z5"
                className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white font-mono uppercase focus:outline-none focus:border-[#D4AF37]"
              />
              {cErrors.gstin && <p className="text-rose-500 text-xs mt-1.5">{cErrors.gstin}</p>}
            </div>

            <div className="md:col-span-2">
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                Linked Proposal
              </label>
              <SearchableSelect
                clearable
                options={proposalOptions}
                value={cProposalNumber}
                onChange={handleProposalChange}
                placeholder="Select proposal (optional)..."
                searchPlaceholder="Search proposals..."
                triggerClassName="!py-3 !px-4 !text-sm !min-h-[46px]"
              />
            </div>

            <div className="md:col-span-3">
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                Billing Address{' '}
                {cGstin.trim() ? (
                  <span className="text-rose-500">*</span>
                ) : (
                  <span className="font-normal text-gray-400">(required if GSTIN is filled)</span>
                )}
              </label>
              <input
                type="text"
                value={cBillingAddress}
                onChange={(e) => {
                  setCBillingAddress(e.target.value);
                  setCErrors((prev) => ({ ...prev, billingAddress: '' }));
                }}
                placeholder="Registered office / GST billing address"
                className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
              />
              {cErrors.billingAddress && (
                <p className="text-rose-500 text-xs mt-1.5">{cErrors.billingAddress}</p>
              )}
            </div>
          </div>

          {/* Commercial Model Engine */}
          <div className="pt-6 border-t border-gray-200 dark:border-[#242424] space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-gray-900 dark:text-white">
                  Commercial Agreement Model
                </h3>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Choose standard per-kW tier billing or a fixed-quota project retainer package
                </p>
              </div>
              <div className="inline-flex p-1.5 rounded-xl bg-gray-100 dark:bg-[#1B1B1B] border border-gray-200 dark:border-[#2D2D2D]">
                <button
                  type="button"
                  onClick={() => setCCommercialModel('PER_KW')}
                  className={`px-5 py-2.5 rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                    cCommercialModel === 'PER_KW'
                      ? 'bg-[#D4AF37] text-black'
                      : 'text-gray-600 dark:text-gray-300'
                  }`}
                >
                  Standard Per-kW
                </button>
                <button
                  type="button"
                  onClick={() => setCCommercialModel('FIXED_PACKAGE')}
                  className={`px-5 py-2.5 rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                    cCommercialModel === 'FIXED_PACKAGE'
                      ? 'bg-[#D4AF37] text-black'
                      : 'text-gray-600 dark:text-gray-300'
                  }`}
                >
                  Fixed Project Package
                </button>
              </div>
            </div>

            {cCommercialModel === 'PER_KW' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 sm:gap-6 text-sm">
                <div>
                  <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Pricing Category / Tier
                  </label>
                  <SearchableSelect
                    options={availableTiers.map((t) => ({ value: t, label: t }))}
                    value={cPricingCategory}
                    onChange={setCPricingCategory}
                    triggerClassName="!py-3 !px-4 !text-sm !min-h-[46px]"
                  />
                </div>
              </div>
            ) : (
              <div className="p-5 sm:p-6 rounded-xl bg-gray-50 dark:bg-[#191919] border border-gray-200 dark:border-[#2B2B2B] space-y-5 text-sm">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-5 sm:gap-6">
                  <div className="md:col-span-2">
                    <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                      Package Template (from /packages)
                    </label>
                    <SearchableSelect
                      clearable
                      options={availablePackages.map((pkg) => ({
                        value: pkg.id,
                        label: `${pkg.scope} · ${pkg.projectsPerMonth} PPM · ${pkg.durationMonths}M`,
                        subLabel: `Quota: ${pkg.totalAllowedProjects} projects (${pkg.bonusProjects} bonus)`,
                        badge: formatCurrency(pkg.upfrontPrice)
                      }))}
                      value={cSelectedPackageId}
                      onChange={handlePackageTemplateSelect}
                      placeholder="Select preset package or customize below..."
                      triggerClassName="!py-3 !px-4 !text-sm !min-h-[46px]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                      Fallback Tier (Over-Quota)
                    </label>
                    <SearchableSelect
                      options={availableTiers.map((t) => ({ value: t, label: t }))}
                      value={cFallbackTier}
                      onChange={setCFallbackTier}
                      triggerClassName="!py-3 !px-4 !text-sm !min-h-[46px]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-6 gap-5 sm:gap-6">
                  <div className="col-span-2">
                    <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                      Covered Scope
                    </label>
                    <SearchableSelect
                      options={availableScopesList.map((s) => ({ value: s, label: s }))}
                      value={cPkgScope}
                      onChange={setCPkgScope}
                      triggerClassName="!py-3 !px-4 !text-sm !min-h-[46px]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                      Projects / Mo
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={cPkgPpm}
                      onChange={(e) => setCPkgPpm(Number(e.target.value) || 0)}
                      className="w-full px-4 py-3 text-sm rounded-xl bg-white dark:bg-[#141414] border border-gray-300 dark:border-[#303030] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                      Months
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={cPkgDuration}
                      onChange={(e) => setCPkgDuration(Number(e.target.value) || 1)}
                      className="w-full px-4 py-3 text-sm rounded-xl bg-white dark:bg-[#141414] border border-gray-300 dark:border-[#303030] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                      Bonus
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={cPkgBonus}
                      onChange={(e) => setCPkgBonus(Number(e.target.value) || 0)}
                      className="w-full px-4 py-3 text-sm rounded-xl bg-white dark:bg-[#141414] border border-gray-300 dark:border-[#303030] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                      Upfront (₹)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={cPkgPrice}
                      onChange={(e) => setCPkgPrice(Number(e.target.value) || 0)}
                      className="w-full px-4 py-3 text-sm rounded-xl bg-white dark:bg-[#141414] border border-gray-300 dark:border-[#303030] tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 sm:gap-6 items-center pt-1">
                  <div>
                    <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                      Retainer Start Date
                    </label>
                    <input
                      type="date"
                      value={cPkgStartDate}
                      onChange={(e) => setCPkgStartDate(e.target.value)}
                      className="w-full px-4 py-3 text-sm rounded-xl bg-white dark:bg-[#141414] border border-gray-300 dark:border-[#303030] tabular-nums"
                    />
                  </div>
                  <div className="sm:col-span-2 flex flex-wrap items-center gap-4 text-sm text-gray-600 dark:text-gray-300 tabular-nums pt-4 sm:pt-0">
                    <span className="inline-flex items-center gap-1.5">
                      <Package className="w-4 h-4 text-[#D4AF37]" />
                      Total Quota: <strong className="text-gray-900 dark:text-white">{cTotalAllowed}</strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      End Date: <strong className="text-gray-900 dark:text-white">{cComputedEndDate || '—'}</strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Eff. Rate:{' '}
                      <strong className="text-[#D4AF37]">
                        {cTotalAllowed > 0 ? formatCurrency(Math.round(cPkgPrice / cTotalAllowed)) : '₹0'}/proj
                      </strong>
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={cSaving}
              className="px-6 py-3 rounded-xl text-sm font-bold bg-[#D4AF37] hover:bg-[#c5a028] text-black transition-colors disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer"
            >
              {cSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
              <span>{cSaving ? 'Registering Client...' : 'Register Client'}</span>
            </button>
          </div>
        </form>

        {/* Registered Clients Table (Role-Filtered) */}
        <div className="w-full max-w-none bg-white dark:bg-[#141414] border border-gray-200 dark:border-[#262626] rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-gray-200 dark:border-[#242424]">
            <div>
              <h3 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <span>Registered Clients</span>
                <span className="text-sm font-semibold text-[#D4AF37] tabular-nums">
                  ({filteredRegisteredClients.length})
                </span>
              </h3>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
                {isOwnerOrAdmin
                  ? 'All active and approved clients across the company'
                  : 'Active and approved clients registered by or assigned to you'}
              </p>
            </div>
            <div className="relative w-full sm:w-80">
              <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={registeredClientSearch}
                onChange={(e) => setRegisteredClientSearch(e.target.value)}
                placeholder={
                  isOwnerOrAdmin
                    ? 'Search all clients by name, city, GSTIN...'
                    : 'Search your clients by name, city, GSTIN...'
                }
                className="w-full pl-10 pr-8 py-2.5 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
              />
              {registeredClientSearch && (
                <button
                  type="button"
                  onClick={() => setRegisteredClientSearch('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 dark:hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto -mx-2 px-2">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-gray-200 dark:border-[#262626] text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                  <th className="py-3 px-4">Company / Client</th>
                  <th className="py-3 px-4">Contact</th>
                  <th className="py-3 px-4">City</th>
                  <th className="py-3 px-4">Model / Tier</th>
                  <th className="py-3 px-4">Sales Person</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-[#222222]">
                {filteredRegisteredClients.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="py-10 px-4 text-center text-sm text-gray-500 dark:text-gray-400"
                    >
                      {effectiveRegisteredClientSearch
                        ? 'No registered clients match your search.'
                        : isOwnerOrAdmin
                        ? 'No active or approved clients found.'
                        : 'No active or approved clients are assigned to you yet.'}
                    </td>
                  </tr>
                ) : (
                  filteredRegisteredClients.map((client) => {
                    const companyName = String(client.companyName || client.name || '—').trim();
                    const contactName = String(client.contactPerson || '—').trim();
                    const contactSub = String(
                      client.clientEmail || client.email || client.contactNumber || client.phone || ''
                    ).trim();
                    const city = String(client.city || '—').trim();
                    const isFixedPackage = client.commercialModel === 'FIXED_PACKAGE';
                    const tierLabel = isFixedPackage
                      ? 'Package Retainer'
                      : String(client.pricingCategory || 'Standard').trim();
                    const rawSales =
                      client.salesPersonName ||
                      client.salesPerson ||
                      client.salesPersonEmail ||
                      client.registeredByEmail ||
                      client.registeredBy ||
                      '';
                    const resolvedSales = resolveClientSalesName(rawSales, users);
                    const salesDisplay =
                      resolvedSales && resolvedSales !== '—'
                        ? resolvedSales
                        : String(client.salesPersonName || client.salesPersonEmail || '—').trim() || '—';
                    const statusRaw = String(client.status || 'approved').trim();
                    const statusLabel = statusRaw
                      .replace(/[_-]+/g, ' ')
                      .replace(/\b\w/g, (ch) => ch.toUpperCase());

                    return (
                      <tr
                        key={String(client.id || companyName)}
                        className="hover:bg-gray-50 dark:hover:bg-[#191919] transition-colors"
                      >
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-gray-900 dark:text-white">
                            {companyName}
                          </div>
                          {client.gstin && (
                            <div className="text-xs text-gray-500 dark:text-gray-400 tabular-nums mt-0.5">
                              GSTIN: {client.gstin}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="text-gray-800 dark:text-gray-200">{contactName}</div>
                          {contactSub && (
                            <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                              {contactSub}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-gray-700 dark:text-gray-300">{city}</td>
                        <td className="py-3.5 px-4">
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-semibold border ${
                              isFixedPackage
                                ? 'bg-[#D4AF37]/10 text-[#D4AF37] border-[#D4AF37]/30'
                                : 'bg-gray-100 dark:bg-[#222222] text-gray-700 dark:text-gray-300 border-gray-200 dark:border-[#333333]'
                            }`}
                          >
                            {tierLabel}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-gray-700 dark:text-gray-300">
                          {salesDisplay}
                        </td>
                        <td className="py-3.5 px-4">
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-semibold border ${getStatusColor(statusRaw)}`}
                          >
                            {statusLabel}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
        </div>
      )}

      {/* ====================================================================== */}
      {/* SUB-TAB 2: NEW PROJECT ENTRY                                           */}
      {/* ====================================================================== */}
      {activeSubTab === 'new_project' && (
        <form
          onSubmit={handleCreateProjectSubmit}
          className="w-full max-w-none bg-white dark:bg-[#141414] border border-gray-200 dark:border-[#262626] rounded-2xl p-6 sm:p-8 space-y-8"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-5 border-b border-gray-200 dark:border-[#242424]">
            <div className="flex items-center gap-3">
              <FolderPlus className="w-6 h-6 text-[#D4AF37]" />
              <div>
                <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                  New Project Entry & Multi-Scope Allocation
                </h2>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Select an approved client, choose a scope or package, and allocate designers per scope
                </p>
              </div>
            </div>
            <div className="text-sm font-mono font-bold text-[#D4AF37] tabular-nums">
              SR Preview: {previewProjectCode}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 sm:gap-6 text-sm">
            <div className="md:col-span-2">
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                Client *
              </label>
              <SearchableSelect
                options={clientOptions}
                value={pClientId}
                onChange={handleSelectProjectClient}
                placeholder={
                  isOwnerOrAdmin
                    ? 'Select an approved client...'
                    : 'Select your approved client...'
                }
                searchPlaceholder={
                  isOwnerOrAdmin
                    ? 'Search all company clients by name, city, tier...'
                    : 'Search your clients by name, city, tier...'
                }
                emptyText={
                  isOwnerOrAdmin
                    ? 'No approved clients found'
                    : 'No approved clients assigned to you yet'
                }
                triggerClassName="!py-3 !px-4 !text-sm !min-h-[46px]"
              />
              {pErrors.clientId && <p className="text-rose-500 text-xs mt-1.5">{pErrors.clientId}</p>}
            </div>

            <div>
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                Project Date *
              </label>
              <input
                type="date"
                value={pProjectDate}
                onChange={(e) => setPProjectDate(e.target.value)}
                className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white tabular-nums focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                Project / Site Title *
              </label>
              <input
                type="text"
                value={pProjectName}
                onChange={(e) => {
                  setPProjectName(e.target.value);
                  setPConfirmDuplicate(false);
                  setPErrors((prev) => ({ ...prev, projectName: '' }));
                }}
                placeholder="e.g., Horizon Textiles 450 kW Rooftop"
                className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
              />
              {pErrors.projectName && <p className="text-rose-500 text-xs mt-1.5">{pErrors.projectName}</p>}
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Capacity *
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={pCapacity}
                  onChange={(e) => {
                    setPCapacity(e.target.value);
                    setPConfirmDuplicate(false);
                    setPErrors((prev) => ({ ...prev, capacity: '' }));
                  }}
                  placeholder="e.g., 100"
                  className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white tabular-nums focus:outline-none focus:border-[#D4AF37]"
                />
                {pErrors.capacity && <p className="text-rose-500 text-xs mt-1.5">{pErrors.capacity}</p>}
              </div>
              <div>
                <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Unit
                </label>
                <SearchableSelect
                  options={[
                    { value: 'KW', label: 'kW' },
                    { value: 'MW', label: 'MW' }
                  ]}
                  value={pCapacityUnit}
                  onChange={(v) => setPCapacityUnit(v === 'MW' ? 'MW' : 'KW')}
                  triggerClassName="!py-3 !px-3 !text-sm !min-h-[46px]"
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                Location
              </label>
              <input
                type="text"
                value={pLocation}
                onChange={(e) => setPLocation(e.target.value)}
                placeholder="City / State"
                className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                Sub-Service
              </label>
              <SearchableSelect
                options={availableSubServices.map((s) => ({ value: s, label: s }))}
                value={pSubService}
                onChange={setPSubService}
                triggerClassName="!py-3 !px-4 !text-sm !min-h-[46px]"
              />
            </div>
          </div>

          {/* Scope of Work / Package Dropdown & Per-Scope Designer Allocation */}
          <div className="space-y-5 pt-6 border-t border-gray-200 dark:border-[#242424] text-sm">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 sm:gap-6 items-end">
              <div className="md:col-span-2">
                <label className="font-semibold text-gray-800 dark:text-gray-200 flex items-center gap-2 mb-1.5">
                  <Layers className="w-4 h-4 text-[#D4AF37]" />
                  <span>Scope of Work / Package *</span>
                </label>
                <SearchableSelect
                  clearable
                  options={scopeAndPackageOptions}
                  value={pSelectedScopeValue}
                  onChange={handleScopePackageChange}
                  placeholder="Select scope or multi-scope package..."
                  searchPlaceholder="Search scopes or packages (e.g., Pre-Design + PVsyst)..."
                  emptyText="No active scopes or packages found"
                  triggerClassName="!py-3 !px-4 !text-sm !min-h-[46px]"
                />
                {pErrors.scopes && <p className="text-rose-500 text-xs mt-1.5">{pErrors.scopes}</p>}
              </div>
              <div className="text-sm text-gray-500 dark:text-gray-400 pb-3">
                Parsed Scopes:{' '}
                <strong className="text-gray-900 dark:text-white">
                  {pSelectedScopes.length > 0 ? pSelectedScopes.join(' + ') : 'None selected'}
                </strong>
              </div>
            </div>

            {/* Per-Scope Designer Allocation */}
            {pSelectedScopes.length > 0 && (
              <div className="p-5 sm:p-6 rounded-xl bg-gray-50 dark:bg-[#191919] border border-gray-200 dark:border-[#2B2B2B] space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                    Per-Scope Designer Allocation ({pSelectedScopes.length})
                  </div>
                  {pSelectedScopes.length > 1 && designerOptions.length > 0 && (
                    <div className="flex items-center gap-2.5">
                      <span className="text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap">
                        Apply to all:
                      </span>
                      <div className="w-60">
                        <SearchableSelect
                          options={designerOptions}
                          value=""
                          onChange={applyDesignerToAllSelectedScopes}
                          placeholder="Quick-assign all..."
                          triggerClassName="!py-2.5 !px-3.5 !text-sm !min-h-[42px]"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-3">
                  {pSelectedScopes.map((scopeName) => {
                    const cKey = toCanonicalScopeKey(scopeName);
                    return (
                      <div key={cKey} className="grid grid-cols-1 sm:grid-cols-5 gap-3 sm:gap-4 items-center">
                        <div className="sm:col-span-2 text-sm font-medium text-gray-700 dark:text-gray-200">
                          {scopeName}
                        </div>
                        <div className="sm:col-span-3">
                          <SearchableSelect
                            options={designerOptions}
                            value={pScopeDesigners[cKey] || ''}
                            onChange={(val) => {
                              setPScopeDesigners((prev) => ({ ...prev, [cKey]: val }));
                              setPErrors((prev) => ({ ...prev, designers: '' }));
                            }}
                            placeholder="Assign designer..."
                            searchPlaceholder="Search active designers..."
                            triggerClassName="!py-2.5 !px-4 !text-sm !min-h-[44px]"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
                {pErrors.designers && <p className="text-rose-500 text-xs">{pErrors.designers}</p>}
              </div>
            )}
          </div>

          {/* Duplicate Project Warning */}
          {potentialDuplicates.length > 0 && (
            <div className="p-5 rounded-xl bg-amber-500/10 border border-amber-500/40 space-y-2.5 text-sm">
              <div className="flex items-center gap-2 font-bold text-amber-700 dark:text-amber-300">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <span>
                  Potential Duplicate Project Detected ({potentialDuplicates.length})
                </span>
              </div>
              <div className="space-y-1.5 text-amber-800 dark:text-amber-200">
                {potentialDuplicates.slice(0, 3).map((dup) => (
                  <div key={dup.id || dup.projectNumber} className="flex flex-wrap items-center gap-2 tabular-nums">
                    <span className="font-mono font-semibold">{formatProjectSrNo(dup)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{dup.projectName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatCapacity(dup.plantCapacity ?? dup.capacity, dup.capacityUnit)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatScopeDisplay(dup.scopeOfWork || dup.scope)}</span>
                  </div>
                ))}
              </div>
              <label className="inline-flex items-center gap-2.5 pt-1 font-semibold text-amber-900 dark:text-amber-100 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pConfirmDuplicate}
                  onChange={(e) => {
                    setPConfirmDuplicate(e.target.checked);
                    setPErrors((prev) => ({ ...prev, duplicate: '' }));
                  }}
                  className="rounded border-amber-500 w-4 h-4"
                />
                <span>I confirm this is a distinct deliverable and want to create it anyway</span>
              </label>
              {pErrors.duplicate && <p className="text-rose-500 text-xs">{pErrors.duplicate}</p>}
            </div>
          )}

          {/* Commercial Estimate & Retainer Banner */}
          <div className="p-5 sm:p-6 rounded-xl bg-gray-50 dark:bg-[#191919] border border-gray-200 dark:border-[#2B2B2B] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm tabular-nums">
            <div className="space-y-0.5">
              <div className="text-gray-500 dark:text-gray-400">
                Pricing Tier: <strong className="text-gray-900 dark:text-white">{pEffectiveTier}</strong>
                {pSubscriptionStatus?.hasActivePlan && (
                  <>
                    <span className="mx-2" aria-hidden="true">·</span>
                    <span className={pSubscriptionStatus.isQuotaCovered ? 'text-emerald-500 font-semibold' : 'text-amber-500 font-semibold'}>
                      {pSubscriptionStatus.isQuotaCovered
                        ? `Retainer Quota (${pSubscriptionStatus.quotaIndex}/${pSubscriptionStatus.totalAllowed})`
                        : 'Outside Retainer Quota (Standard Rate Applies)'}
                    </span>
                  </>
                )}
              </div>
            </div>
            <div className="text-left sm:text-right">
              <span className="text-gray-500 dark:text-gray-400 mr-2">Estimated Valuation:</span>
              <span className="text-base font-bold text-[#D4AF37]">{formatCurrency(pEstimatedCost)}</span>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={pSaving}
              className="px-6 py-3 rounded-xl text-sm font-bold bg-[#D4AF37] hover:bg-[#c5a028] text-black transition-colors disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer"
            >
              {pSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <FolderPlus className="w-4 h-4" />}
              <span>{pSaving ? 'Creating Project...' : 'Create Project'}</span>
            </button>
          </div>
        </form>
      )}

      {/* ====================================================================== */}
      {/* SUB-TAB 3: MY PROJECTS / ALL COMPANY PROJECTS                          */}
      {/* ====================================================================== */}
      {activeSubTab === 'my_projects' && (
        <div className="w-full max-w-none bg-white dark:bg-[#141414] border border-gray-200 dark:border-[#262626] rounded-2xl overflow-hidden">
          {/* Toolbar: Toggle + Search + Column Filters */}
          <div className="p-6 sm:p-8 border-b border-gray-200 dark:border-[#242424] space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              {isOwnerOrAdmin ? (
                <div className="inline-flex p-1.5 rounded-xl bg-gray-100 dark:bg-[#1B1B1B] border border-gray-200 dark:border-[#2D2D2D] self-start">
                  <button
                    type="button"
                    onClick={() => setOwnershipScope('mine')}
                    className={`px-5 py-2.5 rounded-lg text-sm font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                      ownershipScope === 'mine'
                        ? 'bg-[#D4AF37] text-black'
                        : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
                    }`}
                  >
                    My Projects
                  </button>
                  <button
                    type="button"
                    onClick={() => setOwnershipScope('all')}
                    className={`px-5 py-2.5 rounded-lg text-sm font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                      ownershipScope === 'all'
                        ? 'bg-[#D4AF37] text-black'
                        : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
                    }`}
                  >
                    All Company Projects
                  </button>
                </div>
              ) : (
                <div className="text-sm font-semibold text-gray-600 dark:text-gray-300">
                  Showing projects attributed to <span className="text-[#D4AF37]">{activeUserName}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 flex-1 lg:justify-end">
                <div className="relative flex-1 min-w-[260px] max-w-lg">
                  <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search SR No, project, client, scope..."
                    className="w-full text-sm py-3 pl-10 pr-9 rounded-xl bg-gray-50 dark:bg-[#1B1B1B] border border-gray-300 dark:border-[#303030] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={resetProjectFilters}
                  className="px-4 py-3 rounded-xl text-sm font-semibold border border-gray-200 dark:border-[#2E2E2E] text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#1E1E1E] inline-flex items-center gap-2 cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>Reset</span>
                </button>
              </div>
            </div>

            {/* Filter Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              <SearchableSelect
                allOptionLabel="All Clients"
                options={filterClientOptions}
                value={clientFilter}
                onChange={setClientFilter}
                placeholder="Client filter"
                triggerClassName="!py-2.5 !px-3.5 !text-sm !min-h-[44px]"
              />
              <SearchableSelect
                allOptionLabel="All Scopes"
                options={filterScopeOptions}
                value={scopeFilter}
                onChange={setScopeFilter}
                placeholder="Scope filter"
                triggerClassName="!py-2.5 !px-3.5 !text-sm !min-h-[44px]"
              />
              <SearchableSelect
                allOptionLabel="All Statuses"
                options={Object.entries(CANONICAL_STATUS_LABELS).map(([k, label]) => ({
                  value: k,
                  label
                }))}
                value={statusFilter}
                onChange={setStatusFilter}
                placeholder="Status filter"
                triggerClassName="!py-2.5 !px-3.5 !text-sm !min-h-[44px]"
              />
              <div className="grid grid-cols-2 gap-2.5">
                <SearchableSelect
                  options={MONTH_OPTIONS.map((m) => ({ value: m.value, label: m.label }))}
                  value={monthFilter}
                  onChange={setMonthFilter}
                  placeholder="Month"
                  triggerClassName="!py-2.5 !px-3 !text-sm !min-h-[44px]"
                />
                <SearchableSelect
                  options={[
                    { value: 'all', label: 'All Years' },
                    ...availableYears.map((y) => ({ value: y, label: y }))
                  ]}
                  value={yearFilter}
                  onChange={setYearFilter}
                  placeholder="Year"
                  triggerClassName="!py-2.5 !px-3 !text-sm !min-h-[44px]"
                />
              </div>
            </div>
          </div>

          {/* Data Grid */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-gray-200 dark:border-[#242424] bg-gray-50 dark:bg-[#181818] text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                  <th className="py-3.5 px-4 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('date')}
                      className="inline-flex items-center gap-1.5 hover:text-gray-900 dark:hover:text-white cursor-pointer"
                    >
                      <span>SR. NO / Date</span>
                      {renderSortIcon('date')}
                    </button>
                  </th>
                  <th className="py-3.5 px-4 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('client')}
                      className="inline-flex items-center gap-1.5 hover:text-gray-900 dark:hover:text-white cursor-pointer"
                    >
                      <span>Client</span>
                      {renderSortIcon('client')}
                    </button>
                  </th>
                  <th className="py-3.5 px-4 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('project')}
                      className="inline-flex items-center gap-1.5 hover:text-gray-900 dark:hover:text-white cursor-pointer"
                    >
                      <span>Project</span>
                      {renderSortIcon('project')}
                    </button>
                  </th>
                  <th className="py-3.5 px-4 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('capacity')}
                      className="inline-flex items-center gap-1.5 hover:text-gray-900 dark:hover:text-white cursor-pointer"
                    >
                      <span>Capacity</span>
                      {renderSortIcon('capacity')}
                    </button>
                  </th>
                  <th className="py-3.5 px-4 whitespace-nowrap">Scope</th>
                  <th className="py-3.5 px-4 whitespace-nowrap">Designer</th>
                  <th className="py-3.5 px-4 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('status')}
                      className="inline-flex items-center gap-1.5 hover:text-gray-900 dark:hover:text-white cursor-pointer"
                    >
                      <span>Status</span>
                      {renderSortIcon('status')}
                    </button>
                  </th>
                  <th className="py-3.5 px-4 text-right whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-[#222222]">
                {paginatedProjects.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-14 px-6 text-center">
                      <div className="text-base font-semibold text-gray-700 dark:text-gray-300">
                        No matching projects found
                      </div>
                      <p className="text-sm text-gray-500 dark:text-gray-400 mt-1.5">
                        Adjust your search filters or create a new project entry.
                      </p>
                      <button
                        type="button"
                        onClick={() => setActiveSubTab('new_project')}
                        className="mt-4 px-5 py-2.5 rounded-xl text-sm font-bold bg-[#D4AF37] text-black inline-flex items-center gap-2 cursor-pointer"
                      >
                        <FolderPlus className="w-4 h-4" />
                        <span>New Project</span>
                      </button>
                    </td>
                  </tr>
                ) : (
                  paginatedProjects.map((project, idx) => {
                    const srNo = formatProjectSrNo(project, idx + 1);
                    const dateStr = getProjectDisplayDate(project, 'slash');
                    const clientName = String(project.clientName || project.client || '—');
                    const initials = generateClientInitials(clientName);
                    const normStatus = normalizeProjectStatus(project.status);
                    const statusLabel =
                      CANONICAL_STATUS_LABELS[normStatus] || String(project.status || 'Active');
                    const upgradeCount = Array.isArray(project.upgradeHistory)
                      ? project.upgradeHistory.length
                      : 0;

                    return (
                      <tr
                        key={project.id || `${srNo}-${idx}`}
                        className="hover:bg-gray-50 dark:hover:bg-[#191919] transition-colors"
                      >
                        <td className="py-3.5 px-4 whitespace-nowrap tabular-nums">
                          <div className="font-mono text-sm font-semibold text-gray-900 dark:text-white">
                            {srNo}
                          </div>
                          <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                            {dateStr}
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-3 min-w-[170px]">
                            <div className="w-8 h-8 rounded-lg bg-[#D4AF37]/15 text-[#D4AF37] font-bold text-xs flex items-center justify-center shrink-0">
                              {initials}
                            </div>
                            <span className="font-medium text-sm text-gray-900 dark:text-gray-100 truncate max-w-[210px]">
                              {clientName}
                            </span>
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-sm text-gray-900 dark:text-white truncate max-w-[240px]">
                            {project.projectName || project.name || 'Untitled Project'}
                          </div>
                          <div className="text-xs text-gray-500 dark:text-gray-400 truncate max-w-[240px] mt-0.5">
                            {project.location || '—'}
                          </div>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap tabular-nums text-sm font-medium text-gray-800 dark:text-gray-200">
                          {formatCapacity(
                            project.plantCapacity ?? project.systemCapacity ?? project.capacity,
                            project.capacityUnit
                          )}
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="font-medium text-sm text-gray-800 dark:text-gray-200 max-w-[230px] truncate">
                            {formatScopeDisplay(project.scopeOfWork || project.scope) || '—'}
                          </div>
                          <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                            {project.subService || 'Standard'}
                            {upgradeCount > 0 ? ` · ${upgradeCount} upgrade${upgradeCount > 1 ? 's' : ''}` : ''}
                          </div>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap text-sm text-gray-700 dark:text-gray-300">
                          {resolveProjectDesignerLabel(project)}
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span
                            className={`inline-flex px-3 py-1 rounded-lg border text-xs font-semibold ${getStatusColor(
                              project.status
                            )}`}
                          >
                            {statusLabel}
                          </span>
                        </td>

                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setUpgradeModalProject(project)}
                            className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#D4AF37]/15 hover:bg-[#D4AF37] text-[#D4AF37] hover:text-black border border-[#D4AF37]/30 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <ArrowUpRight className="w-3.5 h-3.5" />
                            <span>Upgrade Scope</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* 15/Page Pagination Footer */}
          <div className="px-6 py-4 border-t border-gray-200 dark:border-[#242424] bg-gray-50 dark:bg-[#171717] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm tabular-nums">
            <div className="text-gray-600 dark:text-gray-400">
              {filteredAndSortedProjects.length === 0
                ? 'Showing 0 projects'
                : `Showing ${(safePage - 1) * PAGE_SIZE + 1}–${Math.min(
                    safePage * PAGE_SIZE,
                    filteredAndSortedProjects.length
                  )} of ${filteredAndSortedProjects.length} projects`}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="px-3.5 py-2 rounded-lg border border-gray-200 dark:border-[#2D2D2D] text-gray-700 dark:text-gray-300 disabled:opacity-40 hover:bg-gray-100 dark:hover:bg-[#222222] inline-flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Prev</span>
              </button>
              <span className="px-3 text-gray-700 dark:text-gray-300 font-semibold">
                Page {safePage} of {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="px-3.5 py-2 rounded-lg border border-gray-200 dark:border-[#2D2D2D] text-gray-700 dark:text-gray-300 disabled:opacity-40 hover:bg-gray-100 dark:hover:bg-[#222222] inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Next</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Upgrade Project Scope Modal */}
      <UpgradeProjectModal
        isOpen={Boolean(upgradeModalProject)}
        onClose={() => setUpgradeModalProject(null)}
        project={upgradeModalProject}
        scopes={cachedScopes || []}
        users={users}
        designers={activeDesigners}
        pricingRules={pricingRules}
        currentUserEmail={activeEmail}
        currentUserRole={userRole}
        onToast={showToast}
      />
    </div>
  );
}
