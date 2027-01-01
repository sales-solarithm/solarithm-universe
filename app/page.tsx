'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { 
  collection, 
  onSnapshot, 
  doc, 
  updateDoc, 
  deleteDoc, 
  addDoc,
  query,
  where,
  or,
  limit
} from 'firebase/firestore';
import { auth, db } from '@/src/lib/firebase';
import { useOwnerAuth, OwnerProfile } from '@/src/context/OwnerAuthContext';
import { setTaxonomyOwnerMode } from '@/src/lib/taxonomyService';
import { backfillStaffDirectoryFromEmployees } from '@/src/lib/userService';
import { useTheme } from '@/src/context/ThemeContext';
import OwnerLogin from '@/src/components/OwnerLogin';
import { useInactivityLogout } from '@/src/hooks/useInactivityLogout';
import { 
  Users, 
  Briefcase, 
  FolderKanban, 
  LayoutGrid, 
  FileText, 
  Settings,
  Bell,
  X,
  Calendar,
  RotateCcw,
  Receipt,
  Banknote,
  LogOut,
  ShieldCheck,
  CheckSquare,
  Sun,
  Moon,
  AlertTriangle,
  Layers,
  AppWindow,
  Compass,
  Menu,
  PhoneCall,
  ChevronDown,
  ChevronRight,
  UserCog,
  Building2,
  ClipboardCheck
} from 'lucide-react';
import { 
  COLLECTIONS, 
  PROJECT_FIELDS, 
  CLIENT_FIELDS
} from '@/src/config/schema';
import { 
  parseSafeDate, 
  getProjectDate,
  resolveProjectDate, 
  toTitleCase, 
  getFirstName, 
  formatIndianName, 
  safeNumber, 
  isZeroOrPositive, 
  buildUpgradeRecordIfChanged, 
  findMatchingCapacityRow,
  calculateSlabCost,
  calculateCompoundPackagePrice,
  calculateSlabCommission,
  MONTH_OPTIONS,
  resolveEffectivePricingCategory,
  toCanonicalScopeKey,
  normalizeSubService,
  evaluateSubscriptionCoverage
} from '@/src/lib/projectUtils';
import dynamic from 'next/dynamic';
import BrandingIcon from '@/src/components/BrandingIcon';
import ConsoleGlobalSearch from '@/src/components/ConsoleGlobalSearch';
import OverviewDashboard from '@/src/components/OverviewDashboard';
import { sanitizeFirestorePayload } from '@/src/lib/userService';
import { useDataCache } from '@/src/components/DataCacheContext';
import { useSharedInvoices, backfillInvoiceSalesPersonEmails } from '@/src/lib/useBillingState';
import SearchableSelect from '@/src/components/SearchableSelect';
import TabErrorBoundary from '@/src/components/TabErrorBoundary';

function TabLoadingFallback() {
  return (
    <div className="flex items-center justify-center min-h-[320px] w-full text-sm text-gray-500 dark:text-gray-400">
      <div className="flex items-center gap-3">
        <span className="h-4 w-4 rounded-full border-2 border-[#D4AF37] border-t-transparent animate-spin" />
        <span>Loading module...</span>
      </div>
    </div>
  );
}

