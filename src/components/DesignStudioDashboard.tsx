'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  collection,
  onSnapshot,
  doc,
  updateDoc,
  addDoc,
  getDocs,
  serverTimestamp
} from 'firebase/firestore';
import { auth, db } from '@/src/lib/firebase';
import { sanitizeFirestorePayload } from '@/src/lib/firestoreSanitizer';
import {
  COLLECTIONS,
  CANONICAL_PROJECT_STATUS,
  CanonicalProjectStatus,
  CANONICAL_STATUS_LIST,
  CANONICAL_STATUS_LABELS,
  normalizeProjectStatus,
  formatCapacity,
  formatNumericMetric,
  isDesignerRestrictedField,
  formatProjectSrNo,
  generateProjectCode,
  resolveProjectDateDetails
} from '@/src/config/schema';
import {
  safeStringIdentifier,
  parseSafeDate,
  formatSafeDate,
  formatTwoPartName,
  getEmployeeNameEnhanced,
  toTitleCase,
  buildUpgradeRecordIfChanged,
  getCompoundScopeBreakdown,
  formatScopeDisplay,
  normalizeScopeKey,
  toCanonicalScopeKey,
  SCOPE_LABELS,
  MONTH_OPTIONS
} from '@/src/lib/projectUtils';
import SearchableSelect, { SearchableSelectOption } from '@/src/components/SearchableSelect';
import { useDebounce } from '@/src/hooks/useDebounce';
import { useDataCache } from '@/src/components/DataCacheContext';
import {
  Layers,
  FolderKanban,
  CheckCircle2,
  Clock,
  Search,
  RefreshCw,
  ArrowRightLeft,
  ArrowUpRight,
  Edit3,
  Eye,
  FileCheck2,
  GitPullRequest,
  X,
  Filter,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  Send,
  Plus,
  AlertTriangle
} from 'lucide-react';

export interface DesignStudioDashboardProps {
  userRole?: string;
  lockedEmail?: string;
  userEmails?: string[];
  userName?: string;
}

export interface StudioDesignerOption {
  id: string;
  name: string;
  email: string;
  department: string;
  role: string;
  isOwner: boolean;
}

type StudioSubTab = 'dashboard' | 'change_requests';
type ProjectsViewTab = 'assigned' | 'completed' | 'all_projects';
type HeaderFilterKey = 'client' | 'scope' | 'date' | 'designer' | 'status' | 'cr' | null;

const PAGE_SIZE = 20;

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

const DEFAULT_SUB_SERVICES = ['Standard', 'Complex', 'Express', 'Residential', 'Commercial', 'Utility'];

function formatRelativeTime(dateInput: unknown): string {
  const d = parseSafeDate(dateInput);
  if (!d) return 'recently';
  const diffMs = Date.now() - d.getTime();
  if (diffMs < 60_000) return 'less than a minute ago';
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 60) return diffMin === 1 ? '1 minute ago' : `${diffMin} minutes ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return diffHr === 1 ? 'about 1 hour ago' : `about ${diffHr} hours ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return diffDays === 1 ? '1 day ago' : `${diffDays} days ago`;
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths < 12) return diffMonths === 1 ? 'about 1 month ago' : `about ${diffMonths} months ago`;
  const diffYears = Math.floor(diffMonths / 12);
  return diffYears === 1 ? 'about 1 year ago' : `about ${diffYears} years ago`;
}

function isDesignerAssignedToProject(project: any, emailSet: Set<string>): boolean {
  if (!project || emailSet.size === 0) return false;
  const directFields = [
    project.designerEmail,
    project.designer_email,
    project.assignedDesigner,
    project.designer
  ];
  for (const candidate of directFields) {
    const clean = safeStringIdentifier(candidate).toLowerCase();
    if (clean && emailSet.has(clean)) return true;
  }

  if (project.assignedScopes && typeof project.assignedScopes === 'object') {
    for (const val of Object.values(project.assignedScopes)) {
      const clean = safeStringIdentifier(val).toLowerCase();
      if (clean && emailSet.has(clean)) return true;
    }
  }

  if (Array.isArray(project.modules)) {
    for (const mod of project.modules) {
      const clean = safeStringIdentifier(mod?.assignedDesignerEmail).toLowerCase();
      if (clean && emailSet.has(clean)) return true;
    }
  }

  return false;
}

function getStatusPillStyles(status: CanonicalProjectStatus): string {
  switch (status) {
    case CANONICAL_PROJECT_STATUS.COMPLETED:
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35';
    case CANONICAL_PROJECT_STATUS.APPROVED:
      return 'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/35';
    case CANONICAL_PROJECT_STATUS.UNDER_REVIEW:
      return 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35';
    case CANONICAL_PROJECT_STATUS.SUBMITTED:
      return 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/35';
    case CANONICAL_PROJECT_STATUS.REVISION_REQUESTED:
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35';
    case CANONICAL_PROJECT_STATUS.IN_PROGRESS:
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35';
    case CANONICAL_PROJECT_STATUS.ASSIGNED:
    default:
      return 'bg-gray-100 dark:bg-[#262626] text-gray-700 dark:text-gray-200 border-gray-300 dark:border-[#3D3D3D]';
  }
}

