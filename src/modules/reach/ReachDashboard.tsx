'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Search, X } from 'lucide-react';
import {
  QueryDocumentSnapshot,
  collection,
  deleteField,
  doc,
  onSnapshot,
  query,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  CloudSyncErrorEvent,
  clearCloudSyncError,
  formatFirestoreActionErrorMessage,
  reachDb as db,
  reportCloudSyncError,
  subscribeToCloudSyncErrors,
  withFirestoreWriteTimeout,
} from '@/src/modules/reach/lib/firebaseDual';
import {
  AuthProvider,
  UniverseCurrentUser,
  useAuth,
} from '@/src/modules/reach/context/AuthContext';
import { Header } from '@/src/modules/reach/components/layout/Header';
import {
  CALLING_TABLE_PAGE_SIZE,
  CallingTable,
} from '@/src/modules/reach/components/calling/CallingTable';
import { AddLeadModal } from '@/src/modules/reach/components/leads/AddLeadModal';
import { ExcelUploadModal } from '@/src/modules/reach/components/leads/ExcelUploadModal';
import { OwnerAnalyticsView } from '@/src/modules/reach/components/analytics/OwnerAnalyticsView';
import { SalesRepAnalyticsView } from '@/src/modules/reach/components/analytics/SalesRepAnalyticsView';
import { MetricCards } from '@/src/modules/reach/components/dashboard/MetricCards';
import { WorkspaceNav } from '@/src/modules/reach/components/dashboard/WorkspaceNav';
import { formatRepName } from '@/src/modules/reach/lib/utils';
import {
  AllLeadsSourceFilter,
  BatchRecord,
  InterestedSubFilter,
  LeadRecord,
  LeadStatus,
  OwnerSubStatus,
} from '@/src/modules/reach/lib/types';
import {
  WorkspaceFilterTab,
  applyManualCompanyNameEditPure,
  commitCallOutcomeAtomicToFirestore,
  fetchAllBatchesFromServerFirestore,
  filterAndSortWorkspaceTableLeadsPure,
  isLegacyMockBatch,
  isLegacyMockOrSyntheticLead,
  isManualLeadRecordPure,
  isOrphanedOrUnbatchedManualLeadPure,
  persistSingleLeadToFirestore,
  syncLeadsToFirestore,
} from '@/src/modules/reach/lib/leadStore';
import {
  TeamTargetsConfig,
  fetchTeamTargetsFromFirestore,
  loadLocalTeamTargets,
} from '@/src/modules/reach/components/settings/TargetSettings';
import {
  autoSanitizeDuplicateClaimedBatchesPure,
  claimBatchStateTransition,
  executeFirestoreBatchClaim,
  executeFirestoreBatchRelease,
  releaseBatchMetadataOnlyPure,
} from '@/src/modules/reach/lib/batchResetCron';
import {
  autoSweepStaleBatchesAndGenerateTodayBatchesFirestore,
} from '@/src/modules/reach/lib/batchGenerator';
import { clearAllReachLocalStorageCaches } from '@/src/modules/reach/components/admin/WipeDataButton';
import { SelectiveImportWipeResult } from '@/src/modules/reach/lib/importBatchService';
import {
  filterAndSortReachSalesRepsPure,
  getActiveSalesReps,
} from '@/src/modules/reach/lib/employeeQueries';
import { CANONICAL_NEXUS_EMPLOYEES } from '@/src/modules/reach/lib/authService';
import {
  DailyRepStatRecord,
  SEARCH_INPUT_DEBOUNCE_MS,
  advanceCursorPageStackPure,
  areRepEmailsEquivalentPure,
  fetchDailyStatsFromFirestore,
  fetchOwnerMetricCountsFromServer,
  fetchPaginatedLeadsPageFromFirestore,
  recordManualLeadCreatedStatInFirestore,
  retreatCursorPageStackPure,
  syncDailyStatsToFirestore,
} from '@/src/modules/reach/lib/dailyStatsService';
import {
  OwnerMetricStripData,
  computeOwnerMetricStripPure,
  computeSalesRepMetricStripPure,
} from '@/src/modules/reach/lib/dashboardMetrics';
import {
  AnalyticsDateFilter,
  AnalyticsDatePreset,
  applyCallDispositionUpdatePure,
  resolveDateRangeBounds,
} from '@/src/modules/reach/lib/performanceAnalytics';
import { DailyBatchSelector } from '@/src/modules/reach/components/batches/DailyBatchSelector';
import {
  DailyBatchDocument,
  getTodayIstDateString,
} from '@/src/modules/reach/types/batch';


const BOOTSTRAP_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function getIstDateDaysAgo(todayYmd: string, days: number): string {
  const base = new Date(`${todayYmd}T00:00:00.000Z`);
  if (Number.isNaN(base.getTime())) return todayYmd;
  base.setUTCDate(base.getUTCDate() - days);
  return base.toISOString().slice(0, 10);
}

interface ReachBootstrapCache {
  bootstrappedAt: number;
  todayDate: string;
  scopeKey: string;
  batches: BatchRecord[];
  dailyStats: DailyRepStatRecord[];
  teamTargets: TeamTargetsConfig;
  serverOwnerMetrics: OwnerMetricStripData | null;
  activeSalesRepCount: number;
}

let reachBootstrapCache: ReachBootstrapCache | null = null;

const DEAD_STATUSES_SET = new Set<string>([
  'DEAD_LEAD',
  'DIDNT_RECEIVE_DEAD',
  'SWITCH_OFF_DEAD',
  'NOT_INTERESTED',
  'NOT_A_SOLAR_COMPANY',
]);

function applyStatusTransitionToMetricsPure(
  prev: OwnerMetricStripData | null,
  previousStatus: LeadStatus | null,
  newStatus: LeadStatus,
  isFirstTransitionFromFresh: boolean
): OwnerMetricStripData | null {
  if (!prev) return prev;
  const next: OwnerMetricStripData = { ...prev };
  const isFresh = (s: string | null) => s === 'FRESH' || s === 'REVIVED_FRESH';

  if (previousStatus !== newStatus) {
    // Decrement previous bucket
    if (isFresh(previousStatus)) {
      next.totalFreshPool = Math.max(0, next.totalFreshPool - 1);
    } else if (previousStatus === 'PROPOSAL_SHARED') {
      next.proposalsShared = Math.max(0, next.proposalsShared - 1);
    } else if (previousStatus === 'INTERESTED') {
      next.interestedOwnerQueue = Math.max(0, next.interestedOwnerQueue - 1);
    } else if (previousStatus === 'FUTURE_REQUIREMENT') {
      next.futureRequirement = Math.max(0, next.futureRequirement - 1);
    } else if (previousStatus === 'CLOSED_WON') {
      next.closedWonClients = Math.max(0, next.closedWonClients - 1);
      next.deadClosedOut = Math.max(0, next.deadClosedOut - 1);
    } else if (previousStatus && DEAD_STATUSES_SET.has(previousStatus)) {
      next.deadLeads = Math.max(0, next.deadLeads - 1);
      next.deadClosedOut = Math.max(0, next.deadClosedOut - 1);
    } else if (previousStatus === 'LEAD_LOST') {
      next.deadClosedOut = Math.max(0, next.deadClosedOut - 1);
    }

    // Increment new bucket
    if (isFresh(newStatus)) {
      next.totalFreshPool += 1;
    } else if (newStatus === 'PROPOSAL_SHARED') {
      next.proposalsShared += 1;
    } else if (newStatus === 'INTERESTED') {
      next.interestedOwnerQueue += 1;
    } else if (newStatus === 'FUTURE_REQUIREMENT') {
      next.futureRequirement += 1;
    } else if (newStatus === 'CLOSED_WON') {
      next.closedWonClients += 1;
      next.deadClosedOut += 1;
    } else if (DEAD_STATUSES_SET.has(newStatus)) {
      next.deadLeads += 1;
      next.deadClosedOut += 1;
    } else if (newStatus === 'LEAD_LOST') {
      next.deadClosedOut += 1;
    }
  }

  if (previousStatus === null) {
    next.totalAllLeads = (next.totalAllLeads ?? 0) + 1;
  }
  if (isFirstTransitionFromFresh) {
    next.callsDialedToday += 1;
  }

  return next;
}

function getFreshBootstrapCache(
  scopeKey: string,
  todayDate: string
): ReachBootstrapCache | null {
  if (!reachBootstrapCache) return null;
  if (reachBootstrapCache.scopeKey !== scopeKey) return null;
  if (reachBootstrapCache.todayDate !== todayDate) return null;
  if (Date.now() - reachBootstrapCache.bootstrappedAt > BOOTSTRAP_CACHE_TTL_MS) {
    return null;
  }
  return reachBootstrapCache;
}

export interface ReachDashboardProps {
  currentUser?: UniverseCurrentUser | null;
  universeUsers?: unknown[];
}

export default function ReachDashboard({
  currentUser = null,
  universeUsers = [],
}: ReachDashboardProps) {
  return (
    <AuthProvider currentUser={currentUser} universeUsers={universeUsers}>
      <ReachDashboardInner />
    </AuthProvider>
  );
}