const BillingModule = dynamic(() => import('@/src/components/Billing'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const CompanySettingsView = dynamic(() => import('@/src/components/CompanySettingsView'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const SalaryStudio = dynamic(() => import('@/src/components/SalaryStudio'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const WorkforceHub = dynamic(() => import('@/src/components/WorkforceHub/WorkforceHub'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const CommercialHub = dynamic(() => import('@/src/components/CommercialHub/CommercialHub'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const ProjectsDirectory = dynamic(() => import('@/src/components/ProjectsDirectory'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const ApprovalsTab = dynamic(() => import('@/src/components/ApprovalsTab'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const AppRegistryTab = dynamic(() => import('@/src/components/AppRegistryTab'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const ClientsTab = dynamic(() => import('@/src/components/ClientsTab'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const SalesPendingInvoices = dynamic(() => import('@/src/components/SalesPendingInvoices'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const AppLauncherTab = dynamic(() => import('@/src/components/AppLauncherTab'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const DesignStudioDashboard = dynamic(() => import('@/src/components/DesignStudioDashboard'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const CommerceModule = dynamic(() => import('@/src/components/CommerceModule'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});
const ReachDashboard = dynamic(() => import('@/src/modules/reach/ReachDashboard'), {
  ssr: false,
  loading: () => <TabLoadingFallback />,
});

export default function DashboardPage() {
  const { theme, toggleTheme } = useTheme();
  const { 
    setCachedDepartments, 
    setCachedEmployees, 
    setCachedClients, 
    setCachedScopes,
    setCachedApps,
    setCachedProjects,
    setCachedPricingRules,
    setCachedCommissionRules,
    setCachedProposals,
    setCachedChangeRequests,
    setCachedPasswordApprovals,
    setCachedSalaryHistory,
    setCachedOperationalExpenses,
    setCachedOperationalIncomes,
    invalidateCache
  } = useDataCache();
  const [activeTab, setActiveTab] = useState('Overview');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [employeeTab, setEmployeeTab] = useState<'App Launcher' | 'Design Studio' | 'Commerce' | 'Reach' | 'Pending Invoices' | 'Performance & Payouts' | 'Engineering Guidelines'>('App Launcher');
  const [isEmployeeSidebarCollapsed, setIsEmployeeSidebarCollapsed] = useState(false);
  const [mobileEmployeeSidebarOpen, setMobileEmployeeSidebarOpen] = useState(false);
  const [commercialHubInitialSubTab, setCommercialHubInitialSubTab] = useState<string>('client-pricing');
  const [projectsQuickSearch, setProjectsQuickSearch] = useState<{ query: string; nonce: number } | null>(null);
  const [clientsQuickSearch, setClientsQuickSearch] = useState<{ query: string; nonce: number } | null>(null);

  const [projects, setProjects] = useState<any[]>([]);
  const [clients, setClients] = useState<any[]>([]);
  const [pricingRules, setPricingRules] = useState<any[]>([]);
  const [commissionRules, setCommissionRules] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [proposals, setProposals] = useState<any[]>([]);
  const [salaryHistory, setSalaryHistory] = useState<any[]>([]);
  const [operationalExpenses, setOperationalExpenses] = useState<any[]>([]);
  const [operationalIncomes, setOperationalIncomes] = useState<any[]>([]);
  const [changeRequests, setChangeRequests] = useState<any[]>([]);
  const [passwordApprovals, setPasswordApprovals] = useState<any[]>([]);
  const [isLoadingProjects, setIsLoadingProjects] = useState<boolean>(true);
  const [isLoadingClients, setIsLoadingClients] = useState<boolean>(true);
  const [isLoadingUsers, setIsLoadingUsers] = useState<boolean>(true);
  
  // Executive profile & session controls
  const { 
    status: authStatus,
    portalMode,
    authError,
    authNotice,
    ownerProfile, 
    signOut: handleSignOut,
    expireSession
  } = useOwnerAuth();

  // Single shared authoritative /invoices listener across Universe & Billing
  const { invoices } = useSharedInvoices(authStatus === 'authorized' && portalMode === 'executive');

  // Lightweight Owner-only backfill: stamp lowercase salesPersonEmail on existing invoices missing it
  const hasBackfilledInvoiceSalesRef = useRef<boolean>(false);
  useEffect(() => {
    if (authStatus !== 'authorized' || portalMode !== 'executive') {
      hasBackfilledInvoiceSalesRef.current = false;
      return;
    }
    if (hasBackfilledInvoiceSalesRef.current) return;
    if (!invoices.length || !clients.length) return;
    hasBackfilledInvoiceSalesRef.current = true;
    void backfillInvoiceSalesPersonEmails(invoices, clients);
  }, [authStatus, portalMode, invoices.length, clients.length, invoices, clients]);

  // Collapsible Ribbon Sidebar State (w-64 vs w-16)
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(false);
  const [expandedSidebarGroups, setExpandedSidebarGroups] = useState<Record<string, boolean>>({});

  // Auto-collapse sidebar on screens between 768px and 1024px
  useEffect(() => {
    const handleAutoCollapse = () => {
      if (typeof window !== 'undefined') {
        if (window.innerWidth < 1024 && window.innerWidth >= 768) {
          setIsSidebarCollapsed(true);
          setIsEmployeeSidebarCollapsed(true);
        }
      }
    };
    handleAutoCollapse();
    window.addEventListener('resize', handleAutoCollapse);
    return () => window.removeEventListener('resize', handleAutoCollapse);
  }, []);

  // Time-based filtering state
  const [selectedMonth, setSelectedMonth] = useState<string>('all');
  const [selectedYear, setSelectedYear] = useState<string>('all');

  // Modal states
  const [projectPendingDeletion, setProjectPendingDeletion] = useState<any>(null);
  const [isDeletingProject, setIsDeletingProject] = useState(false);
  const [deleteProjectError, setDeleteProjectError] = useState<string | null>(null);

  const handleProjectCreated = useCallback((newProject: any) => {
    if (!newProject) return;
    setProjects((prev) =>
      newProject.id && prev.some((p) => p.id === newProject.id)
        ? prev
        : [newProject, ...prev]
    );
  }, []);

  const handleSignOutAndReset = useCallback(async () => {
    setProjects([]);
    setClients([]);
    setPricingRules([]);
    setCommissionRules([]);
    setUsers([]);
    setProposals([]);
    setSalaryHistory([]);
    setOperationalExpenses([]);
    setOperationalIncomes([]);
    setChangeRequests([]);
    setPasswordApprovals([]);
    invalidateCache('all');
    setActiveTab('Overview');
    await handleSignOut();
  }, [handleSignOut, invalidateCache]);

  // 15-minute inactivity auto-logout for verified owners
  useInactivityLogout({
    enabled: authStatus === 'authorized',
    onExpire: expireSession
  });

  const executiveProfile: OwnerProfile = ownerProfile || {
    name: 'Executive Owner',
    email: 'owner@solarithmdesign.com',
    role: 'owner'
  };

  const isExecutiveOwner = portalMode === 'executive';
  const isDesignStaff = useMemo(() => {
    if (isExecutiveOwner) return true;
    const deptLower = String(executiveProfile?.department || '').toLowerCase();
    const roleLower = String(executiveProfile?.role || executiveProfile?.assignedRole || '').toLowerCase();
    const desigLower = String(executiveProfile?.designation || executiveProfile?.title || '').toLowerCase();
    return (
      deptLower.includes('design') ||
      deptLower.includes('engineering') ||
      roleLower.includes('designer') ||
      desigLower.includes('designer')
    );
  }, [isExecutiveOwner, executiveProfile?.department, executiveProfile?.role, executiveProfile?.assignedRole, executiveProfile?.designation, executiveProfile?.title]);

  const isSalesStaff = useMemo(() => {
    if (isExecutiveOwner) return true;
    const deptLower = String(executiveProfile?.department || '').toLowerCase();
    const roleLower = String(executiveProfile?.role || executiveProfile?.assignedRole || '').toLowerCase();
    const desigLower = String(executiveProfile?.designation || executiveProfile?.title || '').toLowerCase();
    const combined = `${deptLower} ${roleLower} ${desigLower}`;
    return (
      combined.includes('sales') ||
      combined.includes('commercial') ||
      combined.includes('business development') ||
      combined.includes('marketing') ||
      combined.includes('presales')
    );
  }, [isExecutiveOwner, executiveProfile?.department, executiveProfile?.role, executiveProfile?.assignedRole, executiveProfile?.designation, executiveProfile?.title]);

  const reachCurrentUser = useMemo(() => ({
    email: executiveProfile?.email || '',
    name: executiveProfile?.name || executiveProfile?.email || 'Solarithm User',
    role: executiveProfile?.role || (portalMode === 'executive' ? 'owner' : 'employee'),
    department: executiveProfile?.department,
    designation: executiveProfile?.designation,
    employeeId: executiveProfile?.employeeId || executiveProfile?.empId || executiveProfile?.id,
    uid: executiveProfile?.uid ?? null,
  }), [
    executiveProfile?.email,
    executiveProfile?.name,
    executiveProfile?.role,
    executiveProfile?.department,
    executiveProfile?.designation,
    executiveProfile?.employeeId,
    executiveProfile?.empId,
    executiveProfile?.id,
    executiveProfile?.uid,
    portalMode,
  ]);

  useEffect(() => {
    if (authStatus !== 'authorized' || !portalMode) {
      setTaxonomyOwnerMode(false);
      return;
    }

    const cleanUserEmail = String(executiveProfile?.email || '').toLowerCase().trim();
    const isOwnerSession = portalMode === 'executive';
    const isSalesEmployee = portalMode === 'employee' && isSalesStaff;
    const isDesignerEmployee = portalMode === 'employee' && isDesignStaff && !isSalesStaff;

    // Gate owner-only taxonomy listeners (/metadata/taxonomies, /pricingCategories, /pricingRules)
    setTaxonomyOwnerMode(isOwnerSession);

    const needsProjects = isOwnerSession || isSalesEmployee || isDesignerEmployee;
    const needsClients = isOwnerSession || isSalesEmployee;
    setIsLoadingProjects(needsProjects);
    setIsLoadingClients(needsClients);
    setIsLoadingUsers(true);
    const loadingSafetyTimer = setTimeout(() => {
      setIsLoadingProjects(false);
      setIsLoadingClients(false);
      setIsLoadingUsers(false);
    }, 8000);

    let unsubscribeProjects: (() => void) | undefined;
    let unsubscribeClients: (() => void) | undefined;
    let unsubscribePricing: (() => void) | undefined;
    let unsubscribeUsers: (() => void) | undefined;
    let unsubscribeEmployees: (() => void) | undefined;
    let unsubscribeStaffDirectory: (() => void) | undefined;
    let unsubscribeProposals: (() => void) | undefined;
    let unsubscribeCommissions: (() => void) | undefined;
    let unsubscribeSalaryHistory: (() => void) | undefined;
    let unsubscribeSalarySlips: (() => void) | undefined;
    let unsubscribeExpenses: (() => void) | undefined;
    let unsubscribeIncomes: (() => void) | undefined;
    let unsubscribeChangeRequests: (() => void) | undefined;
    let unsubscribePasswordApprovals: (() => void) | undefined;
    let unsubscribeDepartments: (() => void) | undefined;
    let unsubscribeScopes: (() => void) | undefined;
    let unsubscribeApps: (() => void) | undefined;

    try {
      // 1. Registered Apps Sync (All authenticated users: Executive + Employees)
      unsubscribeApps = onSnapshot(collection(db, COLLECTIONS.APPS), (snapshot) => {
        const list = snapshot.docs.map((docSnap) => {
          const data: any = docSnap.data() || {};
          const normalizeStrArr = (v: any) =>
            Array.isArray(v)
              ? Array.from(new Set(v.map((x) => String(x ?? '').trim()).filter(Boolean)))
              : typeof v === 'string'
                ? Array.from(new Set(v.split(',').map((s) => s.trim()).filter(Boolean)))
                : [];
          const createdDate = parseSafeDate(data.createdAt);
          const updatedDate = parseSafeDate(data.updatedAt);
          const rawStatus = String(data.status ?? '').toLowerCase().trim();
          const isExplicitInactive =
            rawStatus === 'inactive' || rawStatus === 'disabled' || data.active === false;
          return {
            ...data,
            id: docSnap.id,
            appName: String(data.appName ?? data.name ?? docSnap.id).trim() || docSnap.id,
            appId: String(data.appId ?? docSnap.id).trim() || docSnap.id,
            url: String(data.url ?? '').trim(),
            description: String(data.description ?? ''),
            status: isExplicitInactive
              ? 'inactive'
              : rawStatus === 'active' || data.active === true || rawStatus === ''
                ? 'active'
                : 'inactive',
            allowedRoles: normalizeStrArr(data.allowedRoles),
            allowedEmployees: normalizeStrArr(data.allowedEmployees),
            category: String(data.category ?? 'General').trim() || 'General',
            icon: String(data.icon ?? 'Layers').trim() || 'Layers',
            createdAt: createdDate ? createdDate.toISOString() : new Date().toISOString(),
            ...(updatedDate ? { updatedAt: updatedDate.toISOString() } : {})
          };
        }) as any;
        setCachedApps(list);
      }, (err) => console.warn("Firestore apps listener notice:", err));

      // ======================================================================
      // BRANCH A: Executive Owner (Full Workspace, NO unused auditLogs listener)
      // ======================================================================
      if (isOwnerSession) {
        unsubscribeProjects = onSnapshot(collection(db, COLLECTIONS.PROJECTS), (snapshot) => {
          const projectsData = snapshot.docs.map(docSnap => {
            const data = docSnap.data();
            return {
              id: docSnap.id,
              projectName: data[PROJECT_FIELDS.PROJECT_NAME] || data.projectName || 'Untitled',
              ...data
            };
          });
          setProjects(projectsData);
          setCachedProjects(projectsData);
          setIsLoadingProjects(false);
        }, (err) => {
          console.warn("Firestore projects listener error:", err);
          setIsLoadingProjects(false);
        });

        unsubscribeClients = onSnapshot(collection(db, COLLECTIONS.CLIENTS), (snapshot) => {
          const clientsData = snapshot.docs.map(docSnap => {
            const data = docSnap.data();
            return {
              id: docSnap.id,
              companyName: data[CLIENT_FIELDS.COMPANY_NAME] || data.companyName || 'Unknown Company',
              ...data
            };
          });
          setClients(clientsData);
          setCachedClients(clientsData as any);
          setIsLoadingClients(false);
        }, (err) => {
          console.warn("Firestore clients listener error:", err);
          setIsLoadingClients(false);
        });

        unsubscribeChangeRequests = onSnapshot(collection(db, COLLECTIONS.CHANGE_REQUESTS), (snapshot) => {
          const list = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
          setChangeRequests(list);
          setCachedChangeRequests(list);
        }, (err) => console.warn("Firestore changeRequests listener notice:", err));

        unsubscribeScopes = onSnapshot(collection(db, COLLECTIONS.SCOPES), (snapshot) => {
          const list = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() })) as any;
          setCachedScopes(list);
        }, (err) => console.warn("Firestore scopes listener notice:", err));

        let employeesMap: Record<string, any> = {};
        let usersMap: Record<string, any> = {};

        const syncEmployeesAndUsers = () => {
          const mergedList: any[] = [];
          const matchedUserIds = new Set<string>();

          const allUsers = Object.values(usersMap);
          const allEmployees = Object.values(employeesMap);

          const getRecordEmails = (rec: any): Set<string> => {
            const set = new Set<string>();
            [
              rec?.email,
              rec?.officialWorkEmail,
              rec?.workEmail,
              rec?.officialEmail,
              rec?.personalEmail,
              rec?.personalEmailAddress,
              rec?.authEmail
            ].forEach((e) => {
              if (e && typeof e === 'string' && e.trim()) {
                set.add(e.trim().toLowerCase());
              }
            });
            return set;
          };

          allEmployees.forEach((emp) => {
            const empUid = String(emp.authUid || emp.uid || '').trim();
            const empCode = String(emp.employeeId || emp.empId || '').trim().toLowerCase();
            const empEmails = getRecordEmails(emp);

            const matchingUser = allUsers.find((u) => {
              const uUid = String(u.authUid || u.uid || u.id || '').trim();
              if (empUid && uUid && empUid === uUid) return true;

              const uCode = String(u.employeeId || u.empId || '').trim().toLowerCase();
              if (empCode && uCode && empCode === uCode) return true;

              const uEmails = getRecordEmails(u);
              for (const e of empEmails) {
                if (uEmails.has(e)) return true;
              }
              return false;
            });

            if (matchingUser) {
              matchedUserIds.add(matchingUser.id);
            }

            const merged = {
              ...(matchingUser || {}),
              ...emp,
              id: emp.id,
              uid: emp.uid || emp.authUid || matchingUser?.uid || matchingUser?.authUid || undefined,
              authUid: emp.authUid || emp.uid || matchingUser?.authUid || matchingUser?.uid || undefined
            };
            mergedList.push(merged);
          });

          allUsers.forEach((u) => {
            if (matchedUserIds.has(u.id)) return;
            const uStatus = String(u.status || '').toLowerCase().trim();
            if (uStatus === 'inactive' || u.active === false) return;
            mergedList.push(u);
          });

          setUsers(mergedList);
          setCachedEmployees(mergedList as any);
        };

        let hasTriggeredStaffDirBackfill = false;
        unsubscribeEmployees = onSnapshot(collection(db, COLLECTIONS.EMPLOYEES), (snapshot) => {
          employeesMap = {};
          snapshot.docs.forEach(docSnap => {
            employeesMap[docSnap.id] = { id: docSnap.id, ...docSnap.data() };
          });
          syncEmployeesAndUsers();
          setIsLoadingUsers(false);
          if (!hasTriggeredStaffDirBackfill && snapshot.docs.length > 0) {
            hasTriggeredStaffDirBackfill = true;
            void backfillStaffDirectoryFromEmployees(db, Object.values(employeesMap));
          }
        }, (err) => {
          console.warn("Firestore employees listener error:", err);
          setIsLoadingUsers(false);
        });

        unsubscribeUsers = onSnapshot(collection(db, COLLECTIONS.USERS), (snapshot) => {
          usersMap = {};
          snapshot.docs.forEach(docSnap => {
            usersMap[docSnap.id] = { id: docSnap.id, ...docSnap.data() };
          });
          syncEmployeesAndUsers();
          setIsLoadingUsers(false);
        }, (err) => {
          console.warn("Firestore users listener error:", err);
          setIsLoadingUsers(false);
        });

        unsubscribePricing = onSnapshot(collection(db, COLLECTIONS.PRICING_RULES), (snapshot) => {
          const pricingData = snapshot.docs.map(docSnap => ({
            id: docSnap.id,
            ...docSnap.data()
          }));
          setPricingRules(pricingData);
          setCachedPricingRules(pricingData);
        }, (err) => {
          console.warn("Firestore pricing rules listener error:", err);
        });

        unsubscribeProposals = onSnapshot(collection(db, COLLECTIONS.PROPOSALS), (snapshot) => {
          const proposalsData = snapshot.docs.map(docSnap => ({
            id: docSnap.id,
            ...docSnap.data()
          }));
          setProposals(proposalsData);
          setCachedProposals(proposalsData as any);
        }, (err) => {
          console.warn("Firestore proposals listener error:", err);
        });

        unsubscribeCommissions = onSnapshot(collection(db, 'commissionRules'), (snapshot) => {
          const commissionsData = snapshot.docs.map(docSnap => ({
            id: docSnap.id,
            ...docSnap.data()
          }));
          setCommissionRules(commissionsData);
          setCachedCommissionRules(commissionsData);
        }, (err) => {
          console.warn("Firestore commissions listener error:", err);
        });

        let slipsFromHistory: any[] = [];
        let slipsFromSlips: any[] = [];
        const syncSalaryRecords = () => {
          const mergedMap = new Map<string, any>();
          [...slipsFromHistory, ...slipsFromSlips].forEach((item) => {
            const key = item.slipNo || item.id;
            if (key) mergedMap.set(String(key), item);
          });
          const mergedArr = Array.from(mergedMap.values());
          setSalaryHistory(mergedArr);
          setCachedSalaryHistory(mergedArr);
        };

        unsubscribeSalaryHistory = onSnapshot(collection(db, 'salaryHistory'), (snapshot) => {
          slipsFromHistory = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
          syncSalaryRecords();
        }, (err) => {
          console.warn("Firestore salaryHistory listener error:", err);
        });

        unsubscribeSalarySlips = onSnapshot(collection(db, 'salarySlips'), (snapshot) => {
          slipsFromSlips = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
          syncSalaryRecords();
        }, (err) => {
          console.warn("Firestore salarySlips listener notice:", err);
        });

        unsubscribeExpenses = onSnapshot(collection(db, 'expenses'), (snapshot) => {
          const list = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
          setOperationalExpenses(list);
          setCachedOperationalExpenses(list);
        }, (err) => console.warn("Firestore expenses listener notice:", err));

        unsubscribeIncomes = onSnapshot(collection(db, 'incomes'), (snapshot) => {
          const list = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
          setOperationalIncomes(list);
          setCachedOperationalIncomes(list);
        }, (err) => console.warn("Firestore incomes listener notice:", err));

        unsubscribePasswordApprovals = onSnapshot(collection(db, COLLECTIONS.APPROVALS), (snapshot) => {
          const list = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
          setPasswordApprovals(list);
          setCachedPasswordApprovals(list);
        }, (err) => console.warn("Firestore approvals listener notice:", err));

        unsubscribeDepartments = onSnapshot(collection(db, COLLECTIONS.DEPARTMENTS), (snapshot) => {
          const list = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() })) as any;
          setCachedDepartments(list);
        }, (err) => console.warn("Firestore departments listener notice:", err));
      } else {
        // ======================================================================
        // BRANCH B: Non-Owner Employees (Strictly Scoped; Zero Owner Collections)
        // ======================================================================
        setPricingRules([]);
        setCommissionRules([]);
        setSalaryHistory([]);
        setOperationalExpenses([]);
        setOperationalIncomes([]);
        setPasswordApprovals([]);

        // Shared stripped staff directory (12 non-sensitive fields only) + own /employees record ONLY
        let directoryDocs: any[] = [];
        let selfEmpDocs: any[] = [];
        const syncEmployeeScopedDirectory = () => {
          const mergedByEmail = new Map<string, any>();
          directoryDocs.forEach((d) => {
            const em = String(d?.email || '').toLowerCase().trim();
            if (em) {
              mergedByEmail.set(em, {
                id: d.id,
                employeeId: d.employeeId || d.empId || d.id,
                empId: d.empId || d.employeeId || d.id,
                name: d.name || '',
                email: em,
                role: d.role || 'employee',
                assignedRole: d.assignedRole || d.role || 'employee',
                department: d.department || '',
                designation: d.designation || '',
                status: d.status || 'active',
                active: d.active !== false,
                updatedAt: d.updatedAt || ''
              });
            }
          });
          selfEmpDocs.forEach((emp) => {
            const em = String(emp?.email || cleanUserEmail).toLowerCase().trim();
            if (em) {
              mergedByEmail.set(em, { ...(mergedByEmail.get(em) || {}), ...emp });
            }
          });
          const resultList = Array.from(mergedByEmail.values());
          setUsers(resultList);
          setCachedEmployees(resultList as any);
          setIsLoadingUsers(false);
        };

        if (cleanUserEmail) {
          unsubscribeEmployees = onSnapshot(
            query(collection(db, COLLECTIONS.EMPLOYEES), where('email', '==', cleanUserEmail), limit(1)),
            (snapshot) => {
              selfEmpDocs = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
              syncEmployeeScopedDirectory();
            },
            () => {
              setIsLoadingUsers(false);
            }
          );
        } else {
          setIsLoadingUsers(false);
        }

        if (isSalesEmployee || isDesignerEmployee) {
          unsubscribeStaffDirectory = onSnapshot(
            collection(db, COLLECTIONS.STAFF_DIRECTORY),
            (snapshot) => {
              directoryDocs = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
              syncEmployeeScopedDirectory();
            },
            () => {}
          );

          unsubscribeScopes = onSnapshot(collection(db, COLLECTIONS.SCOPES), (snapshot) => {
            const list = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() })) as any;
            setCachedScopes(list);
          }, () => {});
        }

        if (isSalesEmployee && cleanUserEmail) {
          // Sales Employees: clients (own), projects (own), proposals, scopes, staffDirectory, own employee record
          unsubscribeClients = onSnapshot(
            query(
              collection(db, COLLECTIONS.CLIENTS),
              or(
                where('salesPersonEmail', '==', cleanUserEmail),
                where('registeredBy', '==', cleanUserEmail)
              )
            ),
            (snapshot) => {
              const clientsData = snapshot.docs.map(docSnap => {
                const data = docSnap.data();
                return {
                  id: docSnap.id,
                  companyName: data[CLIENT_FIELDS.COMPANY_NAME] || data.companyName || 'Unknown Company',
                  ...data
                };
              });
              setClients(clientsData);
              setCachedClients(clientsData as any);
              setIsLoadingClients(false);
            },
            () => {
              setIsLoadingClients(false);
            }
          );

          unsubscribeProjects = onSnapshot(
            query(
              collection(db, COLLECTIONS.PROJECTS),
              where('salesPersonEmail', '==', cleanUserEmail)
            ),
            (snapshot) => {
              const projectsData = snapshot.docs.map(docSnap => {
                const data = docSnap.data();
                return {
                  id: docSnap.id,
                  projectName: data[PROJECT_FIELDS.PROJECT_NAME] || data.projectName || 'Untitled',
                  ...data
                };
              });
              setProjects(projectsData);
              setCachedProjects(projectsData);
              setIsLoadingProjects(false);
            },
            () => {
              setIsLoadingProjects(false);
            }
          );

          unsubscribeProposals = onSnapshot(
            collection(db, COLLECTIONS.PROPOSALS),
            (snapshot) => {
              const proposalsData = snapshot.docs.map(docSnap => ({
                id: docSnap.id,
                ...docSnap.data()
              }));
              setProposals(proposalsData);
              setCachedProposals(proposalsData as any);
            },
            () => {}
          );
        } else if (isDesignerEmployee && cleanUserEmail) {
          // Designers: assigned projects, scopes, own changeRequests, staffDirectory, own employee record
          setClients([]);
          setCachedClients([]);
          setIsLoadingClients(false);

          unsubscribeProjects = onSnapshot(
            query(
              collection(db, COLLECTIONS.PROJECTS),
              where('designerEmail', '==', cleanUserEmail)
            ),
            (snapshot) => {
              const projectsData = snapshot.docs.map(docSnap => {
                const data = docSnap.data();
                return {
                  id: docSnap.id,
                  projectName: data[PROJECT_FIELDS.PROJECT_NAME] || data.projectName || 'Untitled',
                  ...data
                };
              });
              setProjects(projectsData);
              setCachedProjects(projectsData);
              setIsLoadingProjects(false);
            },
            () => {
              setIsLoadingProjects(false);
            }
          );

          unsubscribeChangeRequests = onSnapshot(
            query(
              collection(db, COLLECTIONS.CHANGE_REQUESTS),
              where('requestedBy', '==', cleanUserEmail)
            ),
            (snapshot) => {
              const list = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
              setChangeRequests(list);
              setCachedChangeRequests(list);
            },
            () => {}
          );
        } else {
          setIsLoadingProjects(false);
          setIsLoadingClients(false);
        }
      }

    } catch (err) {
      console.error("Firebase connection error:", err);
    }

    return () => {
      clearTimeout(loadingSafetyTimer);
      if (unsubscribeProjects) unsubscribeProjects();
      if (unsubscribeClients) unsubscribeClients();
      if (unsubscribePricing) unsubscribePricing();
      if (unsubscribeUsers) unsubscribeUsers();
      if (unsubscribeEmployees) unsubscribeEmployees();
      if (unsubscribeStaffDirectory) unsubscribeStaffDirectory();
      if (unsubscribeProposals) unsubscribeProposals();
      if (unsubscribeCommissions) unsubscribeCommissions();
      if (unsubscribeSalaryHistory) unsubscribeSalaryHistory();
      if (unsubscribeSalarySlips) unsubscribeSalarySlips();
      if (unsubscribeExpenses) unsubscribeExpenses();
      if (unsubscribeIncomes) unsubscribeIncomes();
      if (unsubscribeChangeRequests) unsubscribeChangeRequests();
      if (unsubscribePasswordApprovals) unsubscribePasswordApprovals();
      if (unsubscribeDepartments) unsubscribeDepartments();
      if (unsubscribeScopes) unsubscribeScopes();
      if (unsubscribeApps) unsubscribeApps();
    };
  }, [
    authStatus,
    portalMode,
    executiveProfile?.email,
    isDesignStaff,
    isSalesStaff,
    setCachedApps,
    setCachedProjects,
    setCachedClients,
    setCachedChangeRequests,
    setCachedScopes,
    setCachedEmployees,
    setCachedPricingRules,
    setCachedProposals,
    setCachedCommissionRules,
    setCachedSalaryHistory,
    setCachedOperationalExpenses,
    setCachedOperationalIncomes,
    setCachedPasswordApprovals,
    setCachedDepartments
  ]);

  const clientLookupMaps = useMemo(() => {
    const byId = new Map<string, any>();
    const byName = new Map<string, any>();
    for (const c of clients || []) {
      if (!c) continue;
      if (c.id) byId.set(c.id, c);
      if (c.companyName && !byName.has(c.companyName)) {
        byName.set(c.companyName, c);
      }
    }
    return { byId, byName };
  }, [clients]);

  const financialProjects = useMemo(() => {
    if (!projects || projects.length === 0) return [];
    const { byId: clientById, byName: clientByName } = clientLookupMaps;

    // Pre-index pricingRules by category|scopeKey and category|rawScope preserving original array order
    const pricingByCatScope = new Map<string, Array<{ idx: number; rule: any; subService: string }>>();
    for (let idx = 0; idx < pricingRules.length; idx++) {
      const rule = pricingRules[idx];
      const ruleCategory = String(rule.category || rule.tier || 'Standard').toLowerCase().trim();
      const ruleScope = String(rule.scope || rule.scopeOfWork || '').toLowerCase().trim();
      const ruleKey = toCanonicalScopeKey(rule.scope || rule.scopeOfWork || '');
      const entry = { idx, rule, subService: normalizeSubService(rule.subService) };
      const k1 = `${ruleCategory}|k:${ruleKey}`;
      let arr1 = pricingByCatScope.get(k1);
      if (!arr1) {
        arr1 = [];
        pricingByCatScope.set(k1, arr1);
      }
      arr1.push(entry);
      const k2 = `${ruleCategory}|r:${ruleScope}`;
      if (k2 !== k1) {
        let arr2 = pricingByCatScope.get(k2);
        if (!arr2) {
          arr2 = [];
          pricingByCatScope.set(k2, arr2);
        }
        arr2.push(entry);
      }
    }

    // Pre-index commissionRules by role|scopeKey and role|rawScope preserving original array order
    const commByRoleScope = new Map<string, Array<{ idx: number; rule: any; subService: string }>>();
    for (let idx = 0; idx < commissionRules.length; idx++) {
      const rule = commissionRules[idx];
      const ruleRole = String(rule.role || '').toLowerCase().trim();
      const rawRuleScope = String(rule.scope || '').toLowerCase().trim();
      const ruleScopeKey = toCanonicalScopeKey(rule.scope || rule.scopeOfWork || rule.serviceName || '');
      const entry = { idx, rule, subService: normalizeSubService(rule.subService) };
      const c1 = `${ruleRole}|k:${ruleScopeKey}`;
      let list1 = commByRoleScope.get(c1);
      if (!list1) {
        list1 = [];
        commByRoleScope.set(c1, list1);
      }
      list1.push(entry);
      const c2 = `${ruleRole}|r:${rawRuleScope}`;
      if (c2 !== c1) {
        let list2 = commByRoleScope.get(c2);
        if (!list2) {
          list2 = [];
          commByRoleScope.set(c2, list2);
        }
        list2.push(entry);
      }
    }

    const pickEarliest = (
      a: Array<{ idx: number; rule: any; subService: string }> | undefined,
      b: Array<{ idx: number; rule: any; subService: string }> | undefined,
      predicate?: (entry: { idx: number; rule: any; subService: string }) => boolean
    ) => {
      let best: { idx: number; rule: any; subService: string } | undefined;
      if (a) {
        for (let i = 0; i < a.length; i++) {
          const e = a[i];
          if ((!predicate || predicate(e)) && (!best || e.idx < best.idx)) {
            best = e;
            if (!b) break;
          }
        }
      }
      if (b) {
        for (let i = 0; i < b.length; i++) {
          const e = b[i];
          if ((!predicate || predicate(e)) && (!best || e.idx < best.idx)) {
            best = e;
            break;
          }
        }
      }
      return best?.rule;
    };

    return projects.map((project) => {
      const matchedClient =
        (project.clientId ? clientById.get(project.clientId) : undefined) ||
        (project.clientName ? clientByName.get(project.clientName) : undefined);
      // Canonical Project Date Hierarchy (Directive 1)
      const pDate = resolveProjectDate(project) || getProjectDate(project) || new Date();

      // Effective-Dated Tier Resolution:
      // If project has saved pricingCategory, it respects it. Otherwise resolves effective tier for pDate.
      const resolvedTier = resolveEffectivePricingCategory(
        matchedClient,
        pDate,
        project.pricingCategory
      );
      const activeCategory = String(resolvedTier).toLowerCase().trim();

      const rawCapacity = String(project.plantCapacity || project.systemCapacity || project.capacity || '0');
      const capacity = parseFloat(rawCapacity.replace(/[^\d.]/g, '')) || 0;
      
      const scope = String(project.scopeOfWork || project.scope || '').toLowerCase().trim();
      const subService = normalizeSubService(project.subService);

      // Historical Cost Hard-Lock Preservation (Directive 2):
      // If a past project already has finalCost, calculatedCost, cost, amount, or totalCost, PRESERVE THAT NUMBER.
      // Do not dynamically overwrite it when the parent client updates tiers.
      // EXCEPTION: When scopeOfWork changes or cost was locked to a legacy mismatched scope (e.g. legacy CEI ₹1500 for Pipe Calculation),
      // or if project.isCostLocked === false, allow dynamic recalculation based on the new scope rule.
      let calculatedCost = 0;
      let isCostLocked = false;

      const canonicalScopeKey = toCanonicalScopeKey(project.scopeOfWork || project.scope || '');
      const isLegacyPipeCeiBug = canonicalScopeKey === 'pipeCalculation' && 
        (Number(project.finalCost) === 1500 || Number(project.calculatedCost) === 1500 || Number(project.cost) === 1500) && 
        !project.isManualCostOverride;

      const isExplicitManualOverride = Boolean(project.isManualCostOverride || project.costOverride);
      const shouldInvalidateCostLock = !isExplicitManualOverride && (project.isCostLocked === false || project.scopeChanged === true || isLegacyPipeCeiBug);

      if (!shouldInvalidateCostLock) {
        if (isZeroOrPositive(project.finalCost)) {
          calculatedCost = Number(project.finalCost);
          isCostLocked = true;
        } else if (isZeroOrPositive(project.calculatedCost)) {
          calculatedCost = Number(project.calculatedCost);
          isCostLocked = true;
        } else if (isZeroOrPositive(project.cost)) {
          calculatedCost = Number(project.cost);
          isCostLocked = true;
        } else if (isZeroOrPositive(project.amount)) {
          calculatedCost = Number(project.amount);
          isCostLocked = true;
        } else if (isZeroOrPositive(project.totalCost)) {
          calculatedCost = Number(project.totalCost);
          isCostLocked = true;
        } else if (isZeroOrPositive(project.price)) {
          calculatedCost = Number(project.price);
          isCostLocked = true;
        }
      }

      // Dynamic Pricing Fallback:
      // Only runs if the cost was NOT previously hard-locked on the project document
      if (!isCostLocked) {
        const rawScopeOfWork = String(project.scopeOfWork || project.scope || "").trim();
        const dynamicPackagePrice = calculateCompoundPackagePrice(
          rawScopeOfWork,
          capacity,
          resolvedTier,
          subService,
          pricingRules
        );

        if (dynamicPackagePrice > 0) {
          calculatedCost = dynamicPackagePrice;
        } else {
          const targetKey = toCanonicalScopeKey(rawScopeOfWork);
          const matchedRule = pickEarliest(
            pricingByCatScope.get(`${activeCategory}|k:${targetKey}`),
            pricingByCatScope.get(`${activeCategory}|r:${scope}`),
            (e) => e.subService === subService || e.subService === 'standard'
          );
          if (matchedRule && Array.isArray(matchedRule.capacityRows) && matchedRule.capacityRows.length > 0) {
            const matchedRow = findMatchingCapacityRow(matchedRule.capacityRows, capacity);
            if (matchedRow) {
              calculatedCost = calculateSlabCost(matchedRow, capacity);
            }
          } else if (matchedRule) {
            const baseRate = safeNumber(matchedRule.ratePerKw ?? matchedRule.rate ?? matchedRule.pricePerKw ?? matchedRule.basePrice ?? matchedRule.price ?? 0);
            const priceType = String(matchedRule.priceType || '').toLowerCase();
            const isPerKw = priceType.includes('kw') || priceType === 'per kw' || priceType === 'per_kw' || matchedRule.ratePerKw !== undefined || matchedRule.pricePerKw !== undefined;
            calculatedCost = isPerKw ? baseRate * capacity : baseRate;
          }
        }
      }
      // Commission Engine with Zero-Value Safety & Explicit Admin Override Precedence
      // Resilient Staff Attribution (Universal Key Aliasing)
      const resolvedDesignerEmail =
        project.designerEmail ||
        project.designer_email ||
        project.designer ||
        project.assignedDesigner ||
        "";

      const resolvedSalesPersonEmail = 
        project.salesPersonEmail || 
        project.sales_email ||
        project.salesEmail || 
        project.salesPerson ||
        project.assignedSales || 
        matchedClient?.salesPersonEmail || 
        matchedClient?.salesEmail || 
        matchedClient?.assignedSales || 
        "";

      const calculateCommission = (role: string) => {
        // Exclude cached financials object so recursive 0s never poison dynamic evaluation
        const explicitVal = role === 'designer'
          ? (project.designerCommission ?? project.designerFee)
          : (project.salesCommission ?? project.commission);

        // Directive 1: Never treat cached or default 0 as a manual override
        const isExplicitlyLocked = Boolean(project.isCommissionLocked === true || project.isZeroCommissionApproved === true);
        if (isExplicitlyLocked && isZeroOrPositive(explicitVal)) {
          return Number(explicitVal);
        }
        if (explicitVal !== undefined && explicitVal !== null && String(explicitVal).trim() !== "" && !isNaN(Number(explicitVal)) && Number(explicitVal) > 0) {
          return Number(explicitVal);
        }

        // Directive 2: Universal Canonical Scope Normalization
        const projectScopeKey = toCanonicalScopeKey(scope || project.scopeOfWork || project.scope || "");
        const projectSubService = normalizeSubService(subService || project.subService);

        const byKey = commByRoleScope.get(`${role}|k:${projectScopeKey}`);
        const byRaw = commByRoleScope.get(`${role}|r:${scope}`);

        // Directive 3: Sub-Service Coalescing with Standard Fallback
        let matchedRule = pickEarliest(
          byKey,
          byRaw,
          (e) => e.subService === projectSubService || e.subService === "standard"
        );

        if (!matchedRule) {
          matchedRule = pickEarliest(byKey, byRaw);
        }

        // Secondary Fallback for CEI Layouts
        if (!matchedRule && projectScopeKey === "ceiLayouts") {
          matchedRule = pickEarliest(commByRoleScope.get(`${role}|k:ceiLayouts`), undefined);
        }

        // Directive 4: Robust Capacity Slab Matching with Floor Fallbacks
        if (matchedRule && Array.isArray(matchedRule.capacityRows) && matchedRule.capacityRows.length > 0) {
          const matchedRow = findMatchingCapacityRow(matchedRule.capacityRows, capacity);
          if (matchedRow) {
            const maxCap = isZeroOrPositive(matchedRule.maxCommission)
              ? Number(matchedRule.maxCommission)
              : 3000;
            const minFloor = isZeroOrPositive(matchedRule.basePrice || matchedRule.minCommission)
              ? Number(matchedRule.basePrice || matchedRule.minCommission)
              : 0;
            return calculateSlabCommission(matchedRow, capacity, maxCap, minFloor);
          }
        }

        if (matchedRule && isZeroOrPositive(matchedRule.basePrice || matchedRule.price)) {
          const base = Number(matchedRule.basePrice || matchedRule.price || 0);
          const maxCap = isZeroOrPositive(matchedRule.maxCommission) ? Number(matchedRule.maxCommission) : 3000;
          return maxCap > 0 ? Math.min(base, maxCap) : base;
        }

        return 0;
      };
      // Check if client is on a Fixed Package and this project is quota covered
      const isPackageClient = Boolean(
        matchedClient?.commercialModel === 'FIXED_PACKAGE' ||
        Boolean(matchedClient?.subscriptionPlan) ||
        project.isPackageClient ||
        project.commercialModel === 'FIXED_PACKAGE'
      );
      const coverage = matchedClient ? evaluateSubscriptionCoverage(matchedClient, project) : { isQuotaCovered: false };
      const isQuotaCoveredDeliverable = isPackageClient && coverage.isQuotaCovered;

      const designerCommission = calculateCommission('designer');
      // Individual deliverables executed under the package quota have Sales Commission = 0 (prevents double paying sales)
      const salesCommission = isQuotaCoveredDeliverable ? 0 : calculateCommission('sales');

      const directComm = safeNumber(project.commission ?? project.totalCommission ?? project.incentive);
      let totalCommissionExpense = designerCommission + salesCommission;
      if (totalCommissionExpense === 0 && directComm > 0) {
        totalCommissionExpense = directComm;
      }

      if (Array.isArray(project.employeeCommissions)) {
        const arrSum = project.employeeCommissions.reduce((sum: number, c: any) => sum + safeNumber(c.amount || c.commission), 0);
        if (arrSum > totalCommissionExpense) {
          totalCommissionExpense = arrSum;
        }
      }

      const remainingBalance = calculatedCost - totalCommissionExpense;

      return {
        ...project,
        plantCapacity: capacity,
        systemCapacity: capacity,
        capacity,
        calculatedCost,
        finalCost: calculatedCost,
        cost: calculatedCost,
        costOfProject: calculatedCost,
        designerCommission,
        designerFee: designerCommission,
        salesCommission,
        commission: salesCommission,
        totalCommission: totalCommissionExpense,
        totalCommissionExpense,
        remainingBalance,
        netBalance: remainingBalance,
        financials: {
          capacity,
          costOfProject: calculatedCost,
          salesCommission,
          designerCommission,
          totalCommissionExpense,
          remainingBalance,
        },
        matchedClient,
        client: matchedClient,
        salesPersonEmail: resolvedSalesPersonEmail,
        designerEmail: resolvedDesignerEmail || project.designerEmail,
        activeCategory,
        category: activeCategory,
        pricingCategory: resolvedTier,
        tier: resolvedTier,
      };
    });
  }, [projects, clientLookupMaps, pricingRules, commissionRules]);

  const handleUpdateProject = async (overrideData?: any) => {
    const targetProject = overrideData;
    if (!targetProject || !targetProject.id) return;
    const originalProject = projects.find(p => p.id === targetProject.id) || {};

    // Final cost value: directly take the user's intended cost from targetProject
    const finalCostValue = isZeroOrPositive(targetProject.finalCost)
      ? Number(targetProject.finalCost)
      : safeNumber(targetProject.calculatedCost ?? targetProject.cost, 0);

    const salesCommissionValue = isZeroOrPositive(targetProject.salesCommission)
      ? Number(targetProject.salesCommission)
      : safeNumber(targetProject.commission, 0);

    const designerCommissionValue = isZeroOrPositive(targetProject.designerCommission)
      ? Number(targetProject.designerCommission)
      : safeNumber(targetProject.designerFee, 0);

    const plantCapacityValue = safeNumber(targetProject.plantCapacity ?? targetProject.systemCapacity ?? targetProject.capacity, 0);

    // CRITICAL DATE PRESERVATION (Audit Task 5):
    // Preserve existing date strictly: project.projectDate || project.date || project.createdAt
    // Do NOT set new Date() unless the user explicitly changed the date picker value in the form
    const originalDate = originalProject.projectDate || originalProject.date || originalProject.createdAt || '';
    const originalFormattedDate = parseSafeDate(originalDate)?.toISOString().split('T')[0] || '';
    const dateExplicitlyChanged = Boolean(
      targetProject.projectDate &&
      targetProject.projectDate !== originalDate &&
      targetProject.projectDate !== originalFormattedDate
    );
    const finalProjectDate = dateExplicitlyChanged ? targetProject.projectDate : (originalDate || targetProject.projectDate || '');

    const upgradeRecord = buildUpgradeRecordIfChanged(originalProject, targetProject);

    const updatedData: any = {
      projectName: (targetProject.projectName || originalProject.projectName || '').trim(),
      clientName: (targetProject.clientName || originalProject.clientName || '').trim(),
      clientId: targetProject.clientId || originalProject.clientId || '',
      status: targetProject.status || originalProject.status || 'Active',
      scopeOfWork: targetProject.scopeOfWork || originalProject.scopeOfWork || 'Detailed Engineering',
      subService: targetProject.subService || originalProject.subService || 'Standard',
      pricingCategory: targetProject.pricingCategory || originalProject.pricingCategory || 'T1',
      designerEmail: targetProject.designerEmail ?? originalProject.designerEmail ?? '',
      designerName: targetProject.designerName || (targetProject.designerEmail ? getEmployeeName(targetProject.designerEmail) : (originalProject.designerName || '')),
      salesPersonEmail: targetProject.salesPersonEmail || originalProject.salesPersonEmail || '',
      systemCapacity: plantCapacityValue,
      capacity: plantCapacityValue,
      plantCapacity: plantCapacityValue,
      capacityUnit: targetProject.capacityUnit || originalProject.capacityUnit || 'KW',
      projectDate: finalProjectDate,
      date: finalProjectDate,
      createdAt: originalProject.createdAt || finalProjectDate,
      calculatedCost: finalCostValue,
      finalCost: finalCostValue,
      cost: finalCostValue,
      amount: finalCostValue,
      totalCost: finalCostValue,
      price: finalCostValue,
      isCostLocked: true,
      isManualCostOverride: true,
      costOverride: true,
      // Critical Commission Output Persistence
      salesCommission: salesCommissionValue,
      commission: salesCommissionValue,
      totalCommission: salesCommissionValue + designerCommissionValue,
      designerCommission: designerCommissionValue,
      designerFee: designerCommissionValue,
      isCommissionLocked: true,
      updatedAt: new Date().toISOString()
    };

    if (upgradeRecord) {
      updatedData.upgradeHistory = [...(originalProject.upgradeHistory || []), upgradeRecord];
    }

    const previousProjects = [...projects];

    setProjects(prev => prev.map(p => {
      if (p.id !== targetProject.id) return p;
      const totComm = salesCommissionValue + designerCommissionValue;
      return {
        ...p,
        ...updatedData,
        calculatedCost: finalCostValue,
        finalCost: finalCostValue,
        cost: finalCostValue,
        amount: finalCostValue,
        totalCost: finalCostValue,
        price: finalCostValue,
        isCostLocked: true,
        isManualCostOverride: true,
        costOverride: true,
        designerCommission: designerCommissionValue,
        designerFee: designerCommissionValue,
        salesCommission: salesCommissionValue,
        commission: salesCommissionValue,
        totalCommissionExpense: totComm,
        financials: {
          ...(p.financials || {}),
          costOfProject: finalCostValue,
          salesCommission: salesCommissionValue,
          designerCommission: designerCommissionValue,
          totalCommissionExpense: totComm,
          remainingBalance: finalCostValue - totComm
        }
      };
    }));

    // Unconditional Firestore persistence across all pricing aliases and parameters
    try {
      const projectRef = doc(db, COLLECTIONS.PROJECTS, targetProject.id);
      const firestoreUpdatePayload: Record<string, any> = {
        projectName: updatedData.projectName,
        clientName: updatedData.clientName,
        clientId: updatedData.clientId,
        status: updatedData.status,
        scopeOfWork: updatedData.scopeOfWork,
        subService: updatedData.subService,
        pricingCategory: updatedData.pricingCategory,
        designerEmail: updatedData.designerEmail,
        designerName: updatedData.designerName,
        salesPersonEmail: updatedData.salesPersonEmail,
        plantCapacity: plantCapacityValue,
        systemCapacity: plantCapacityValue,
        capacity: plantCapacityValue,
        capacityUnit: updatedData.capacityUnit,
        calculatedCost: finalCostValue,
        finalCost: finalCostValue,
        cost: finalCostValue,
        amount: finalCostValue,
        totalCost: finalCostValue,
        price: finalCostValue,
        isCostLocked: true,
        isManualCostOverride: true,
        costOverride: true,
        salesCommission: salesCommissionValue,
        commission: salesCommissionValue,
        designerCommission: designerCommissionValue,
        designerFee: designerCommissionValue,
        totalCommission: salesCommissionValue + designerCommissionValue,
        isCommissionLocked: true,
        projectDate: finalProjectDate,
        date: finalProjectDate,
        updatedAt: new Date().toISOString()
      };

      if (upgradeRecord) {
        firestoreUpdatePayload.upgradeHistory = [...(originalProject.upgradeHistory || []), upgradeRecord];
      }

      const cleanPayload = sanitizeFirestorePayload(firestoreUpdatePayload);
      await updateDoc(projectRef, cleanPayload);
    } catch (error) {
      console.error("Could not sync project update to Firestore, rolling back:", error);
      setProjects(previousProjects);
      throw error;
    }
  };

  const handleConfirmDeleteProject = async () => {
    if (!projectPendingDeletion?.id) return;
    setIsDeletingProject(true);
    setDeleteProjectError(null);

    const { id: projectId, projectName } = projectPendingDeletion;

    try {
      await deleteDoc(doc(db, COLLECTIONS.PROJECTS, projectId));
    } catch (error) {
      console.error('Failed to delete project from Firestore:', error);
      setDeleteProjectError('Could not delete this project. Please try again.');
      setIsDeletingProject(false);
      return;
    }

    setProjects((prev) => prev.filter((p) => p.id !== projectId));

    try {
      await addDoc(collection(db, COLLECTIONS.AUDIT_LOGS), {
        action: 'PROJECT_DELETED',
        actor: executiveProfile?.email || 'owner',
        target: projectId,
        details: { projectName: projectName || 'Untitled' },
        timestamp: new Date().toISOString()
      });
    } catch (logErr) {
      console.warn('Audit log write for project deletion failed:', logErr);
    }

    setIsDeletingProject(false);
    setProjectPendingDeletion(null);
  };

  const handleDeleteProjectDirectly = async (projectId: string, projectName: string) => {
    try {
      await deleteDoc(doc(db, COLLECTIONS.PROJECTS, projectId));
    } catch (error) {
      console.error('Failed to delete project from Firestore:', error);
    }
    setProjects((prev) => prev.filter((p) => p.id !== projectId));
    try {
      await addDoc(collection(db, COLLECTIONS.AUDIT_LOGS), {
        action: 'PROJECT_DELETED',
        actor: executiveProfile?.email || 'owner',
        target: projectId,
        details: { projectName: projectName || 'Untitled' },
        timestamp: new Date().toISOString()
      });
    } catch (logErr) {
      console.warn('Audit log write for project deletion failed:', logErr);
    }
  };

  // Real-time aggregate count for executive approvals queue
  const pendingApprovalsCount = useMemo(() => {
    const pClients = (clients || []).filter((c) => {
      const s = (c.status || '').toLowerCase().trim();
      return s === 'pending_approval' || s === 'pending';
    }).length;

    const pDesigns = (projects || []).filter((p) => {
      const s = (p.status || '').toLowerCase().trim();
      return s === 'in_verification' || s === 'verification_pending';
    }).length;

    const pCRs = (changeRequests || []).filter((r) => {
      const s = (r.status || 'pending').toLowerCase().trim();
      return s === 'pending';
    }).length;

    const pPasswords = (passwordApprovals || []).filter((a) => {
      const s = (a.status || 'pending').toLowerCase().trim();
      const type = a.type || 'PASSWORD_RESET_REQUEST';
      return s === 'pending' && (type === 'PASSWORD_RESET_REQUEST' || type === 'PASSWORD_RESET');
    }).length;

    return pClients + pDesigns + pCRs + pPasswords;
  }, [clients, projects, changeRequests, passwordApprovals]);

  type OwnerNavLeaf = {
    type: 'item';
    name: string;
    icon: React.ComponentType<{ className?: string }>;
  };
  type OwnerNavGroup = {
    type: 'group';
    id: 'employees' | 'hubs' | 'registrations';
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    children: {
      name: string;
      icon: React.ComponentType<{ className?: string }>;
      hasApprovalsBadge?: boolean;
    }[];
  };

  const ownerNavItems = useMemo<(OwnerNavLeaf | OwnerNavGroup)[]>(() => [
    { type: 'item', name: 'Overview', icon: LayoutGrid },
    { type: 'item', name: 'Billing', icon: Receipt },
    { type: 'item', name: 'Salary Studio', icon: Banknote },
    { type: 'item', name: 'Projects', icon: FolderKanban },
    {
      type: 'group',
      id: 'employees',
      label: 'Employees',
      icon: UserCog,
      children: [
        { name: 'Design Studio', icon: Layers },
        { name: 'Commerce', icon: Briefcase },
      ],
    },
    { type: 'item', name: 'Reach', icon: PhoneCall },
    { type: 'item', name: 'App Launcher', icon: Compass },
    {
      type: 'group',
      id: 'hubs',
      label: 'Hubs',
      icon: Building2,
      children: [
        { name: 'Commercial Hub', icon: Layers },
        { name: 'Workforce Hub', icon: Users },
      ],
    },
    { type: 'item', name: 'Clients', icon: Briefcase },
    {
      type: 'group',
      id: 'registrations',
      label: 'Registrations',
      icon: ClipboardCheck,
      children: [
        { name: 'Approvals', icon: CheckSquare, hasApprovalsBadge: true },
        { name: 'App Registry', icon: AppWindow },
      ],
    },
  ], []);

  const stats = useMemo(() => {
    const flat: { name: string; icon: React.ComponentType<{ className?: string }> }[] = [];
    for (const entry of ownerNavItems) {
      if (entry.type === 'item') {
        flat.push({ name: entry.name, icon: entry.icon });
      } else {
        for (const child of entry.children) {
          flat.push({ name: child.name, icon: child.icon });
        }
      }
    }
    return flat;
  }, [ownerNavItems]);

  // Auto-open the parent sidebar group whenever a child tab becomes active (e.g. Bell icon -> Approvals)
  useEffect(() => {
    for (const entry of ownerNavItems) {
      if (entry.type === 'group') {
        const hasActiveChild = entry.children.some((c) => c.name === activeTab);
        if (hasActiveChild) {
          setExpandedSidebarGroups((prev) =>
            prev[entry.id] ? prev : { ...prev, [entry.id]: true }
          );
        }
      }
    }
  }, [activeTab, ownerNavItems]);

  const toggleSidebarGroup = useCallback((groupId: string) => {
    setExpandedSidebarGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  }, []);

  const navTargets = useMemo(() => [...stats.map((s) => s.name), 'Settings'], [stats]);

  const handleJumpProject = useCallback((query: string) => {
    setProjectsQuickSearch({ query, nonce: Date.now() });
    setActiveTab('Projects');
  }, []);

  const handleJumpClient = useCallback((query: string) => {
    setClientsQuickSearch({ query, nonce: Date.now() });
    setActiveTab('Clients');
  }, []);

  const handleNavigateToApprovals = useCallback(() => {
    setActiveTab('Approvals');
  }, []);

  const employeeByEmailMap = useMemo(() => {
    const map = new Map<string, any>();
    for (const u of users || []) {
      const em = u?.email?.toLowerCase();
      if (em && !map.has(em)) {
        map.set(em, u);
      }
    }
    return map;
  }, [users]);

  const getEmployeeName = useCallback((email: string | undefined | null) => {
    if (!email) return 'N/A';
    const user = employeeByEmailMap.get(email.toLowerCase());
    return user?.name || user?.displayName || email.split('@')[0];
  }, [employeeByEmailMap]);

  const availableYears = useMemo(() => {
    const yearsSet = new Set<number>();
    const currentYear = new Date().getFullYear();
    yearsSet.add(currentYear);
    financialProjects.forEach((p) => {
      const d = getProjectDate(p);
      if (d) yearsSet.add(d.getFullYear());
    });
    return Array.from(yearsSet).sort((a, b) => b - a);
  }, [financialProjects]);

  const isOverviewActive = activeTab === 'Overview' || activeTab === 'Dashboard';

  const filteredFinancialProjects = useMemo(() => {
    if (!isOverviewActive) return [];
    return financialProjects.filter((project) => {
      if (selectedMonth === 'all' && selectedYear === 'all') {
        return true;
      }
      const d = getProjectDate(project);
      if (!d) {
        return selectedMonth === 'all' && selectedYear === 'all';
      }
      if (selectedYear !== 'all' && d.getFullYear() !== Number(selectedYear)) {
        return false;
      }
      if (selectedMonth !== 'all' && d.getMonth() !== Number(selectedMonth)) {
        return false;
      }
      return true;
    });
  }, [isOverviewActive, financialProjects, selectedMonth, selectedYear]);

  const selectedMonthShortName = useMemo(() => {
    if (selectedMonth === 'all') return 'SELECTED PERIOD';
    const monthNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    const idx = Number(selectedMonth);
    return monthNames[idx] || 'PERIOD';
  }, [selectedMonth]);

  const renderTimeFilterControls = useCallback((idPrefix: string) => {
    const selectedMonthLabel = MONTH_OPTIONS.find(m => m.value === selectedMonth)?.label || "All Months";
    return (
      <div className="flex flex-wrap items-center gap-2">
        {/* Month Dropdown */}
        <div className="flex items-center space-x-1.5">
          <Calendar className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
          <SearchableSelect
            compact
            id={`${idPrefix}-month-select`}
            className="w-36"
            value={selectedMonth}
            onChange={setSelectedMonth}
            options={MONTH_OPTIONS.map((m) => ({
              value: m.value,
              label: m.label
            }))}
            placeholder="All Months"
            searchPlaceholder="Search month..."
          />
        </div>

        {/* Year Dropdown */}
        <div>
          <SearchableSelect
            compact
            id={`${idPrefix}-year-select`}
            className="w-28"
            value={selectedYear}
            onChange={setSelectedYear}
            options={[
              { value: 'all', label: 'All Years' },
              ...availableYears.map((yr) => ({
                value: String(yr),
                label: String(yr)
              }))
            ]}
            placeholder="All Years"
            searchPlaceholder="Search year..."
          />
        </div>

        {/* Active Filter Indicator & Reset */}
        {(selectedMonth !== "all" || selectedYear !== "all") && (
          <button
            id={`${idPrefix}-reset-btn`}
            onClick={() => {
              setSelectedMonth("all");
              setSelectedYear("all");
            }}
            className="flex items-center space-x-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-amber-600 dark:text-amber-400 hover:text-amber-700 dark:hover:text-amber-300 hover:bg-amber-50 dark:hover:bg-[#252525] transition-colors border border-amber-300 dark:border-amber-500/30 cursor-pointer shadow-xs"
            title={`Showing: ${selectedMonthLabel} ${selectedYear !== "all" ? selectedYear : ""}. Click to clear filter`}
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset</span>
          </button>
        )}
      </div>
    );
  }, [selectedMonth, selectedYear, availableYears]);

  if (authStatus === 'loading') {
    return (
      <div className="min-h-screen bg-white dark:bg-[#121212] flex items-center justify-center transition-colors">
        <div className="flex flex-col items-center gap-3">
          <span className="h-8 w-8 border-2 border-[#D4AF37]/30 border-t-[#D4AF37] rounded-full animate-spin" />
          <span className="text-xs text-gray-500 dark:text-gray-400 tracking-wider uppercase">Verifying session...</span>
        </div>
      </div>
    );
  }

  if (authStatus !== 'authorized') {
    return <OwnerLogin onSuccess={() => {}} externalError={authError} externalNotice={authNotice} />;
  }

  // Dual-Role Gateway: If logged in as an Employee, render the dedicated Employee Portal
  if (portalMode === 'employee') {
    const deptLower = String(executiveProfile?.department || '').toLowerCase();
    const roleLower = String(executiveProfile?.role || executiveProfile?.assignedRole || '').toLowerCase();
    const desigLower = String(executiveProfile?.designation || executiveProfile?.title || '').toLowerCase();
    const isDesignEmployee =
      deptLower.includes('design') ||
      deptLower.includes('engineering') ||
      roleLower.includes('designer') ||
      desigLower.includes('designer');
    const combinedSalesText = `${deptLower} ${roleLower} ${desigLower}`;
    const isSalesEmployee =
      combinedSalesText.includes('sales') ||
      combinedSalesText.includes('commercial') ||
      combinedSalesText.includes('business development') ||
      combinedSalesText.includes('marketing') ||
      combinedSalesText.includes('presales');

    const employeeNavItems = [
      { name: 'App Launcher' as const, icon: Compass, isComingSoon: false },
      ...(isDesignEmployee
        ? [{ name: 'Design Studio' as const, icon: Layers, isComingSoon: false }]
        : []),
      ...(isSalesEmployee
        ? [
            { name: 'Commerce' as const, icon: Briefcase, isComingSoon: false },
            { name: 'Reach' as const, icon: PhoneCall, isComingSoon: false },
            { name: 'Pending Invoices' as const, icon: Receipt, isComingSoon: false },
          ]
        : []),
      { name: 'Performance & Payouts' as const, icon: Banknote, isComingSoon: true },
      { name: 'Engineering Guidelines' as const, icon: FileText, isComingSoon: true },
    ];

    // Compute clean, prestigious role display for employee (strictly avoiding generic "Admin" / "Staff")
    const getEmployeeDisplayRole = (): string => {
      const designation = (executiveProfile?.designation || executiveProfile?.title || '').toString().trim();
      const role = (executiveProfile?.role || executiveProfile?.assignedRole || '').toString().trim();
      const department = (executiveProfile?.department || '').toString().trim();
      const name = (executiveProfile?.name || '').toLowerCase();
      const email = (executiveProfile?.email || '').toLowerCase();

      if (designation && !['employee', 'staff', 'admin', 'user', 'owner', 'staff member'].includes(designation.toLowerCase())) {
        return designation;
      }
      if (email.includes('pratham') || name.includes('pratham') || email.includes('solanke') || email.includes('solanki')) {
        return 'Lead Designer';
      }
      if (department.toLowerCase().includes('design')) {
        return 'Lead Designer';
      }
      if (department.toLowerCase().includes('sales')) {
        return 'Sales Executive';
      }
      if (department.toLowerCase().includes('engineer')) {
        return 'Design Engineer';
      }
      if (role && !['employee', 'staff', 'admin', 'user', 'owner'].includes(role.toLowerCase())) {
        return role.charAt(0).toUpperCase() + role.slice(1);
      }
      return 'Lead Designer';
    };

    const displayRole = getEmployeeDisplayRole();

    return (
      <div className="flex flex-col h-screen overflow-hidden bg-gray-50 dark:bg-[#121212] text-gray-900 dark:text-white transition-colors">
        {/* Compact & Clean Employee Header */}
        <header className="py-2.5 flex items-center justify-between px-4 sm:px-6 bg-white dark:bg-[#1E1E1E] border-b border-gray-200 dark:border-[#333333] shrink-0 z-10 transition-colors shadow-xs">
          <div className="flex items-center space-x-3">
            <button
              onClick={() => {
                if (typeof window !== 'undefined' && window.innerWidth < 768) {
                  setMobileEmployeeSidebarOpen(true);
                } else {
                  setIsEmployeeSidebarCollapsed((prev) => !prev);
                }
              }}
              className="p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-[#252525] transition-colors cursor-pointer"
              title={isEmployeeSidebarCollapsed ? "Expand Sidebar" : "Collapse Sidebar"}
              aria-label="Toggle Navigation Sidebar"
            >
              <Menu className="w-5 h-5" />
            </button>
            <BrandingIcon className="w-8 h-8 sm:w-9 sm:h-9" />
            <div className="flex flex-col">
              <span className="text-base sm:text-lg font-bold text-gray-900 dark:text-white tracking-tight">
                Solarithm Universe
              </span>
            </div>
          </div>

          <div className="flex items-center space-x-2 sm:space-x-3">
            <button
              onClick={toggleTheme}
              className="p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:text-[#D4AF37] hover:bg-gray-100 dark:hover:bg-[#252525] transition-colors cursor-pointer"
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {theme === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            </button>

            {/* Authenticated Employee Profile & Sign Out */}
            <div className="flex items-center gap-2.5 pl-3 border-l border-gray-200 dark:border-[#333333]">
              <div className="hidden sm:flex flex-col text-right">
                <span className="text-xs font-semibold text-gray-900 dark:text-white">
                  {formatIndianName(executiveProfile?.name || 'Solanke Pratham')}
                </span>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#D4AF37]/15 text-[#D4AF37] border border-[#D4AF37]/30 self-end mt-0.5">
                  {displayRole}
                </span>
              </div>

              <div 
                className="h-8 w-8 rounded-full bg-[#D4AF37] flex items-center justify-center text-black font-bold text-xs shrink-0 shadow-xs uppercase"
                title={executiveProfile?.email || 'Employee'}
              >
                {getFirstName(executiveProfile?.name || 'Pratham').slice(0, 2).toUpperCase()}
              </div>

              <button
                onClick={handleSignOutAndReset}
                className="p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:text-rose-500 hover:bg-gray-100 dark:hover:bg-[#252525] transition-colors cursor-pointer"
                title="Sign Out of Universe"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>

        {/* Mobile Slide-over Drawer for Employees */}
        {mobileEmployeeSidebarOpen && (
          <div className="fixed inset-0 z-50 md:hidden flex">
            <div 
              className="fixed inset-0 bg-black/60 backdrop-blur-xs transition-opacity"
              onClick={() => setMobileEmployeeSidebarOpen(false)}
            />
            <div className="relative flex-1 flex flex-col max-w-xs w-full bg-white dark:bg-[#1E1E1E] border-r border-gray-200 dark:border-[#333333] z-10 shadow-2xl">
              <div className="p-4 flex items-center justify-between border-b border-gray-200 dark:border-[#333333]">
                <div className="flex items-center space-x-2.5">
                  <BrandingIcon className="w-7 h-7" />
                  <span className="font-bold text-sm text-gray-900 dark:text-white">Solarithm Universe</span>
                </div>
                <button 
                  onClick={() => setMobileEmployeeSidebarOpen(false)}
                  className="p-1.5 rounded-lg text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-[#252525]"
                  title="Close Navigation"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-1">
                {employeeNavItems.map((item) => {
                  const isActive = employeeTab === item.name;
                  return (
                    <button
                      key={item.name}
                      onClick={() => {
                        setEmployeeTab(item.name);
                        setMobileEmployeeSidebarOpen(false);
                      }}
                      className={`flex items-center justify-between w-full px-3 py-2.5 rounded-lg font-medium text-xs transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-gray-100 dark:bg-[#252525] text-gray-900 dark:text-white border-l-2 border-[#D4AF37] font-semibold'
                          : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#252525]/60 hover:text-gray-900 dark:hover:text-white'
                      }`}
                    >
                      <div className="flex items-center min-w-0">
                        <item.icon className={`w-4 h-4 mr-3 shrink-0 ${isActive ? 'text-[#D4AF37]' : ''}`} />
                        <span className="truncate">{item.name}</span>
                      </div>
                      {item.isComingSoon && (
                        <span className="px-1.5 py-0.5 text-[9px] font-semibold rounded bg-amber-500/10 text-amber-500 border border-amber-500/20 shrink-0 ml-2">
                          Soon
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>
          </div>
        )}

        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* Collapsible Left Navigation Sidebar (w-52 expanded vs w-16 ribbon) */}
          <aside
            className={`bg-white dark:bg-[#1E1E1E] border-r border-gray-200 dark:border-[#333333] hidden md:flex flex-col transition-all duration-200 shrink-0 select-none ${
              isEmployeeSidebarCollapsed ? 'w-16' : 'w-52'
            }`}
          >
            <nav className="flex-1 overflow-y-auto py-4">
              <ul className={`space-y-1.5 ${isEmployeeSidebarCollapsed ? 'px-2' : 'px-3'}`}>
                {employeeNavItems.map((item) => {
                  const isActive = employeeTab === item.name;

                  if (isEmployeeSidebarCollapsed) {
                    return (
                      <li key={item.name} className="relative group">
                        <button
                          onClick={() => setEmployeeTab(item.name)}
                          className={`flex items-center justify-center w-full p-2.5 rounded-xl font-medium text-xs transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-[#D4AF37]/15 text-[#D4AF37] border-l-2 border-[#D4AF37] shadow-xs'
                              : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-[#252525] hover:text-gray-900 dark:hover:text-white'
                          }`}
                          title={item.isComingSoon ? `${item.name} (Coming Soon)` : item.name}
                          aria-label={item.name}
                        >
                          <item.icon className={`w-5 h-5 shrink-0 ${isActive ? 'text-[#D4AF37]' : ''}`} />
                        </button>
                        {/* Tooltip on hover */}
                        <div className="absolute left-full top-1/2 -translate-y-1/2 ml-2 px-2.5 py-1 bg-gray-900 text-white text-xs font-semibold rounded-md shadow-lg pointer-events-none whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity z-50 flex items-center gap-1.5">
                          <span>{item.name}</span>
                          {item.isComingSoon && (
                            <span className="text-[10px] text-amber-400 font-normal">(Coming Soon)</span>
                          )}
                        </div>
                      </li>
                    );
                  }

                  return (
                    <li key={item.name}>
                      <button
                        onClick={() => setEmployeeTab(item.name)}
                        className={`flex items-center justify-between w-full px-3 py-2.5 rounded-lg font-medium text-xs transition-colors cursor-pointer text-left ${
                          isActive 
                            ? 'bg-gray-100 dark:bg-[#252525] text-gray-900 dark:text-white border-l-2 border-[#D4AF37] shadow-sm font-semibold' 
                            : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#252525]/60 hover:text-gray-900 dark:hover:text-white'
                        }`}
                      >
                        <div className="flex items-center min-w-0">
                          <item.icon className={`w-4 h-4 mr-3 shrink-0 ${isActive ? 'text-[#D4AF37]' : ''}`} />
                          <span className="truncate">{item.name}</span>
                        </div>
                        {item.isComingSoon && (
                          <span className="px-1.5 py-0.5 text-[9px] font-semibold rounded bg-amber-500/10 text-amber-500 border border-amber-500/20 shrink-0 ml-2">
                            Coming Soon
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </nav>
          </aside>

          {/* Main Content Area */}
          <main
            className={`flex-1 flex flex-col min-w-0 min-h-0 bg-gray-50 dark:bg-[#121212] ${
              employeeTab === 'App Launcher' ? 'overflow-hidden p-2 sm:p-3' : 'overflow-y-auto p-4 sm:p-6'
            }`}
          >
            <div
              className={
                employeeTab === 'App Launcher'
                  ? 'w-full h-full flex-1 flex flex-col min-h-0'
                  : 'max-w-7xl mx-auto w-full'
              }
            >
              {employeeTab === 'App Launcher' ? (
                <AppLauncherTab
                  currentEmail={executiveProfile?.email}
                  currentRole={executiveProfile?.role || 'employee'}
                  currentDepartment={executiveProfile?.department}
                  currentDesignation={executiveProfile?.designation}
                  currentEmployeeId={executiveProfile?.employeeId || executiveProfile?.empId || executiveProfile?.id}
                  portalMode="employee"
                />
              ) : employeeTab === 'Design Studio' && isDesignEmployee ? (
                <DesignStudioDashboard
                  userRole={executiveProfile?.role || 'employee'}
                  lockedEmail={executiveProfile?.email}
                  userEmails={[
                    executiveProfile?.email,
                    executiveProfile?.personalEmail,
                    executiveProfile?.personalEmailAddress
                  ].filter((e): e is string => Boolean(e))}
                  userName={executiveProfile?.name}
                />
              ) : employeeTab === 'Commerce' && isSalesEmployee ? (
                <TabErrorBoundary tabName="Commerce" resetKey="Commerce">
                  <CommerceModule
                    lockedEmail={executiveProfile?.email}
                    currentUser={executiveProfile}
                    clients={clients || []}
                    projects={projects || []}
                    users={users || []}
                    proposals={proposals || []}
                    pricingRules={pricingRules || []}
                  />
                </TabErrorBoundary>
              ) : employeeTab === 'Reach' && isSalesEmployee ? (
                <TabErrorBoundary tabName="Reach" resetKey="Reach">
                  <ReachDashboard currentUser={reachCurrentUser} universeUsers={users} />
                </TabErrorBoundary>
              ) : employeeTab === 'Pending Invoices' && isSalesEmployee ? (
                <TabErrorBoundary tabName="Pending Invoices" resetKey="Pending Invoices">
                  <SalesPendingInvoices userEmail={executiveProfile?.email || ''} />
                </TabErrorBoundary>
              ) : (
                <div className="flex flex-col items-center justify-center min-h-[460px] text-center p-8 bg-white dark:bg-[#1E1E1E] rounded-2xl border border-gray-200 dark:border-[#333333] shadow-sm max-w-xl mx-auto my-8">
                  <div className="w-16 h-16 rounded-2xl bg-[#D4AF37]/10 border border-[#D4AF37]/30 flex items-center justify-center text-[#D4AF37] mb-5 shadow-sm">
                    {employeeTab === 'Performance & Payouts' && <Banknote className="w-8 h-8" />}
                    {employeeTab === 'Engineering Guidelines' && <FileText className="w-8 h-8" />}
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[#D4AF37]/15 text-[#D4AF37] border border-[#D4AF37]/30 uppercase tracking-wider mb-3">
                    Module In Active Development
                  </span>
                  <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-2">
                    {employeeTab}
                  </h2>
                  <p className="text-sm text-gray-500 dark:text-gray-400 max-w-md mb-6 leading-relaxed">
                    {employeeTab === 'Performance & Payouts' &&
                      'Track project completions, milestone bonuses, and speed metrics directly inside your unified Solarithm Universe profile.'}
                    {employeeTab === 'Engineering Guidelines' &&
                      'Centralized standard operating procedures (SOPs), DISCOM interconnection rules, and solar engineering code references.'}
                  </p>
                  <button
                    onClick={() => setEmployeeTab('App Launcher')}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-[#D4AF37] hover:bg-[#c49f2c] text-black transition-colors cursor-pointer shadow-sm"
                  >
                    <Compass className="w-4 h-4" />
                    <span>Return to App Launcher</span>
                  </button>
                </div>
              )}
            </div>
          </main>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-gray-50 dark:bg-[#121212] text-gray-900 dark:text-white transition-colors">
      {/* Global Header */}
      <header className="py-3 flex items-center justify-between px-4 sm:px-6 bg-white dark:bg-[#1E1E1E] border-b border-gray-200 dark:border-[#333333] shrink-0 z-10 transition-colors shadow-sm">
        <div className="flex items-center space-x-3">
          <button
            onClick={() => {
              if (typeof window !== 'undefined' && window.innerWidth < 768) {
                setMobileSidebarOpen(true);
              } else {
                setIsSidebarCollapsed((prev) => !prev);
              }
            }}
            className="p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-[#252525] transition-colors cursor-pointer"
            title={isSidebarCollapsed ? "Expand Sidebar" : "Collapse Sidebar"}
            aria-label="Toggle Navigation Sidebar"
          >
            <Menu className="w-5 h-5" />
          </button>
          <BrandingIcon className="w-8 h-8 sm:w-9 sm:h-9" />
          <div className="flex flex-col hidden sm:flex">
            <span className="text-base sm:text-lg font-bold text-gray-900 dark:text-white tracking-tight">Solarithm Universe</span>
            <span className="text-[10px] sm:text-[11px] text-gray-500 dark:text-gray-400">Executive Project, Financial & Commercial Management Command</span>
          </div>
        </div>

        <div className="flex items-center space-x-2 sm:space-x-3">
          <ConsoleGlobalSearch
            navTargets={navTargets}
            projects={projects}
            clients={clients}
            onSelectModule={setActiveTab}
            onJumpProject={handleJumpProject}
            onJumpClient={handleJumpClient}
          />
          <button
            onClick={toggleTheme}
            className="p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:text-[#D4AF37] hover:bg-gray-100 dark:hover:bg-[#252525] transition-colors cursor-pointer"
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {theme === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </button>
          <button 
            onClick={() => setActiveTab('Settings')}
            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${activeTab === 'Settings' ? 'text-[#D4AF37] bg-[#D4AF37]/10' : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-[#252525]'}`}
            title="Global Company Settings"
          >
            <Settings className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('Approvals')}
            className={`p-1.5 rounded-lg transition-colors relative cursor-pointer ${activeTab === 'Approvals' ? 'text-[#D4AF37] bg-[#D4AF37]/10' : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-[#252525]'}`}
            title={pendingApprovalsCount > 0 ? `${pendingApprovalsCount} pending approval(s) — Open Approvals Queue` : 'Approvals Queue (All Clear)'}
            aria-label="Open Approvals Queue"
          >
            <Bell className="w-5 h-5" />
            {pendingApprovalsCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#D4AF37] text-black text-[10px] font-bold flex items-center justify-center leading-none shadow-xs">
                {pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}
              </span>
            )}
          </button>

          {/* Authenticated Owner Profile & Sign Out */}
          <div className="flex items-center gap-2.5 pl-3 border-l border-gray-200 dark:border-[#333333]">
            <div className="hidden lg:flex flex-col text-right">
              <div className="flex items-center justify-end gap-1.5">
                <span className="text-xs font-semibold text-gray-900 dark:text-white">
                  {formatIndianName(executiveProfile?.name || 'Owner')}
                </span>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#D4AF37]/10 text-[#D4AF37] border border-[#D4AF37]/30 uppercase tracking-wider flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3 text-[#D4AF37]" />
                  Owner
                </span>
              </div>
              <span className="text-[11px] text-gray-500 dark:text-gray-400 truncate max-w-[160px]">
                {executiveProfile?.email || 'owner@solarithmdesign.com'}
              </span>
            </div>

            <div 
              className="h-8 w-8 rounded-full bg-[#D4AF37] flex items-center justify-center text-black font-bold text-xs shrink-0 shadow-sm uppercase"
              title={executiveProfile?.email || 'Owner'}
            >
              {getFirstName(executiveProfile?.name || 'Owner').slice(0, 2).toUpperCase()}
            </div>

            <button
              onClick={handleSignOutAndReset}
              className="p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:text-rose-500 hover:bg-gray-100 dark:hover:bg-[#252525] transition-colors cursor-pointer"
              title="Sign Out of Master Dashboard"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Slide-over Drawer */}
      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div 
            className="fixed inset-0 bg-black/60 backdrop-blur-xs transition-opacity"
            onClick={() => setMobileSidebarOpen(false)}
          />
          <div className="relative flex-1 flex flex-col max-w-xs w-full bg-white dark:bg-[#1E1E1E] border-r border-gray-200 dark:border-[#333333] z-10 shadow-2xl">
            <div className="p-4 flex items-center justify-between border-b border-gray-200 dark:border-[#333333]">
              <div className="flex items-center space-x-2.5">
                <BrandingIcon className="w-7 h-7" />
                <span className="font-bold text-sm text-gray-900 dark:text-white">Solarithm Universe</span>
              </div>
              <button 
                onClick={() => setMobileSidebarOpen(false)}
                className="p-1.5 rounded-lg text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-[#252525]"
                title="Close Navigation"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-1">
              {ownerNavItems.map((entry) => {
                if (entry.type === 'item') {
                  const isActive = entry.name === 'Overview'
                    ? (activeTab === 'Overview' || activeTab === 'Dashboard')
                    : activeTab === entry.name;
                  return (
                    <button
                      key={entry.name}
                      type="button"
                      onClick={() => {
                        setActiveTab(entry.name);
                        setMobileSidebarOpen(false);
                      }}
                      className={`flex items-center w-full px-3 py-2.5 rounded-lg font-medium text-xs transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-gray-100 dark:bg-[#252525] text-gray-900 dark:text-white border-l-2 border-[#D4AF37] font-semibold'
                          : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#252525]/60 hover:text-gray-900 dark:hover:text-white'
                      }`}
                    >
                      <entry.icon className={`w-4 h-4 mr-3 shrink-0 ${isActive ? 'text-[#D4AF37]' : ''}`} />
                      <span className="truncate">{entry.name}</span>
                    </button>
                  );
                }

                const isGroupExpanded = Boolean(expandedSidebarGroups[entry.id]);
                const hasActiveChild = entry.children.some((c) => c.name === activeTab);
                const groupHasApprovals = entry.children.some((c) => c.hasApprovalsBadge);

                return (
                  <div key={entry.id} className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => toggleSidebarGroup(entry.id)}
                      className={`flex items-center w-full px-3 py-2.5 rounded-lg font-medium text-xs transition-colors cursor-pointer ${
                        hasActiveChild
                          ? 'bg-gray-100/80 dark:bg-[#252525]/80 text-gray-900 dark:text-white font-semibold'
                          : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#252525]/60 hover:text-gray-900 dark:hover:text-white'
                      }`}
                      aria-expanded={isGroupExpanded}
                    >
                      <entry.icon className={`w-4 h-4 mr-3 shrink-0 ${hasActiveChild ? 'text-[#D4AF37]' : ''}`} />
                      <span className="truncate flex-1 text-left">{entry.label}</span>
                      {groupHasApprovals && pendingApprovalsCount > 0 && (
                        <span className="mr-1.5 px-1.5 py-0.5 rounded-full bg-amber-500 text-black text-[10px] font-bold leading-none tabular-nums">
                          {pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}
                        </span>
                      )}
                      {isGroupExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5 shrink-0 text-gray-400" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 shrink-0 text-gray-400" />
                      )}
                    </button>

                    {isGroupExpanded && (
                      <div className="ml-4 pl-2.5 border-l border-gray-200 dark:border-[#333333] space-y-0.5 py-0.5">
                        {entry.children.map((child) => {
                          const isChildActive = activeTab === child.name;
                          return (
                            <button
                              key={child.name}
                              type="button"
                              onClick={() => {
                                setActiveTab(child.name);
                                setMobileSidebarOpen(false);
                              }}
                              className={`flex items-center w-full px-2.5 py-2 rounded-lg font-medium text-xs transition-colors cursor-pointer ${
                                isChildActive
                                  ? 'bg-gray-100 dark:bg-[#252525] text-gray-900 dark:text-white border-l-2 border-[#D4AF37] font-semibold'
                                  : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#252525]/60 hover:text-gray-900 dark:hover:text-white'
                              }`}
                            >
                              <child.icon className={`w-3.5 h-3.5 mr-2.5 shrink-0 ${isChildActive ? 'text-[#D4AF37]' : ''}`} />
                              <span className="truncate flex-1 text-left">{child.name}</span>
                              {child.hasApprovalsBadge && pendingApprovalsCount > 0 && (
                                <span className="ml-1.5 px-1.5 py-0.5 rounded-full bg-amber-500 text-black text-[10px] font-bold leading-none tabular-nums">
                                  {pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </nav>
            <div className="p-3 pb-4 border-t border-gray-200 dark:border-[#333333] shrink-0 bg-white dark:bg-[#1E1E1E] relative z-20">
              <button
                onClick={() => {
                  setActiveTab('Settings');
                  setMobileSidebarOpen(false);
                }}
                className={`flex items-center w-full px-3 py-2.5 rounded-lg font-medium text-xs transition-colors cursor-pointer text-left ${
                  activeTab === 'Settings'
                    ? 'bg-gray-100 dark:bg-[#252525] text-gray-900 dark:text-white border-l-2 border-[#D4AF37] shadow-sm font-semibold'
                    : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#252525]/60 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                <Settings className={`w-4 h-4 mr-3 shrink-0 ${activeTab === 'Settings' ? 'text-[#D4AF37]' : ''}`} />
                <span className="truncate">Company Settings</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Desktop Sidebar (Collapsible: w-64 expanded vs w-16 ribbon) */}
        <aside
          className={`bg-white dark:bg-[#1E1E1E] border-r border-gray-200 dark:border-[#333333] hidden md:flex flex-col transition-all duration-200 shrink-0 select-none ${
            isSidebarCollapsed ? 'w-16 relative z-30' : 'w-64'
          }`}
        >
          <nav className={`flex-1 py-4 ${isSidebarCollapsed ? 'overflow-visible' : 'overflow-y-auto'}`}>
            <ul className={`space-y-1.5 ${isSidebarCollapsed ? 'px-2' : 'px-3'}`}>
              {ownerNavItems.map((entry) => {
                if (entry.type === 'item') {
                  const isActive = entry.name === 'Overview'
                    ? (activeTab === 'Overview' || activeTab === 'Dashboard')
                    : activeTab === entry.name;

                  if (isSidebarCollapsed) {
                    return (
                      <li key={entry.name} className="relative group">
                        <button
                          type="button"
                          onClick={() => setActiveTab(entry.name)}
                          className={`flex items-center justify-center w-full p-2.5 rounded-xl font-medium text-xs transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-[#D4AF37]/15 text-[#D4AF37] border-l-2 border-[#D4AF37] shadow-xs'
                              : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-[#252525] hover:text-gray-900 dark:hover:text-white'
                          }`}
                          title={entry.name}
                          aria-label={entry.name}
                        >
                          <entry.icon className={`w-5 h-5 shrink-0 ${isActive ? 'text-[#D4AF37]' : ''}`} />
                        </button>
                        {/* Tooltip on hover */}
                        <div className="absolute left-full top-1/2 -translate-y-1/2 ml-2 px-2.5 py-1 bg-gray-900 text-white text-xs font-semibold rounded-md shadow-lg pointer-events-none whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity z-50">
                          {entry.name}
                        </div>
                      </li>
                    );
                  }

                  return (
                    <li key={entry.name}>
                      <button
                        type="button"
                        onClick={() => setActiveTab(entry.name)}
                        className={`flex items-center w-full px-3 py-2.5 rounded-lg font-medium text-xs transition-colors cursor-pointer text-left ${
                          isActive
                            ? 'bg-gray-100 dark:bg-[#252525] text-gray-900 dark:text-white border-l-2 border-[#D4AF37] shadow-sm font-semibold'
                            : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#252525]/60 hover:text-gray-900 dark:hover:text-white'
                        }`}
                      >
                        <entry.icon className={`w-4 h-4 mr-3 shrink-0 ${isActive ? 'text-[#D4AF37]' : ''}`} />
                        <span className="truncate">{entry.name}</span>
                      </button>
                    </li>
                  );
                }

                const isGroupExpanded = Boolean(expandedSidebarGroups[entry.id]);
                const hasActiveChild = entry.children.some((c) => c.name === activeTab);
                const groupHasApprovals = entry.children.some((c) => c.hasApprovalsBadge);

                if (isSidebarCollapsed) {
                  return (
                    <li key={entry.id} className="relative group">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab(entry.children[0].name);
                        }}
                        className={`relative flex items-center justify-center w-full p-2.5 rounded-xl font-medium text-xs transition-colors cursor-pointer ${
                          hasActiveChild
                            ? 'bg-[#D4AF37]/15 text-[#D4AF37] border-l-2 border-[#D4AF37] shadow-xs'
                            : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-[#252525] hover:text-gray-900 dark:hover:text-white'
                        }`}
                        title={entry.label}
                        aria-label={entry.label}
                      >
                        <entry.icon className={`w-5 h-5 shrink-0 ${hasActiveChild ? 'text-[#D4AF37]' : ''}`} />
                        {groupHasApprovals && pendingApprovalsCount > 0 && (
                          <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-black text-[9px] font-bold flex items-center justify-center leading-none tabular-nums">
                            {pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}
                          </span>
                        )}
                      </button>

                      {/* Hover Flyout Menu (with pl-2 hover bridge so cursor moves smoothly into submenu) */}
                      <div className="absolute left-full top-0 pl-2 z-50 hidden group-hover:block">
                        <div className="min-w-[196px] bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl shadow-2xl p-1.5 space-y-0.5">
                          <div className="px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-[#2C2C2C] flex items-center justify-between">
                            <span>{entry.label}</span>
                            {groupHasApprovals && pendingApprovalsCount > 0 && (
                              <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-black text-[9px] font-bold leading-none tabular-nums">
                                {pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}
                              </span>
                            )}
                          </div>
                          {entry.children.map((child) => {
                            const isChildActive = activeTab === child.name;
                            return (
                              <button
                                key={child.name}
                                type="button"
                                onClick={() => setActiveTab(child.name)}
                                className={`flex items-center w-full px-2.5 py-2 rounded-lg font-medium text-xs transition-colors cursor-pointer ${
                                  isChildActive
                                    ? 'bg-[#D4AF37]/15 text-[#D4AF37] font-semibold'
                                    : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#252525] hover:text-gray-900 dark:hover:text-white'
                                }`}
                              >
                                <child.icon className={`w-3.5 h-3.5 mr-2.5 shrink-0 ${isChildActive ? 'text-[#D4AF37]' : ''}`} />
                                <span className="truncate flex-1 text-left">{child.name}</span>
                                {child.hasApprovalsBadge && pendingApprovalsCount > 0 && (
                                  <span className="ml-2 px-1.5 py-0.5 rounded-full bg-amber-500 text-black text-[10px] font-bold leading-none tabular-nums">
                                    {pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </li>
                  );
                }

                return (
                  <li key={entry.id} className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => toggleSidebarGroup(entry.id)}
                      className={`flex items-center w-full px-3 py-2.5 rounded-lg font-medium text-xs transition-colors cursor-pointer text-left ${
                        hasActiveChild
                          ? 'bg-gray-100/80 dark:bg-[#252525]/80 text-gray-900 dark:text-white font-semibold'
                          : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#252525]/60 hover:text-gray-900 dark:hover:text-white'
                      }`}
                      aria-expanded={isGroupExpanded}
                    >
                      <entry.icon className={`w-4 h-4 mr-3 shrink-0 ${hasActiveChild ? 'text-[#D4AF37]' : ''}`} />
                      <span className="truncate flex-1">{entry.label}</span>
                      {groupHasApprovals && pendingApprovalsCount > 0 && (
                        <span className="mr-1.5 px-1.5 py-0.5 rounded-full bg-amber-500 text-black text-[10px] font-bold leading-none tabular-nums">
                          {pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}
                        </span>
                      )}
                      {isGroupExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5 shrink-0 text-gray-400" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 shrink-0 text-gray-400" />
                      )}
                    </button>

                    {isGroupExpanded && (
                      <ul className="ml-4 pl-2.5 border-l border-gray-200 dark:border-[#333333] space-y-0.5 py-0.5">
                        {entry.children.map((child) => {
                          const isChildActive = activeTab === child.name;
                          return (
                            <li key={child.name}>
                              <button
                                type="button"
                                onClick={() => setActiveTab(child.name)}
                                className={`flex items-center w-full px-2.5 py-2 rounded-lg font-medium text-xs transition-colors cursor-pointer text-left ${
                                  isChildActive
                                    ? 'bg-gray-100 dark:bg-[#252525] text-gray-900 dark:text-white border-l-2 border-[#D4AF37] shadow-sm font-semibold'
                                    : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#252525]/60 hover:text-gray-900 dark:hover:text-white'
                                }`}
                              >
                                <child.icon className={`w-3.5 h-3.5 mr-2.5 shrink-0 ${isChildActive ? 'text-[#D4AF37]' : ''}`} />
                                <span className="truncate flex-1">{child.name}</span>
                                {child.hasApprovalsBadge && pendingApprovalsCount > 0 && (
                                  <span className="ml-1.5 px-1.5 py-0.5 rounded-full bg-amber-500 text-black text-[10px] font-bold leading-none tabular-nums">
                                    {pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}
                                  </span>
                                )}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className={`border-t border-gray-200 dark:border-[#333333] shrink-0 bg-white dark:bg-[#1E1E1E] relative z-20 ${isSidebarCollapsed ? 'p-2 pb-3' : 'p-3 pb-3.5'}`}>
            {isSidebarCollapsed ? (
              <div className="relative group">
                <button
                  onClick={() => setActiveTab('Settings')}
                  className={`flex items-center justify-center w-full p-2.5 rounded-xl font-medium text-xs transition-colors cursor-pointer ${
                    activeTab === 'Settings'
                      ? 'bg-[#D4AF37]/15 text-[#D4AF37] border-l-2 border-[#D4AF37]'
                      : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-[#252525] hover:text-gray-900 dark:hover:text-white'
                  }`}
                  title="Company Settings"
                  aria-label="Company Settings"
                >
                  <Settings className={`w-5 h-5 shrink-0 ${activeTab === 'Settings' ? 'text-[#D4AF37]' : ''}`} />
                </button>
                <div className="absolute left-full top-1/2 -translate-y-1/2 ml-2 px-2.5 py-1 bg-gray-900 text-white text-xs font-semibold rounded-md shadow-lg pointer-events-none whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity z-50">
                  Company Settings
                </div>
              </div>
            ) : (
              <button 
                onClick={() => setActiveTab('Settings')}
                className={`flex items-center w-full px-3 py-2.5 rounded-lg font-medium text-xs transition-colors cursor-pointer text-left ${
                  activeTab === 'Settings' 
                    ? 'bg-gray-100 dark:bg-[#252525] text-gray-900 dark:text-white border-l-2 border-[#D4AF37] shadow-sm font-semibold' 
                    : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#252525]/60 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                <Settings className={`w-4 h-4 mr-3 shrink-0 ${activeTab === 'Settings' ? 'text-[#D4AF37]' : ''}`} />
                <span className="truncate">Company Settings</span>
              </button>
            )}
          </div>
        </aside>

        {/* Main Content Area */}
        <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-gray-50 dark:bg-[#121212] transition-colors">
          <div
            className={`flex-1 flex flex-col min-h-0 ${
              activeTab === 'App Launcher' || activeTab.toLowerCase() === 'app launcher' || activeTab.toLowerCase() === 'launcher'
                ? 'overflow-hidden p-2 sm:p-3'
                : 'overflow-y-auto p-4 sm:p-6 lg:p-8'
            }`}
          >
            {(activeTab === 'Overview' || activeTab === 'Dashboard') && (
              <OverviewDashboard
                financialProjects={financialProjects}
                filteredFinancialProjects={filteredFinancialProjects}
                operationalExpenses={operationalExpenses}
                operationalIncomes={operationalIncomes}
                clients={clients}
                salaryHistory={salaryHistory}
                invoices={invoices}
                pendingApprovalsCount={pendingApprovalsCount}
                selectedMonth={selectedMonth}
                selectedYear={selectedYear}
                selectedMonthShortName={selectedMonthShortName}
                theme={theme}
                onNavigateToApprovals={handleNavigateToApprovals}
                renderTimeFilterControls={renderTimeFilterControls}
                getEmployeeName={getEmployeeName}
              />
            )}

            {/* Tab Content Container wrapped in ErrorBoundary so corrupt data in one tab never white-screens the console */}
            <TabErrorBoundary tabName={activeTab} resetKey={activeTab}>
              {(activeTab === 'Approvals' || activeTab.toLowerCase() === 'approvals') && (
                <ApprovalsTab
                  currentEmail={ownerProfile?.email || 'connect@solarithmdesign.com'}
                  currentRole={ownerProfile?.role || 'Executive Partner'}
                  clients={clients || []}
                  projects={financialProjects.length > 0 ? financialProjects : (projects || [])}
                  users={users || []}
                  changeRequests={changeRequests || []}
                  passwordApprovals={passwordApprovals || []}
                  pricingRules={pricingRules || []}
                  onNavigateToProjects={() => setActiveTab('Projects')}
                  onNavigateToClients={() => setActiveTab('Clients')}
                />
              )}

              {/* Enterprise Client Management Module */}
              {(activeTab === 'Clients' || activeTab.toLowerCase() === 'clients') && (
                <ClientsTab
                  clients={clients || []}
                  users={users || []}
                  proposals={proposals || []}
                  pricingRules={pricingRules || []}
                  projects={financialProjects.length > 0 ? financialProjects : (projects || [])}
                  isLoading={isLoadingClients}
                  onClientUpdated={(updatedClient) => {
                    setClients(prev => prev.map(c => c.id === updatedClient.id ? { ...c, ...updatedClient } : c));
                  }}
                  currentEmail={executiveProfile?.email}
                  currentRole={executiveProfile?.role || 'owner'}
                  quickJumpSearch={clientsQuickSearch}
                />
              )}

              {(activeTab === 'Projects' || activeTab.toLowerCase() === 'projects') && (
                <ProjectsDirectory
                  projects={financialProjects.length > 0 ? financialProjects : (projects || [])}
                  clients={clients || []}
                  users={users || []}
                  invoices={invoices || []}
                  pricingRules={pricingRules || []}
                  commissionRules={commissionRules || []}
                  isLoading={isLoadingProjects}
                  currentUser={executiveProfile}
                  onProjectCreated={handleProjectCreated}
                  onUpdateProject={handleUpdateProject}
                  onDeleteProject={handleDeleteProjectDirectly}
                  renderTimeFilterControls={renderTimeFilterControls}
                  quickJumpSearch={projectsQuickSearch}
                />
              )}

              {(activeTab === 'Billing' || activeTab.toLowerCase() === 'billing') && (
                <BillingModule 
                  clients={clients || []} 
                  projects={financialProjects.length > 0 ? financialProjects : (projects || [])} 
                  pricingRules={pricingRules || []} 
                  users={users || []} 
                />
              )}

              {(activeTab === 'Salary Studio' || activeTab.toLowerCase() === 'salary studio' || activeTab.toLowerCase() === 'salary') && (
                <SalaryStudio 
                  users={users || []} 
                  projects={financialProjects.length > 0 ? financialProjects : (projects || [])} 
                  commissionRules={commissionRules || []}
                  invoices={invoices || []}
                  clients={clients || []}
                  externalSalaryHistory={salaryHistory || []}
                  onNavigateToGlobalSettings={() => setActiveTab('Settings')}
                />
              )}

              {(activeTab === 'Commercial Hub' || activeTab.toLowerCase() === 'commercial hub' || activeTab === 'Pricing Rules' || activeTab === 'Proposals') && (
                <CommercialHub
                  currentEmail={executiveProfile?.email}
                  currentRole={executiveProfile?.role || 'owner'}
                  initialSubTab={commercialHubInitialSubTab}
                  pricingRules={pricingRules || []}
                  commissionRules={commissionRules || []}
                  proposals={proposals || []}
                  clients={clients || []}
                  projects={financialProjects.length > 0 ? financialProjects : (projects || [])}
                  onNavigateToBilling={() => setActiveTab('Billing')}
                  onNavigateToProjects={() => setActiveTab('Projects')}
                />
              )}

              {/* Consolidated Workforce & Organization Hub (Employees + Departments) */}
              {(activeTab === 'Workforce Hub' || activeTab.toLowerCase() === 'workforce hub' || activeTab === 'Employees' || activeTab.toLowerCase() === 'employees') && (
                <WorkforceHub
                  users={users || []}
                  setUsers={setUsers}
                  clients={clients || []}
                  setClients={setClients}
                  projects={financialProjects.length > 0 ? financialProjects : (projects || [])}
                  setProjects={setProjects}
                  isLoading={isLoadingUsers}
                  onNavigateToSalaryStudio={() => setActiveTab('Salary Studio')}
                  currentEmail={executiveProfile?.email}
                  currentRole={executiveProfile?.role || 'owner'}
                />
              )}

              {/* Integrated Design Studio Module */}
              {(activeTab === 'Design Studio' || activeTab.toLowerCase() === 'design studio') && (
                <DesignStudioDashboard
                  userRole="owner"
                  lockedEmail={executiveProfile?.email}
                  userEmails={[
                    executiveProfile?.email,
                    executiveProfile?.personalEmail,
                    executiveProfile?.personalEmailAddress
                  ].filter((e): e is string => Boolean(e))}
                  userName={executiveProfile?.name}
                />
              )}

              {/* Integrated Commerce & Sales Operations Module */}
              {(activeTab === 'Commerce' || activeTab.toLowerCase() === 'commerce') && (
                <TabErrorBoundary tabName="Commerce" resetKey="Commerce">
                  <CommerceModule
                    lockedEmail={executiveProfile?.email}
                    currentUser={executiveProfile}
                    clients={clients || []}
                    projects={financialProjects.length > 0 ? financialProjects : (projects || [])}
                    users={users || []}
                    proposals={proposals || []}
                    pricingRules={pricingRules || []}
                  />
                </TabErrorBoundary>
              )}

              {/* Integrated Reach Sales Calling & Lead Operations Module */}
              {(activeTab === 'Reach' || activeTab.toLowerCase() === 'reach') && (
                <TabErrorBoundary tabName="Reach" resetKey="Reach">
                  <ReachDashboard currentUser={reachCurrentUser} universeUsers={users} />
                </TabErrorBoundary>
              )}

              {/* App Launcher Satellite Portal */}
              {(activeTab === 'App Launcher' || activeTab.toLowerCase() === 'app launcher' || activeTab.toLowerCase() === 'launcher') && (
                <AppLauncherTab
                  currentEmail={executiveProfile?.email}
                  currentRole={executiveProfile?.role || 'owner'}
                  currentDepartment={executiveProfile?.department}
                  currentDesignation={executiveProfile?.designation}
                  currentEmployeeId={executiveProfile?.employeeId || executiveProfile?.empId || executiveProfile?.id}
                  onNavigateToRegistry={() => setActiveTab('App Registry')}
                  portalMode="executive"
                />
              )}

              {/* App Registry Module */}
              {(activeTab === 'App Registry' || activeTab.toLowerCase() === 'app registry') && (
                <AppRegistryTab
                  currentEmail={executiveProfile?.email}
                  currentRole={executiveProfile?.role || 'owner'}
                  users={users}
                />
              )}

              {(activeTab === 'Settings' || activeTab.toLowerCase() === 'settings' || activeTab === 'Company Settings' || activeTab.toLowerCase() === 'company settings') && (
                <CompanySettingsView onNavigateToBilling={() => setActiveTab('Billing')} />
              )}
            </TabErrorBoundary>
          </div>
        </main>
      </div>

      {/* Delete Confirmation Modal */}
      {projectPendingDeletion && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl shadow-2xl w-full max-w-sm overflow-hidden p-5">
            <div className="flex items-center gap-3 mb-3">
              <div className="p-2 rounded-full bg-rose-500/10 text-rose-500">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-gray-900 dark:text-white">Delete Project</h3>
            </div>
            <p className="text-xs text-gray-600 dark:text-gray-400 mb-4">
              Are you sure you want to permanently delete <span className="font-semibold text-gray-900 dark:text-white">{toTitleCase(projectPendingDeletion.projectName)}</span>?
            </p>
            {deleteProjectError && (
              <p className="text-xs text-rose-500 mb-3">{deleteProjectError}</p>
            )}
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setProjectPendingDeletion(null)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-gray-600 dark:text-gray-400"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmDeleteProject}
                disabled={isDeletingProject}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white"
              >
                {isDeletingProject ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
