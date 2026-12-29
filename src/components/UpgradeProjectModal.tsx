'use client';

import React, { useState, useEffect, useMemo } from 'react';
import {
  collection,
  doc,
  addDoc,
  updateDoc,
  serverTimestamp
} from 'firebase/firestore';
import { db } from '@/src/lib/firebase';
import {
  COLLECTIONS,
  PROJECT_FIELDS,
  CANONICAL_STATUS_LABELS,
  CanonicalModulePhase,
  formatCapacity,
  formatProjectSrNo,
  normalizeProjectStatus
} from '@/src/config/schema';
import {
  toCanonicalScopeKey,
  formatScopeDisplay,
  buildUpgradeRecordIfChanged,
  findMatchingCapacityRow,
  calculateSlabCost,
  calculateCompoundPackagePrice,
  normalizeSubService,
  formatCurrency,
  safeNumber
} from '@/src/lib/projectUtils';
import { sanitizeFirestorePayload } from '@/src/lib/firestoreSanitizer';
import {
  ScopeItem,
  DesignerPerson,
  normalizeScopeDeduplicationKey,
  isScopeVisibleInAdmin,
  parsePackageScopes,
  filterAndDeduplicateDesigners,
  getProjectDisplayDate,
  getStatusColor
} from '@/src/lib/commerceUtils';
import SearchableSelect, { SearchableSelectOption } from '@/src/components/SearchableSelect';
import {
  ArrowUpRight,
  Check,
  X,
  AlertCircle,
  Loader2,
  Layers,
  UserCheck
} from 'lucide-react';

export interface UpgradeProjectModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: any | null;
  scopes?: Array<ScopeItem | any>;
  users?: any[];
  designers?: DesignerPerson[];
  pricingRules?: any[];
  currentUserEmail?: string;
  currentUserRole?: string;
  onUpgraded?: (updatedProject: any, message: string) => void;
  onToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const FALLBACK_SCOPE_NAMES = [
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

function computeEstimatedScopeCost(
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
      return catMatches(r.category || r.pricingCategory || r.tier) && scopeMatches(r.scope || r.scopeOfWork || r.name) && (rSub === normSub || rSub === 'standard');
    }) ||
    pricingRules.find((r: any) =>
      catMatches(r.category || r.pricingCategory || r.tier) && scopeMatches(r.scope || r.scopeOfWork || r.name)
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
    const isPerKw = pType.includes('kw') || matchedRule.ratePerKw !== undefined || matchedRule.pricePerKw !== undefined;
    return Math.round((isPerKw ? rate * capacityInKw : rate) * 100) / 100;
  }

  if (scopeText.includes('+')) {
    return Math.round(
      calculateCompoundPackagePrice(scopeText, capacityInKw, pricingCategory, subService, pricingRules) * 100
    ) / 100;
  }

  return 0;
}