export default function DesignStudioDashboard({
  userRole = 'employee',
  lockedEmail = '',
  userEmails = [],
  userName = ''
}: DesignStudioDashboardProps) {
  const isOwner = String(userRole || '').toLowerCase().trim() === 'owner';

  const normalizedUserEmails = useMemo(() => {
    const set = new Set<string>();
    const addEmail = (val?: string | null) => {
      const clean = safeStringIdentifier(val).toLowerCase();
      if (clean && clean.includes('@')) set.add(clean);
    };
    addEmail(lockedEmail);
    (userEmails || []).forEach(addEmail);
    return Array.from(set);
  }, [lockedEmail, userEmails]);

  const userEmailSet = useMemo(() => new Set(normalizedUserEmails), [normalizedUserEmails]);
  const primaryUserEmail = normalizedUserEmails[0] || safeStringIdentifier(lockedEmail).toLowerCase();

  // Navigation & Tabs
  const [subTab, setSubTab] = useState<StudioSubTab>('dashboard');
  const [projectsTab, setProjectsTab] = useState<ProjectsViewTab>('assigned');

  const {
    projects: cachedProjects,
    clients: cachedClients,
    scopes: cachedScopes,
    employees: cachedEmployees,
    changeRequests: cachedChangeRequests,
    setCachedProjects,
    setCachedClients,
    setCachedScopes,
    setCachedChangeRequests
  } = useDataCache();

  // Firestore State (hydrated from shared DataCacheContext SSOT when available)
  const [allProjects, setAllProjects] = useState<any[]>(() => cachedProjects || []);
  const [clients, setClients] = useState<any[]>(() => (cachedClients as any[]) || []);
  const [scopes, setScopes] = useState<any[]>(() => (cachedScopes as any[]) || []);
  const [designers, setDesigners] = useState<StudioDesignerOption[]>([]);
  const [changeRequests, setChangeRequests] = useState<any[]>(() => cachedChangeRequests || []);
  const [isLoading, setIsLoading] = useState(!cachedProjects);
  const [feedbackBanner, setFeedbackBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Global Search + Column-Header Filters
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebounce(searchQuery, 200);
  const effectiveSearch = searchQuery === '' ? '' : debouncedSearch;

  const [openHeaderFilter, setOpenHeaderFilter] = useState<HeaderFilterKey>(null);
  const [clientPopoverSearch, setClientPopoverSearch] = useState('');
  const [clientFilter, setClientFilter] = useState('');
  const [scopeFilter, setScopeFilter] = useState('');
  const [designerFilter, setDesignerFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [crFilter, setCrFilter] = useState('');
  const [monthFilter, setMonthFilter] = useState('all');
  const [yearFilter, setYearFilter] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);

  const tableHeaderRef = useRef<HTMLTableSectionElement | null>(null);

  // Change Requests sub-tab filter
  const [crStatusTab, setCrStatusTab] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');

  // Modals
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | null>(null);
  const [detailsTarget, setDetailsTarget] = useState<any | null>(null);

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [addProjectForm, setAddProjectForm] = useState<{
    clientKey: string;
    projectName: string;
    plantCapacity: string;
    capacityUnit: 'KW' | 'MW';
    scopeOfWork: string;
    subService: string;
    projectDate: string;
    location: string;
    designerEmail: string;
  }>({
    clientKey: '',
    projectName: '',
    plantCapacity: '',
    capacityUnit: 'KW',
    scopeOfWork: 'Pre-Design',
    subService: 'Standard',
    projectDate: new Date().toISOString().split('T')[0],
    location: '',
    designerEmail: ''
  });
  const [addProjectError, setAddProjectError] = useState('');
  const [addProjectSubmitting, setAddProjectSubmitting] = useState(false);

  const [transferTarget, setTransferTarget] = useState<any | null>(null);
  const [transferDesignerEmail, setTransferDesignerEmail] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferSubmitting, setTransferSubmitting] = useState(false);

  const [upgradeTarget, setUpgradeTarget] = useState<any | null>(null);
  const [upgradeScope, setUpgradeScope] = useState('');
  const [upgradeCapacity, setUpgradeCapacity] = useState('');
  const [upgradeCapacityUnit, setUpgradeCapacityUnit] = useState<'KW' | 'MW'>('KW');
  const [upgradeSubService, setUpgradeSubService] = useState('Standard');
  const [upgradeReason, setUpgradeReason] = useState('');
  const [upgradeSubmitting, setUpgradeSubmitting] = useState(false);

  const [crModalTarget, setCrModalTarget] = useState<any | null>(null);
  const [crField, setCrField] = useState('plantCapacity');
  const [crRequestedValue, setCrRequestedValue] = useState('');
  const [crReason, setCrReason] = useState('');
  const [crSubmitting, setCrSubmitting] = useState(false);

  const [editTarget, setEditTarget] = useState<any | null>(null);
  const [editForm, setEditForm] = useState<{
    projectName: string;
    clientName: string;
    plantCapacity: string;
    capacityUnit: 'KW' | 'MW';
    scopeOfWork: string;
    subService: string;
    location: string;
    projectDate: string;
    designerEmail: string;
    assignedScopes: Record<string, string>;
  }>({
    projectName: '',
    clientName: '',
    plantCapacity: '',
    capacityUnit: 'KW',
    scopeOfWork: '',
    subService: 'Standard',
    location: '',
    projectDate: '',
    designerEmail: '',
    assignedScopes: {}
  });
  const [editSubmitting, setEditSubmitting] = useState(false);

  const showToast = useCallback((type: 'success' | 'error', text: string) => {
    setFeedbackBanner({ type, text });
  }, []);

  useEffect(() => {
    if (!feedbackBanner) return;
    const timer = setTimeout(() => setFeedbackBanner(null), 5000);
    return () => clearTimeout(timer);
  }, [feedbackBanner]);

  // Close column-header filter popovers on outside click or Escape
  useEffect(() => {
    if (!openHeaderFilter) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (tableHeaderRef.current && !tableHeaderRef.current.contains(e.target as Node)) {
        setOpenHeaderFilter(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenHeaderFilter(null);
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openHeaderFilter]);

  const buildDesignersList = useCallback((records: Array<{ id: string; data: any }>): StudioDesignerOption[] => {
    const map = new Map<string, StudioDesignerOption>();

    const registerCandidate = (docId: string, data: any) => {
      if (!data) return;
      const status = safeStringIdentifier(data.status).toLowerCase();
      if (status === 'inactive' || status === 'disabled' || data.active === false) return;

      const email = safeStringIdentifier(
        data.email ||
          data.officialWorkEmail ||
          data.workEmail ||
          data.officialEmail ||
          data.personalEmail ||
          data.personalEmailAddress
      ).toLowerCase();
      if (!email || !email.includes('@')) return;

      const roleStr = safeStringIdentifier(data.role || data.assignedRole || data.systemRole).toLowerCase();
      const desigStr = safeStringIdentifier(data.designation).toLowerCase();
      const deptStr = safeStringIdentifier(data.department).toLowerCase();

      const recordIsOwner =
        roleStr === 'owner' ||
        desigStr.includes('owner') ||
        desigStr.includes('co-founder') ||
        desigStr.includes('partner') ||
        deptStr.includes('executive');

      const recordIsDesigner =
        recordIsOwner ||
        deptStr.includes('design') ||
        deptStr.includes('engineering') ||
        desigStr.includes('designer') ||
        desigStr.includes('engineer') ||
        roleStr.includes('designer');

      if (!recordIsDesigner) return;

      const existing = map.get(email);
      const cleanName =
        safeStringIdentifier(data.name || data.employeeName || data.displayName) ||
        existing?.name ||
        email.split('@')[0];

      map.set(email, {
        id: existing?.id || docId,
        name: cleanName,
        email,
        department: safeStringIdentifier(data.department) || existing?.department || (recordIsOwner ? 'Executive' : 'Design & Engineering'),
        role: safeStringIdentifier(data.designation || data.role) || existing?.role || (recordIsOwner ? 'Owner / Partner' : 'Designer'),
        isOwner: recordIsOwner || Boolean(existing?.isOwner)
      });
    };

    records.forEach(({ id, data }) => registerCandidate(id, data));

    return Array.from(map.values()).sort((a, b) => {
      if (a.isOwner !== b.isOwner) return a.isOwner ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, []);

  const fetchDesigners = useCallback(async () => {
    if (!db) return;
    const records: Array<{ id: string; data: any }> = [];
    try {
      const primaryCollection = isOwner ? COLLECTIONS.EMPLOYEES : COLLECTIONS.STAFF_DIRECTORY;
      const snap = await getDocs(collection(db, primaryCollection));
      snap.forEach((docSnap) => records.push({ id: docSnap.id, data: docSnap.data() }));

      if (isOwner) {
        try {
          const userSnap = await getDocs(collection(db, COLLECTIONS.USERS));
          userSnap.forEach((docSnap) => records.push({ id: docSnap.id, data: docSnap.data() }));
        } catch (userErr) {
          console.warn('[DesignStudio] Optional /users designer scan skipped:', userErr);
        }
      }
      setDesigners(buildDesignersList(records));
    } catch (err) {
      console.warn('[DesignStudio] fetchDesigners error:', err);
    }
  }, [isOwner, buildDesignersList]);

  // Derive designers from shared DataCacheContext employees; fetch only if cache is cold
  useEffect(() => {
    if (cachedEmployees !== null) {
      setDesigners(
        buildDesignersList(
          (cachedEmployees as any[]).map((emp, idx) => ({
            id: String(emp?.id || idx),
            data: emp
          }))
        )
      );
      return;
    }

    void fetchDesigners();
  }, [cachedEmployees, buildDesignersList, fetchDesigners]);

  // Keep local state mirrored to DataCacheContext SSOT updates
  useEffect(() => {
    if (cachedProjects !== null) {
      setAllProjects(cachedProjects);
      setIsLoading(false);
    }
  }, [cachedProjects]);

  useEffect(() => {
    if (cachedClients !== null) {
      setClients(cachedClients as any[]);
    }
  }, [cachedClients]);

  useEffect(() => {
    if (cachedScopes !== null) {
      setScopes(cachedScopes as any[]);
    }
  }, [cachedScopes]);

  useEffect(() => {
    if (cachedChangeRequests !== null) {
      setChangeRequests(cachedChangeRequests);
    }
  }, [cachedChangeRequests]);

  // Fallback Firestore loaders:
  // - Non-owners strictly read stripped /clientDirectory (never /clients) when cache is cold/empty
  // - Owners keep full SSOT listeners when cache is cold
  useEffect(() => {
    if (!db || isOwner) return;
    if (Array.isArray(cachedClients) && cachedClients.length > 0) return;
    let active = true;
    getDocs(collection(db, COLLECTIONS.CLIENT_DIRECTORY))
      .then((snap) => {
        if (!active) return;
        const dirClients = snap.docs.map((d) => {
          const data = d.data() || {};
          return {
            id: d.id,
            companyName: data.companyName || data.name || 'Unknown Company',
            name: data.name || data.companyName || 'Unknown Company',
            city: data.city || '',
            location: data.location || data.city || '',
            status: data.status || 'approved',
            updatedAt: data.updatedAt || ''
          };
        });
        setClients(dirClients);
        setCachedClients(dirClients as any);
      })
      .catch((err) => {
        console.warn('[DesignStudio] /clientDirectory fetch warning:', err);
      });
    return () => {
      active = false;
    };
  }, [isOwner, cachedClients, setCachedClients]);

  useEffect(() => {
    if (!db || !isOwner) {
      if (!isOwner && cachedProjects !== null) {
        setIsLoading(false);
      }
      return;
    }

    const unsubs: (() => void)[] = [];

    if (cachedProjects === null) {
      setIsLoading(true);
      unsubs.push(
        onSnapshot(
          collection(db, COLLECTIONS.PROJECTS),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            setAllProjects(list);
            setCachedProjects(list);
            setIsLoading(false);
          },
          (err) => {
            console.warn('[DesignStudio] Projects listener error:', err);
            setIsLoading(false);
          }
        )
      );
    }

    if (cachedChangeRequests === null) {
      unsubs.push(
        onSnapshot(
          collection(db, COLLECTIONS.CHANGE_REQUESTS),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            setChangeRequests(list);
            setCachedChangeRequests(list);
          },
          (err) => {
            console.warn('[DesignStudio] Change requests listener error:', err);
          }
        )
      );
    }

    if (cachedClients === null) {
      unsubs.push(
        onSnapshot(
          collection(db, COLLECTIONS.CLIENTS),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            setClients(list);
            setCachedClients(list as any);
          },
          (err) => {
            console.warn('[DesignStudio] Clients listener error:', err);
          }
        )
      );
    }

    if (cachedScopes === null) {
      unsubs.push(
        onSnapshot(
          collection(db, COLLECTIONS.SCOPES),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            setScopes(list);
            setCachedScopes(list as any);
          },
          (err) => {
            console.warn('[DesignStudio] Scopes listener error:', err);
          }
        )
      );
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [
    isOwner,
    cachedProjects,
    cachedChangeRequests === null,
    cachedClients === null,
    cachedScopes === null,
    setCachedProjects,
    setCachedChangeRequests,
    setCachedClients,
    setCachedScopes
  ]);

  useEffect(() => {
    if (!isOwner && projectsTab === 'all_projects') {
      setProjectsTab('assigned');
    }
  }, [isOwner, projectsTab]);

  // Clean Designer Name resolution (NEVER leaks raw email addresses into the UI)
  const resolveDesignerDisplay = useCallback(
    (emailOrName: string | undefined | null, fallbackName?: string | null): string => {
      const raw = safeStringIdentifier(emailOrName);
      const explicitName = safeStringIdentifier(fallbackName);
      if (!raw) {
        return explicitName ? formatTwoPartName(explicitName) : 'Unassigned';
      }
      const lower = raw.toLowerCase();
      const found = designers.find((d) => d.email === lower);
      if (found) return formatTwoPartName(found.name);

      if (explicitName && !explicitName.includes('@')) {
        return formatTwoPartName(explicitName);
      }

      const enhanced = getEmployeeNameEnhanced(raw, designers);
      if (enhanced && !enhanced.includes('@')) {
        return formatTwoPartName(enhanced);
      }

      // Clean fallback from local-part if email is unknown in directory
      if (raw.includes('@')) {
        const handle = raw.split('@')[0].replace(/[0-9]+/g, ' ').replace(/[._-]+/g, ' ').trim();
        return handle ? toTitleCase(handle) : 'Designer';
      }
      return formatTwoPartName(raw);
    },
    [designers]
  );

  const sortedAllCompanyProjects = useMemo(() => {
    if (!isOwner) return [];
    return [...allProjects].sort((a, b) => {
      const tA = resolveProjectDateDetails(a).timestamp;
      const tB = resolveProjectDateDetails(b).timestamp;
      if (tB !== tA) return tB - tA;
      const cA = parseSafeDate(a.createdAt)?.getTime() || 0;
      const cB = parseSafeDate(b.createdAt)?.getTime() || 0;
      return cB - cA;
    });
  }, [allProjects, isOwner]);

  const myProjects = useMemo(() => {
    return [...allProjects]
      .filter((p) => isDesignerAssignedToProject(p, userEmailSet))
      .sort((a, b) => {
        const tA = resolveProjectDateDetails(a).timestamp;
        const tB = resolveProjectDateDetails(b).timestamp;
        if (tB !== tA) return tB - tA;
        const cA = parseSafeDate(a.createdAt)?.getTime() || 0;
        const cB = parseSafeDate(b.createdAt)?.getTime() || 0;
        return cB - cA;
      });
  }, [allProjects, userEmailSet]);

  const myActiveProjects = useMemo(
    () => myProjects.filter((p) => normalizeProjectStatus(p.status) !== CANONICAL_PROJECT_STATUS.COMPLETED),
    [myProjects]
  );

  const myCompletedProjects = useMemo(
    () => myProjects.filter((p) => normalizeProjectStatus(p.status) === CANONICAL_PROJECT_STATUS.COMPLETED),
    [myProjects]
  );

  // Change Request lookups by projectId
  const crByProjectId = useMemo(() => {
    const map = new Map<string, { total: number; pending: number }>();
    changeRequests.forEach((cr) => {
      const pid = safeStringIdentifier(cr.projectId);
      if (!pid) return;
      const prev = map.get(pid) || { total: 0, pending: 0 };
      const isPending = safeStringIdentifier(cr.status || 'pending').toLowerCase() === 'pending';
      map.set(pid, {
        total: prev.total + 1,
        pending: prev.pending + (isPending ? 1 : 0)
      });
    });
    return map;
  }, [changeRequests]);

  const myChangeRequests = useMemo(() => {
    const list = changeRequests.filter((cr) => {
      if (isOwner) return true;
      const reqBy = safeStringIdentifier(cr.requestedBy).toLowerCase();
      return Boolean(reqBy && userEmailSet.has(reqBy));
    });
    return list.sort((a, b) => {
      const tA = parseSafeDate(a.createdAt)?.getTime() || 0;
      const tB = parseSafeDate(b.createdAt)?.getTime() || 0;
      return tB - tA;
    });
  }, [changeRequests, userEmailSet, isOwner]);

  const pendingMyCrCount = useMemo(
    () => myChangeRequests.filter((r) => safeStringIdentifier(r.status || 'pending').toLowerCase() === 'pending').length,
    [myChangeRequests]
  );

  const filteredChangeRequests = useMemo(() => {
    return myChangeRequests.filter((cr) => {
      if (crStatusTab === 'all') return true;
      return safeStringIdentifier(cr.status || 'pending').toLowerCase() === crStatusTab;
    });
  }, [myChangeRequests, crStatusTab]);

  // Active dataset for current project sub-tab
  const activeDataset = useMemo(() => {
    if (projectsTab === 'all_projects' && isOwner) {
      return sortedAllCompanyProjects;
    }
    if (projectsTab === 'completed') {
      return myCompletedProjects;
    }
    return myActiveProjects;
  }, [projectsTab, isOwner, sortedAllCompanyProjects, myCompletedProjects, myActiveProjects]);

  // Filter Option Lists derived from activeDataset
  const clientHeaderOptions = useMemo(() => {
    const names = new Set<string>();
    activeDataset.forEach((p) => {
      const c = safeStringIdentifier(p.clientName);
      if (c) names.add(c);
    });
    const list = Array.from(names).sort((a, b) => a.localeCompare(b));
    const q = clientPopoverSearch.trim().toLowerCase();
    return q ? list.filter((n) => n.toLowerCase().includes(q)) : list;
  }, [activeDataset, clientPopoverSearch]);

  const scopeHeaderOptions = useMemo(() => {
    const map = new Map<string, string>();
    activeDataset.forEach((p) => {
      const formatted = formatScopeDisplay(p.scopeOfWork || p.scope);
      if (!formatted) return;
      const normKey = normalizeScopeKey(formatted);
      if (normKey && !map.has(normKey)) {
        map.set(normKey, formatted);
      }
    });
    return Array.from(map.entries())
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [activeDataset]);

  const designerHeaderOptions = useMemo(() => {
    const map = new Map<string, string>();
    designers.forEach((d) => map.set(d.email, formatTwoPartName(d.name)));
    activeDataset.forEach((p) => {
      const email = safeStringIdentifier(p.designerEmail).toLowerCase();
      if (email && !map.has(email)) {
        map.set(email, resolveDesignerDisplay(email, p.designerName));
      }
    });
    return Array.from(map.entries())
      .map(([email, name]) => ({ email, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [designers, activeDataset, resolveDesignerDisplay]);

  const yearHeaderOptions = useMemo(() => {
    const years = new Set<number>();
    activeDataset.forEach((p) => {
      const { dateObj } = resolveProjectDateDetails(p);
      years.add(dateObj.getFullYear());
    });
    return Array.from(years).sort((a, b) => b - a);
  }, [activeDataset]);

  const dynamicScopeOptions: SearchableSelectOption[] = useMemo(() => {
    const map = new Map<string, string>();
    const addCandidate = (raw: unknown) => {
      const formatted = formatScopeDisplay(raw);
      if (!formatted) return;
      const key = normalizeScopeKey(formatted);
      if (key && !map.has(key)) {
        map.set(key, formatted);
      }
    };
    DEFAULT_SCOPE_SUGGESTIONS.forEach(addCandidate);
    scopes.forEach((s) => addCandidate(s.name || s.scope));
    allProjects.forEach((p) => addCandidate(p.scopeOfWork || p.scope));
    return Array.from(map.values())
      .sort((a, b) => a.localeCompare(b))
      .map((s) => ({ value: s, label: s }));
  }, [scopes, allProjects]);

  const dynamicClientOptions: SearchableSelectOption[] = useMemo(() => {
    const set = new Set<string>();
    clients.forEach((c) => {
      const name = safeStringIdentifier(c.companyName || c.name);
      if (name) set.add(name);
    });
    allProjects.forEach((p) => {
      const name = safeStringIdentifier(p.clientName);
      if (name) set.add(name);
    });
    return Array.from(set)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ value: name, label: name }));
  }, [clients, allProjects]);

  const approvedClients = useMemo(() => {
    const map = new Map<string, any>();
    clients.forEach((c) => {
      const status = safeStringIdentifier(c.status).toLowerCase();
      if (status && status !== 'approved' && status !== 'active') return;
      const companyName = safeStringIdentifier(c.companyName || c.name);
      if (!companyName) return;
      const key = companyName.toLowerCase();
      if (!map.has(key)) {
        map.set(key, c);
      }
    });
    return Array.from(map.values()).sort((a, b) =>
      safeStringIdentifier(a.companyName || a.name).localeCompare(
        safeStringIdentifier(b.companyName || b.name)
      )
    );
  }, [clients]);

  const approvedClientOptions: SearchableSelectOption[] = useMemo(() => {
    return approvedClients.map((c) => {
      const name = safeStringIdentifier(c.companyName || c.name);
      return {
        value: safeStringIdentifier(c.id) || name,
        label: name,
        subLabel: safeStringIdentifier(c.city || c.location) || undefined
      };
    });
  }, [approvedClients]);

  const selectedAddClient = useMemo(() => {
    if (!addProjectForm.clientKey) return null;
    return (
      approvedClients.find(
        (c) =>
          safeStringIdentifier(c.id) === addProjectForm.clientKey ||
          safeStringIdentifier(c.companyName || c.name) === addProjectForm.clientKey
      ) || null
    );
  }, [approvedClients, addProjectForm.clientKey]);

  const availableSubServices = useMemo(() => {
    const targetNorm = normalizeScopeKey(formatScopeDisplay(addProjectForm.scopeOfWork));
    const matchedScope = scopes.find(
      (s) => normalizeScopeKey(formatScopeDisplay(s.name || s.scope)) === targetNorm
    );
    if (matchedScope && Array.isArray(matchedScope.subServices) && matchedScope.subServices.length > 0) {
      const set = new Set<string>(['Standard']);
      matchedScope.subServices.forEach((sub: any) => {
        const clean = safeStringIdentifier(sub);
        if (clean) set.add(clean);
      });
      return Array.from(set);
    }
    return DEFAULT_SUB_SERVICES;
  }, [scopes, addProjectForm.scopeOfWork]);

  const nextSequenceNumber = useMemo(() => {
    let maxSeq = allProjects.length;
    allProjects.forEach((p) => {
      const candidates = [p.projectNumber, p.srNumber, p.srNo];
      for (const cand of candidates) {
        const str = safeStringIdentifier(cand);
        if (!str) continue;
        const tailMatch = str.match(/(\d+)$/);
        if (tailMatch) {
          const n = Number(tailMatch[1]);
          if (Number.isFinite(n) && n > maxSeq && n < 100000) {
            maxSeq = n;
          }
        }
      }
    });
    return maxSeq + 1;
  }, [allProjects]);

  const previewProjectCode = useMemo(() => {
    const clientName = safeStringIdentifier(
      selectedAddClient?.companyName || selectedAddClient?.name || 'SOL'
    );
    return generateProjectCode(
      clientName || 'SOL',
      nextSequenceNumber,
      addProjectForm.projectDate || new Date()
    );
  }, [selectedAddClient, nextSequenceNumber, addProjectForm.projectDate]);

  // Real-time 4-field duplicate detection: Client + Project Name + Plant Capacity + Scope of Work
  const matchedDuplicateProject = useMemo(() => {
    if (!isAddModalOpen) return null;
    const cName = safeStringIdentifier(
      selectedAddClient?.companyName || selectedAddClient?.name
    ).toLowerCase();
    const cId = safeStringIdentifier(selectedAddClient?.id);
    const pName = addProjectForm.projectName.trim().toLowerCase();
    const capNum = Number(addProjectForm.plantCapacity);
    const scopeNorm = normalizeScopeKey(formatScopeDisplay(addProjectForm.scopeOfWork));

    if (!cName || !pName || !Number.isFinite(capNum) || capNum <= 0 || !scopeNorm) {
      return null;
    }

    const inputKw = addProjectForm.capacityUnit === 'MW' ? capNum * 1000 : capNum;

    return (
      allProjects.find((p) => {
        const exClientId = safeStringIdentifier(p.clientId);
        const exClientName = safeStringIdentifier(p.clientName || p.client).toLowerCase();
        const clientMatches =
          (cId && exClientId && cId === exClientId) || (cName && exClientName === cName);
        if (!clientMatches) return false;

        const exProjName = safeStringIdentifier(p.projectName || p.name).toLowerCase();
        if (!exProjName || exProjName !== pName) return false;

        const exCapRaw = Number(p.plantCapacity ?? p.systemCapacity ?? p.capacity);
        if (!Number.isFinite(exCapRaw)) return false;
        const exUnit = String(p.capacityUnit || 'KW').toUpperCase() === 'MW' ? 'MW' : 'KW';
        const exKw = exUnit === 'MW' ? exCapRaw * 1000 : exCapRaw;
        if (Math.abs(exKw - inputKw) > 0.01) return false;

        const exScopeNorm = normalizeScopeKey(formatScopeDisplay(p.scopeOfWork || p.scope));
        return exScopeNorm === scopeNorm;
      }) || null
    );
  }, [isAddModalOpen, selectedAddClient, addProjectForm, allProjects]);

  // Clean Designer Dropdown Options (NO raw email strings in labels or subLabels!)
  const designerSelectOptions: SearchableSelectOption[] = useMemo(() => {
    return designers.map((d) => ({
      value: d.email,
      label: d.isOwner ? `${formatTwoPartName(d.name)} (Partner)` : formatTwoPartName(d.name)
    }));
  }, [designers]);

  // Apply Search & Column Filters
  const filteredProjects = useMemo(() => {
    const q = effectiveSearch.trim().toLowerCase();
    return activeDataset.filter((p) => {
      if (q) {
        const srFormatted = formatProjectSrNo(p, 1).toLowerCase();
        const srRaw = safeStringIdentifier(p.srNo || p.srNumber || p.projectNumber).toLowerCase();
        const pName = safeStringIdentifier(p.projectName || p.name).toLowerCase();
        const cName = safeStringIdentifier(p.clientName).toLowerCase();
        const scope = formatScopeDisplay(p.scopeOfWork || p.scope).toLowerCase();
        const scopeRaw = safeStringIdentifier(p.scopeOfWork || p.scope).toLowerCase();
        const sub = safeStringIdentifier(p.subService).toLowerCase();
        const dName = resolveDesignerDisplay(p.designerEmail, p.designerName).toLowerCase();
        const matches =
          srFormatted.includes(q) ||
          srRaw.includes(q) ||
          pName.includes(q) ||
          cName.includes(q) ||
          scope.includes(q) ||
          scopeRaw.includes(q) ||
          sub.includes(q) ||
          dName.includes(q);
        if (!matches) return false;
      }

      if (clientFilter && safeStringIdentifier(p.clientName) !== clientFilter) return false;
      if (scopeFilter) {
        const pScopeNorm = normalizeScopeKey(formatScopeDisplay(p.scopeOfWork || p.scope));
        if (pScopeNorm !== scopeFilter) return false;
      }
      if (statusFilter && normalizeProjectStatus(p.status) !== statusFilter) return false;

      if (designerFilter) {
        const singleSet = new Set([designerFilter.toLowerCase()]);
        if (!isDesignerAssignedToProject(p, singleSet)) return false;
      }

      if (crFilter) {
        const hasCr = (crByProjectId.get(p.id)?.total || 0) > 0;
        if (crFilter === 'yes' && !hasCr) return false;
        if (crFilter === 'no' && hasCr) return false;
      }

      if (monthFilter !== 'all' || yearFilter !== 'all') {
        const { dateObj } = resolveProjectDateDetails(p);
        if (yearFilter !== 'all' && dateObj.getFullYear() !== Number(yearFilter)) return false;
        if (monthFilter !== 'all' && dateObj.getMonth() !== Number(monthFilter)) return false;
      }

      return true;
    });
  }, [
    activeDataset,
    effectiveSearch,
    clientFilter,
    scopeFilter,
    statusFilter,
    designerFilter,
    crFilter,
    monthFilter,
    yearFilter,
    crByProjectId,
    resolveDesignerDisplay
  ]);

  useEffect(() => {
    setCurrentPage(1);
  }, [projectsTab, effectiveSearch, clientFilter, scopeFilter, statusFilter, designerFilter, crFilter, monthFilter, yearFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredProjects.length / PAGE_SIZE));
  const paginatedProjects = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredProjects.slice(start, start + PAGE_SIZE);
  }, [filteredProjects, currentPage]);

  const clearAllFilters = () => {
    setSearchQuery('');
    setClientFilter('');
    setClientPopoverSearch('');
    setScopeFilter('');
    setDesignerFilter('');
    setStatusFilter('');
    setCrFilter('');
    setMonthFilter('all');
    setYearFilter('all');
    setOpenHeaderFilter(null);
    setCurrentPage(1);
  };

  const hasActiveFilters = Boolean(
    searchQuery ||
      clientFilter ||
      scopeFilter ||
      designerFilter ||
      statusFilter ||
      crFilter ||
      monthFilter !== 'all' ||
      yearFilter !== 'all'
  );

  // KPI Metrics (scoped to current user's queue)
  const kpiStats = useMemo(() => {
    const active = myActiveProjects.length;
    const inProgress = myProjects.filter((p) => {
      const s = normalizeProjectStatus(p.status);
      return s === CANONICAL_PROJECT_STATUS.IN_PROGRESS || s === CANONICAL_PROJECT_STATUS.REVISION_REQUESTED;
    }).length;
    const underReview = myProjects.filter((p) => {
      const s = normalizeProjectStatus(p.status);
      return s === CANONICAL_PROJECT_STATUS.SUBMITTED || s === CANONICAL_PROJECT_STATUS.UNDER_REVIEW;
    }).length;
    const completed = myCompletedProjects.length;
    return { active, inProgress, underReview, completed };
  }, [myProjects, myActiveProjects, myCompletedProjects]);

  // Handlers
  const openAddProjectModal = () => {
    setAddProjectError('');
    const matchedSelfDesigner = designers.find((d) => userEmailSet.has(d.email));
    const defaultEmail = safeStringIdentifier(
      matchedSelfDesigner?.email ||
        lockedEmail ||
        auth.currentUser?.email ||
        primaryUserEmail
    ).toLowerCase();

    setAddProjectForm({
      clientKey: '',
      projectName: '',
      plantCapacity: '',
      capacityUnit: 'KW',
      scopeOfWork: 'Pre-Design',
      subService: 'Standard',
      projectDate: new Date().toISOString().split('T')[0],
      location: '',
      designerEmail: defaultEmail
    });
    setIsAddModalOpen(true);
  };

  const submitNewProject = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddProjectError('');

    const clientName = safeStringIdentifier(
      selectedAddClient?.companyName || selectedAddClient?.name
    );
    if (!clientName) {
      setAddProjectError('Please select an approved client.');
      return;
    }

    const trimmedProjectName = addProjectForm.projectName.trim();
    if (!trimmedProjectName) {
      setAddProjectError('Please enter a project name.');
      return;
    }

    const parsedCapacity = Number(addProjectForm.plantCapacity);
    if (!Number.isFinite(parsedCapacity) || parsedCapacity <= 0) {
      setAddProjectError('Please enter a valid finite plant capacity greater than 0.');
      return;
    }

    const canonicalScope = formatScopeDisplay(addProjectForm.scopeOfWork);
    if (!canonicalScope) {
      setAddProjectError('Please select a scope of work.');
      return;
    }

    const selfEmail = safeStringIdentifier(
      lockedEmail || auth.currentUser?.email || primaryUserEmail
    ).toLowerCase();
    const assignedEmail =
      isOwner && addProjectForm.designerEmail.trim()
        ? addProjectForm.designerEmail.trim().toLowerCase()
        : selfEmail;

    if (!assignedEmail || !assignedEmail.includes('@')) {
      setAddProjectError('Active user session email is missing. Please sign in again.');
      return;
    }

    setAddProjectSubmitting(true);
    try {
      const initialScopeKey = toCanonicalScopeKey(canonicalScope);
      const projectDateStr =
        addProjectForm.projectDate || new Date().toISOString().split('T')[0];
      const designerDisplayName = resolveDesignerDisplay(assignedEmail, userName);
      const createdByEmail = selfEmail || assignedEmail;
      const cleanPayload = sanitizeFirestorePayload({
        projectNumber: previewProjectCode,
        srNumber: previewProjectCode,
        srNo: previewProjectCode,
        projectName: trimmedProjectName,
        name: trimmedProjectName,
        clientId: safeStringIdentifier(selectedAddClient?.id),
        clientName,
        scopeOfWork: canonicalScope,
        scope: canonicalScope,
        subService: safeStringIdentifier(addProjectForm.subService) || 'Standard',
        plantCapacity: parsedCapacity,
        systemCapacity: parsedCapacity,
        capacity: parsedCapacity,
        capacityUnit: addProjectForm.capacityUnit === 'MW' ? 'MW' : 'KW',
        location:
          addProjectForm.location.trim() ||
          safeStringIdentifier(selectedAddClient?.city || selectedAddClient?.location),
        projectDate: projectDateStr,
        date: projectDateStr,
        designerEmail: assignedEmail,
        assignedDesigner: assignedEmail,
        designerName: designerDisplayName,
        assignedScopes: {
          [initialScopeKey]: assignedEmail
        },
        status: CANONICAL_PROJECT_STATUS.ASSIGNED,
        pricingCategory: safeStringIdentifier(selectedAddClient?.pricingCategory || 'T1'),
        salesPersonEmail: safeStringIdentifier(selectedAddClient?.salesPersonEmail),
        salesPersonName: safeStringIdentifier(
          selectedAddClient?.salesPersonName || selectedAddClient?.salesPerson
        ),
        createdBy: createdByEmail,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });

      await addDoc(collection(db, COLLECTIONS.PROJECTS), cleanPayload);

      setIsAddModalOpen(false);
      setSubTab('dashboard');
      setProjectsTab(
        isOwner && !userEmailSet.has(assignedEmail) ? 'all_projects' : 'assigned'
      );
      setCurrentPage(1);
      showToast(
        'success',
        `Created project "${trimmedProjectName}" (${previewProjectCode}) for ${designerDisplayName}.`
      );
    } catch (err: any) {
      console.error('[DesignStudio] Create project error:', err);
      const msg = err?.message || 'Failed to create project in Firestore.';
      setAddProjectError(msg);
      showToast('error', msg);
    } finally {
      setAddProjectSubmitting(false);
    }
  };

  const handleStatusChange = async (project: any, newStatus: string) => {
    if (!project?.id || !newStatus) return;
    const canonical = normalizeProjectStatus(newStatus);
    setStatusUpdatingId(project.id);
    try {
      const payload = sanitizeFirestorePayload({
        status: canonical,
        updatedAt: serverTimestamp(),
        ...(canonical === CANONICAL_PROJECT_STATUS.COMPLETED
          ? { completedDate: new Date().toISOString().split('T')[0] }
          : {})
      });
      await updateDoc(doc(db, COLLECTIONS.PROJECTS, project.id), payload);
      showToast(
        'success',
        `Updated "${project.projectName || project.projectNumber || 'Project'}" to ${CANONICAL_STATUS_LABELS[canonical]}.`
      );
    } catch (err: any) {
      console.error('[DesignStudio] Status update error:', err);
      showToast('error', err?.message || 'Could not update project status.');
    } finally {
      setStatusUpdatingId(null);
    }
  };

  const openTransferModal = (project: any) => {
    setTransferTarget(project);
    setTransferDesignerEmail(safeStringIdentifier(project.designerEmail).toLowerCase());
    setTransferReason('');
  };

  const handleConfirmTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferTarget?.id || !transferDesignerEmail) return;
    setTransferSubmitting(true);
    const chosenDesigner = designers.find((d) => d.email === transferDesignerEmail.toLowerCase());
    const targetName = chosenDesigner?.name || resolveDesignerDisplay(transferDesignerEmail);

    try {
      if (isOwner) {
        const updatedScopes =
          transferTarget.assignedScopes && typeof transferTarget.assignedScopes === 'object'
            ? Object.keys(transferTarget.assignedScopes).reduce<Record<string, string>>((acc, key) => {
                acc[key] = transferDesignerEmail.toLowerCase();
                return acc;
              }, {})
            : undefined;

        const payload = sanitizeFirestorePayload({
          designerEmail: transferDesignerEmail.toLowerCase(),
          designerName: targetName,
          assignedDesigner: transferDesignerEmail.toLowerCase(),
          ...(updatedScopes ? { assignedScopes: updatedScopes } : {}),
          updatedAt: serverTimestamp()
        });
        await updateDoc(doc(db, COLLECTIONS.PROJECTS, transferTarget.id), payload);
        showToast('success', `Transferred "${transferTarget.projectName || 'Project'}" to ${formatTwoPartName(targetName)}.`);
      } else {
        const crPayload = sanitizeFirestorePayload({
          projectId: transferTarget.id,
          projectNumber: formatProjectSrNo(transferTarget),
          projectName: safeStringIdentifier(transferTarget.projectName || 'Project'),
          requestedBy: primaryUserEmail || userName || 'designer@solarithmdesign.com',
          fieldToChange: 'designerEmail',
          currentValue: resolveDesignerDisplay(transferTarget.designerEmail, transferTarget.designerName),
          requestedValue: transferDesignerEmail.toLowerCase(),
          reason: transferReason.trim() || `Requested transfer to ${formatTwoPartName(targetName)}`,
          status: 'pending',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        await addDoc(collection(db, COLLECTIONS.CHANGE_REQUESTS), crPayload);
        showToast('success', 'Transfer request submitted for executive approval.');
      }
      setTransferTarget(null);
    } catch (err: any) {
      console.error('[DesignStudio] Transfer error:', err);
      showToast('error', err?.message || 'Failed to transfer project.');
    } finally {
      setTransferSubmitting(false);
    }
  };

  const openUpgradeModal = (project: any) => {
    setUpgradeTarget(project);
    setUpgradeScope(formatScopeDisplay(project.scopeOfWork || project.scope));
    setUpgradeCapacity(
      project.plantCapacity !== undefined && project.plantCapacity !== null
        ? String(project.plantCapacity)
        : ''
    );
    setUpgradeCapacityUnit(
      String(project.capacityUnit || 'KW').toUpperCase() === 'MW' ? 'MW' : 'KW'
    );
    setUpgradeSubService(safeStringIdentifier(project.subService) || 'Standard');
    setUpgradeReason('');
  };

  const handleConfirmUpgrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!upgradeTarget?.id) return;
    setUpgradeSubmitting(true);
    const parsedCap = upgradeCapacity.trim() === '' ? 0 : Number(upgradeCapacity);

    try {
      if (isOwner) {
        const upgradeRecord = buildUpgradeRecordIfChanged(
          upgradeTarget,
          {
            scopeOfWork: upgradeScope,
            plantCapacity: parsedCap,
            calculatedCost: upgradeTarget.calculatedCost
          },
          upgradeReason.trim() || 'Scope/Capacity updated from Design Studio'
        );

        const payload = sanitizeFirestorePayload({
          scopeOfWork: upgradeScope,
          plantCapacity: parsedCap,
          systemCapacity: parsedCap,
          capacity: parsedCap,
          capacityUnit: upgradeCapacityUnit,
          subService: upgradeSubService || 'Standard',
          ...(upgradeRecord
            ? {
                upgradeHistory: [
                  ...(Array.isArray(upgradeTarget.upgradeHistory) ? upgradeTarget.upgradeHistory : []),
                  upgradeRecord
                ]
              }
            : {}),
          updatedAt: serverTimestamp()
        });
        await updateDoc(doc(db, COLLECTIONS.PROJECTS, upgradeTarget.id), payload);
        showToast('success', `Scope & specifications updated on "${upgradeTarget.projectName || 'Project'}".`);
      } else {
        const crPayload = sanitizeFirestorePayload({
          projectId: upgradeTarget.id,
          projectNumber: formatProjectSrNo(upgradeTarget),
          projectName: safeStringIdentifier(upgradeTarget.projectName || 'Project'),
          requestedBy: primaryUserEmail || userName || 'designer@solarithmdesign.com',
          fieldToChange:
            normalizeScopeKey(upgradeScope) !== normalizeScopeKey(formatScopeDisplay(upgradeTarget.scopeOfWork || upgradeTarget.scope))
              ? 'scopeOfWork'
              : 'plantCapacity',
          currentValue:
            normalizeScopeKey(upgradeScope) !== normalizeScopeKey(formatScopeDisplay(upgradeTarget.scopeOfWork || upgradeTarget.scope))
              ? formatScopeDisplay(upgradeTarget.scopeOfWork || upgradeTarget.scope)
              : formatCapacity(upgradeTarget.plantCapacity ?? 0, upgradeTarget.capacityUnit),
          requestedValue:
            normalizeScopeKey(upgradeScope) !== normalizeScopeKey(formatScopeDisplay(upgradeTarget.scopeOfWork || upgradeTarget.scope))
              ? upgradeScope
              : formatCapacity(parsedCap, upgradeCapacityUnit),
          reason:
            upgradeReason.trim() ||
            `Upgrade requested: Scope=${upgradeScope}, Capacity=${parsedCap} ${upgradeCapacityUnit}, Sub-Service=${upgradeSubService}`,
          status: 'pending',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        await addDoc(collection(db, COLLECTIONS.CHANGE_REQUESTS), crPayload);
        showToast('success', 'Scope upgrade request submitted to Executive Approvals.');
      }
      setUpgradeTarget(null);
    } catch (err: any) {
      console.error('[DesignStudio] Scope upgrade error:', err);
      showToast('error', err?.message || 'Could not process scope upgrade.');
    } finally {
      setUpgradeSubmitting(false);
    }
  };

  const openChangeRequestModal = (project: any) => {
    setCrModalTarget(project);
    setCrField('plantCapacity');
    setCrRequestedValue('');
    setCrReason('');
  };

  const getCurrentFieldValueForCR = (project: any, field: string): string => {
    if (!project) return '—';
    switch (field) {
      case 'plantCapacity':
        return formatCapacity(project.plantCapacity ?? project.capacity, project.capacityUnit);
      case 'scopeOfWork':
        return formatScopeDisplay(project.scopeOfWork || project.scope) || '—';
      case 'subService':
        return safeStringIdentifier(project.subService) || 'Standard';
      case 'designerEmail':
        return resolveDesignerDisplay(project.designerEmail, project.designerName);
      case 'projectName':
        return safeStringIdentifier(project.projectName) || 'Untitled';
      default:
        return safeStringIdentifier(project[field]) || '—';
    }
  };

  const submitChangeRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!crModalTarget?.id || !crRequestedValue.trim()) return;
    setCrSubmitting(true);
    try {
      const currentVal = getCurrentFieldValueForCR(crModalTarget, crField);
      const payload = sanitizeFirestorePayload({
        projectId: crModalTarget.id,
        projectNumber: formatProjectSrNo(crModalTarget),
        projectName: safeStringIdentifier(crModalTarget.projectName || 'Project'),
        requestedBy: primaryUserEmail || userName || 'designer@solarithmdesign.com',
        fieldToChange: crField,
        currentValue: currentVal,
        requestedValue: crRequestedValue.trim(),
        reason: crReason.trim() || 'Engineering field modification requested via Design Studio',
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      await addDoc(collection(db, COLLECTIONS.CHANGE_REQUESTS), payload);
      showToast('success', 'Change request submitted for executive review.');
      setCrModalTarget(null);
    } catch (err: any) {
      console.error('[DesignStudio] Change request submission failed:', err);
      showToast('error', err?.message || 'Failed to submit change request.');
    } finally {
      setCrSubmitting(false);
    }
  };

  // Owner-Only Edit Details Modal
  const openEditDetailsModal = (project: any) => {
    if (!isOwner) return;
    const { dateObj } = resolveProjectDateDetails(project);
    const isoDate = formatSafeDate(dateObj, 'input') || new Date().toISOString().split('T')[0];
    const scopeStr = formatScopeDisplay(project.scopeOfWork || project.scope);
    const scopeSegments = getCompoundScopeBreakdown(scopeStr);
    const initialAssignedScopes: Record<string, string> = {};
    if (project.assignedScopes && typeof project.assignedScopes === 'object') {
      Object.entries(project.assignedScopes).forEach(([k, v]) => {
        if (v) initialAssignedScopes[k] = safeStringIdentifier(v).toLowerCase();
      });
    } else if (scopeSegments.length > 1) {
      const defaultDes = safeStringIdentifier(project.designerEmail).toLowerCase();
      scopeSegments.forEach((seg: string) => {
        initialAssignedScopes[seg] = defaultDes;
      });
    }

    setEditTarget(project);
    setEditForm({
      projectName: safeStringIdentifier(project.projectName || project.name),
      clientName: safeStringIdentifier(project.clientName),
      plantCapacity:
        project.plantCapacity !== undefined && project.plantCapacity !== null
          ? String(project.plantCapacity)
          : '',
      capacityUnit: String(project.capacityUnit || 'KW').toUpperCase() === 'MW' ? 'MW' : 'KW',
      scopeOfWork: scopeStr,
      subService: safeStringIdentifier(project.subService) || 'Standard',
      location: safeStringIdentifier(project.location),
      projectDate: isoDate,
      designerEmail: safeStringIdentifier(project.designerEmail).toLowerCase(),
      assignedScopes: initialAssignedScopes
    });
  };

  const handleSaveOwnerEditDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner || !editTarget?.id) return;
    setEditSubmitting(true);

    try {
      const numCap = editForm.plantCapacity.trim() === '' ? 0 : Number(editForm.plantCapacity);
      const matchedDesigner = designers.find((d) => d.email === editForm.designerEmail.toLowerCase());
      const resolvedDesignerName = matchedDesigner?.name || editTarget.designerName || resolveDesignerDisplay(editForm.designerEmail);
      const cleanAssignedScopes =
        Object.keys(editForm.assignedScopes).length > 0 ? editForm.assignedScopes : undefined;

      const payload = sanitizeFirestorePayload({
        projectName: editForm.projectName.trim(),
        clientName: editForm.clientName.trim(),
        plantCapacity: Number.isFinite(numCap) ? numCap : 0,
        systemCapacity: Number.isFinite(numCap) ? numCap : 0,
        capacity: Number.isFinite(numCap) ? numCap : 0,
        capacityUnit: editForm.capacityUnit,
        scopeOfWork: editForm.scopeOfWork.trim(),
        subService: editForm.subService.trim() || 'Standard',
        location: editForm.location.trim(),
        projectDate: editForm.projectDate,
        date: editForm.projectDate,
        designerEmail: editForm.designerEmail.toLowerCase().trim(),
        assignedDesigner: editForm.designerEmail.toLowerCase().trim(),
        designerName: resolvedDesignerName,
        ...(cleanAssignedScopes ? { assignedScopes: cleanAssignedScopes } : {}),
        updatedAt: serverTimestamp()
      });

      await updateDoc(doc(db, COLLECTIONS.PROJECTS, editTarget.id), payload);
      showToast('success', `Saved details for "${editForm.projectName || editTarget.projectNumber}".`);
      setEditTarget(null);
    } catch (err: any) {
      console.error('[DesignStudio] Owner edit save error:', err);
      showToast('error', err?.message || 'Could not save project details.');
    } finally {
      setEditSubmitting(false);
    }
  };

  const showAssignedDesignerCol = projectsTab === 'all_projects' && isOwner;

  return (
    <div className="w-full space-y-5">
      {/* Studio Toolbar Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-gray-200 dark:border-[#2E2E2E] pb-4">
        <div>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white tracking-tight">
            Design Studio
          </h2>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 flex flex-wrap items-center gap-1.5">
            <span>{isOwner ? 'Executive Engineering Workspace' : 'Assigned Engineering Queue'}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatNumericMetric(myActiveProjects.length)} Active</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatNumericMetric(myCompletedProjects.length)} Completed</span>
            {isOwner && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{formatNumericMetric(sortedAllCompanyProjects.length)} Company Total</span>
              </>
            )}
          </p>
        </div>

        {/* Sub-Tab Bar: Dashboard | My Change Requests */}
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <div className="flex items-center gap-1 p-1 bg-gray-100 dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl">
            <button
              type="button"
              onClick={() => setSubTab('dashboard')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'dashboard'
                  ? 'bg-white dark:bg-[#2A2A2A] text-gray-900 dark:text-white shadow-xs'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              Dashboard
            </button>
            <button
              type="button"
              onClick={() => setSubTab('change_requests')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 ${
                subTab === 'change_requests'
                  ? 'bg-white dark:bg-[#2A2A2A] text-gray-900 dark:text-white shadow-xs'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              <span>My Change Requests</span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums leading-none ${
                  pendingMyCrCount > 0
                    ? 'bg-[#D4AF37] text-black'
                    : 'bg-gray-200 dark:bg-[#333333] text-gray-700 dark:text-gray-300'
                }`}
              >
                {pendingMyCrCount}
              </span>
            </button>
          </div>

          <button
            type="button"
            onClick={fetchDesigners}
            className="p-2 rounded-xl border border-gray-200 dark:border-[#333333] bg-white dark:bg-[#1E1E1E] text-gray-600 dark:text-gray-300 hover:border-[#D4AF37] hover:text-[#D4AF37] transition-colors cursor-pointer"
            title="Refresh live designer directory"
            aria-label="Refresh designer directory"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Inline Feedback Notice */}
      {feedbackBanner && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
            feedbackBanner.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
          }`}
        >
          <span>{feedbackBanner.text}</span>
          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            className="p-0.5 hover:opacity-75 cursor-pointer"
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {subTab === 'dashboard' ? (
        <div className="space-y-5">
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl p-4">
              <div className="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
                <span>Assigned Active</span>
                <FolderKanban className="w-4 h-4 text-[#D4AF37]" />
              </div>
              <div className="mt-2 text-2xl font-bold tabular-nums text-gray-900 dark:text-white">
                {formatNumericMetric(kpiStats.active)}
              </div>
            </div>

            <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl p-4">
              <div className="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
                <span>In Progress / Revision</span>
                <Clock className="w-4 h-4 text-amber-500" />
              </div>
              <div className="mt-2 text-2xl font-bold tabular-nums text-gray-900 dark:text-white">
                {formatNumericMetric(kpiStats.inProgress)}
              </div>
            </div>

            <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl p-4">
              <div className="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
                <span>Submitted / Under Review</span>
                <FileCheck2 className="w-4 h-4 text-sky-500" />
              </div>
              <div className="mt-2 text-2xl font-bold tabular-nums text-gray-900 dark:text-white">
                {formatNumericMetric(kpiStats.underReview)}
              </div>
            </div>

            <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl p-4">
              <div className="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
                <span>Completed Projects</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-500" />
              </div>
              <div className="mt-2 text-2xl font-bold tabular-nums text-gray-900 dark:text-white">
                {formatNumericMetric(kpiStats.completed)}
              </div>
            </div>
          </div>

          {/* 3-Tab Switcher & Global Search */}
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-gray-100 dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl self-start">
              <button
                type="button"
                onClick={() => setProjectsTab('assigned')}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  projectsTab === 'assigned'
                    ? 'bg-[#D4AF37] text-black shadow-xs'
                    : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                Assigned Projects ({myActiveProjects.length})
              </button>
              <button
                type="button"
                onClick={() => setProjectsTab('completed')}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  projectsTab === 'completed'
                    ? 'bg-[#D4AF37] text-black shadow-xs'
                    : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                Completed Projects ({myCompletedProjects.length})
              </button>
              {isOwner && (
                <button
                  type="button"
                  onClick={() => setProjectsTab('all_projects')}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    projectsTab === 'all_projects'
                      ? 'bg-[#D4AF37] text-black shadow-xs'
                      : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  All Projects ({sortedAllCompanyProjects.length})
                </button>
              )}
            </div>

            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 w-full lg:w-auto">
              <div className="relative flex-1 lg:w-72">
                <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search sr. no, client, project, scope..."
                  className="w-full pl-9 pr-8 py-2 text-xs rounded-xl bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:border-[#D4AF37]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 cursor-pointer"
                    aria-label="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="px-3 py-2 rounded-xl border border-gray-200 dark:border-[#333333] bg-white dark:bg-[#1E1E1E] text-xs font-medium text-amber-600 dark:text-amber-400 hover:border-[#D4AF37] whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              )}
              <button
                type="button"
                onClick={openAddProjectModal}
                className="px-3.5 py-2 rounded-xl bg-[#D4AF37] hover:bg-[#B5952F] text-black font-bold text-xs whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 shadow-xs transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Project</span>
              </button>
            </div>
          </div>

          {/* Projects Data Table */}
          <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl overflow-visible">
            {isLoading ? (
              <div className="p-6 space-y-3">
                {[1, 2, 3, 4, 5].map((i) => (
                  <div
                    key={i}
                    className="h-11 rounded-lg bg-gray-100 dark:bg-[#262626] animate-pulse"
                  />
                ))}
              </div>
            ) : paginatedProjects.length === 0 ? (
              <div className="py-16 px-6 text-center">
                <Layers className="w-10 h-10 text-gray-300 dark:text-gray-600 mx-auto mb-3" />
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
                  {hasActiveFilters
                    ? 'No matching projects found'
                    : projectsTab === 'completed'
                      ? 'No completed projects in your queue yet'
                      : projectsTab === 'all_projects'
                        ? 'No company projects recorded yet'
                        : 'No active projects assigned to you'}
                </h3>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 max-w-md mx-auto">
                  {hasActiveFilters
                    ? 'Try clearing or adjusting your column filters to view projects.'
                    : 'Assigned projects from Solarithm Universe will appear here automatically in real time.'}
                </p>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="mt-4 px-4 py-2 rounded-lg text-xs font-semibold bg-[#D4AF37] text-black hover:bg-[#c5a028] transition-colors cursor-pointer"
                  >
                    Clear All Filters
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead ref={tableHeaderRef}>
                      <tr className="border-b border-gray-200 dark:border-[#2E2E2E] bg-gray-50/90 dark:bg-[#171717] text-[11px] font-bold uppercase tracking-wider text-gray-600 dark:text-gray-300">
                        <th className="py-3 px-3.5 whitespace-nowrap">SR. NO</th>

                        {/* CLIENT NAME + Searchable Filter Popover */}
                        <th className="py-3 px-3.5 whitespace-nowrap relative">
                          <div className="inline-flex items-center gap-1.5">
                            <span>CLIENT NAME</span>
                            <button
                              type="button"
                              onClick={() =>
                                setOpenHeaderFilter((prev) => (prev === 'client' ? null : 'client'))
                              }
                              className={`p-1 rounded hover:bg-gray-200 dark:hover:bg-[#2A2A2A] transition-colors cursor-pointer ${
                                clientFilter ? 'text-[#D4AF37]' : 'text-gray-400'
                              }`}
                              title="Filter by Client Name"
                              aria-label="Filter by Client Name"
                            >
                              <Filter className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          {openHeaderFilter === 'client' && (
                            <div className="absolute left-0 top-full mt-1 w-64 rounded-xl bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#3A3A3A] shadow-2xl z-40 p-2.5 normal-case tracking-normal font-normal">
                              <div className="relative mb-2">
                                <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                                <input
                                  type="text"
                                  value={clientPopoverSearch}
                                  onChange={(e) => setClientPopoverSearch(e.target.value)}
                                  placeholder="Search client..."
                                  className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                                />
                              </div>
                              <div className="max-h-52 overflow-y-auto space-y-0.5 text-xs">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setClientFilter('');
                                    setOpenHeaderFilter(null);
                                  }}
                                  className={`w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer ${
                                    !clientFilter
                                      ? 'bg-[#D4AF37]/15 text-[#b8921f] dark:text-[#D4AF37] font-semibold'
                                      : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-[#2A2A2A]'
                                  }`}
                                >
                                  All Clients
                                </button>
                                {clientHeaderOptions.map((cName) => (
                                  <button
                                    key={cName}
                                    type="button"
                                    onClick={() => {
                                      setClientFilter(cName);
                                      setOpenHeaderFilter(null);
                                    }}
                                    className={`w-full text-left px-2.5 py-1.5 rounded-lg truncate cursor-pointer ${
                                      clientFilter === cName
                                        ? 'bg-[#D4AF37]/15 text-[#b8921f] dark:text-[#D4AF37] font-semibold'
                                        : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-[#2A2A2A]'
                                    }`}
                                  >
                                    {cName}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </th>

                        <th className="py-3 px-3.5 whitespace-nowrap">PROJECT NAME</th>
                        <th className="py-3 px-3.5 whitespace-nowrap">PLANT CAPACITY</th>

                        {/* SCOPE + Filter Popover */}
                        <th className="py-3 px-3.5 whitespace-nowrap relative">
                          <div className="inline-flex items-center gap-1.5">
                            <span>SCOPE</span>
                            <button
                              type="button"
                              onClick={() =>
                                setOpenHeaderFilter((prev) => (prev === 'scope' ? null : 'scope'))
                              }
                              className={`p-1 rounded hover:bg-gray-200 dark:hover:bg-[#2A2A2A] transition-colors cursor-pointer ${
                                scopeFilter ? 'text-[#D4AF37]' : 'text-gray-400'
                              }`}
                              title="Filter by Scope"
                              aria-label="Filter by Scope"
                            >
                              <Filter className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          {openHeaderFilter === 'scope' && (
                            <div className="absolute left-0 top-full mt-1 w-60 rounded-xl bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#3A3A3A] shadow-2xl z-40 p-2 normal-case tracking-normal font-normal max-h-60 overflow-y-auto space-y-0.5 text-xs">
                              <button
                                type="button"
                                onClick={() => {
                                  setScopeFilter('');
                                  setOpenHeaderFilter(null);
                                }}
                                className={`w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer ${
                                  !scopeFilter
                                    ? 'bg-[#D4AF37]/15 text-[#b8921f] dark:text-[#D4AF37] font-semibold'
                                    : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-[#2A2A2A]'
                                }`}
                              >
                                All Scopes
                              </button>
                              {scopeHeaderOptions.map((sc) => (
                                <button
                                  key={sc.key}
                                  type="button"
                                  onClick={() => {
                                    setScopeFilter(sc.key);
                                    setOpenHeaderFilter(null);
                                  }}
                                  className={`w-full text-left px-2.5 py-1.5 rounded-lg truncate cursor-pointer ${
                                    scopeFilter === sc.key
                                      ? 'bg-[#D4AF37]/15 text-[#b8921f] dark:text-[#D4AF37] font-semibold'
                                      : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-[#2A2A2A]'
                                  }`}
                                >
                                  {sc.label}
                                </button>
                              ))}
                            </div>
                          )}
                        </th>

                        <th className="py-3 px-3.5 whitespace-nowrap">SUB SERVICE</th>

                        {/* DATE (DD/MM/YYYY) + Month & Year Filter Popover */}
                        <th className="py-3 px-3.5 whitespace-nowrap relative">
                          <div className="inline-flex items-center gap-1.5">
                            <span>DATE</span>
                            <button
                              type="button"
                              onClick={() =>
                                setOpenHeaderFilter((prev) => (prev === 'date' ? null : 'date'))
                              }
                              className={`p-1 rounded hover:bg-gray-200 dark:hover:bg-[#2A2A2A] transition-colors cursor-pointer ${
                                monthFilter !== 'all' || yearFilter !== 'all' ? 'text-[#D4AF37]' : 'text-gray-400'
                              }`}
                              title="Filter by Month & Year"
                              aria-label="Filter by Month & Year"
                            >
                              <Filter className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          {openHeaderFilter === 'date' && (
                            <div className="absolute left-0 top-full mt-1 w-56 rounded-xl bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#3A3A3A] shadow-2xl z-40 p-3 normal-case tracking-normal font-normal space-y-2.5 text-xs">
                              <div>
                                <label className="block text-[11px] font-semibold text-gray-500 dark:text-gray-400 mb-1">
                                  Month
                                </label>
                                <select
                                  value={monthFilter}
                                  onChange={(e) => setMonthFilter(e.target.value)}
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white text-xs"
                                >
                                  {MONTH_OPTIONS.map((m) => (
                                    <option key={m.value} value={m.value}>
                                      {m.label}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-gray-500 dark:text-gray-400 mb-1">
                                  Year
                                </label>
                                <select
                                  value={yearFilter}
                                  onChange={(e) => setYearFilter(e.target.value)}
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white text-xs"
                                >
                                  <option value="all">All Years</option>
                                  {yearHeaderOptions.map((y) => (
                                    <option key={y} value={String(y)}>
                                      {y}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div className="flex justify-between pt-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMonthFilter('all');
                                    setYearFilter('all');
                                    setOpenHeaderFilter(null);
                                  }}
                                  className="text-[11px] text-amber-600 dark:text-amber-400 font-semibold cursor-pointer"
                                >
                                  Reset
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setOpenHeaderFilter(null)}
                                  className="text-[11px] font-semibold text-gray-700 dark:text-gray-200 cursor-pointer"
                                >
                                  Done
                                </button>
                              </div>
                            </div>
                          )}
                        </th>

                        {/* ASSIGNED DESIGNER (All Projects Tab, Clean Name Only — NO Email) */}
                        {showAssignedDesignerCol && (
                          <th className="py-3 px-3.5 whitespace-nowrap relative">
                            <div className="inline-flex items-center gap-1.5">
                              <span>ASSIGNED DESIGNER</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setOpenHeaderFilter((prev) => (prev === 'designer' ? null : 'designer'))
                                }
                                className={`p-1 rounded hover:bg-gray-200 dark:hover:bg-[#2A2A2A] transition-colors cursor-pointer ${
                                  designerFilter ? 'text-[#D4AF37]' : 'text-gray-400'
                                }`}
                                title="Filter by Assigned Designer"
                                aria-label="Filter by Assigned Designer"
                              >
                                <Filter className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            {openHeaderFilter === 'designer' && (
                              <div className="absolute left-0 top-full mt-1 w-56 rounded-xl bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#3A3A3A] shadow-2xl z-40 p-2 normal-case tracking-normal font-normal max-h-60 overflow-y-auto space-y-0.5 text-xs">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDesignerFilter('');
                                    setOpenHeaderFilter(null);
                                  }}
                                  className={`w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer ${
                                    !designerFilter
                                      ? 'bg-[#D4AF37]/15 text-[#b8921f] dark:text-[#D4AF37] font-semibold'
                                      : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-[#2A2A2A]'
                                  }`}
                                >
                                  All Designers
                                </button>
                                {designerHeaderOptions.map((d) => (
                                  <button
                                    key={d.email}
                                    type="button"
                                    onClick={() => {
                                      setDesignerFilter(d.email);
                                      setOpenHeaderFilter(null);
                                    }}
                                    className={`w-full text-left px-2.5 py-1.5 rounded-lg truncate cursor-pointer ${
                                      designerFilter === d.email
                                        ? 'bg-[#D4AF37]/15 text-[#b8921f] dark:text-[#D4AF37] font-semibold'
                                        : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-[#2A2A2A]'
                                    }`}
                                  >
                                    {d.name}
                                  </button>
                                ))}
                              </div>
                            )}
                          </th>
                        )}

                        {/* STATUS + Filter Popover */}
                        <th className="py-3 px-3.5 whitespace-nowrap relative">
                          <div className="inline-flex items-center gap-1.5">
                            <span>STATUS</span>
                            <button
                              type="button"
                              onClick={() =>
                                setOpenHeaderFilter((prev) => (prev === 'status' ? null : 'status'))
                              }
                              className={`p-1 rounded hover:bg-gray-200 dark:hover:bg-[#2A2A2A] transition-colors cursor-pointer ${
                                statusFilter ? 'text-[#D4AF37]' : 'text-gray-400'
                              }`}
                              title="Filter by Status"
                              aria-label="Filter by Status"
                            >
                              <Filter className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          {openHeaderFilter === 'status' && (
                            <div className="absolute left-0 top-full mt-1 w-52 rounded-xl bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#3A3A3A] shadow-2xl z-40 p-2 normal-case tracking-normal font-normal space-y-0.5 text-xs">
                              <button
                                type="button"
                                onClick={() => {
                                  setStatusFilter('');
                                  setOpenHeaderFilter(null);
                                }}
                                className={`w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer ${
                                  !statusFilter
                                    ? 'bg-[#D4AF37]/15 text-[#b8921f] dark:text-[#D4AF37] font-semibold'
                                    : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-[#2A2A2A]'
                                }`}
                              >
                                All Statuses
                              </button>
                              {CANONICAL_STATUS_LIST.map((st) => (
                                <button
                                  key={st}
                                  type="button"
                                  onClick={() => {
                                    setStatusFilter(st);
                                    setOpenHeaderFilter(null);
                                  }}
                                  className={`w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer ${
                                    statusFilter === st
                                      ? 'bg-[#D4AF37]/15 text-[#b8921f] dark:text-[#D4AF37] font-semibold'
                                      : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-[#2A2A2A]'
                                  }`}
                                >
                                  {CANONICAL_STATUS_LABELS[st]}
                                </button>
                              ))}
                            </div>
                          )}
                        </th>

                        {/* CHANGE REQUEST + Filter Popover */}
                        <th className="py-3 px-3.5 whitespace-nowrap relative">
                          <div className="inline-flex items-center gap-1.5">
                            <span>CHANGE REQUEST</span>
                            <button
                              type="button"
                              onClick={() =>
                                setOpenHeaderFilter((prev) => (prev === 'cr' ? null : 'cr'))
                              }
                              className={`p-1 rounded hover:bg-gray-200 dark:hover:bg-[#2A2A2A] transition-colors cursor-pointer ${
                                crFilter ? 'text-[#D4AF37]' : 'text-gray-400'
                              }`}
                              title="Filter by Change Request"
                              aria-label="Filter by Change Request"
                            >
                              <Filter className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          {openHeaderFilter === 'cr' && (
                            <div className="absolute right-0 top-full mt-1 w-44 rounded-xl bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#3A3A3A] shadow-2xl z-40 p-2 normal-case tracking-normal font-normal space-y-0.5 text-xs">
                              {[
                                { value: '', label: 'All' },
                                { value: 'yes', label: 'Yes (Has Request)' },
                                { value: 'no', label: 'No' }
                              ].map((opt) => (
                                <button
                                  key={opt.label}
                                  type="button"
                                  onClick={() => {
                                    setCrFilter(opt.value);
                                    setOpenHeaderFilter(null);
                                  }}
                                  className={`w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer ${
                                    crFilter === opt.value
                                      ? 'bg-[#D4AF37]/15 text-[#b8921f] dark:text-[#D4AF37] font-semibold'
                                      : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-[#2A2A2A]'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          )}
                        </th>

                        <th className="py-3 px-3.5 text-right whitespace-nowrap">ACTIONS</th>
                      </tr>
                    </thead>

                    <tbody className="divide-y divide-gray-100 dark:divide-[#2A2A2A] text-xs">
                      {paginatedProjects.map((project, idx) => {
                        const srNo = formatProjectSrNo(
                          project,
                          (currentPage - 1) * PAGE_SIZE + idx + 1
                        );
                        const formattedScope =
                          formatScopeDisplay(project.scopeOfWork || project.scope) || 'Standard';
                        const relTime = formatRelativeTime(
                          project.updatedAt || project.createdAt || project.projectDate || project.date
                        );
                        const { dateObj } = resolveProjectDateDetails(project);
                        const formattedSlashDate = formatSafeDate(dateObj, 'slash') || '—';
                        const canonicalStatus = normalizeProjectStatus(project.status);
                        const crStats = crByProjectId.get(project.id);
                        const hasCr = (crStats?.total || 0) > 0;
                        const isUpdating = statusUpdatingId === project.id;

                        return (
                          <tr
                            key={project.id}
                            className="hover:bg-gray-50/80 dark:hover:bg-[#242424] transition-colors"
                          >
                            {/* 1. SR. NO + relative timestamp underneath */}
                            <td className="py-3 px-3.5 whitespace-nowrap">
                              <div className="font-mono font-semibold text-gray-900 dark:text-white tabular-nums">
                                {srNo}
                              </div>
                              <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                                {relTime}
                              </div>
                            </td>

                            {/* 2. CLIENT NAME */}
                            <td className="py-3 px-3.5 max-w-[180px]">
                              <div
                                className="font-medium text-gray-800 dark:text-gray-200 truncate"
                                title={safeStringIdentifier(project.clientName)}
                              >
                                {safeStringIdentifier(project.clientName) || '—'}
                              </div>
                            </td>

                            {/* 3. PROJECT NAME */}
                            <td className="py-3 px-3.5 max-w-[210px]">
                              <div
                                className="font-semibold text-gray-900 dark:text-white truncate"
                                title={safeStringIdentifier(project.projectName)}
                              >
                                {toTitleCase(project.projectName || 'Untitled Project')}
                              </div>
                            </td>

                            {/* 4. PLANT CAPACITY (pill badge) */}
                            <td className="py-3 px-3.5 whitespace-nowrap">
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/25 tabular-nums">
                                {formatCapacity(
                                  project.plantCapacity ?? project.systemCapacity ?? project.capacity,
                                  project.capacityUnit
                                )}
                              </span>
                            </td>

                            {/* 5. SCOPE */}
                            <td className="py-3 px-3.5 max-w-[180px]">
                              <div
                                className="text-gray-800 dark:text-gray-200 font-medium truncate"
                                title={formattedScope}
                              >
                                {formattedScope}
                              </div>
                            </td>

                            {/* 6. SUB SERVICE */}
                            <td className="py-3 px-3.5 whitespace-nowrap text-gray-600 dark:text-gray-300">
                              {safeStringIdentifier(project.subService) || 'Standard'}
                            </td>

                            {/* 7. DATE (DD/MM/YYYY) */}
                            <td className="py-3 px-3.5 whitespace-nowrap font-mono text-[11px] text-gray-700 dark:text-gray-300 tabular-nums">
                              {formattedSlashDate}
                            </td>

                            {/* 8. ASSIGNED DESIGNER (All Projects tab only — CLEAN NAME ONLY, NO EMAIL) */}
                            {showAssignedDesignerCol && (
                              <td className="py-3 px-3.5 max-w-[160px]">
                                <div className="font-medium text-gray-900 dark:text-gray-100 truncate">
                                  {resolveDesignerDisplay(project.designerEmail, project.designerName)}
                                </div>
                              </td>
                            )}

                            {/* 9. STATUS (Inline Dropdown using CANONICAL_STATUS_LIST & normalizeProjectStatus) */}
                            <td className="py-3 px-3.5 whitespace-nowrap">
                              <select
                                value={canonicalStatus}
                                disabled={isUpdating}
                                onChange={(e) => handleStatusChange(project, e.target.value)}
                                aria-label={`Status for ${project.projectName || srNo}`}
                                className={`px-2.5 py-1 rounded-full border text-[11px] font-semibold cursor-pointer focus:outline-none focus:ring-1 focus:ring-[#D4AF37] disabled:opacity-50 ${getStatusPillStyles(
                                  canonicalStatus
                                )}`}
                              >
                                {CANONICAL_STATUS_LIST.map((st) => (
                                  <option
                                    key={st}
                                    value={st}
                                    className="bg-white dark:bg-[#1E1E1E] text-gray-900 dark:text-white"
                                  >
                                    {CANONICAL_STATUS_LABELS[st]}
                                  </option>
                                ))}
                              </select>
                            </td>

                            {/* 10. CHANGE REQUEST (Yes / No pill) */}
                            <td className="py-3 px-3.5 whitespace-nowrap">
                              {hasCr ? (
                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                                  Yes{crStats && crStats.pending > 0 ? ` (${crStats.pending})` : ''}
                                </span>
                              ) : (
                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-gray-100 dark:bg-[#262626] text-gray-600 dark:text-gray-400 border border-gray-200 dark:border-[#363636]">
                                  No
                                </span>
                              )}
                            </td>

                            {/* 11. ACTIONS: View Details, Request Change, Transfer Project (+ Edit for Owners in All Projects) */}
                            <td className="py-3 px-3.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setDetailsTarget(project)}
                                  className="px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-[#383838] bg-white dark:bg-[#242424] text-[11px] font-medium text-gray-700 dark:text-gray-200 hover:border-[#D4AF37] hover:text-[#D4AF37] transition-colors cursor-pointer inline-flex items-center gap-1"
                                  title="View Project Details"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>View Details</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => openChangeRequestModal(project)}
                                  className="px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-[#383838] bg-white dark:bg-[#242424] text-[11px] font-medium text-gray-700 dark:text-gray-200 hover:border-[#D4AF37] hover:text-[#D4AF37] transition-colors cursor-pointer inline-flex items-center gap-1"
                                  title="Submit Change Request"
                                >
                                  <GitPullRequest className="w-3.5 h-3.5" />
                                  <span>Request Change</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => openTransferModal(project)}
                                  className="px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-[#383838] bg-white dark:bg-[#242424] text-[11px] font-medium text-gray-700 dark:text-gray-200 hover:border-[#D4AF37] hover:text-[#D4AF37] transition-colors cursor-pointer inline-flex items-center gap-1"
                                  title="Transfer Project"
                                >
                                  <ArrowRightLeft className="w-3.5 h-3.5" />
                                  <span>Transfer Project</span>
                                </button>

                                {isOwner && projectsTab === 'all_projects' && (
                                  <button
                                    type="button"
                                    onClick={() => openEditDetailsModal(project)}
                                    className="px-2.5 py-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[11px] font-semibold text-[#b8921f] dark:text-[#D4AF37] hover:bg-[#D4AF37]/20 transition-colors cursor-pointer inline-flex items-center gap-1"
                                    title="Edit Project Details"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                    <span>Edit</span>
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Pagination */}
                {filteredProjects.length > PAGE_SIZE && (
                  <div className="px-4 py-3 border-t border-gray-200 dark:border-[#2E2E2E] flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
                    <span className="tabular-nums">
                      Showing {(currentPage - 1) * PAGE_SIZE + 1}–
                      {Math.min(currentPage * PAGE_SIZE, filteredProjects.length)} of{' '}
                      {filteredProjects.length} projects
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={currentPage <= 1}
                        onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        className="px-2.5 py-1 rounded-lg border border-gray-200 dark:border-[#333333] disabled:opacity-40 hover:border-[#D4AF37] cursor-pointer disabled:cursor-not-allowed inline-flex items-center gap-1"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                        <span>Prev</span>
                      </button>
                      <span className="px-2 font-medium tabular-nums text-gray-700 dark:text-gray-200">
                        Page {currentPage} / {totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={currentPage >= totalPages}
                        onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                        className="px-2.5 py-1 rounded-lg border border-gray-200 dark:border-[#333333] disabled:opacity-40 hover:border-[#D4AF37] cursor-pointer disabled:cursor-not-allowed inline-flex items-center gap-1"
                      >
                        <span>Next</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        /* Full My Change Requests Tracking Table */
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-gray-100 dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl">
              {(['all', 'pending', 'approved', 'rejected'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setCrStatusTab(st)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize transition-colors cursor-pointer ${
                    crStatusTab === st
                      ? 'bg-white dark:bg-[#2A2A2A] text-gray-900 dark:text-white shadow-xs'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
            <span className="text-xs text-gray-500 dark:text-gray-400 tabular-nums">
              {filteredChangeRequests.length} change request{filteredChangeRequests.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl overflow-hidden">
            {filteredChangeRequests.length === 0 ? (
              <div className="py-14 px-6 text-center">
                <GitPullRequest className="w-9 h-9 text-gray-300 dark:text-gray-600 mx-auto mb-3" />
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
                  No change requests found
                </h3>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  Field modification requests submitted from Design Studio appear here with real-time approval status.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-gray-200 dark:border-[#2E2E2E] bg-gray-50/90 dark:bg-[#171717] text-[11px] font-bold uppercase tracking-wider text-gray-600 dark:text-gray-300">
                      <th className="py-3 px-4 whitespace-nowrap">SUBMITTED</th>
                      <th className="py-3 px-4 whitespace-nowrap">SR. NO</th>
                      <th className="py-3 px-4">PROJECT NAME</th>
                      <th className="py-3 px-4 whitespace-nowrap">FIELD</th>
                      <th className="py-3 px-4">CURRENT VALUE</th>
                      <th className="py-3 px-4">REQUESTED VALUE</th>
                      <th className="py-3 px-4">REASON</th>
                      <th className="py-3 px-4 whitespace-nowrap">REQUESTED BY</th>
                      <th className="py-3 px-4 whitespace-nowrap">STATUS</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-[#2A2A2A] text-xs">
                    {filteredChangeRequests.map((cr) => {
                      const st = safeStringIdentifier(cr.status || 'pending').toLowerCase();
                      const statusPill =
                        st === 'approved'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                          : st === 'rejected'
                            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                            : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';

                      const linkedProj = allProjects.find((p) => p.id === cr.projectId);
                      const projTitle =
                        safeStringIdentifier(cr.projectName || linkedProj?.projectName) || '—';

                      return (
                        <tr
                          key={cr.id}
                          className="hover:bg-gray-50/70 dark:hover:bg-[#242424] transition-colors align-top"
                        >
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="font-mono text-[11px] text-gray-800 dark:text-gray-200 tabular-nums">
                              {formatSafeDate(cr.createdAt, 'slash') || '—'}
                            </div>
                            <div className="text-[11px] text-gray-500 dark:text-gray-400">
                              {formatRelativeTime(cr.createdAt)}
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap font-mono font-semibold text-gray-900 dark:text-white">
                            {linkedProj
                              ? formatProjectSrNo(linkedProj)
                              : safeStringIdentifier(cr.projectNumber) || cr.projectId || '—'}
                          </td>
                          <td className="py-3 px-4 max-w-[180px] truncate font-medium text-gray-900 dark:text-white">
                            {toTitleCase(projTitle)}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap font-medium text-gray-700 dark:text-gray-300">
                            {safeStringIdentifier(cr.fieldToChange)}
                          </td>
                          <td className="py-3 px-4 max-w-[160px] text-gray-500 dark:text-gray-400 line-through">
                            {safeStringIdentifier(cr.currentValue) || '—'}
                          </td>
                          <td className="py-3 px-4 max-w-[160px] font-semibold text-gray-900 dark:text-white">
                            {cr.fieldToChange === 'designerEmail'
                              ? resolveDesignerDisplay(String(cr.requestedValue))
                              : safeStringIdentifier(cr.requestedValue) || '—'}
                          </td>
                          <td className="py-3 px-4 max-w-[220px] text-gray-600 dark:text-gray-300">
                            <div>{safeStringIdentifier(cr.reason) || '—'}</div>
                            {cr.rejectionReason && (
                              <div className="text-[11px] text-rose-600 dark:text-rose-400 mt-1">
                                Rejection: {cr.rejectionReason}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap text-gray-700 dark:text-gray-300">
                            {resolveDesignerDisplay(cr.requestedBy)}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold capitalize border ${statusPill}`}
                            >
                              {st}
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
      )}

      {/* Modal: Project Details (NO Deliverables / Export buttons, NO raw emails) */}
      {detailsTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs">
          <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-200 dark:border-[#2E2E2E] flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-sm font-bold text-gray-900 dark:text-white">
                  Project Details
                </h3>
                <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5 font-mono">
                  {formatProjectSrNo(detailsTarget)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailsTarget(null)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-white cursor-pointer"
                aria-label="Close Project Details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-5 overflow-y-auto flex-1 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <div className="text-[11px] text-gray-500 dark:text-gray-400">Project Name</div>
                  <div className="font-semibold text-gray-900 dark:text-white mt-0.5">
                    {toTitleCase(detailsTarget.projectName || 'Untitled Project')}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-gray-500 dark:text-gray-400">Client Name</div>
                  <div className="font-semibold text-gray-900 dark:text-white mt-0.5">
                    {safeStringIdentifier(detailsTarget.clientName) || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-gray-500 dark:text-gray-400">Plant Capacity</div>
                  <div className="font-semibold text-[#D4AF37] tabular-nums mt-0.5">
                    {formatCapacity(
                      detailsTarget.plantCapacity ?? detailsTarget.systemCapacity ?? detailsTarget.capacity,
                      detailsTarget.capacityUnit
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-gray-500 dark:text-gray-400">Project Date</div>
                  <div className="font-mono text-gray-900 dark:text-white mt-0.5">
                    {formatSafeDate(resolveProjectDateDetails(detailsTarget).dateObj, 'slash') || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-gray-500 dark:text-gray-400">Scope of Work</div>
                  <div className="font-medium text-gray-900 dark:text-white mt-0.5">
                    {formatScopeDisplay(detailsTarget.scopeOfWork || detailsTarget.scope) || 'Standard'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-gray-500 dark:text-gray-400">Sub-Service</div>
                  <div className="font-medium text-gray-900 dark:text-white mt-0.5">
                    {safeStringIdentifier(detailsTarget.subService) || 'Standard'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-gray-500 dark:text-gray-400">Assigned Designer</div>
                  <div className="font-semibold text-gray-900 dark:text-white mt-0.5">
                    {resolveDesignerDisplay(detailsTarget.designerEmail, detailsTarget.designerName)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-gray-500 dark:text-gray-400">Location</div>
                  <div className="font-medium text-gray-900 dark:text-white mt-0.5">
                    {safeStringIdentifier(detailsTarget.location) || '—'}
                  </div>
                </div>
              </div>

              {/* Multi-Scope Designer Breakdown (Clean Names Only — Zero Emails) */}
              {detailsTarget.assignedScopes &&
                typeof detailsTarget.assignedScopes === 'object' &&
                Object.keys(detailsTarget.assignedScopes).length > 0 && (
                  <div className="pt-3 border-t border-gray-200 dark:border-[#2E2E2E]">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-2">
                      Scope Assignments
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {Object.entries(detailsTarget.assignedScopes).map(([scopeKey, email]) => (
                        <div
                          key={scopeKey}
                          className="flex items-center justify-between px-3 py-2 rounded-lg bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#2E2E2E]"
                        >
                          <span className="font-medium text-gray-700 dark:text-gray-300">
                            {formatScopeDisplay(SCOPE_LABELS[scopeKey] || scopeKey)}
                          </span>
                          <span className="font-semibold text-gray-900 dark:text-white">
                            {resolveDesignerDisplay(String(email))}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              {/* Upgrade History if present */}
              {Array.isArray(detailsTarget.upgradeHistory) && detailsTarget.upgradeHistory.length > 0 && (
                <div className="pt-3 border-t border-gray-200 dark:border-[#2E2E2E]">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-2">
                    Upgrade History
                  </div>
                  <div className="space-y-2">
                    {detailsTarget.upgradeHistory.map((upg: any, i: number) => (
                      <div
                        key={upg.upgradeId || i}
                        className="px-3 py-2 rounded-lg bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#2E2E2E] space-y-0.5"
                      >
                        <div className="flex items-center justify-between text-[11px] text-gray-500 dark:text-gray-400">
                          <span>{formatSafeDate(upg.upgradeDate, 'slash') || upg.upgradeDate}</span>
                          <span>{upg.reason || 'Scope / Capacity Update'}</span>
                        </div>
                        <div className="text-xs text-gray-800 dark:text-gray-200">
                          Scope: {formatScopeDisplay(upg.previousScope) || '—'} → {formatScopeDisplay(upg.newScope) || '—'} · Capacity:{' '}
                          {upg.previousCapacity ?? '—'} → {upg.newCapacity ?? '—'}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-gray-200 dark:border-[#2E2E2E] flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = detailsTarget;
                    setDetailsTarget(null);
                    openUpgradeModal(target);
                  }}
                  className="px-3 py-1.5 rounded-lg border border-gray-200 dark:border-[#383838] text-xs font-medium text-gray-700 dark:text-gray-200 hover:border-[#D4AF37] hover:text-[#D4AF37] cursor-pointer inline-flex items-center gap-1"
                >
                  <ArrowUpRight className="w-3.5 h-3.5" />
                  <span>{isOwner ? 'Upgrade Scope' : 'Request Upgrade'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = detailsTarget;
                    setDetailsTarget(null);
                    openChangeRequestModal(target);
                  }}
                  className="px-3 py-1.5 rounded-lg border border-gray-200 dark:border-[#383838] text-xs font-medium text-gray-700 dark:text-gray-200 hover:border-[#D4AF37] hover:text-[#D4AF37] cursor-pointer inline-flex items-center gap-1"
                >
                  <GitPullRequest className="w-3.5 h-3.5" />
                  <span>Request Change</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = detailsTarget;
                    setDetailsTarget(null);
                    openTransferModal(target);
                  }}
                  className="px-3 py-1.5 rounded-lg border border-gray-200 dark:border-[#383838] text-xs font-medium text-gray-700 dark:text-gray-200 hover:border-[#D4AF37] hover:text-[#D4AF37] cursor-pointer inline-flex items-center gap-1"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  <span>Transfer Project</span>
                </button>
                {isOwner && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailsTarget;
                      setDetailsTarget(null);
                      openEditDetailsModal(target);
                    }}
                    className="px-3 py-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-xs font-semibold text-[#b8921f] dark:text-[#D4AF37] hover:bg-[#D4AF37]/20 cursor-pointer inline-flex items-center gap-1"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setDetailsTarget(null)}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-gray-100 dark:bg-[#2A2A2A] text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-[#333333] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Transfer Project */}
      {transferTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs">
          <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-200 dark:border-[#2E2E2E] flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-gray-900 dark:text-white">
                  {isOwner ? 'Transfer Project' : 'Request Project Transfer'}
                </h3>
                <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                  {formatProjectSrNo(transferTarget)} · {transferTarget.projectName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTransferTarget(null)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmTransfer} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Select Target Designer
                </label>
                <SearchableSelect
                  options={designerSelectOptions}
                  value={transferDesignerEmail}
                  onChange={setTransferDesignerEmail}
                  placeholder="Choose active designer..."
                  searchPlaceholder="Search designer name..."
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Transfer Note {isOwner ? '(Optional)' : '(Required for Approval)'}
                </label>
                <textarea
                  rows={3}
                  value={transferReason}
                  onChange={(e) => setTransferReason(e.target.value)}
                  required={!isOwner}
                  placeholder="Specify handoff notes or reason for reassignment..."
                  className="w-full px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setTransferTarget(null)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#2A2A2A] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={transferSubmitting || !transferDesignerEmail}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#D4AF37] hover:bg-[#c5a028] text-black disabled:opacity-50 cursor-pointer"
                >
                  {transferSubmitting
                    ? 'Processing...'
                    : isOwner
                      ? 'Confirm Transfer'
                      : 'Submit Transfer Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Scope Upgrade */}
      {upgradeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs">
          <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-200 dark:border-[#2E2E2E] flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-gray-900 dark:text-white">
                  {isOwner ? 'Upgrade Scope & Specifications' : 'Request Scope Upgrade'}
                </h3>
                <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                  {upgradeTarget.projectName || upgradeTarget.projectNumber}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setUpgradeTarget(null)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmUpgrade} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Engineering Scope of Work
                </label>
                <SearchableSelect
                  options={dynamicScopeOptions}
                  value={upgradeScope}
                  onChange={setUpgradeScope}
                  placeholder="Select scope..."
                  searchPlaceholder="Search engineering scope..."
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Plant Capacity
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={upgradeCapacity}
                    onChange={(e) => setUpgradeCapacity(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Unit
                  </label>
                  <SearchableSelect
                    options={[
                      { value: 'KW', label: 'kW' },
                      { value: 'MW', label: 'MW' }
                    ]}
                    value={upgradeCapacityUnit}
                    onChange={(val) => setUpgradeCapacityUnit(val === 'MW' ? 'MW' : 'KW')}
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Sub-Service Classification
                </label>
                <SearchableSelect
                  options={DEFAULT_SUB_SERVICES.map((s) => ({ value: s, label: s }))}
                  value={upgradeSubService}
                  onChange={setUpgradeSubService}
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Reason / Technical Justification
                </label>
                <textarea
                  rows={2}
                  value={upgradeReason}
                  onChange={(e) => setUpgradeReason(e.target.value)}
                  required={!isOwner}
                  placeholder="Describe scope expansion or capacity change..."
                  className="w-full px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setUpgradeTarget(null)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#2A2A2A] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={upgradeSubmitting}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#D4AF37] hover:bg-[#c5a028] text-black disabled:opacity-50 cursor-pointer"
                >
                  {upgradeSubmitting
                    ? 'Saving...'
                    : isOwner
                      ? 'Save Upgrade'
                      : 'Submit Upgrade Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Request Change */}
      {crModalTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs">
          <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-200 dark:border-[#2E2E2E] flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-gray-900 dark:text-white">
                  Request Change
                </h3>
                <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                  {formatProjectSrNo(crModalTarget)} · {crModalTarget.projectName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCrModalTarget(null)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={submitChangeRequest} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Field to Modify
                </label>
                <SearchableSelect
                  options={[
                    { value: 'plantCapacity', label: 'Plant Capacity' },
                    { value: 'scopeOfWork', label: 'Scope of Work' },
                    { value: 'subService', label: 'Sub-Service' },
                    { value: 'projectName', label: 'Project Name' },
                    { value: 'designerEmail', label: 'Assigned Designer' }
                  ]}
                  value={crField}
                  onChange={setCrField}
                />
                {isDesignerRestrictedField(crField) && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                    Commercial/ownership fields require Executive Partner approval before taking effect.
                  </p>
                )}
              </div>

              <div className="text-xs text-gray-500 dark:text-gray-400">
                Current Value:{' '}
                <span className="font-semibold text-gray-900 dark:text-white">
                  {getCurrentFieldValueForCR(crModalTarget, crField)}
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Requested New Value
                </label>
                {crField === 'designerEmail' ? (
                  <SearchableSelect
                    options={designerSelectOptions}
                    value={crRequestedValue}
                    onChange={setCrRequestedValue}
                    placeholder="Select designer..."
                    searchPlaceholder="Search designer name..."
                  />
                ) : crField === 'scopeOfWork' ? (
                  <SearchableSelect
                    options={dynamicScopeOptions}
                    value={crRequestedValue}
                    onChange={setCrRequestedValue}
                    placeholder="Select requested scope..."
                    searchPlaceholder="Search scope..."
                  />
                ) : (
                  <input
                    type="text"
                    required
                    value={crRequestedValue}
                    onChange={(e) => setCrRequestedValue(e.target.value)}
                    placeholder="Enter requested value..."
                    className="w-full px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                  Reason
                </label>
                <textarea
                  rows={3}
                  required
                  value={crReason}
                  onChange={(e) => setCrReason(e.target.value)}
                  placeholder="Explain why this change is required..."
                  className="w-full px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCrModalTarget(null)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#2A2A2A] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={crSubmitting || !crRequestedValue.trim()}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#D4AF37] hover:bg-[#c5a028] text-black disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{crSubmitting ? 'Submitting...' : 'Submit Request'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Owner-Only Edit Project Details */}
      {isOwner && editTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs">
          <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-200 dark:border-[#2E2E2E] flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-sm font-bold text-gray-900 dark:text-white">
                  Edit Project Details
                </h3>
                <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                  {formatProjectSrNo(editTarget)} · Direct Firestore Update
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveOwnerEditDetails} className="p-5 space-y-4 overflow-y-auto flex-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Project Name
                  </label>
                  <input
                    type="text"
                    required
                    value={editForm.projectName}
                    onChange={(e) => setEditForm((f) => ({ ...f, projectName: e.target.value }))}
                    className="w-full px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Client Name
                  </label>
                  <SearchableSelect
                    options={dynamicClientOptions}
                    value={editForm.clientName}
                    onChange={(val) => setEditForm((f) => ({ ...f, clientName: val }))}
                    placeholder="Select client..."
                    searchPlaceholder="Search client..."
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Plant Capacity
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={editForm.plantCapacity}
                      onChange={(e) => setEditForm((f) => ({ ...f, plantCapacity: e.target.value }))}
                      className="flex-1 px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                    <div className="w-24">
                      <SearchableSelect
                        options={[
                          { value: 'KW', label: 'kW' },
                          { value: 'MW', label: 'MW' }
                        ]}
                        value={editForm.capacityUnit}
                        onChange={(val) =>
                          setEditForm((f) => ({ ...f, capacityUnit: val === 'MW' ? 'MW' : 'KW' }))
                        }
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Project Date
                  </label>
                  <input
                    type="date"
                    value={editForm.projectDate}
                    onChange={(e) => setEditForm((f) => ({ ...f, projectDate: e.target.value }))}
                    className="w-full px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Scope of Work
                  </label>
                  <SearchableSelect
                    options={dynamicScopeOptions}
                    value={editForm.scopeOfWork}
                    onChange={(val) => setEditForm((f) => ({ ...f, scopeOfWork: val }))}
                    placeholder="Select scope..."
                    searchPlaceholder="Search scope..."
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Sub-Service
                  </label>
                  <SearchableSelect
                    options={DEFAULT_SUB_SERVICES.map((s) => ({ value: s, label: s }))}
                    value={editForm.subService}
                    onChange={(val) => setEditForm((f) => ({ ...f, subService: val }))}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Location
                  </label>
                  <input
                    type="text"
                    value={editForm.location}
                    onChange={(e) => setEditForm((f) => ({ ...f, location: e.target.value }))}
                    placeholder="City / Site Location"
                    className="w-full px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Primary Designer
                  </label>
                  <SearchableSelect
                    options={designerSelectOptions}
                    value={editForm.designerEmail}
                    onChange={(val) => setEditForm((f) => ({ ...f, designerEmail: val }))}
                    placeholder="Select primary designer..."
                    searchPlaceholder="Search designer name..."
                  />
                </div>
              </div>

              {Object.keys(editForm.assignedScopes).length > 0 && (
                <div className="pt-2 border-t border-gray-200 dark:border-[#2E2E2E] space-y-2.5">
                  <div className="text-xs font-semibold text-gray-800 dark:text-gray-200">
                    Multi-Scope Phase Assignments
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {Object.entries(editForm.assignedScopes).map(([scopeKey, assignedEmail]) => (
                      <div key={scopeKey}>
                        <label className="block text-[11px] text-gray-500 dark:text-gray-400 mb-1">
                          {formatScopeDisplay(SCOPE_LABELS[scopeKey] || scopeKey)}
                        </label>
                        <SearchableSelect
                          options={designerSelectOptions}
                          value={assignedEmail}
                          onChange={(val) =>
                            setEditForm((f) => ({
                              ...f,
                              assignedScopes: { ...f.assignedScopes, [scopeKey]: val }
                            }))
                          }
                          compact
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-gray-200 dark:border-[#2E2E2E]">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#2A2A2A] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSubmitting}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#D4AF37] hover:bg-[#c5a028] text-black disabled:opacity-50 cursor-pointer"
                >
                  {editSubmitting ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Add New Project (Available to ALL Design Studio Users) */}
      {isAddModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Add New Project"
        >
          <form
            onSubmit={submitNewProject}
            className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-2xl shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden"
          >
            {/* Pinned Header */}
            <div className="px-5 py-4 border-b border-gray-200 dark:border-[#2E2E2E] flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-sm font-bold text-gray-900 dark:text-white">
                  Add New Project
                </h3>
                <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5 flex items-center gap-2">
                  <span>Auto SR. NO:</span>
                  <span className="font-mono font-semibold text-[#b8921f] dark:text-[#D4AF37]">
                    {previewProjectCode}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => !addProjectSubmitting && setIsAddModalOpen(false)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-white cursor-pointer"
                aria-label="Close Add New Project modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="p-5 space-y-4 overflow-y-auto flex-1">
              {addProjectError && (
                <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 font-medium">
                  {addProjectError}
                </div>
              )}

              {matchedDuplicateProject && (
                <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/35 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="flex items-start gap-2.5 text-xs">
                    <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-bold text-amber-800 dark:text-amber-300">
                        Match Detected ({formatProjectSrNo(matchedDuplicateProject)})
                      </div>
                      <p className="text-[11px] text-amber-700/90 dark:text-amber-200/80 mt-0.5">
                        A project with the same Client, Project Name, Capacity, and Scope already exists. You can upgrade that project instead of creating a duplicate.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const target = matchedDuplicateProject;
                      setIsAddModalOpen(false);
                      openUpgradeModal(target);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#D4AF37] hover:bg-[#B5952F] text-black font-bold text-xs whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1"
                  >
                    <ArrowUpRight className="w-3.5 h-3.5" />
                    <span>Upgrade Project</span>
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Client <span className="text-rose-500">*</span>
                  </label>
                  <SearchableSelect
                    options={approvedClientOptions}
                    value={addProjectForm.clientKey}
                    onChange={(val) => {
                      const matched = approvedClients.find(
                        (c) =>
                          safeStringIdentifier(c.id) === val ||
                          safeStringIdentifier(c.companyName || c.name) === val
                      );
                      setAddProjectForm((f) => ({
                        ...f,
                        clientKey: val,
                        location:
                          f.location ||
                          safeStringIdentifier(matched?.city || matched?.location)
                      }));
                    }}
                    placeholder="Select approved client..."
                    searchPlaceholder="Search approved clients..."
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Project Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={addProjectForm.projectName}
                    onChange={(e) =>
                      setAddProjectForm((f) => ({ ...f, projectName: e.target.value }))
                    }
                    placeholder="e.g. Sunmax Textile Rooftop PV"
                    className="w-full px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Plant Capacity <span className="text-rose-500">*</span>
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      step="any"
                      min="0.01"
                      required
                      value={addProjectForm.plantCapacity}
                      onChange={(e) =>
                        setAddProjectForm((f) => ({ ...f, plantCapacity: e.target.value }))
                      }
                      placeholder="e.g. 150"
                      className="flex-1 px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                    <div className="w-24">
                      <SearchableSelect
                        options={[
                          { value: 'KW', label: 'kW' },
                          { value: 'MW', label: 'MW' }
                        ]}
                        value={addProjectForm.capacityUnit}
                        onChange={(val) =>
                          setAddProjectForm((f) => ({
                            ...f,
                            capacityUnit: val === 'MW' ? 'MW' : 'KW'
                          }))
                        }
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Project Date <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="date"
                    required
                    value={addProjectForm.projectDate}
                    onChange={(e) =>
                      setAddProjectForm((f) => ({ ...f, projectDate: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Scope of Work <span className="text-rose-500">*</span>
                  </label>
                  <SearchableSelect
                    options={dynamicScopeOptions}
                    value={addProjectForm.scopeOfWork}
                    onChange={(val) => {
                      const targetNorm = normalizeScopeKey(formatScopeDisplay(val));
                      const matchedScope = scopes.find(
                        (s) =>
                          normalizeScopeKey(formatScopeDisplay(s.name || s.scope)) === targetNorm
                      );
                      const nextSubs =
                        matchedScope &&
                        Array.isArray(matchedScope.subServices) &&
                        matchedScope.subServices.length > 0
                          ? ['Standard', ...matchedScope.subServices]
                          : DEFAULT_SUB_SERVICES;
                      setAddProjectForm((f) => ({
                        ...f,
                        scopeOfWork: val,
                        subService: nextSubs.includes(f.subService) ? f.subService : 'Standard'
                      }));
                    }}
                    placeholder="Select scope..."
                    searchPlaceholder="Search engineering scope..."
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Sub Service
                  </label>
                  <SearchableSelect
                    options={availableSubServices.map((s) => ({ value: s, label: s }))}
                    value={addProjectForm.subService}
                    onChange={(val) =>
                      setAddProjectForm((f) => ({ ...f, subService: val }))
                    }
                    placeholder="Select sub service..."
                    searchPlaceholder="Search sub service..."
                  />
                </div>

                <div className={isOwner ? '' : 'sm:col-span-2'}>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                    Site Location
                  </label>
                  <input
                    type="text"
                    value={addProjectForm.location}
                    onChange={(e) =>
                      setAddProjectForm((f) => ({ ...f, location: e.target.value }))
                    }
                    placeholder="City / State (auto-filled from client if available)"
                    className="w-full px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#333333] text-gray-900 dark:text-white focus:outline-none focus:border-[#D4AF37]"
                  />
                </div>

                {isOwner && (
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                      Assign Designer
                    </label>
                    <SearchableSelect
                      options={designerSelectOptions}
                      value={addProjectForm.designerEmail}
                      onChange={(val) =>
                        setAddProjectForm((f) => ({ ...f, designerEmail: val }))
                      }
                      placeholder="Select designer..."
                      searchPlaceholder="Search designer name..."
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Pinned Footer */}
            <div className="px-5 py-3.5 border-t border-gray-200 dark:border-[#2E2E2E] flex items-center justify-between gap-3 shrink-0 bg-gray-50/70 dark:bg-[#171717]">
              <span className="text-[11px] text-gray-500 dark:text-gray-400 truncate">
                Assigned to:{' '}
                <strong className="text-gray-800 dark:text-gray-200">
                  {resolveDesignerDisplay(
                    isOwner && addProjectForm.designerEmail
                      ? addProjectForm.designerEmail
                      : lockedEmail || auth.currentUser?.email || primaryUserEmail,
                    userName
                  )}
                </strong>
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={addProjectSubmitting}
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#2A2A2A] cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addProjectSubmitting}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-[#D4AF37] hover:bg-[#B5952F] text-black disabled:opacity-50 cursor-pointer"
                >
                  {addProjectSubmitting ? 'Creating...' : 'Create Project'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
