'use client';

import React, { createContext, useContext, useState, useCallback, useMemo } from 'react';
import {
  DepartmentDocument,
  AppDocument,
  ClientDocument,
  EmployeeDocument,
  ScopeDocument,
  ProposalDocument,
  PackagePlanDocument
} from '@/src/config/schema';

export type CacheKey =
  | 'departments'
  | 'employees'
  | 'clients'
  | 'scopes'
  | 'apps'
  | 'projects'
  | 'pricingRules'
  | 'commissionRules'
  | 'pricingCategories'
  | 'proposals'
  | 'packagePlans'
  | 'changeRequests'
  | 'passwordApprovals'
  | 'salaryHistory'
  | 'operationalExpenses'
  | 'operationalIncomes';

export type DataCacheTimestamps = Partial<Record<CacheKey, number>>;

export interface DataCacheContextType {
  // In-memory data states
  departments: DepartmentDocument[] | null;
  employees: EmployeeDocument[] | null;
  clients: ClientDocument[] | null;
  scopes: ScopeDocument[] | null;
  apps: AppDocument[] | null;
  projects: any[] | null;
  pricingRules: any[] | null;
  commissionRules: any[] | null;
  pricingCategories: any[] | null;
  proposals: ProposalDocument[] | null;
  packagePlans: PackagePlanDocument[] | null;
  changeRequests: any[] | null;
  passwordApprovals: any[] | null;
  salaryHistory: any[] | null;
  operationalExpenses: any[] | null;
  operationalIncomes: any[] | null;

  // Setters
  setCachedDepartments: React.Dispatch<React.SetStateAction<DepartmentDocument[] | null>>;
  setCachedEmployees: React.Dispatch<React.SetStateAction<EmployeeDocument[] | null>>;
  setCachedClients: React.Dispatch<React.SetStateAction<ClientDocument[] | null>>;
  setCachedScopes: React.Dispatch<React.SetStateAction<ScopeDocument[] | null>>;
  setCachedApps: React.Dispatch<React.SetStateAction<AppDocument[] | null>>;
  setCachedProjects: React.Dispatch<React.SetStateAction<any[] | null>>;
  setCachedPricingRules: React.Dispatch<React.SetStateAction<any[] | null>>;
  setCachedCommissionRules: React.Dispatch<React.SetStateAction<any[] | null>>;
  setCachedPricingCategories: React.Dispatch<React.SetStateAction<any[] | null>>;
  setCachedProposals: React.Dispatch<React.SetStateAction<ProposalDocument[] | null>>;
  setCachedPackagePlans: React.Dispatch<React.SetStateAction<PackagePlanDocument[] | null>>;
  setCachedChangeRequests: React.Dispatch<React.SetStateAction<any[] | null>>;
  setCachedPasswordApprovals: React.Dispatch<React.SetStateAction<any[] | null>>;
  setCachedSalaryHistory: React.Dispatch<React.SetStateAction<any[] | null>>;
  setCachedOperationalExpenses: React.Dispatch<React.SetStateAction<any[] | null>>;
  setCachedOperationalIncomes: React.Dispatch<React.SetStateAction<any[] | null>>;

  // Invalidation
  invalidateCache: (key?: CacheKey | 'all') => void;

  // Metadata & Freshness
  lastUpdated: DataCacheTimestamps;
  isCacheStale: (key: CacheKey, maxAgeMs?: number) => boolean;

  // Instant In-Memory Lookup Helpers
  getDepartmentById: (idOrCode: string) => DepartmentDocument | undefined;
  getEmployeeById: (idOrEmail: string) => EmployeeDocument | undefined;
  getClientById: (id: string) => ClientDocument | undefined;
  getScopeById: (idOrName: string) => ScopeDocument | undefined;
  getAppById: (idOrAppId: string) => AppDocument | undefined;
}

const DataCacheContext = createContext<DataCacheContextType | undefined>(undefined);

// Default cache staleness threshold: 5 minutes
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

export interface DataCacheProviderProps {
  children: React.ReactNode;
  initialDepartments?: DepartmentDocument[] | null;
  initialEmployees?: EmployeeDocument[] | null;
  initialClients?: ClientDocument[] | null;
  initialScopes?: ScopeDocument[] | null;
  initialApps?: AppDocument[] | null;
}