function ReachDashboardInner() {
  const { user, authorizedUsers, universeUsers } = useAuth();
  const isOwner = Boolean(
    user &&
      (user.isOwnerTier ||
        user.role === 'OWNER' ||
        user.role === 'ADMIN' ||
        (user.role as string) === 'owner')
  );
  const userEmailForScope = user?.email || '';
  const userNameForScope = user?.name || '';
  const scopeKey = `${isOwner ? 'OWNER' : 'REP'}:${userEmailForScope.toLowerCase().trim()}`;
  const initialTodayIst = useMemo(() => getTodayIstDateString(), []);
  const initialCache = useMemo(
    () => getFreshBootstrapCache(scopeKey, initialTodayIst),
    [scopeKey, initialTodayIst]
  );

  const universeUsersRef = useRef<unknown[]>(universeUsers);
  useEffect(() => {
    universeUsersRef.current = universeUsers;
  }, [universeUsers]);

  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [batches, setBatches] = useState<BatchRecord[]>(
    () => initialCache?.batches || []
  );
  const [dailyStats, setDailyStats] = useState<DailyRepStatRecord[]>(
    () => initialCache?.dailyStats || []
  );
  const [serverOwnerMetrics, setServerOwnerMetrics] =
    useState<OwnerMetricStripData | null>(
      () => initialCache?.serverOwnerMetrics || null
    );
  const [teamTargets, setTeamTargets] = useState<TeamTargetsConfig>(
    () => initialCache?.teamTargets || loadLocalTeamTargets()
  );
  const [isRefreshingMetrics, setIsRefreshingMetrics] = useState<boolean>(false);
  const [leadsReloadToken, setLeadsReloadToken] = useState<number>(0);

  const refreshServerMetrics = useCallback(
    async (dateOverride?: string) => {
      const targetDate = dateOverride || getTodayIstDateString();
      const counts = await fetchOwnerMetricCountsFromServer(targetDate, {
        isOwner,
        repEmail: isOwner ? null : userEmailForScope,
        repName: isOwner ? null : userNameForScope,
      });
      if (counts) {
        setServerOwnerMetrics(counts);
        if (reachBootstrapCache && reachBootstrapCache.scopeKey === scopeKey) {
          reachBootstrapCache = {
            ...reachBootstrapCache,
            todayDate: targetDate,
            serverOwnerMetrics: counts,
          };
        }
      }
      return counts;
    },
    [isOwner, userEmailForScope, userNameForScope, scopeKey]
  );

  const [activeSalesRepCount, setActiveSalesRepCount] = useState<number>(
    () =>
      initialCache?.activeSalesRepCount ||
      filterAndSortReachSalesRepsPure(CANONICAL_NEXUS_EMPLOYEES, {
        includeOwners: false,
      }).length ||
      2
  );
  const [activeWorkspaceView, setActiveWorkspaceView] = useState<
    'OUTREACH' | 'ANALYTICS'
  >('OUTREACH');
  const [analyticsDatePreset, setAnalyticsDatePreset] =
    useState<AnalyticsDatePreset>('ALL_TIME');
  const [customStartDate, setCustomStartDate] = useState<string>(() => {
    const todayIst = getTodayIstDateString();
    const d = new Date(`${todayIst}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() - 29);
    return d.toISOString().slice(0, 10);
  });
  const [customEndDate, setCustomEndDate] = useState<string>(() =>
    getTodayIstDateString()
  );

  const analyticsDateFilter = useMemo<AnalyticsDateFilter>(
    () => ({
      preset: analyticsDatePreset,
      customStartDate,
      customEndDate,
    }),
    [analyticsDatePreset, customStartDate, customEndDate]
  );

  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [todayIstDate, setTodayIstDate] = useState<string>(() =>
    getTodayIstDateString()
  );
  const [statusFilter, setStatusFilter] = useState<WorkspaceFilterTab>('FRESH');
  const [interestedSubFilter, setInterestedSubFilter] =
    useState<InterestedSubFilter>('ALL');
  const [activeBatchIdFilter, setActiveBatchIdFilter] = useState<string | null>(
    null
  );
  const [selectedRepEmailFilter, setSelectedRepEmailFilter] =
    useState<string>('ALL');
  const [allLeadsSourceFilter, setAllLeadsSourceFilter] =
    useState<AllLeadsSourceFilter>('ALL');
  const [selectedLead, setSelectedLead] = useState<LeadRecord | null>(null);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isExcelModalOpen, setIsExcelModalOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [errorToastMessage, setErrorToastMessage] = useState<string | null>(
    null
  );
  const [cloudSyncError, setCloudSyncError] =
    useState<CloudSyncErrorEvent | null>(null);

  // Strict 50-row cursor pagination & non-optimistic Cloud save state
  const [isLoadingLeads, setIsLoadingLeads] = useState<boolean>(true);
  const [pageIndex, setPageIndex] = useState<number>(0);
  const [cursorStack, setCursorStack] = useState<QueryDocumentSnapshot[]>([]);
  const [currentLastDoc, setCurrentLastDoc] =
    useState<QueryDocumentSnapshot | null>(null);
  const [hasMoreLeads, setHasMoreLeads] = useState<boolean>(false);
  const [isSavingCallUpdate, setIsSavingCallUpdate] = useState<boolean>(false);
  const [callUpdateError, setCallUpdateError] = useState<string | null>(null);
  const isSavingCallUpdateRef = useRef(false);

  const resetPagination = useCallback(() => {
    setPageIndex(0);
    setCursorStack([]);
    setCurrentLastDoc(null);
    setHasMoreLeads(false);
  }, []);

  // 350ms debounced search input to prevent excessive filtering re-renders while typing
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchQuery(searchInput);
    }, SEARCH_INPUT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3500);
  }, []);

  const showErrorToast = useCallback((msg: string) => {
    setErrorToastMessage(msg);
    setTimeout(() => {
      setErrorToastMessage((prev) => (prev === msg ? null : prev));
    }, 6000);
  }, []);

  useEffect(() => {
    return subscribeToCloudSyncErrors((errEvent) => {
      setCloudSyncError(errEvent);
    });
  }, []);

  // Keep module-level bootstrap cache synchronized for instant zero-read tab switches within Universe
  useEffect(() => {
    if (reachBootstrapCache && reachBootstrapCache.scopeKey === scopeKey) {
      reachBootstrapCache = {
        ...reachBootstrapCache,
        batches,
        dailyStats,
        teamTargets,
        serverOwnerMetrics,
        activeSalesRepCount,
      };
    }
  }, [
    scopeKey,
    batches,
    dailyStats,
    teamTargets,
    serverOwnerMetrics,
    activeSalesRepCount,
  ]);

  // Load initial state guarded by a 5-minute module-level TTL cache so switching tabs
  // inside Universe NEVER re-runs autoSweep or re-fetches all counts/batches.
  // Lightweight onSnapshot listeners keep batches & daily_stats live without triggering lead scans or count re-fetches.
  useEffect(() => {
    let isMounted = true;
    const todayIst = getTodayIstDateString();
    const cached = getFreshBootstrapCache(scopeKey, todayIst);

    async function bootstrapWorkspace() {
      if (cached) {
        // Hydrate immediately from module cache (0 Firestore bootstrap reads, 0 autoSweep!)
        if (isMounted) {
          setBatches(cached.batches);
          setDailyStats(cached.dailyStats);
          setTeamTargets(cached.teamTargets);
          setServerOwnerMetrics(cached.serverOwnerMetrics);
          if (cached.activeSalesRepCount > 0) {
            setActiveSalesRepCount(cached.activeSalesRepCount);
          }
        }
        return;
      }

      try {
        let nextTargets = loadLocalTeamTargets();
        let nextStats: DailyRepStatRecord[] = [];
        let nextBatches: BatchRecord[] = [];
        let nextCounts: OwnerMetricStripData | null = null;
        let nextRepCount = activeSalesRepCount;
        let batchesReadSucceeded = false;
        const thirtyDaysAgoIst = getIstDateDaysAgo(todayIst, 30);

        await Promise.allSettled([
          fetchTeamTargetsFromFirestore().then((t) => {
            nextTargets = t;
            if (isMounted) setTeamTargets(t);
          }),
          fetchDailyStatsFromFirestore(thirtyDaysAgoIst).then((st) => {
            nextStats = st;
            if (isMounted) setDailyStats(st);
          }),
          refreshServerMetrics(todayIst).then((c) => {
            nextCounts = c;
          }),
          getActiveSalesReps({
            includeOwners: false,
            universeUsers: universeUsersRef.current,
          }).then((reps) => {
            if (isMounted && Array.isArray(reps) && reps.length > 0) {
              nextRepCount = reps.length;
              setActiveSalesRepCount(reps.length);
            }
          }),
          fetchAllBatchesFromServerFirestore({ throwOnError: true }).then((serverBatches) => {
            batchesReadSucceeded = true;
            nextBatches = serverBatches;
            if (isMounted && serverBatches.length > 0) {
              setBatches(serverBatches);
            }
          }),
        ]);

        const hasTodayActiveBatches = nextBatches.some(
          (b) =>
            b.date === todayIst &&
            b.status !== 'CLOSED' &&
            !isLegacyMockBatch(b)
        );

        // NEVER run Daily Batch Reset if:
        //  1. Reading batches failed (e.g. resource-exhausted / unavailable), OR
        //  2. Today's active batches already exist in solarithm-tools-370ed.
        // Inside autoSweep, daily_state & a limit(1) batches probe also double-check before any writes.
        if (batchesReadSucceeded && !hasTodayActiveBatches) {
          const sweepResult = await autoSweepStaleBatchesAndGenerateTodayBatchesFirestore(
            todayIst,
            new Date(),
            universeUsersRef.current
          );
          if (isMounted && sweepResult && !sweepResult.skipped) {
            if (sweepResult.activeRepCount > 0) {
              nextRepCount = sweepResult.activeRepCount;
              setActiveSalesRepCount(sweepResult.activeRepCount);
            }
            if (sweepResult.todayBatches.length > 0) {
              const cleanTodayBatches = sweepResult.todayBatches
                .filter((b) => !isLegacyMockBatch(b))
                .sort((a, b) => a.batchNumber - b.batchNumber);
              nextBatches = cleanTodayBatches;
              setBatches(cleanTodayBatches);
            }
            if (sweepResult.changed) {
              const refreshedCounts = await refreshServerMetrics(todayIst);
              if (refreshedCounts) nextCounts = refreshedCounts;
            }
          }
        }

        reachBootstrapCache = {
          bootstrappedAt: Date.now(),
          todayDate: todayIst,
          scopeKey,
          batches: nextBatches,
          dailyStats: nextStats,
          teamTargets: nextTargets,
          serverOwnerMetrics: nextCounts,
          activeSalesRepCount: nextRepCount,
        };
      } catch (err) {
        if (isMounted) {
          showErrorToast(
            formatFirestoreActionErrorMessage(err, 'Workspace Bootstrap')
          );
        }
      }
    }

    void bootstrapWorkspace();

    // Scope daily_stats live listener strictly to the last 30 days to eliminate read amplification
    const thirtyDaysAgoForListener = getIstDateDaysAgo(todayIst, 30);
    let unsubDailyStats: (() => void) | undefined;
    try {
      unsubDailyStats = onSnapshot(
        query(
          collection(db, 'daily_stats'),
          where('date', '>=', thirtyDaysAgoForListener)
        ),
        (snap) => {
          if (snap.empty) return;
          const remoteStats = snap.docs.map((d) => d.data() as DailyRepStatRecord);
          setDailyStats((prev) => {
            const byId = new Map(prev.map((s) => [s.id, s]));
            for (const s of remoteStats) {
              if (s?.id) byId.set(s.id, s);
            }
            return Array.from(byId.values()).sort((a, b) =>
              a.date.localeCompare(b.date)
            );
          });
        },
        () => {}
      );
    } catch {
      // Ignore offline error
    }

    let unsubBatches: (() => void) | undefined;
    try {
      unsubBatches = onSnapshot(
        collection(db, 'batches'),
        (snap) => {
          const remoteBatches = snap.docs
            .map((d) => {
              const raw = d.data() as BatchRecord;
              return {
                ...raw,
                batchId: d.id || raw.batchId,
                claimedByEmail:
                  raw.status === 'AVAILABLE' ? null : (raw.claimedByEmail ?? null),
                claimedByName:
                  raw.status === 'AVAILABLE' ? null : (raw.claimedByName ?? null),
                claimedAt:
                  raw.status === 'AVAILABLE' ? null : (raw.claimedAt ?? null),
              } as BatchRecord;
            })
            .filter((b) => !isLegacyMockBatch(b))
            .sort((a, b) => a.batchNumber - b.batchNumber);
          setBatches(remoteBatches);
        },
        () => {}
      );
    } catch {
      // Ignore offline error
    }

    return () => {
      isMounted = false;
      unsubDailyStats?.();
      unsubBatches?.();
    };
    // Intentionally omit `universeUsers` (read via ref) & `activeSalesRepCount` so parent re-renders
    // never re-run bootstrapWorkspace or tear down/re-attach onSnapshot listeners.
  }, [scopeKey, showErrorToast, refreshServerMetrics]);

  const updateLeadsState = useCallback((nextLeads: LeadRecord[]) => {
    const cleaned = nextLeads.filter((l) => !isLegacyMockOrSyntheticLead(l));
    setLeads(cleaned);
  }, []);

  const updateBatchesState = useCallback((nextBatches: BatchRecord[]) => {
    const cleaned = nextBatches.filter((b) => !isLegacyMockBatch(b));
    setBatches(cleaned);
  }, []);

  // Automatic Duplicate Claim Cleanup on Load / Sync:
  // If any single Sales Rep has > 1 batch claimed (`IN_PROGRESS`) for today, keeps the batch with highest
  // `completedCallsCount` (or earliest `batchNumber`, i.e., `Batch #1`) and resets extra batches (`Batch #2`) to `AVAILABLE`.
  useEffect(() => {
    const todayDate = getTodayIstDateString();
    const inProgressToday = batches.filter(
      (b) => b.date === todayDate && b.status === 'IN_PROGRESS' && b.claimedByEmail
    );
    if (inProgressToday.length <= 1) return;

    const sanitized = autoSanitizeDuplicateClaimedBatchesPure(
      batches,
      [],
      todayDate
    );
    if (!sanitized.changed || sanitized.releasedBatches.length === 0) return;

    void Promise.all(
      sanitized.releasedBatches.map((rb) =>
        executeFirestoreBatchRelease(rb.batchId)
      )
    )
      .then(() => {
        updateBatchesState(sanitized.updatedBatches);
      })
      .catch(() => {});
  }, [batches, updateBatchesState]);

  // Task 2: Atomic Morning Batch Claim & Lock Mechanism (Strict Cloud-First Persistence — No Optimistic UI)
  const handleClaimBatch = async (
    batchId: string,
    rep: { email: string; name: string }
  ) => {
    const claimedAtIso = new Date().toISOString();
    let transition;
    try {
      transition = claimBatchStateTransition(
        batchId,
        rep,
        batches,
        leads,
        claimedAtIso
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to claim batch.';
      showErrorToast(msg);
      throw err;
    }

    try {
      // 1. Await Cloud DB write with 8s timeout FIRST before updating any local state
      await executeFirestoreBatchClaim(
        batchId,
        rep,
        transition.updatedBatch.leadIds || [],
        claimedAtIso,
        transition.updatedBatch
      );

      // 2. Only update local UI/state AFTER Cloud DB confirms
      updateBatchesState(transition.updatedBatches);

      if (
        user &&
        areRepEmailsEquivalentPure(user.email, rep.email, user.name, rep.name)
      ) {
        resetPagination();
        setActiveBatchIdFilter(batchId);
      }

      showToast(
        `Batch #${transition.updatedBatch.batchNumber || 1} claimed by ${formatRepName(rep.name)}`
      );
    } catch (err) {
      const formattedMsg = formatFirestoreActionErrorMessage(err, 'Claim Batch');
      showErrorToast(formattedMsg);
      throw err;
    }
  };

  // Owner 1-Click Manual Release Batch Control — Strict Cloud-First Persistence with deleteField() & 8s Timeout Guard
  const handleReleaseBatch = async (batchId: string) => {
    const nowIso = new Date().toISOString();
    try {
      // 1. Await the cloud write FIRST with 8-second hard timeout
      await withFirestoreWriteTimeout(
        () =>
          updateDoc(doc(db, 'batches', batchId), {
            claimedByEmail: deleteField(),
            claimedByName: deleteField(),
            claimedAt: deleteField(),
            status: 'AVAILABLE',
            updatedAt: nowIso,
          }),
        8000,
        'Release Batch'
      );

      // 2. Only update local UI/state AFTER the cloud confirms the write
      const releasedResult = releaseBatchMetadataOnlyPure(
        batchId,
        batches,
        nowIso
      );
      setBatches(releasedResult.updatedBatches);
      if (activeBatchIdFilter === batchId) {
        setActiveBatchIdFilter(null);
      }

      showToast(
        `Batch #${releasedResult.releasedBatch?.batchNumber || ''} released back to Available`
      );
    } catch (error) {
      // 3. Catch and display the exact reason it failed
      reportCloudSyncError(error, 'Release Batch');
      console.error('Release Batch Failed:', error);
      const msg =
        error instanceof Error
          ? error.message
          : 'Failed to release batch in Cloud Firestore.';
      showErrorToast(`Release Batch Failed: ${msg}`);
      throw error;
    }
  };

  // Owner "Wipe All Data" Testing Utility handler
  const handleWipeAllData = useCallback(() => {
    clearAllReachLocalStorageCaches();
    reachBootstrapCache = null;
    setLeads([]);
    setBatches([]);
    setDailyStats([]);
    setServerOwnerMetrics({
      totalFreshPool: 0,
      proposalsShared: 0,
      interestedOwnerQueue: 0,
      futureRequirement: 0,
      callsDialedToday: 0,
      closedWonClients: 0,
      deadLeads: 0,
      deadClosedOut: 0,
      totalAllLeads: 0,
    });
    setActiveBatchIdFilter(null);
    setSelectedLead(null);
    showToast('All leads, batches, and stats wiped from Reach DB');
  }, [showToast]);

  // Manual Refresh control (refreshes getCountFromServer totals + current table page on demand)
  const handleManualRefresh = useCallback(async () => {
    if (isRefreshingMetrics) return;
    setIsRefreshingMetrics(true);
    try {
      const todayIst = getTodayIstDateString();
      const [counts, serverBatches, stats] = await Promise.all([
        refreshServerMetrics(todayIst),
        fetchAllBatchesFromServerFirestore(),
        fetchDailyStatsFromFirestore(),
      ]);
      if (serverBatches.length > 0) setBatches(serverBatches);
      if (stats.length > 0) setDailyStats(stats);
      reachBootstrapCache = {
        bootstrappedAt: Date.now(),
        todayDate: todayIst,
        scopeKey,
        batches: serverBatches.length > 0 ? serverBatches : batches,
        dailyStats: stats.length > 0 ? stats : dailyStats,
        teamTargets,
        serverOwnerMetrics: counts || serverOwnerMetrics,
        activeSalesRepCount,
      };
      setLeadsReloadToken((prev) => prev + 1);
      showToast('Live counts refreshed from Cloud');
    } catch (err) {
      showErrorToast(formatFirestoreActionErrorMessage(err, 'Refresh Counts'));
    } finally {
      setIsRefreshingMetrics(false);
    }
  }, [
    isRefreshingMetrics,
    refreshServerMetrics,
    scopeKey,
    batches,
    dailyStats,
    teamTargets,
    serverOwnerMetrics,
    activeSalesRepCount,
    showToast,
    showErrorToast,
  ]);

  // Owner Selective Import Wipe handler (preserves active pipeline leads & syncs active batch counts)
  const handleSelectiveImportWipeComplete = useCallback(
    (result: SelectiveImportWipeResult) => {
      updateLeadsState(result.updatedLeads);
      updateBatchesState(result.updatedBatches);
      setSelectedLead((prev) => {
        if (!prev) return null;
        return result.updatedLeads.find((l) => l.id === prev.id) || null;
      });
      showToast(result.summaryMessage);
      void Promise.all([
        refreshServerMetrics(),
        syncDailyStatsToFirestore(result.updatedLeads),
      ])
        .then(([, st]) => {
          setDailyStats(st);
        })
        .catch(() => {});
    },
    [showToast, updateBatchesState, updateLeadsState, refreshServerMetrics]
  );

  // Case A: Quick Inline Company Name Fix Without Logging a Call (Strict Server-Confirmed Write — No Optimistic UI)
  const handleUpdateCompanyName = async (leadId: string, newCompanyName: string) => {
    const trimmed = String(newCompanyName || '').trim();
    if (!trimmed) return;
    const nowIso = new Date().toISOString();

    let updatedTargetLead: LeadRecord | null = null;
    const nextLeads = leads.map((lead) => {
      if (lead.id !== leadId) return lead;
      updatedTargetLead = applyManualCompanyNameEditPure(lead, trimmed, nowIso);
      return updatedTargetLead;
    });

    if (!updatedTargetLead) return;
    const targetSnapshot: LeadRecord = updatedTargetLead;

    isSavingCallUpdateRef.current = true;
    setIsSavingCallUpdate(true);
    setCallUpdateError(null);
    try {
      await syncLeadsToFirestore([targetSnapshot]);
      updateLeadsState(nextLeads);
      setSelectedLead((prev) =>
        prev && prev.id === leadId ? targetSnapshot : prev
      );
      showToast(`Company name updated to "${targetSnapshot.companyName}"`);
    } catch (err) {
      const msg = formatFirestoreActionErrorMessage(err, 'Update Company Name');
      setCallUpdateError(msg);
      showErrorToast(msg);
    } finally {
      isSavingCallUpdateRef.current = false;
      setIsSavingCallUpdate(false);
    }
  };

  // Save Call Disposition & Load Next Lead from CallingTable Drawer (Strict Server-Confirmed Write — No Optimistic UI)
  const handleSaveCallUpdate = async ({
    leadId,
    newStatus,
    ownerSubStatus,
    callDate,
    notes,
    loadNext,
    editedCompanyName,
  }: {
    leadId: string;
    newStatus: LeadStatus;
    ownerSubStatus?: OwnerSubStatus;
    callDate: string;
    notes: string;
    loadNext: boolean;
    editedCompanyName?: string;
  }) => {
    if (!user || isSavingCallUpdateRef.current) return;
    const nowIso = new Date().toISOString();

    const currentIdx = displayedLeads.findIndex((l) => l.id === leadId);
    const nextCandidate =
      loadNext && currentIdx >= 0 && currentIdx + 1 < displayedLeads.length
        ? displayedLeads[currentIdx + 1]
        : null;

    let previousLeadSnapshot: LeadRecord | null = null;
    let updatedTargetLead: LeadRecord | null = null;
    let claimedBatchToIncrement: string | null = null;
    let isFirstTransitionFromFresh = false;

    const nextLeads = leads.map((lead) => {
      if (lead.id !== leadId) return lead;

      previousLeadSnapshot = lead;
      const previousStatus = lead.status;
      isFirstTransitionFromFresh =
        (previousStatus === 'FRESH' || previousStatus === 'REVIVED_FRESH') &&
        newStatus !== 'FRESH' &&
        newStatus !== 'REVIVED_FRESH' &&
        ownerSubStatus === undefined;

      // Increment Batch & Rep Daily Call Counters ONLY on First Transition Away from FRESH
      if (isFirstTransitionFromFresh) {
        claimedBatchToIncrement =
          lead.assignedBatchId ||
          batches.find(
            (b) =>
              b.date === todayIstDate &&
              b.status !== 'CLOSED' &&
              (b.leadIds?.includes(leadId) ||
                (!isOwner &&
                  areRepEmailsEquivalentPure(
                    b.claimedByEmail,
                    user.email,
                    b.claimedByName,
                    user.name
                  )))
          )?.batchId ||
          null;
      }

      updatedTargetLead = applyCallDispositionUpdatePure(lead, {
        newStatus,
        ownerSubStatus,
        callDate,
        notes,
        editedCompanyName,
        actorUser: user,
        nowIso,
      });

      return updatedTargetLead;
    });

    if (!updatedTargetLead) return;

    let updatedBatchDoc: BatchRecord | null = null;
    let nextBatches = batches;
    if (claimedBatchToIncrement) {
      nextBatches = batches.map((b) => {
        if (b.batchId !== claimedBatchToIncrement) return b;
        const nextCompleted = (b.completedCallsCount || 0) + 1;
        const currentRemaining =
          typeof b.remainingLeads === 'number'
            ? b.remainingLeads
            : Math.max(
                0,
                (b.totalLeads || b.totalLeadsAssigned || 0) -
                  (b.completedCallsCount || 0)
              );
        const nextRemaining = Math.max(0, currentRemaining - 1);
        updatedBatchDoc = {
          ...b,
          leadIds: Array.isArray(b.leadIds)
            ? b.leadIds.filter((id) => id !== leadId)
            : b.leadIds,
          completedCallsCount: nextCompleted,
          remainingLeads: nextRemaining,
        };
        return updatedBatchDoc;
      });
    }

    isSavingCallUpdateRef.current = true;
    setIsSavingCallUpdate(true);
    setCallUpdateError(null);
    try {
      // Distinguish genuine call attempt from follow-up / Owner ownerSubStatus-only edits
      const prevLead = previousLeadSnapshot as LeadRecord | null;
      const isSameNonFreshStatus = Boolean(
        prevLead &&
          prevLead.status !== 'FRESH' &&
          prevLead.status !== 'REVIVED_FRESH' &&
          prevLead.status === newStatus
      );
      const isFollowUpOrOwnerSubStatusOnly = Boolean(
        isSameNonFreshStatus &&
          prevLead &&
          ((ownerSubStatus !== undefined && prevLead.ownerSubStatus !== ownerSubStatus) ||
            (prevLead.nextFollowUpDate ?? null) !==
              ((updatedTargetLead as LeadRecord).nextFollowUpDate ?? null) ||
            (prevLead.notes ?? '') !== (notes ?? ''))
      );
      const isGenuineCallAttempt = !isFollowUpOrOwnerSubStatusOnly;

      // 1. Strictly await Cloud DB atomic commit (8s timeout) BEFORE mutating UI or advancing drawer
      await commitCallOutcomeAtomicToFirestore({
        updatedLead: updatedTargetLead,
        existingLead: previousLeadSnapshot,
        rawSelectedStatus: newStatus,
        updatedBatch: updatedBatchDoc,
        actorUser: user,
        isFirstTransitionFromFresh,
        isGenuineCallAttempt,
      });

      // 2. Only update React state & close/advance drawer AFTER Cloud DB confirms write.
      // Update KPI counts optimistically in local state (0 extra getCountFromServer reads per call!).
      if (claimedBatchToIncrement) {
        setBatches(nextBatches);
      }
      setLeads(nextLeads);
      const prevLeadStatus = (previousLeadSnapshot as LeadRecord | null)?.status || null;
      setServerOwnerMetrics((prev) =>
        applyStatusTransitionToMetricsPure(
          prev,
          prevLeadStatus,
          newStatus,
          isFirstTransitionFromFresh
        )
      );
      setSelectedLead(loadNext ? nextCandidate : null);
      showToast(`Saved disposition (${newStatus})`);
    } catch (err: unknown) {
      const msg = formatFirestoreActionErrorMessage(
        err,
        `Save Call Update (${newStatus})`
      );
      setCallUpdateError(msg);
      showErrorToast(msg);
    } finally {
      isSavingCallUpdateRef.current = false;
      setIsSavingCallUpdate(false);
    }
  };

  const handleCreateSingleLead = async (
    newLead: LeadRecord,
    isOverwrite = false
  ): Promise<void> => {
    // STRICT SERVER-CONFIRMED SAVE: Await reachDb write + server read verification BEFORE updating UI or closing modal
    let confirmedLead: LeadRecord;
    try {
      confirmedLead = await persistSingleLeadToFirestore(newLead);
    } catch (err) {
      const msg = formatFirestoreActionErrorMessage(err, 'Save Lead');
      showErrorToast(`Cloud Save Failed: ${msg}`);
      throw err;
    }

    const alreadyExistsInState = leads.some((l) => l.id === confirmedLead.id);
    const next = alreadyExistsInState
      ? leads.map((l) => (l.id === confirmedLead.id ? confirmedLead : l))
      : [confirmedLead, ...leads].slice(0, CALLING_TABLE_PAGE_SIZE);
    updateLeadsState(next);
    void recordManualLeadCreatedStatInFirestore({
      lead: confirmedLead,
      repEmail: user?.email,
      repName: user?.name,
    });
    // Optimistically update KPI totals without re-running ~17 getCountFromServer queries
    if (!alreadyExistsInState) {
      setServerOwnerMetrics((prev) =>
        applyStatusTransitionToMetricsPure(prev, null, confirmedLead.status, false)
      );
    }
    showToast(
      isOverwrite
        ? `Claimed & saved to Cloud: ${confirmedLead.companyName}`
        : `Saved to Cloud: ${confirmedLead.companyName}`
    );
  };

  const handleOpenExistingLeadInDrawer = (existingLead: LeadRecord) => {
    if (!leads.some((l) => l.id === existingLead.id)) {
      updateLeadsState([existingLead, ...leads]);
    }
    setSelectedLead(existingLead);
  };

  const handleCommitExcelIngestion = (
    newLeads: LeadRecord[],
    updatedLeads: LeadRecord[]
  ) => {
    const todayDate = getTodayIstDateString();
    const allImported = [...newLeads, ...updatedLeads];
    const hasHistoricalCallDates = allImported.some(
      (l) => l.lastCalledDate && l.lastCalledDate.slice(0, 10) < todayDate
    );
    if (hasHistoricalCallDates) {
      setAnalyticsDatePreset('ALL_TIME');
    }

    // Keep active 50-row table view clean (never merge full upload into the 50-row slice)
    const updateMap = new Map(updatedLeads.map((u) => [u.id, u]));
    const nextTableRows = [
      ...newLeads,
      ...leads.map((ex) => updateMap.get(ex.id) || ex),
    ].slice(0, CALLING_TABLE_PAGE_SIZE);
    updateLeadsState(nextTableRows);

    showToast(
      `Imported ${newLeads.length} fresh & ${updatedLeads.length} updated leads — refreshing counts & batches from Cloud`
    );

    // Compute authoritative batch partitions (3 batch docs only, 0 mass lead writes) & refresh counts once after Excel import
    void (async () => {
      try {
        reachBootstrapCache = null;
        const sweepResult =
          await autoSweepStaleBatchesAndGenerateTodayBatchesFirestore(
            todayDate,
            new Date(),
            universeUsersRef.current,
            { forceRegenerate: true }
          );
        if (sweepResult && !sweepResult.skipped) {
          if (sweepResult.activeRepCount > 0) {
            setActiveSalesRepCount(sweepResult.activeRepCount);
          }
          const cleanTodayBatches = sweepResult.todayBatches
            .filter((b) => !isLegacyMockBatch(b))
            .sort((a, b) => a.batchNumber - b.batchNumber);
          setBatches(cleanTodayBatches);
        }

        const [, st] = await Promise.all([
          refreshServerMetrics(todayDate),
          allImported.length > 0
            ? syncDailyStatsToFirestore(allImported)
            : fetchDailyStatsFromFirestore(),
        ]);
        setDailyStats(st);
      } catch {
        // Error already surfaced via reportCloudSyncError banner
      }
    })();
  };

  const ownerMetrics = useMemo(() => {
    // Do not dump full partitioned lead arrays into paginated table state; trigger page reload cleanly via batches
    const todayTotalFreshFromBatches = batches
      .filter((b) => b.date === todayIstDate && b.status !== 'CLOSED')
      .reduce((sum, b) => {
        const total = b.totalLeads ?? b.leadIds?.length ?? 0;
        const rem =
          typeof b.remainingLeads === 'number'
            ? b.remainingLeads
            : Math.max(0, total - (b.completedCallsCount || 0));
        return sum + rem;
      }, 0);
    const todayCallsFromDailyStats = dailyStats
      .filter((s) => s.date === todayIstDate)
      .reduce((sum, s) => sum + (s.callsCount || 0), 0);

    const rangeBounds = resolveDateRangeBounds(analyticsDateFilter);
    const rangeCallsFromDailyStats = dailyStats
      .filter((s) =>
        analyticsDatePreset === 'ALL_TIME'
          ? Boolean(s.date)
          : s.date >= rangeBounds.startDateStr && s.date <= rangeBounds.endDateStr
      )
      .reduce((sum, s) => sum + (s.callsCount || 0), 0);

    const computed = computeOwnerMetricStripPure(
      leads,
      authorizedUsers,
      batches,
      analyticsDateFilter
    );
    const baseFreshPool = serverOwnerMetrics
      ? serverOwnerMetrics.totalFreshPool
      : Math.max(computed.totalFreshPool, todayTotalFreshFromBatches);

    const isTodayOrAllTime =
      analyticsDatePreset === 'TODAY' || analyticsDatePreset === 'ALL_TIME';

    const baseCallsToday = isTodayOrAllTime
      ? Math.max(
          todayCallsFromDailyStats,
          serverOwnerMetrics?.callsDialedToday ?? 0,
          analyticsDatePreset === 'TODAY' ? computed.callsDialedToday : 0
        )
      : Math.max(computed.callsDialedToday, rangeCallsFromDailyStats);

    if (!serverOwnerMetrics) {
      return {
        ...computed,
        totalFreshPool: baseFreshPool,
        callsDialedToday: baseCallsToday,
      };
    }

    return {
      totalFreshPool: baseFreshPool,
      proposalsShared: serverOwnerMetrics.proposalsShared,
      interestedOwnerQueue: serverOwnerMetrics.interestedOwnerQueue,
      futureRequirement: serverOwnerMetrics.futureRequirement,
      callsDialedToday: baseCallsToday,
      closedWonClients: serverOwnerMetrics.closedWonClients,
      deadLeads: serverOwnerMetrics.deadLeads,
      deadClosedOut: serverOwnerMetrics.deadClosedOut,
      totalAllLeads: serverOwnerMetrics.totalAllLeads ?? computed.totalAllLeads ?? leads.length,
    };
  }, [
    leads,
    authorizedUsers,
    batches,
    dailyStats,
    todayIstDate,
    analyticsDateFilter,
    analyticsDatePreset,
    serverOwnerMetrics,
  ]);

  const salesMetrics = useMemo(() => {
    if (!user) {
      return {
        batchLeadsRemaining: 0,
        myCallsToday: 0,
        proposalsPendingFollowUp: 0,
        futureRequirementsDue: 0,
        interestedCount: 0,
      };
    }
    const computed = computeSalesRepMetricStripPure(
      leads,
      batches,
      user.email,
      analyticsDateFilter
    );
    const rangeBounds = resolveDateRangeBounds(analyticsDateFilter);
    const statsCallsInRange = dailyStats
      .filter((s) => {
        if (!areRepEmailsEquivalentPure(s.repEmail, user.email, s.repName, user.name)) {
          return false;
        }
        if (analyticsDatePreset === 'TODAY') return s.date === todayIstDate;
        if (analyticsDatePreset === 'ALL_TIME') return Boolean(s.date);
        return s.date >= rangeBounds.startDateStr && s.date <= rangeBounds.endDateStr;
      })
      .reduce((sum, s) => sum + (s.callsCount || 0), 0);
    const isTodayOrAllTime =
      analyticsDatePreset === 'TODAY' || analyticsDatePreset === 'ALL_TIME';
    const statsTodayRepCalls = dailyStats
      .filter(
        (s) =>
          s.date === todayIstDate &&
          areRepEmailsEquivalentPure(s.repEmail, user.email, s.repName, user.name)
      )
      .reduce((sum, s) => sum + (s.callsCount || 0), 0);

    return {
      ...computed,
      proposalsPendingFollowUp: serverOwnerMetrics
        ? serverOwnerMetrics.proposalsShared
        : computed.proposalsPendingFollowUp,
      futureRequirementsDue: serverOwnerMetrics
        ? serverOwnerMetrics.futureRequirement
        : computed.futureRequirementsDue,
      interestedCount: serverOwnerMetrics
        ? serverOwnerMetrics.interestedOwnerQueue
        : computed.interestedCount ?? 0,
      myCallsToday: isTodayOrAllTime
        ? Math.max(
            statsTodayRepCalls,
            serverOwnerMetrics?.callsDialedToday ?? 0,
            analyticsDatePreset === 'TODAY' ? computed.myCallsToday : 0
          )
        : Math.max(computed.myCallsToday, statsCallsInRange),
    };
  }, [
    leads,
    batches,
    dailyStats,
    todayIstDate,
    user,
    analyticsDateFilter,
    analyticsDatePreset,
    serverOwnerMetrics,
  ]);

  useEffect(() => {
    const interval = setInterval(() => {
      const currentIst = getTodayIstDateString();
      if (currentIst !== todayIstDate) {
        setTodayIstDate(currentIst);
        setActiveBatchIdFilter(null);
        resetPagination();
        void autoSweepStaleBatchesAndGenerateTodayBatchesFirestore(
          currentIst,
          new Date(),
          universeUsers
        ).then((res) => {
          if (!res || res.skipped) return;
          if (res.activeRepCount > 0) {
            setActiveSalesRepCount(res.activeRepCount);
          }
          if (res.todayBatches.length > 0) {
            const cleanToday = res.todayBatches
              .filter((b) => !isLegacyMockBatch(b))
              .sort((a, b) => a.batchNumber - b.batchNumber);
            setBatches(cleanToday);
          }
          void refreshServerMetrics(currentIst);
        });
      }
    }, 30000);
    return () => clearInterval(interval);
  }, [todayIstDate, resetPagination, universeUsers, refreshServerMetrics]);

  const workspaceFilterResult = useMemo(() => {
    if (!user) {
      return {
        filteredLeads: [],
        todayActiveBatches: [],
        repClaimedTodayBatch: null,
        emptyStateMessage: 'No leads in current view.',
      };
    }
    return filterAndSortWorkspaceTableLeadsPure({
      leads,
      batches,
      tab: statusFilter,
      isOwner,
      userEmail: user.email,
      todayDate: todayIstDate,
      selectedBatchIdFilter: activeBatchIdFilter,
      selectedRepEmailFilter,
      interestedSubFilter,
      allLeadsSourceFilter,
      searchQuery,
      dateFilter: analyticsDateFilter,
    });
  }, [
    leads,
    batches,
    statusFilter,
    isOwner,
    user,
    todayIstDate,
    activeBatchIdFilter,
    selectedRepEmailFilter,
    interestedSubFilter,
    allLeadsSourceFilter,
    searchQuery,
    analyticsDateFilter,
  ]);

  const manualLeadsRecoveryCounts = useMemo(() => {
    let manualCount = 0;
    let orphanedCount = 0;
    for (const l of leads) {
      if (isManualLeadRecordPure(l)) manualCount++;
      if (isOrphanedOrUnbatchedManualLeadPure(l)) orphanedCount++;
    }
    return { manualCount, orphanedCount };
  }, [leads]);

  const toCallTodayCount = useMemo(() => {
    if (!user) return 0;
    return filterAndSortWorkspaceTableLeadsPure({
      leads,
      batches,
      tab: 'TO_CALL_TODAY',
      isOwner,
      userEmail: user.email,
      todayDate: todayIstDate,
      selectedRepEmailFilter,
    }).filteredLeads.length;
  }, [leads, batches, isOwner, user, todayIstDate, selectedRepEmailFilter]);

  const missedToCallCount = useMemo(() => {
    if (!user) return 0;
    return filterAndSortWorkspaceTableLeadsPure({
      leads,
      batches,
      tab: 'MISSED_TO_CALL',
      isOwner,
      userEmail: user.email,
      todayDate: todayIstDate,
      selectedRepEmailFilter,
    }).filteredLeads.length;
  }, [leads, batches, isOwner, user, todayIstDate, selectedRepEmailFilter]);

  const displayedLeads = workspaceFilterResult.filteredLeads;
  const todayActiveBatches = workspaceFilterResult.todayActiveBatches;
  const repClaimedBatchId = workspaceFilterResult.repClaimedTodayBatch?.batchId || null;
  const todayActiveBatchIdsKey = useMemo(
    () => todayActiveBatches.map((b) => b.batchId).join(','),
    [todayActiveBatches]
  );

  // Lazy-load full historical `daily_stats` only when the Performance & Analytics sub-tab is opened
  const hasLoadedFullAnalyticsStatsRef = useRef<boolean>(false);
  useEffect(() => {
    if (activeWorkspaceView !== 'ANALYTICS' || hasLoadedFullAnalyticsStatsRef.current) {
      return;
    }
    hasLoadedFullAnalyticsStatsRef.current = true;
    let isMounted = true;
    void fetchDailyStatsFromFirestore().then((allStats) => {
      if (isMounted && allStats.length > 0) {
        setDailyStats(allStats);
      }
    });
    return () => {
      isMounted = false;
    };
  }, [activeWorkspaceView]);

  // Compute target `batch.leadIds` list for `Today's Batch / Fresh` pagination so we read
  // strictly the 50 lead IDs for the current page via `where(documentId(), 'in', chunkOf30)`.
  // Key strictly off batch IDs + date (NOT `combined.length`) so `arrayRemove(leadId)` and
  // ticking `remainingLeads` / `completedCallsCount` inside `batches` `onSnapshot` NEVER re-fetch 50 leads!
  const targetFreshLeadIdsRef = useRef<string[]>([]);
  const targetFreshLeadIdsKey = useMemo(() => {
    if (statusFilter !== 'FRESH') {
      targetFreshLeadIdsRef.current = [];
      return '';
    }
    const effectiveBatchFilter = isOwner
      ? activeBatchIdFilter && activeBatchIdFilter !== 'ALL'
        ? activeBatchIdFilter
        : null
      : repClaimedBatchId;

    const targetBatches = effectiveBatchFilter
      ? todayActiveBatches.filter((b) => b.batchId === effectiveBatchFilter)
      : isOwner
      ? todayActiveBatches
      : [];

    const combined: string[] = [];
    const seen = new Set<string>();
    const targetBatchIds: string[] = [];
    for (const b of targetBatches) {
      targetBatchIds.push(b.batchId);
      if (Array.isArray(b.leadIds)) {
        for (const id of b.leadIds) {
          if (id && !seen.has(id)) {
            seen.add(id);
            combined.push(id);
          }
        }
      }
    }
    targetFreshLeadIdsRef.current = combined;
    if (combined.length === 0) return '';
    return `${effectiveBatchFilter || 'ALL'}:${targetBatchIds.join(',')}:${todayIstDate}`;
  }, [
    statusFilter,
    isOwner,
    activeBatchIdFilter,
    repClaimedBatchId,
    todayActiveBatches,
    todayIstDate,
  ]);

  // Strict 50-Row Server-Side Cursor / `documentId()` Chunk Pagination
  const activeCursor = pageIndex > 0 ? cursorStack[pageIndex - 1] ?? null : null;

  useEffect(() => {
    let isMounted = true;
    const runPaginatedQuery = async () => {
      setIsLoadingLeads(true);
      try {
        const effectiveBatchFilter = isOwner
          ? activeBatchIdFilter && activeBatchIdFilter !== 'ALL'
            ? activeBatchIdFilter
            : null
          : repClaimedBatchId;

        const batchIdsList = todayActiveBatchIdsKey
          ? todayActiveBatchIdsKey.split(',').filter(Boolean)
          : [];

        // If Sales Rep hasn't claimed a morning batch yet and is on FRESH tab, only load their manual FRESH leads
        const isUnbatchedRepOnFresh =
          !isOwner && statusFilter === 'FRESH' && !effectiveBatchFilter;

        const pageResult = await fetchPaginatedLeadsPageFromFirestore({
          pageSize: CALLING_TABLE_PAGE_SIZE,
          pageIndex,
          lastVisibleDoc: activeCursor,
          statusFilter: isUnbatchedRepOnFresh ? 'ALL_LEADS' : statusFilter,
          activeBatchIdFilter: effectiveBatchFilter,
          allLeadsSourceFilter: isUnbatchedRepOnFresh
            ? 'MANUAL_ONLY'
            : allLeadsSourceFilter,
          todayActiveBatchIds: batchIdsList,
          batchLeadIds:
            !isUnbatchedRepOnFresh && statusFilter === 'FRESH'
              ? targetFreshLeadIdsRef.current
              : undefined,
          todayDate: todayIstDate,
        });

        if (!isMounted) return;
        const cleanPage = pageResult.leads.filter(
          (l) => !isLegacyMockOrSyntheticLead(l)
        );
        setLeads(cleanPage);
        setCurrentLastDoc(pageResult.lastVisibleDoc);
        setHasMoreLeads(pageResult.hasMore);
      } catch (err) {
        if (!isMounted) return;
        const msg = formatFirestoreActionErrorMessage(err, 'Load Leads');
        showErrorToast(msg);
      } finally {
        if (isMounted) {
          setIsLoadingLeads(false);
        }
      }
    };

    void runPaginatedQuery();
    return () => {
      isMounted = false;
    };
  }, [
    statusFilter,
    isOwner,
    activeBatchIdFilter,
    repClaimedBatchId,
    allLeadsSourceFilter,
    todayActiveBatchIdsKey,
    targetFreshLeadIdsKey,
    todayIstDate,
    pageIndex,
    activeCursor,
    leadsReloadToken,
    showErrorToast,
  ]);

  const handleNextPage = useCallback(() => {
    if (statusFilter === 'FRESH' && targetFreshLeadIdsRef.current.length > 0) {
      if ((pageIndex + 1) * CALLING_TABLE_PAGE_SIZE < targetFreshLeadIdsRef.current.length) {
        setPageIndex((prev) => prev + 1);
      }
      return;
    }
    const nextState = advanceCursorPageStackPure({
      pageIndex,
      cursorStack,
      nextCursor: currentLastDoc,
      hasMore: hasMoreLeads,
    });
    setCursorStack(nextState.nextCursorStack);
    setPageIndex(nextState.nextPageIndex);
  }, [statusFilter, pageIndex, cursorStack, currentLastDoc, hasMoreLeads]);

  const handlePrevPage = useCallback(() => {
    const prevState = retreatCursorPageStackPure({
      pageIndex,
      cursorStack,
    });
    setCursorStack(prevState.prevCursorStack);
    setPageIndex(prevState.prevPageIndex);
  }, [pageIndex, cursorStack]);

  // Rep options for Owner's Historical / Queue filter dropdown
  const repFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of authorizedUsers) {
      const roleUpper = String(u.role || '').toUpperCase();
      if (roleUpper === 'SALES' || roleUpper === 'LEAD_SALES') {
        map.set(u.email.toLowerCase().trim(), formatRepName(u.name));
      }
    }
    for (const l of leads) {
      if (l.assignedRepEmail) {
        const em = l.assignedRepEmail.toLowerCase().trim();
        if (!map.has(em)) {
          map.set(
            em,
            formatRepName(l.assignedRepName || l.assignedRepEmail)
          );
        }
      }
    }
    return Array.from(map.entries()).map(([email, name]) => ({ email, name }));
  }, [authorizedUsers, leads]);

  // Formatted showing counter capped at 50 rows per page
  const showingCounterLabel = useMemo(() => {
    if (isLoadingLeads) return 'Loading page...';
    const count = displayedLeads.length;
    if (count === 0) return 'Showing 0 leads';
    return `Page ${pageIndex + 1} · Showing ${count.toLocaleString()} lead${count === 1 ? '' : 's'}${hasMoreLeads ? ' (50/page)' : ''}`;
  }, [isLoadingLeads, displayedLeads.length, pageIndex, hasMoreLeads]);

  const handleSelectTab = useCallback(
    (nextTab: WorkspaceFilterTab) => {
      resetPagination();
      setStatusFilter(nextTab);
    },
    [resetPagination]
  );

  const handleSelectMetricStatusFilter = useCallback(
    (rawStatus: string) => {
      resetPagination();
      if (
        rawStatus === 'TO_CALL_TODAY' ||
        rawStatus === 'MISSED_TO_CALL' ||
        rawStatus === 'FRESH' ||
        rawStatus === 'ALL_LEADS' ||
        rawStatus === 'PROPOSAL_SHARED' ||
        rawStatus === 'FUTURE_REQUIREMENT' ||
        rawStatus === 'INTERESTED' ||
        rawStatus === 'CALLS_DIALED_TODAY' ||
        rawStatus === 'CLOSED_WON' ||
        rawStatus === 'DEAD_LEADS' ||
        rawStatus === 'DEAD_CLOSED_OUT'
      ) {
        setStatusFilter(rawStatus);
      } else {
        setStatusFilter('FRESH');
      }
    },
    [resetPagination]
  );

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#090B0E] text-slate-700 dark:text-slate-300 p-6">
        <div className="max-w-sm w-full rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#11141B] p-6 text-center text-sm">
          Please sign in through Solarithm Universe to access Reach.
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="zerodha-dashboard-layout"
      className="min-h-screen bg-slate-50 dark:bg-[#090B0E] text-slate-900 dark:text-slate-100 flex flex-col"
    >
      {/* 2. Strict Role-Based Header Isolation (`components/layout/Header.tsx`) */}
      <Header
        leads={leads}
        batches={batches}
        batchesCount={batches.length}
        teamTargets={teamTargets}
        dailyCallsCountOverride={isOwner ? undefined : salesMetrics.myCallsToday}
        onOpenExcelModal={() => setIsExcelModalOpen(true)}
        onOpenAddLeadModal={() => setIsAddModalOpen(true)}
        onWipeAllData={handleWipeAllData}
        onSelectiveImportWipeComplete={handleSelectiveImportWipeComplete}
        onRefresh={() => void handleManualRefresh()}
        isRefreshing={isRefreshingMetrics}
      />

      {/* 1. Minimal Workspace View Switcher & Global Date Range Filter Bar (`components/dashboard/WorkspaceNav.tsx`) */}
      <WorkspaceNav
        activeWorkspaceView={activeWorkspaceView}
        onChangeWorkspaceView={setActiveWorkspaceView}
        analyticsDatePreset={analyticsDatePreset}
        onChangeDatePreset={setAnalyticsDatePreset}
        customStartDate={customStartDate}
        onChangeCustomStartDate={setCustomStartDate}
        customEndDate={customEndDate}
        onChangeCustomEndDate={setCustomEndDate}
      />

      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-40 px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-[#161B26] border border-amber-400/40 text-white text-xs font-medium shadow-xl flex items-center gap-2"
        >
          <CheckCircle2 className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {errorToastMessage && (
        <div
          role="alert"
          data-testid="error-toast-banner"
          className="fixed bottom-16 right-5 z-50 px-3.5 py-2.5 rounded-xl bg-red-600 border border-red-400 text-white text-xs font-semibold shadow-xl flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-white shrink-0" />
          <span>{errorToastMessage}</span>
          <button
            type="button"
            onClick={() => setErrorToastMessage(null)}
            aria-label="Dismiss error toast"
            className="ml-1 p-0.5 rounded hover:bg-red-700 text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-3 sm:px-6 py-4 sm:py-5 space-y-4 sm:space-y-5">
        {cloudSyncError && (
          <div
            role="alert"
            data-testid="cloud-sync-error-banner"
            className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/40 text-red-700 dark:text-red-300 text-xs font-mono flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0 break-words">
                <div className="font-bold">
                  {cloudSyncError.formattedBanner}
                </div>
                <div className="text-[11px] opacity-90">
                  Operation: {cloudSyncError.operation} · {cloudSyncError.errorMessage}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => clearCloudSyncError()}
              aria-label="Dismiss Cloud Sync Error"
              className="p-1 rounded hover:bg-red-500/20 text-red-500 shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
        {activeWorkspaceView === 'ANALYTICS' ? (
          isOwner ? (
            <OwnerAnalyticsView
              leads={leads}
              dateFilter={analyticsDateFilter}
              dailyStats={dailyStats}
              universeUsers={universeUsers}
            />
          ) : (
            <SalesRepAnalyticsView
              leads={leads}
              currentUser={user}
              dateFilter={analyticsDateFilter}
              dailyStats={dailyStats}
            />
          )
        ) : (
          <>
            {/* 2. Adaptive Status Metric Strip (`components/dashboard/MetricCards.tsx`) */}
            <MetricCards
              isOwner={isOwner}
              ownerMetrics={ownerMetrics}
              salesMetrics={salesMetrics}
              activeStatusFilter={statusFilter}
              callsDatePreset={analyticsDatePreset}
              onSelectStatusFilter={handleSelectMetricStatusFilter}
            />

            {/* Phase 3: Automatic Equal Batch Division, Morning Rep Lock & 100% Hands-Free Daily Reset Engine */}
            <DailyBatchSelector
              currentUser={user}
              authorizedUsers={authorizedUsers}
              universeUsers={universeUsers}
              batches={batches}
              leads={leads}
              activeBatchIdFilter={activeBatchIdFilter}
              onSelectActiveBatchWorkspace={(bId) => {
                resetPagination();
                setActiveBatchIdFilter(bId);
                if (bId && statusFilter !== 'ALL_LEADS') {
                  setStatusFilter('FRESH');
                }
              }}
              onClaimBatch={handleClaimBatch}
              onReleaseBatch={handleReleaseBatch}
            />

            {/* 3. Consolidated Priority & Status Filter Tabs + Batch/Rep Filters + 50-Row Paginated Lead Calling Table */}
            <section aria-label="Calling Queue Section" className="space-y-3">
              <div className="flex flex-col gap-2.5">
                {/* Consolidated Status Filter Tabs (Full-Width Row — No Clipping) */}
                <div
                  data-testid="calling-status-filter-tabs"
                  className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible scrollbar-none whitespace-nowrap pb-1 sm:pb-0"
                >
                  {/* Priority Tab 0 (Far Left): 🔥 To-Call Today (Warm Follow-Ups Due Today) */}
                  <button
                    type="button"
                    data-testid="tab-to-call-today"
                    onClick={() => handleSelectTab('TO_CALL_TODAY')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors shrink-0 cursor-pointer ${
                      statusFilter === 'TO_CALL_TODAY'
                        ? 'bg-amber-500 text-slate-950 border-amber-500'
                        : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/35 hover:bg-amber-500/20'
                    }`}
                  >
                    <span>🔥 To-Call Today</span>
                    <span
                      data-testid="to-call-today-count-badge"
                      className={`px-1.5 py-0.2 rounded text-[10px] font-mono tabular-nums ${
                        statusFilter === 'TO_CALL_TODAY'
                          ? 'bg-slate-950/20 text-slate-950'
                          : 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                      }`}
                    >
                      {toCallTodayCount}
                    </span>
                  </button>

                  {/* Priority Tab 0.5: ⚠️ Missed to Call (Overdue Warm Follow-Ups from Yesterday or Earlier) */}
                  <button
                    type="button"
                    data-testid="tab-missed-to-call"
                    onClick={() => handleSelectTab('MISSED_TO_CALL')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors shrink-0 cursor-pointer ${
                      statusFilter === 'MISSED_TO_CALL'
                        ? 'bg-red-600 text-white border-red-600'
                        : 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/35 hover:bg-red-500/20'
                    }`}
                  >
                    <span>⚠️ Missed to Call</span>
                    <span
                      data-testid="missed-to-call-count-badge"
                      className={`px-1.5 py-0.2 rounded text-[10px] font-mono tabular-nums ${
                        statusFilter === 'MISSED_TO_CALL'
                          ? 'bg-white/20 text-white'
                          : 'bg-red-500/20 text-red-800 dark:text-red-200'
                      }`}
                    >
                      {missedToCallCount}
                    </span>
                  </button>

                  {/* Tab 1: Today's Batch / Fresh (Default active tab) */}
                  <button
                    type="button"
                    data-testid="tab-todays-batch-fresh"
                    onClick={() => handleSelectTab('FRESH')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors shrink-0 cursor-pointer ${
                      statusFilter === 'FRESH'
                        ? 'bg-[#D4AF37] text-black font-bold border border-[#D4AF37]'
                        : 'bg-white dark:bg-[#11141B] border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Today&apos;s Batch / Fresh
                  </button>

                  {/* Owner Master Lead Table Tab: All Leads & Attempt History */}
                  {isOwner && (
                    <button
                      type="button"
                      data-testid="tab-owner-all-leads"
                      onClick={() => handleSelectTab('ALL_LEADS')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors shrink-0 cursor-pointer ${
                        statusFilter === 'ALL_LEADS'
                          ? 'bg-[#D4AF37] text-black font-bold border border-[#D4AF37]'
                          : 'bg-white dark:bg-[#11141B] border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      All Leads &amp; Attempt History
                    </button>
                  )}

                  {/* Tab 2: Proposals Shared */}
                  <button
                    type="button"
                    data-testid="tab-proposals-shared"
                    onClick={() => handleSelectTab('PROPOSAL_SHARED')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors shrink-0 cursor-pointer ${
                      statusFilter === 'PROPOSAL_SHARED'
                        ? 'bg-[#D4AF37] text-black font-bold border border-[#D4AF37]'
                        : 'bg-white dark:bg-[#11141B] border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <span>Proposals Shared</span>
                    <span className={`px-1.5 py-0.2 rounded text-[10px] font-mono tabular-nums ${statusFilter === 'PROPOSAL_SHARED' ? 'bg-black/15 text-black' : 'bg-slate-100 dark:bg-white/10 text-slate-600 dark:text-slate-300'}`}>
                      {isOwner ? ownerMetrics.proposalsShared : salesMetrics.proposalsPendingFollowUp}
                    </span>
                  </button>

                  {/* Tab 3: Future Requirement */}
                  <button
                    type="button"
                    data-testid="tab-future-requirement"
                    onClick={() => handleSelectTab('FUTURE_REQUIREMENT')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors shrink-0 cursor-pointer ${
                      statusFilter === 'FUTURE_REQUIREMENT'
                        ? 'bg-[#D4AF37] text-black font-bold border border-[#D4AF37]'
                        : 'bg-white dark:bg-[#11141B] border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <span>Future Requirement</span>
                    <span className={`px-1.5 py-0.2 rounded text-[10px] font-mono tabular-nums ${statusFilter === 'FUTURE_REQUIREMENT' ? 'bg-black/15 text-black' : 'bg-slate-100 dark:bg-white/10 text-slate-600 dark:text-slate-300'}`}>
                      {isOwner ? ownerMetrics.futureRequirement : salesMetrics.futureRequirementsDue}
                    </span>
                  </button>

                  {/* Tab 4: Interested (Owner Queue) */}
                  <button
                    type="button"
                    data-testid="owner-interested-filter-btn"
                    onClick={() => handleSelectTab('INTERESTED')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors shrink-0 cursor-pointer ${
                      statusFilter === 'INTERESTED'
                        ? 'bg-[#E5B842] text-slate-950 border-[#E5B842]'
                        : 'bg-[#E5B842]/10 text-amber-700 dark:text-[#E5B842] border-[#E5B842]/40'
                    }`}
                  >
                    <span>Interested (Owner Queue)</span>
                    <span className={`px-1.5 py-0.2 rounded text-[10px] font-mono tabular-nums ${statusFilter === 'INTERESTED' ? 'bg-slate-950/15 text-slate-950' : 'bg-[#E5B842]/20 text-amber-800 dark:text-[#E5B842]'}`}>
                      {isOwner ? ownerMetrics.interestedOwnerQueue : (salesMetrics.interestedCount ?? 0)}
                    </span>
                  </button>

                  {/* Tab 5: Calls Dialed Today */}
                  <button
                    type="button"
                    data-testid="tab-calls-dialed-today"
                    onClick={() => handleSelectTab('CALLS_DIALED_TODAY')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors shrink-0 cursor-pointer ${
                      statusFilter === 'CALLS_DIALED_TODAY'
                        ? 'bg-[#D4AF37] text-black font-bold border border-[#D4AF37]'
                        : 'bg-white dark:bg-[#11141B] border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <span>Calls Dialed Today</span>
                    <span className={`px-1.5 py-0.2 rounded text-[10px] font-mono tabular-nums ${statusFilter === 'CALLS_DIALED_TODAY' ? 'bg-black/15 text-black' : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'}`}>
                      {isOwner ? ownerMetrics.callsDialedToday : salesMetrics.myCallsToday}
                    </span>
                  </button>

                  {/* Tab 6: Closed Won (Clients) */}
                  <button
                    type="button"
                    data-testid="tab-closed-won"
                    onClick={() => handleSelectTab('CLOSED_WON')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors shrink-0 cursor-pointer ${
                      statusFilter === 'CLOSED_WON'
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20'
                    }`}
                  >
                    <span>Closed Won (Clients)</span>
                    {isOwner && (
                      <span className={`px-1.5 py-0.2 rounded text-[10px] font-mono tabular-nums ${statusFilter === 'CLOSED_WON' ? 'bg-white/20 text-white' : 'bg-emerald-500/20 text-emerald-800 dark:text-emerald-200'}`}>
                        {ownerMetrics.closedWonClients}
                      </span>
                    )}
                  </button>

                  {/* Tab 7: Dead Leads */}
                  <button
                    type="button"
                    data-testid="tab-dead-leads"
                    onClick={() => handleSelectTab('DEAD_LEADS')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors shrink-0 cursor-pointer ${
                      statusFilter === 'DEAD_LEADS'
                        ? 'bg-[#D4AF37] text-black font-bold border border-[#D4AF37]'
                        : 'bg-white dark:bg-[#11141B] border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <span>Dead Leads</span>
                    {isOwner && (
                      <span className={`px-1.5 py-0.2 rounded text-[10px] font-mono tabular-nums ${statusFilter === 'DEAD_LEADS' ? 'bg-black/15 text-black' : 'bg-red-500/15 text-red-700 dark:text-red-300'}`}>
                        {ownerMetrics.deadLeads}
                      </span>
                    )}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 w-full justify-between">
                  <div className="flex flex-wrap items-center gap-2.5">
                  {/* Owner Compact Batch Selector for Today's Batch / Fresh or All Leads & Attempt History */}
                  {isOwner &&
                    (statusFilter === 'FRESH' || statusFilter === 'ALL_LEADS') && (
                    <select
                      aria-label="Filter Today's Batches"
                      data-testid="owner-today-batch-filter"
                      value={activeBatchIdFilter || 'ALL'}
                      onChange={(e) => {
                        resetPagination();
                        setActiveBatchIdFilter(
                          e.target.value === 'ALL' ? null : e.target.value
                        );
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#11141B] border border-slate-200 dark:border-white/10 text-xs font-mono text-slate-800 dark:text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="ALL">
                        {statusFilter === 'ALL_LEADS'
                          ? 'All Leads (All Batches & Pool)'
                          : "All Today's Batches"}
                      </option>
                      {todayActiveBatches.map((b) => {
                        const repLabel = b.claimedByName
                          ? formatRepName(b.claimedByName)
                          : 'Unclaimed';
                        return (
                          <option key={b.batchId} value={b.batchId}>
                            Batch #{b.batchNumber} - {repLabel}
                          </option>
                        );
                      })}
                    </select>
                  )}

                  {/* Owner Compact Sales Rep Selector for Historical / Follow-up / Master Tabs */}
                  {isOwner && statusFilter !== 'FRESH' && (
                    <select
                      aria-label="Filter by Sales Rep"
                      data-testid="owner-rep-filter-select"
                      value={selectedRepEmailFilter}
                      onChange={(e) => setSelectedRepEmailFilter(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#11141B] border border-slate-200 dark:border-white/10 text-xs font-mono text-slate-800 dark:text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="ALL">All Sales Reps</option>
                      {repFilterOptions.map((rep) => (
                        <option key={rep.email} value={rep.email}>
                          {rep.name}
                        </option>
                      ))}
                    </select>
                  )}

                  <span
                    data-testid="showing-leads-counter"
                    className="text-xs font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap"
                  >
                    {showingCounterLabel}
                  </span>
                  </div>

                  <div className="relative w-full sm:w-64">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      data-testid="workspace-search-input"
                      value={searchInput}
                      onChange={(e) => setSearchInput(e.target.value)}
                      placeholder="Search company, phone, city..."
                      className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-white dark:bg-[#11141B] border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
                    />
                    {searchInput && (
                      <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => {
                          setSearchInput('');
                          setSearchQuery('');
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Owner Database Recovery Sub-Filter Bar inside All Leads & Attempt History */}
              {isOwner && statusFilter === 'ALL_LEADS' && (
                <div
                  data-testid="all-leads-recovery-subfilter-bar"
                  className="flex items-center gap-1.5 flex-wrap pt-0.5"
                >
                  {(
                    [
                      { key: 'ALL', label: 'All Leads', count: null },
                      {
                        key: 'MANUAL_ONLY',
                        label: 'Manual Leads (+ Add Lead)',
                        count: manualLeadsRecoveryCounts.manualCount,
                      },
                      {
                        key: 'ORPHANED_MANUAL',
                        label: 'Unbatched / Orphaned Recovery',
                        count: manualLeadsRecoveryCounts.orphanedCount,
                      },
                    ] as {
                      key: AllLeadsSourceFilter;
                      label: string;
                      count: number | null;
                    }[]
                  ).map((pill) => {
                    const active = allLeadsSourceFilter === pill.key;
                    return (
                      <button
                        key={pill.key}
                        type="button"
                        data-testid={`all-leads-source-filter-${pill.key}`}
                        onClick={() => {
                          resetPagination();
                          setAllLeadsSourceFilter(pill.key);
                        }}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer flex items-center gap-1.5 ${
                          active
                            ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-800 dark:text-emerald-300 font-semibold'
                            : 'bg-white dark:bg-[#11141B] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-white/[0.04]'
                        }`}
                      >
                        <span>{pill.label}</span>
                        {pill.count !== null && (
                          <span className="px-1.5 py-0.2 rounded bg-slate-200/80 dark:bg-white/10 font-mono text-[10px] font-bold">
                            {pill.count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Compact Sub-Filter Pills inside the Interested (Owner Queue) tab */}
              {statusFilter === 'INTERESTED' && (
                <div
                  data-testid="interested-subfilter-bar"
                  className="flex items-center gap-1.5 flex-wrap pt-0.5"
                >
                  {(
                    [
                      { key: 'ALL', label: 'All Interested' },
                      { key: 'NEW_HANDOVER', label: 'New Handover' },
                      {
                        key: 'OWNER_RETRY',
                        label: "Owner Retry (Didn't Receive)",
                      },
                      {
                        key: 'QUOTE_NEGOTIATION',
                        label: 'Quote / Negotiation',
                      },
                    ] as { key: InterestedSubFilter; label: string }[]
                  ).map((pill) => {
                    const active = interestedSubFilter === pill.key;
                    return (
                      <button
                        key={pill.key}
                        type="button"
                        data-testid={`interested-subfilter-${pill.key}`}
                        onClick={() => setInterestedSubFilter(pill.key)}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#E5B842]/20 border-[#E5B842] text-amber-800 dark:text-[#E5B842] font-semibold'
                            : 'bg-white dark:bg-[#11141B] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-white/[0.04]'
                        }`}
                      >
                        {pill.label}
                      </button>
                    );
                  })}
                </div>
              )}

              <CallingTable
                leads={displayedLeads}
                currentUser={user}
                selectedLead={selectedLead}
                isLoading={isLoadingLeads}
                isSavingCallUpdate={isSavingCallUpdate}
                callUpdateError={callUpdateError}
                searchQuery={searchQuery}
                emptyStateMessage={workspaceFilterResult.emptyStateMessage}
                serverPagination={{
                  pageNumber: pageIndex + 1,
                  pageSize: CALLING_TABLE_PAGE_SIZE,
                  hasPrevPage: pageIndex > 0,
                  hasNextPage: hasMoreLeads,
                  onPrevPage: handlePrevPage,
                  onNextPage: handleNextPage,
                }}
                onClearCallUpdateError={() => setCallUpdateError(null)}
                onSelectLead={(lead) => {
                  setCallUpdateError(null);
                  setSelectedLead(lead);
                }}
                onUpdateCompanyName={handleUpdateCompanyName}
                onSaveCallUpdate={handleSaveCallUpdate}
              />
            </section>
          </>
        )}
      </main>

      {/* Single Lead Modal available to both Sales Reps and Owners */}
      <AddLeadModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        existingLeads={leads}
        batches={batches}
        onCreateLead={handleCreateSingleLead}
        onOpenExistingLeadInDrawer={handleOpenExistingLeadInDrawer}
        isOwnerTier={isOwner}
        currentUser={user}
      />

      {/* Owner-Only Bulk Excel/CSV Ingestion Modal */}
      {isOwner && (
        <ExcelUploadModal
          isOpen={isExcelModalOpen}
          onClose={() => setIsExcelModalOpen(false)}
          existingLeads={leads}
          universeUsers={universeUsers}
          currentUser={user}
          onCommitIngestion={handleCommitExcelIngestion}
        />
      )}
    </div>
  );
}