export default function UpgradeProjectModal({
  isOpen,
  onClose,
  project,
  scopes = [],
  users = [],
  designers: providedDesigners,
  pricingRules = [],
  currentUserEmail = '',
  currentUserRole = '',
  onUpgraded,
  onToast
}: UpgradeProjectModalProps) {
  const [selectedNewScopes, setSelectedNewScopes] = useState<string[]>([]);
  const [scopeDesignerMap, setScopeDesignerMap] = useState<Record<string, string>>({});
  const [capacityInput, setCapacityInput] = useState<string>('');
  const [capacityUnit, setCapacityUnit] = useState<'KW' | 'MW'>('KW');
  const [subService, setSubService] = useState<string>('Standard');
  const [reason, setReason] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');

  const isOwner = useMemo(() => {
    const r = String(currentUserRole || '').trim().toLowerCase();
    return r === 'owner' || r === 'admin' || r === 'super_admin' || r === 'superadmin';
  }, [currentUserRole]);

  const designerList = useMemo<DesignerPerson[]>(() => {
    if (Array.isArray(providedDesigners) && providedDesigners.length > 0) {
      return providedDesigners;
    }
    return filterAndDeduplicateDesigners(users, { includeOwners: true });
  }, [providedDesigners, users]);

  const designerOptions = useMemo<SearchableSelectOption[]>(() => {
    return designerList.map((d) => ({
      value: d.email,
      label: d.name,
      subLabel: d.role || d.department,
      badge: d.isOwner ? 'Partner' : undefined
    }));
  }, [designerList]);

  // Deduplicate admin-visible scopes merged with fallbacks
  const availableScopeCatalog = useMemo<string[]>(() => {
    const seen = new Set<string>();
    const list: string[] = [];

    const register = (raw: string) => {
      const display = formatScopeDisplay(raw);
      if (!display) return;
      // Ignore compound labels in the individual scope selector
      if (display.includes('+')) return;
      const key = normalizeScopeDeduplicationKey(display);
      if (key && !seen.has(key)) {
        seen.add(key);
        list.push(display);
      }
    };

    (scopes || []).forEach((s: any) => {
      if (!isScopeVisibleInAdmin(s)) return;
      const label = typeof s === 'string' ? s : s?.name || s?.label || s?.scopeOfWork || s?.scope || '';
      if (label) register(String(label));
    });

    if (list.length === 0) {
      FALLBACK_SCOPE_NAMES.forEach(register);
    }

    return list;
  }, [scopes]);

  const existingScopes = useMemo<string[]>(() => {
    if (!project) return [];
    const parsed = parsePackageScopes(project.scopeOfWork || project.scope || '');
    return parsed.map((s) => formatScopeDisplay(s) || s);
  }, [project]);

  const existingScopeKeys = useMemo<Set<string>>(() => {
    return new Set(existingScopes.map((s) => normalizeScopeDeduplicationKey(s)));
  }, [existingScopes]);

  // Reset modal form state whenever project changes or modal opens
  useEffect(() => {
    if (!isOpen || !project) return;
    setSelectedNewScopes([]);
    setCapacityInput(
      project.plantCapacity !== undefined && project.plantCapacity !== null
        ? String(project.plantCapacity)
        : String(project.systemCapacity ?? project.capacity ?? '')
    );
    setCapacityUnit(
      String(project.capacityUnit || 'KW').trim().toUpperCase() === 'MW' ? 'MW' : 'KW'
    );
    setSubService(String(project.subService || 'Standard').trim() || 'Standard');
    setReason('');
    setErrorMsg('');
    setSubmitting(false);

    // Pre-seed designer map with existing assignedScopes or primary designer
    const seedMap: Record<string, string> = {};
    const existingMap = project.assignedScopes && typeof project.assignedScopes === 'object'
      ? project.assignedScopes
      : {};
    Object.entries(existingMap).forEach(([k, val]) => {
      if (typeof val === 'string' && val.trim()) {
        seedMap[k] = val.trim().toLowerCase();
      }
    });
    if (project.designerEmail) {
      seedMap.__default__ = String(project.designerEmail).trim().toLowerCase();
    }
    setScopeDesignerMap(seedMap);
  }, [isOpen, project]);

  const combinedScopes = useMemo<string[]>(() => {
    const merged: string[] = [...existingScopes];
    const seen = new Set(existingScopeKeys);
    for (const s of selectedNewScopes) {
      const key = normalizeScopeDeduplicationKey(s);
      if (key && !seen.has(key)) {
        seen.add(key);
        merged.push(s);
      }
    }
    return merged;
  }, [existingScopes, existingScopeKeys, selectedNewScopes]);

  const combinedScopeDisplay = useMemo(() => {
    return combinedScopes.join(' + ');
  }, [combinedScopes]);

  const parsedCapacity = useMemo(() => {
    const num = Number(capacityInput);
    return Number.isFinite(num) && num >= 0 ? num : 0;
  }, [capacityInput]);

  const capacityInKw = useMemo(() => {
    return capacityUnit === 'MW' ? parsedCapacity * 1000 : parsedCapacity;
  }, [parsedCapacity, capacityUnit]);

  const previousCost = useMemo(() => {
    return safeNumber(project?.finalCost ?? project?.calculatedCost ?? project?.cost, 0);
  }, [project]);

  const estimatedNewCost = useMemo(() => {
    if (!project) return 0;
    const tier = String(project.pricingCategory || project.tier || 'T1');
    const estimated = computeEstimatedScopeCost(
      combinedScopeDisplay,
      capacityInKw,
      tier,
      subService,
      pricingRules
    );
    return estimated > 0 ? estimated : previousCost;
  }, [project, combinedScopeDisplay, capacityInKw, subService, pricingRules, previousCost]);

  const costDelta = useMemo(() => {
    return Math.round((estimatedNewCost - previousCost) * 100) / 100;
  }, [estimatedNewCost, previousCost]);

  const toggleAdditionalScope = (scopeName: string) => {
    const targetKey = normalizeScopeDeduplicationKey(scopeName);
    if (existingScopeKeys.has(targetKey)) return;

    setSelectedNewScopes((prev) => {
      const exists = prev.some((s) => normalizeScopeDeduplicationKey(s) === targetKey);
      if (exists) {
        return prev.filter((s) => normalizeScopeDeduplicationKey(s) !== targetKey);
      }
      const canonicalKey = toCanonicalScopeKey(scopeName);
      setScopeDesignerMap((dMap) => {
        if (dMap[canonicalKey]) return dMap;
        const fallbackEmail =
          dMap.__default__ ||
          (project?.designerEmail ? String(project.designerEmail).trim().toLowerCase() : '') ||
          designerList[0]?.email ||
          '';
        return { ...dMap, [canonicalKey]: fallbackEmail };
      });
      return [...prev, scopeName];
    });
  };

  if (!isOpen || !project) return null;

  const projectSrNo = formatProjectSrNo(project);
  const normalizedStatus = normalizeProjectStatus(project.status);
  const statusLabel = CANONICAL_STATUS_LABELS[normalizedStatus] || String(project.status || 'Active');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!db || !project.id) {
      setErrorMsg('Project record ID is missing.');
      return;
    }

    const oldScopeDisplay = existingScopes.join(' + ');
    const scopeChanged = selectedNewScopes.length > 0 && combinedScopeDisplay !== oldScopeDisplay;
    const oldCap = safeNumber(project.plantCapacity ?? project.systemCapacity ?? project.capacity, 0);
    const oldUnit = String(project.capacityUnit || 'KW').toUpperCase() === 'MW' ? 'MW' : 'KW';
    const capacityChanged = parsedCapacity !== oldCap || capacityUnit !== oldUnit;
    const subServiceChanged =
      normalizeSubService(subService) !== normalizeSubService(project.subService || 'Standard');

    if (!scopeChanged && !capacityChanged && !subServiceChanged) {
      setErrorMsg('Select at least one additional scope or modify capacity/sub-service to upgrade.');
      return;
    }

    if (parsedCapacity <= 0) {
      setErrorMsg('Plant capacity must be greater than 0.');
      return;
    }

    // Ensure every newly added scope has an assigned designer if designers exist
    if (designerList.length > 0) {
      for (const added of selectedNewScopes) {
        const key = toCanonicalScopeKey(added);
        const assignedEmail = scopeDesignerMap[key] || scopeDesignerMap.__default__ || project.designerEmail;
        if (!assignedEmail) {
          setErrorMsg(`Please assign a designer for "${added}".`);
          return;
        }
      }
    }

    setSubmitting(true);
    try {
      const nowIso = new Date().toISOString();

      // Build updated assignedScopes map
      const nextAssignedScopes: Record<string, string> = {
        ...(project.assignedScopes && typeof project.assignedScopes === 'object' ? project.assignedScopes : {})
      };
      for (const scopeLabel of combinedScopes) {
        const cKey = toCanonicalScopeKey(scopeLabel);
        if (!nextAssignedScopes[cKey]) {
          nextAssignedScopes[cKey] =
            scopeDesignerMap[cKey] ||
            scopeDesignerMap.__default__ ||
            String(project.designerEmail || '').trim().toLowerCase();
        }
      }

      // Build updated modules array preserving existing phase statuses
      const existingModules: CanonicalModulePhase[] = Array.isArray(project.modules)
        ? [...project.modules]
        : [];
      const nextModules: CanonicalModulePhase[] = combinedScopes.map((scopeLabel) => {
        const cKey = toCanonicalScopeKey(scopeLabel);
        const existingPhase = existingModules.find(
          (m) =>
            m?.phaseKey === cKey ||
            normalizeScopeDeduplicationKey(m?.phaseName) === normalizeScopeDeduplicationKey(scopeLabel)
        );
        if (existingPhase) return existingPhase;

        const assignedEmail = String(
          nextAssignedScopes[cKey] || project.designerEmail || ''
        )
          .trim()
          .toLowerCase();
        const designerObj = designerList.find((d) => d.email.toLowerCase() === assignedEmail);

        return {
          phaseKey: cKey,
          phaseName: scopeLabel,
          status: 'not_started',
          assignedDesignerEmail: assignedEmail,
          assignedDesignerName: designerObj?.name || project.designerName || assignedEmail,
          startedAt: null,
          completedAt: null
        };
      });

      const upgradeRecord =
        buildUpgradeRecordIfChanged(
          project,
          {
            scopeOfWork: combinedScopeDisplay,
            plantCapacity: parsedCapacity,
            calculatedCost: estimatedNewCost
          },
          reason.trim() || `Scope upgraded (+${selectedNewScopes.join(', ') || 'specifications'})`
        ) || {
          upgradeId: `UPG_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          upgradeDate: nowIso,
          previousScope: oldScopeDisplay,
          newScope: combinedScopeDisplay,
          previousCapacity: oldCap,
          newCapacity: parsedCapacity,
          costDifferential: costDelta,
          reason: reason.trim() || 'Scope / Sub-service upgrade',
          invoicedInPeriod: null,
          incentivePaidInSlip: null
        };

      const nextUpgradeHistory = [
        ...(Array.isArray(project.upgradeHistory) ? project.upgradeHistory : []),
        upgradeRecord
      ];

      // Note: firestore.rules restricts financial/cost fields on /projects/{id} updates to isOwner().
      // Operational upgrade fields + upgradeHistory succeed for both Sales employees and Owners.
      const baseUpdate: Record<string, any> = {
        [PROJECT_FIELDS.SCOPE_OF_WORK]: combinedScopeDisplay,
        scope: combinedScopeDisplay,
        [PROJECT_FIELDS.PLANT_CAPACITY]: parsedCapacity,
        systemCapacity: parsedCapacity,
        capacity: parsedCapacity,
        [PROJECT_FIELDS.CAPACITY_UNIT]: capacityUnit,
        [PROJECT_FIELDS.SUB_SERVICE]: subService || 'Standard',
        [PROJECT_FIELDS.ASSIGNED_SCOPES]: nextAssignedScopes,
        [PROJECT_FIELDS.MODULES]: nextModules,
        [PROJECT_FIELDS.UPGRADE_HISTORY]: nextUpgradeHistory,
        lastUpgradedBy: currentUserEmail || 'commerce',
        lastUpgradedAt: nowIso,
        [PROJECT_FIELDS.UPDATED_AT]: serverTimestamp()
      };

      if (isOwner && estimatedNewCost > 0 && estimatedNewCost !== previousCost) {
        baseUpdate.calculatedCost = estimatedNewCost;
        baseUpdate.finalCost = estimatedNewCost;
        baseUpdate.cost = estimatedNewCost;
        baseUpdate.amount = estimatedNewCost;
        baseUpdate.totalCost = estimatedNewCost;
        baseUpdate.price = estimatedNewCost;
      }

      const cleanPayload = sanitizeFirestorePayload(baseUpdate);
      await updateDoc(doc(db, COLLECTIONS.PROJECTS, project.id), cleanPayload);

      // Write audit log (permitted for active employees + owners via firestore.rules)
      try {
        await addDoc(
          collection(db, COLLECTIONS.AUDIT_LOGS),
          sanitizeFirestorePayload({
            action: 'PROJECT_SCOPE_UPGRADED',
            target: project.id,
            actor: currentUserEmail || 'employee',
            details: {
              projectNumber: projectSrNo,
              projectName: project.projectName || '',
              clientName: project.clientName || '',
              previousScope: oldScopeDisplay,
              newScope: combinedScopeDisplay,
              addedScopes: selectedNewScopes,
              previousCapacity: `${oldCap} ${oldUnit}`,
              newCapacity: `${parsedCapacity} ${capacityUnit}`,
              costDifferential: costDelta,
              reason: reason.trim()
            },
            timestamp: nowIso
          })
        );
      } catch (auditErr) {
        console.warn('[UpgradeProjectModal] Audit log write warning:', auditErr);
      }

      const successMessage = `Upgraded ${projectSrNo} to "${combinedScopeDisplay}"`;
      onToast?.(successMessage, 'success');
      onUpgraded?.(
        {
          ...project,
          ...cleanPayload,
          updatedAt: nowIso
        },
        successMessage
      );
      onClose();
    } catch (err: any) {
      console.error('[UpgradeProjectModal] Upgrade failed:', err);
      const errText = err?.message || 'Failed to upgrade project scope.';
      setErrorMsg(errText);
      onToast?.(errText, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-sm"
    >
      <div className="relative w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden bg-white dark:bg-[#141414] border border-gray-200 dark:border-[#2A2A2A] rounded-2xl shadow-2xl">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-gray-200 dark:border-[#262626] bg-gray-50 dark:bg-[#181818]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-[#D4AF37]/10 border border-[#D4AF37]/30 text-[#D4AF37] shrink-0">
              <ArrowUpRight className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-gray-900 dark:text-white truncate">
                Upgrade Project Scope
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-gray-500 dark:text-gray-400 tabular-nums mt-0.5">
                <span className="font-mono font-semibold text-[#D4AF37]">{projectSrNo}</span>
                <span aria-hidden="true">·</span>
                <span className="truncate max-w-[200px]">{project.projectName || 'Untitled Project'}</span>
                <span aria-hidden="true">·</span>
                <span>{getProjectDisplayDate(project, 'slash')}</span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-[#262626] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Form */}
        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4 text-xs">
            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Current Project Summary */}
            <div className="p-3.5 rounded-xl bg-gray-50 dark:bg-[#1A1A1A] border border-gray-200 dark:border-[#262626] grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <div className="text-[11px] text-gray-500 dark:text-gray-400">Client</div>
                <div className="font-semibold text-gray-900 dark:text-gray-100 truncate mt-0.5">
                  {project.clientName || '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-gray-500 dark:text-gray-400">Current Capacity</div>
                <div className="font-semibold text-gray-900 dark:text-gray-100 tabular-nums mt-0.5">
                  {formatCapacity(project.plantCapacity ?? project.capacity, project.capacityUnit)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-gray-500 dark:text-gray-400">Current Scope</div>
                <div className="font-semibold text-gray-900 dark:text-gray-100 truncate mt-0.5">
                  {formatScopeDisplay(project.scopeOfWork || project.scope) || '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-gray-500 dark:text-gray-400">Status</div>
                <div className="mt-0.5">
                  <span className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-medium ${getStatusColor(project.status)}`}>
                    {statusLabel}
                  </span>
                </div>
              </div>
            </div>

            {/* Scope Addition Grid */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="font-semibold text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-[#D4AF37]" />
                  Add Engineering Scope(s)
                </label>
                <span className="text-[11px] text-gray-500 dark:text-gray-400 tabular-nums">
                  {selectedNewScopes.length} selected
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {availableScopeCatalog.map((scopeName) => {
                  const normKey = normalizeScopeDeduplicationKey(scopeName);
                  const isExisting = existingScopeKeys.has(normKey);
                  const isSelected = selectedNewScopes.some(
                    (s) => normalizeScopeDeduplicationKey(s) === normKey
                  );

                  return (
                    <button
                      key={normKey}
                      type="button"
                      disabled={isExisting}
                      onClick={() => toggleAdditionalScope(scopeName)}
                      className={`px-3 py-2 rounded-xl border text-left text-xs font-medium transition-colors flex items-center justify-between gap-2 ${
                        isExisting
                          ? 'bg-gray-100 dark:bg-[#1E1E1E] border-gray-200 dark:border-[#2C2C2C] text-gray-400 dark:text-gray-500 cursor-not-allowed'
                          : isSelected
                            ? 'bg-[#D4AF37]/15 border-[#D4AF37] text-gray-900 dark:text-white font-semibold cursor-pointer'
                            : 'bg-white dark:bg-[#181818] border-gray-200 dark:border-[#2D2D2D] text-gray-700 dark:text-gray-300 hover:border-[#D4AF37]/60 cursor-pointer'
                      }`}
                    >
                      <span className="truncate">{scopeName}</span>
                      {isExisting ? (
                        <span className="text-[10px] text-emerald-500 shrink-0">Active</span>
                      ) : isSelected ? (
                        <Check className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Per-Added-Scope Designer Allocation */}
            {selectedNewScopes.length > 0 && (
              <div className="space-y-2.5 p-3.5 rounded-xl bg-gray-50 dark:bg-[#1A1A1A] border border-gray-200 dark:border-[#262626]">
                <div className="flex items-center gap-1.5 font-semibold text-gray-800 dark:text-gray-200">
                  <UserCheck className="w-3.5 h-3.5 text-[#D4AF37]" />
                  Assign Designers for Added Scopes
                </div>
                <div className="space-y-2">
                  {selectedNewScopes.map((scopeName) => {
                    const cKey = toCanonicalScopeKey(scopeName);
                    const currentVal = scopeDesignerMap[cKey] || scopeDesignerMap.__default__ || '';
                    return (
                      <div key={cKey} className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-center">
                        <div className="sm:col-span-2 font-medium text-gray-700 dark:text-gray-300 truncate">
                          {scopeName}
                        </div>
                        <div className="sm:col-span-3">
                          <SearchableSelect
                            compact
                            options={designerOptions}
                            value={currentVal}
                            onChange={(val) =>
                              setScopeDesignerMap((prev) => ({ ...prev, [cKey]: val }))
                            }
                            placeholder="Select designer..."
                            searchPlaceholder="Search active designers..."
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Capacity & Sub-Service */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1">
                  Plant Capacity
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={capacityInput}
                  onChange={(e) => setCapacityInput(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl bg-white dark:bg-[#1A1A1A] border border-gray-300 dark:border-[#333333] text-gray-900 dark:text-white tabular-nums focus:outline-none focus:border-[#D4AF37]"
                />
              </div>
              <div>
                <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1">
                  Unit
                </label>
                <SearchableSelect
                  options={[
                    { value: 'KW', label: 'kW' },
                    { value: 'MW', label: 'MW' }
                  ]}
                  value={capacityUnit}
                  onChange={(val) => setCapacityUnit(val === 'MW' ? 'MW' : 'KW')}
                />
              </div>
              <div>
                <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1">
                  Sub-Service
                </label>
                <SearchableSelect
                  options={SUB_SERVICE_OPTIONS.map((s) => ({ value: s, label: s }))}
                  value={subService}
                  onChange={setSubService}
                />
              </div>
            </div>

            {/* Upgrade Reason */}
            <div>
              <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1">
                Upgrade Reason / Commercial Notes
              </label>
              <textarea
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g., Client added CEI Layouts & IFP Process after initial approval..."
                className="w-full px-3 py-2 text-xs rounded-xl bg-white dark:bg-[#1A1A1A] border border-gray-300 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            {/* Preview Banner */}
            <div className="p-3.5 rounded-xl bg-[#D4AF37]/10 border border-[#D4AF37]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold text-[#D4AF37]">Resulting Combined Scope</div>
                <div className="font-semibold text-gray-900 dark:text-white truncate mt-0.5">
                  {combinedScopeDisplay || '—'}
                </div>
              </div>
              {estimatedNewCost > 0 && (
                <div className="text-left sm:text-right shrink-0 tabular-nums">
                  <div className="text-[11px] text-gray-600 dark:text-gray-400">
                    Estimated Value {costDelta !== 0 ? `(${costDelta > 0 ? '+' : ''}${formatCurrency(costDelta)})` : ''}
                  </div>
                  <div className="font-bold text-gray-900 dark:text-white">
                    {formatCurrency(estimatedNewCost)}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Pinned Footer */}
          <div className="shrink-0 px-5 py-3.5 border-t border-gray-200 dark:border-[#262626] bg-gray-50 dark:bg-[#181818] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-[#262626] transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-xl text-xs font-bold bg-[#D4AF37] hover:bg-[#c5a028] text-black transition-colors disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Upgrading...</span>
                </>
              ) : (
                <>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                  <span>Confirm Scope Upgrade</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