export function DataCacheProvider({
  children,
  initialDepartments = null,
  initialEmployees = null,
  initialClients = null,
  initialScopes = null,
  initialApps = null
}: DataCacheProviderProps) {
  const [departments, setDepartmentsState] = useState<DepartmentDocument[] | null>(initialDepartments);
  const [employees, setEmployeesState] = useState<EmployeeDocument[] | null>(initialEmployees);
  const [clients, setClientsState] = useState<ClientDocument[] | null>(initialClients);
  const [scopes, setScopesState] = useState<ScopeDocument[] | null>(initialScopes);
  const [apps, setAppsState] = useState<AppDocument[] | null>(initialApps);
  const [projects, setProjectsState] = useState<any[] | null>(null);
  const [pricingRules, setPricingRulesState] = useState<any[] | null>(null);
  const [commissionRules, setCommissionRulesState] = useState<any[] | null>(null);
  const [pricingCategories, setPricingCategoriesState] = useState<any[] | null>(null);
  const [proposals, setProposalsState] = useState<ProposalDocument[] | null>(null);
  const [packagePlans, setPackagePlansState] = useState<PackagePlanDocument[] | null>(null);
  const [changeRequests, setChangeRequestsState] = useState<any[] | null>(null);
  const [passwordApprovals, setPasswordApprovalsState] = useState<any[] | null>(null);
  const [salaryHistory, setSalaryHistoryState] = useState<any[] | null>(null);
  const [operationalExpenses, setOperationalExpensesState] = useState<any[] | null>(null);
  const [operationalIncomes, setOperationalIncomesState] = useState<any[] | null>(null);

  const [lastUpdated, setLastUpdated] = useState<DataCacheTimestamps>(() => ({
    departments: initialDepartments ? Date.now() : undefined,
    employees: initialEmployees ? Date.now() : undefined,
    clients: initialClients ? Date.now() : undefined,
    scopes: initialScopes ? Date.now() : undefined,
    apps: initialApps ? Date.now() : undefined
  }));

  const makeSetter = useCallback(
    <T,>(
      setter: React.Dispatch<React.SetStateAction<T | null>>,
      key: CacheKey
    ): React.Dispatch<React.SetStateAction<T | null>> =>
      (action) => {
        setter(action);
        if (action !== null) {
          setLastUpdated((ts) => ({ ...ts, [key]: Date.now() }));
        }
      },
    []
  );

  const setCachedDepartments = useMemo(() => makeSetter(setDepartmentsState, 'departments'), [makeSetter]);
  const setCachedEmployees = useMemo(() => makeSetter(setEmployeesState, 'employees'), [makeSetter]);
  const setCachedClients = useMemo(() => makeSetter(setClientsState, 'clients'), [makeSetter]);
  const setCachedScopes = useMemo(() => makeSetter(setScopesState, 'scopes'), [makeSetter]);
  const setCachedApps = useMemo(() => makeSetter(setAppsState, 'apps'), [makeSetter]);
  const setCachedProjects = useMemo(() => makeSetter(setProjectsState, 'projects'), [makeSetter]);
  const setCachedPricingRules = useMemo(() => makeSetter(setPricingRulesState, 'pricingRules'), [makeSetter]);
  const setCachedCommissionRules = useMemo(() => makeSetter(setCommissionRulesState, 'commissionRules'), [makeSetter]);
  const setCachedPricingCategories = useMemo(() => makeSetter(setPricingCategoriesState, 'pricingCategories'), [makeSetter]);
  const setCachedProposals = useMemo(() => makeSetter(setProposalsState, 'proposals'), [makeSetter]);
  const setCachedPackagePlans = useMemo(() => makeSetter(setPackagePlansState, 'packagePlans'), [makeSetter]);
  const setCachedChangeRequests = useMemo(() => makeSetter(setChangeRequestsState, 'changeRequests'), [makeSetter]);
  const setCachedPasswordApprovals = useMemo(() => makeSetter(setPasswordApprovalsState, 'passwordApprovals'), [makeSetter]);
  const setCachedSalaryHistory = useMemo(() => makeSetter(setSalaryHistoryState, 'salaryHistory'), [makeSetter]);
  const setCachedOperationalExpenses = useMemo(() => makeSetter(setOperationalExpensesState, 'operationalExpenses'), [makeSetter]);
  const setCachedOperationalIncomes = useMemo(() => makeSetter(setOperationalIncomesState, 'operationalIncomes'), [makeSetter]);

  const invalidateCache = useCallback((key?: CacheKey | 'all') => {
    if (!key || key === 'all') {
      setDepartmentsState(null);
      setEmployeesState(null);
      setClientsState(null);
      setScopesState(null);
      setAppsState(null);
      setProjectsState(null);
      setPricingRulesState(null);
      setCommissionRulesState(null);
      setPricingCategoriesState(null);
      setProposalsState(null);
      setPackagePlansState(null);
      setChangeRequestsState(null);
      setPasswordApprovalsState(null);
      setSalaryHistoryState(null);
      setOperationalExpensesState(null);
      setOperationalIncomesState(null);
      setLastUpdated({});
      return;
    }

    const setterMap: Record<CacheKey, React.Dispatch<React.SetStateAction<any>>> = {
      departments: setDepartmentsState,
      employees: setEmployeesState,
      clients: setClientsState,
      scopes: setScopesState,
      apps: setAppsState,
      projects: setProjectsState,
      pricingRules: setPricingRulesState,
      commissionRules: setCommissionRulesState,
      pricingCategories: setPricingCategoriesState,
      proposals: setProposalsState,
      packagePlans: setPackagePlansState,
      changeRequests: setChangeRequestsState,
      passwordApprovals: setPasswordApprovalsState,
      salaryHistory: setSalaryHistoryState,
      operationalExpenses: setOperationalExpensesState,
      operationalIncomes: setOperationalIncomesState
    };

    setterMap[key]?.(null);
    setLastUpdated((ts) => {
      const clone = { ...ts };
      delete clone[key];
      return clone;
    });
  }, []);

  const isCacheStale = useCallback(
    (key: CacheKey, maxAgeMs = DEFAULT_CACHE_TTL_MS): boolean => {
      const timestamp = lastUpdated[key];
      if (!timestamp) return true;
      return Date.now() - timestamp > maxAgeMs;
    },
    [lastUpdated]
  );

  // Fast In-Memory Lookups
  const getDepartmentById = useCallback(
    (idOrCode: string): DepartmentDocument | undefined => {
      if (!departments || !idOrCode) return undefined;
      const search = idOrCode.toLowerCase().trim();
      return departments.find(
        (d) =>
          (d.id && d.id.toLowerCase() === search) ||
          (d.code && d.code.toLowerCase() === search) ||
          (d.name && d.name.toLowerCase() === search)
      );
    },
    [departments]
  );

  const getEmployeeById = useCallback(
    (idOrEmail: string): EmployeeDocument | undefined => {
      if (!employees || !idOrEmail) return undefined;
      const search = idOrEmail.toLowerCase().trim();
      return employees.find(
        (e) =>
          (e.id && e.id.toLowerCase() === search) ||
          (e.email && e.email.toLowerCase() === search) ||
          (e.employeeId && e.employeeId.toLowerCase() === search) ||
          (e.empId && e.empId.toLowerCase() === search)
      );
    },
    [employees]
  );

  const getClientById = useCallback(
    (id: string): ClientDocument | undefined => {
      if (!clients || !id) return undefined;
      const search = id.toLowerCase().trim();
      return clients.find(
        (c) =>
          (c.id && c.id.toLowerCase() === search) ||
          (c.companyName && c.companyName.toLowerCase() === search)
      );
    },
    [clients]
  );

  const getScopeById = useCallback(
    (idOrName: string): ScopeDocument | undefined => {
      if (!scopes || !idOrName) return undefined;
      const search = idOrName.toLowerCase().trim();
      return scopes.find(
        (s) =>
          (s.id && s.id.toLowerCase() === search) ||
          (s.name && s.name.toLowerCase() === search)
      );
    },
    [scopes]
  );

  const getAppById = useCallback(
    (idOrAppId: string): AppDocument | undefined => {
      if (!apps || !idOrAppId) return undefined;
      const search = idOrAppId.toLowerCase().trim();
      return apps.find(
        (a) =>
          (a.id && a.id.toLowerCase() === search) ||
          (a.appId && a.appId.toLowerCase() === search) ||
          (a.appName && a.appName.toLowerCase() === search)
      );
    },
    [apps]
  );

  const value = useMemo<DataCacheContextType>(
    () => ({
      departments,
      employees,
      clients,
      scopes,
      apps,
      projects,
      pricingRules,
      commissionRules,
      pricingCategories,
      proposals,
      packagePlans,
      changeRequests,
      passwordApprovals,
      salaryHistory,
      operationalExpenses,
      operationalIncomes,
      setCachedDepartments,
      setCachedEmployees,
      setCachedClients,
      setCachedScopes,
      setCachedApps,
      setCachedProjects,
      setCachedPricingRules,
      setCachedCommissionRules,
      setCachedPricingCategories,
      setCachedProposals,
      setCachedPackagePlans,
      setCachedChangeRequests,
      setCachedPasswordApprovals,
      setCachedSalaryHistory,
      setCachedOperationalExpenses,
      setCachedOperationalIncomes,
      invalidateCache,
      lastUpdated,
      isCacheStale,
      getDepartmentById,
      getEmployeeById,
      getClientById,
      getScopeById,
      getAppById
    }),
    [
      departments,
      employees,
      clients,
      scopes,
      apps,
      projects,
      pricingRules,
      commissionRules,
      pricingCategories,
      proposals,
      packagePlans,
      changeRequests,
      passwordApprovals,
      salaryHistory,
      operationalExpenses,
      operationalIncomes,
      setCachedDepartments,
      setCachedEmployees,
      setCachedClients,
      setCachedScopes,
      setCachedApps,
      setCachedProjects,
      setCachedPricingRules,
      setCachedCommissionRules,
      setCachedPricingCategories,
      setCachedProposals,
      setCachedPackagePlans,
      setCachedChangeRequests,
      setCachedPasswordApprovals,
      setCachedSalaryHistory,
      setCachedOperationalExpenses,
      setCachedOperationalIncomes,
      invalidateCache,
      lastUpdated,
      isCacheStale,
      getDepartmentById,
      getEmployeeById,
      getClientById,
      getScopeById,
      getAppById
    ]
  );

  return <DataCacheContext.Provider value={value}>{children}</DataCacheContext.Provider>;
}

export function useDataCache(): DataCacheContextType {
  const context = useContext(DataCacheContext);
  if (!context) {
    throw new Error('useDataCache must be used within a DataCacheProvider');
  }
  return context;
}
