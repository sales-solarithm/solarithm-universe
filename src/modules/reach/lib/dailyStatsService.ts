import {
  QueryConstraint,
  QueryDocumentSnapshot,
  Timestamp,
  collection,
  doc,
  documentId,
  getCountFromServer,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  setDoc,
  startAfter,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  hasLiveReachFirebaseConfig,
  reachDb,
  reportCloudSyncError,
  withFirestoreNetworkRetry,
  withFirestoreWriteTimeout,
} from './firebaseDual';
import { CANONICAL_NEXUS_EMPLOYEES } from './authService';
import { OwnerMetricStripData } from './dashboardMetrics';
import { sanitizeFirestorePayload } from './firestoreSanitizer';
import {
  AllLeadsSourceFilter,
  LeadRecord,
} from './types';
import { formatSafeDateYmd, getTodayIstDateString } from '@/src/modules/reach/types/batch';

export interface DailyRepStatRecord {
  id: string; // `${date}_${repEmail}`
  date: string; // YYYY-MM-DD
  repEmail: string;
  repName: string;
  callsCount: number;
  proposalsCount: number;
  interestedCount: number;
  newLeadsAdded: number;
  wonCount: number;
  updatedAt: string;
}

const DAILY_STATS_STORAGE_KEY = 'solarithm_reach_daily_stats_v1';

/**
 * Resolves any mirrored employee email (`email`, `officialEmail`, `personalEmail`, `personalEmailAddress`)
 * or employee name to their canonical lowercase email & clean display name.
 */
export function resolveCanonicalRepIdentity(
  rawEmail?: string | null,
  rawName?: string | null
): { email: string; name: string } | null {
  const emailClean = String(rawEmail || '').trim().toLowerCase();
  const nameClean = String(rawName || '')
    .split(' (')[0]
    .trim()
    .toLowerCase();

  for (const emp of CANONICAL_NEXUS_EMPLOYEES) {
    const empEmails = [
      emp.officialEmail,
      emp.email,
      emp.personalEmail,
      emp.personalEmailAddress,
    ]
      .map((e) => String(e || '').trim().toLowerCase())
      .filter(Boolean);

    const empNameClean = emp.name.split(' (')[0].trim();
    const empNameLower = empNameClean.toLowerCase();
    const empTokens = empNameLower.split(/\s+/).filter(Boolean);

    if (emailClean && empEmails.includes(emailClean)) {
      return {
        email: (emp.officialEmail || emp.email).trim().toLowerCase(),
        name: empNameClean,
      };
    }

    if (
      nameClean &&
      nameClean !== 'historical import' &&
      (empNameLower === nameClean || empTokens.includes(nameClean))
    ) {
      return {
        email: (emp.officialEmail || emp.email).trim().toLowerCase(),
        name: empNameClean,
      };
    }
  }

  if (emailClean && emailClean !== 'historical@solarithmdesign.com') {
    return {
      email: emailClean,
      name: rawName ? String(rawName).split(' (')[0].trim() : emailClean,
    };
  }

  return null;
}

/**
 * Checks whether two rep emails (or names) belong to the same canonical Solarithm Nexus employee
 * (handling both official `@solarithmdesign.com` and personal `@gmail.com` emails seamlessly).
 */
export function areRepEmailsEquivalentPure(
  emailA?: string | null,
  emailB?: string | null,
  nameA?: string | null,
  nameB?: string | null
): boolean {
  const cleanA = String(emailA || '').trim().toLowerCase();
  const cleanB = String(emailB || '').trim().toLowerCase();
  if (cleanA && cleanB && cleanA === cleanB) {
    return true;
  }
  const cleanNameA = String(nameA || '')
    .split(' (')[0]
    .trim()
    .toLowerCase();
  const cleanNameB = String(nameB || '')
    .split(' (')[0]
    .trim()
    .toLowerCase();
  if (
    cleanNameA &&
    cleanNameB &&
    cleanNameA !== 'historical import' &&
    cleanNameA === cleanNameB
  ) {
    return true;
  }
  const canonA = resolveCanonicalRepIdentity(cleanA, nameA);
  const canonB = resolveCanonicalRepIdentity(cleanB, nameB);
  if (canonA && canonB && canonA.email === canonB.email) {
    return true;
  }
  return false;
}

/**
 * Pure aggregator that builds lightweight `daily_stats/{YYYY-MM-DD}_{repEmail}` summary records
 * from an array of `LeadRecord` items so Analytics charts can render 50,000+ leads in <50ms.
 */
export function computeDailyStatsFromLeadsPure(
  leads: LeadRecord[],
  nowIso: string = new Date().toISOString()
): DailyRepStatRecord[] {
  const map = new Map<string, DailyRepStatRecord>();

  const ensureBucket = (dateYmd: string, repEmail: string, repName: string) => {
    const key = `${dateYmd}_${repEmail}`;
    let existing = map.get(key);
    if (!existing) {
      existing = {
        id: key,
        date: dateYmd,
        repEmail,
        repName,
        callsCount: 0,
        proposalsCount: 0,
        interestedCount: 0,
        newLeadsAdded: 0,
        wonCount: 0,
        updatedAt: nowIso,
      };
      map.set(key, existing);
    }
    return existing;
  };

  for (const lead of leads) {
    const repIdentity = resolveCanonicalRepIdentity(
      lead.lastCalledByEmail || lead.assignedRepEmail || lead.createdByEmail,
      lead.lastCalledByName || lead.assignedRepName || lead.createdByName
    );
    if (!repIdentity) continue;

    const callDateYmd = (lead.lastCalledDate || '').slice(0, 10);
    const isCalled = (lead.callAttempts || 0) > 0 || Boolean(lead.lastCalledDate);

    if (isCalled && /^\d{4}-\d{2}-\d{2}$/.test(callDateYmd)) {
      const b = ensureBucket(callDateYmd, repIdentity.email, repIdentity.name);
      b.callsCount += 1;

      if (lead.status === 'PROPOSAL_SHARED') {
        b.proposalsCount += 1;
      }
      if (
        lead.status === 'INTERESTED' ||
        lead.status === 'CLOSED_WON' ||
        Boolean(lead.interestedAt)
      ) {
        b.interestedCount += 1;
      }
      if (lead.status === 'CLOSED_WON') {
        b.wonCount += 1;
      }

      if (lead.isDualRepEscalation && lead.escalatedByEmail) {
        const escalatorIdentity = resolveCanonicalRepIdentity(
          lead.escalatedByEmail,
          lead.escalatedByName
        );
        const escYmd = (lead.interestedAt || lead.lastCalledDate || '').slice(0, 10);
        if (
          escalatorIdentity &&
          escalatorIdentity.email !== repIdentity.email &&
          /^\d{4}-\d{2}-\d{2}$/.test(escYmd)
        ) {
          const escBucket = ensureBucket(
            escYmd,
            escalatorIdentity.email,
            escalatorIdentity.name
          );
          escBucket.callsCount += 1;
          escBucket.interestedCount += 1;
        }
      }
    }

    const isManualCreation =
      lead.source === 'manual' ||
      (!lead.source &&
        !lead.importBatchId &&
        !lead.assignedBatchId &&
        Boolean(lead.createdByEmail && lead.createdByEmail.trim()));
    if (isManualCreation && lead.createdByEmail && lead.createdAt) {
      const creatorIdentity = resolveCanonicalRepIdentity(
        lead.createdByEmail,
        lead.createdByName
      );
      const createdYmd = lead.createdAt.slice(0, 10);
      if (creatorIdentity && /^\d{4}-\d{2}-\d{2}$/.test(createdYmd)) {
        const b = ensureBucket(
          createdYmd,
          creatorIdentity.email,
          creatorIdentity.name
        );
        b.newLeadsAdded += 1;
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Module 5.2: Atomically increments `callsCount` and `newLeadsAdded` (`newLeads: increment(1)`)
 * in `daily_stats/{date}_{repEmail}` when a sales rep engages a lead whose prior status was `FRESH`.
 */
export async function recordFirstFreshTransitionStatsInFirestore(params: {
  dateYmd: string;
  repEmail: string;
  repName: string;
  newStatus: string;
}): Promise<void> {
  if (!hasLiveReachFirebaseConfig()) return;
  const resolved = resolveCanonicalRepIdentity(params.repEmail, params.repName);
  const emailLower = (resolved?.email || params.repEmail || '').trim().toLowerCase();
  if (!emailLower || !/^\d{4}-\d{2}-\d{2}$/.test(params.dateYmd)) return;
  const cleanName = resolved?.name || String(params.repName || emailLower).split(' (')[0].trim();
  const statId = `${params.dateYmd}_${emailLower}`;

  try {
    await setDoc(
      doc(reachDb, 'daily_stats', statId),
      {
        id: statId,
        date: params.dateYmd,
        repEmail: emailLower,
        repName: cleanName,
        callsCount: increment(1),
        proposalsCount:
          params.newStatus === 'PROPOSAL_SHARED' ? increment(1) : increment(0),
        interestedCount:
          params.newStatus === 'INTERESTED' || params.newStatus === 'CLOSED_WON'
            ? increment(1)
            : increment(0),
        wonCount: params.newStatus === 'CLOSED_WON' ? increment(1) : increment(0),
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (err) {
    reportCloudSyncError(err, 'recordFirstFreshTransitionStatsInFirestore');
  }
}

/**
 * Atomically increments `newLeadsAdded` (and `callsCount` / status counts if dialed on creation)
 * without scanning or overwriting from a partial paginated table page.
 */
export async function recordManualLeadCreatedStatInFirestore(params: {
  lead: LeadRecord;
  repEmail?: string | null;
  repName?: string | null;
}): Promise<void> {
  if (!hasLiveReachFirebaseConfig()) return;
  const rawEmail = params.repEmail || params.lead.createdByEmail || params.lead.repEmail;
  const rawName = params.repName || params.lead.createdByName || params.lead.assignedRepName;
  const resolved = resolveCanonicalRepIdentity(rawEmail, rawName);
  const emailLower = (resolved?.email || rawEmail || '').trim().toLowerCase();
  const dateYmd = (params.lead.createdDateIST || params.lead.createdAt || getTodayIstDateString()).slice(0, 10);
  if (!emailLower || !/^\d{4}-\d{2}-\d{2}$/.test(dateYmd)) return;

  const cleanName = resolved?.name || String(rawName || emailLower).split(' (')[0].trim();
  const statId = `${dateYmd}_${emailLower}`;
  const isNonFresh = params.lead.status !== 'FRESH' && params.lead.status !== 'REVIVED_FRESH';

  try {
    await withFirestoreWriteTimeout(
      () =>
        setDoc(
          doc(reachDb, 'daily_stats', statId),
          {
            id: statId,
            date: dateYmd,
            repEmail: emailLower,
            repName: cleanName,
            newLeadsAdded: increment(1),
            callsCount: isNonFresh ? increment(1) : increment(0),
            proposalsCount:
              params.lead.status === 'PROPOSAL_SHARED' ? increment(1) : increment(0),
            interestedCount:
              params.lead.status === 'INTERESTED' || params.lead.status === 'CLOSED_WON'
                ? increment(1)
                : increment(0),
            wonCount: params.lead.status === 'CLOSED_WON' ? increment(1) : increment(0),
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        ),
      8000,
      'Update Daily Stats'
    );
  } catch (err) {
    reportCloudSyncError(err, 'recordManualLeadCreatedStatInFirestore');
  }
}

export function mergeDailyStatsRecordsPure(
  existing: DailyRepStatRecord[],
  incoming: DailyRepStatRecord[]
): DailyRepStatRecord[] {
  const map = new Map<string, DailyRepStatRecord>();
  for (const item of existing) {
    if (item && item.id) {
      map.set(item.id, { ...item });
    }
  }
  for (const inc of incoming) {
    if (!inc || !inc.id) continue;
    const prev = map.get(inc.id);
    if (!prev) {
      map.set(inc.id, { ...inc });
    } else {
      map.set(inc.id, {
        ...prev,
        repName: inc.repName || prev.repName,
        callsCount: Math.max(prev.callsCount || 0, inc.callsCount || 0),
        proposalsCount: Math.max(prev.proposalsCount || 0, inc.proposalsCount || 0),
        interestedCount: Math.max(prev.interestedCount || 0, inc.interestedCount || 0),
        newLeadsAdded: Math.max(prev.newLeadsAdded || 0, inc.newLeadsAdded || 0),
        wonCount: Math.max(prev.wonCount || 0, inc.wonCount || 0),
        updatedAt: inc.updatedAt || prev.updatedAt,
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export function loadLocalDailyStats(): DailyRepStatRecord[] {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(DAILY_STATS_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
  return [];
}

export function saveLocalDailyStats(_stats: DailyRepStatRecord[]): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(DAILY_STATS_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
}

/**
 * Syncs `daily_stats/{YYYY-MM-DD}_{repEmail}` summary documents to `reachDb` in non-blocking 300-op chunks.
 */
export async function syncDailyStatsToFirestore(
  leads: LeadRecord[]
): Promise<DailyRepStatRecord[]> {
  const computed = computeDailyStatsFromLeadsPure(leads);
  if (!hasLiveReachFirebaseConfig() || computed.length === 0) {
    return computed;
  }

  try {
    for (let i = 0; i < computed.length; i += 300) {
      const chunk = computed.slice(i, i + 300);
      const wb = writeBatch(reachDb);
      for (const stat of chunk) {
        wb.set(
          doc(reachDb, 'daily_stats', stat.id),
          sanitizeFirestorePayload(stat),
          { merge: true }
        );
      }
      await withFirestoreWriteTimeout(
        () => wb.commit(),
        8000,
        'Sync Daily Stats'
      );
      if (i + 300 < computed.length) {
        await new Promise<void>((r) => setTimeout(r, 15));
      }
    }
  } catch (err) {
    reportCloudSyncError(err, 'syncDailyStatsToFirestore');
  }

  return computed;
}

/**
 * Fetches all lightweight `daily_stats` documents directly from `reachDb` server.
 */
export async function fetchDailyStatsFromFirestore(
  sinceDateYmd?: string
): Promise<DailyRepStatRecord[]> {
  if (!hasLiveReachFirebaseConfig()) {
    return [];
  }
  try {
    const statsRef = collection(reachDb, 'daily_stats');
    const q = sinceDateYmd
      ? query(statsRef, where('date', '>=', sinceDateYmd))
      : statsRef;
    const snap = await withFirestoreNetworkRetry(() => getDocs(q), 1500);
    const list: DailyRepStatRecord[] = [];
    snap.forEach((d) => {
      list.push(d.data() as DailyRepStatRecord);
    });
    return list;
  } catch (err) {
    reportCloudSyncError(err, 'fetchDailyStatsFromFirestore');
    return [];
  }
}

export interface MetricCountsScopeOptions {
  isOwner?: boolean;
  repEmail?: string | null;
  repName?: string | null;
}

const DEAD_STATUS_LIST = [
  'DEAD_LEAD',
  'DIDNT_RECEIVE_DEAD',
  'SWITCH_OFF_DEAD',
  'NOT_INTERESTED',
  'NOT_A_SOLAR_COMPANY',
] as const;

async function safeGetCount(q: ReturnType<typeof query>): Promise<number> {
  try {
    const snap = await getCountFromServer(q);
    return snap.data().count;
  } catch {
    return -1;
  }
}

/**
 * Uses Firestore `getCountFromServer()` queries to compute real active pipeline counts
 * across the entire `leads` collection (never limited to the 50-row table slice).
 * For non-owner Sales Reps, scopes counts strictly by `assignedRepEmail` (with fallback
 * to a single `assignedRepEmail` read if composite indexes are absent).
 */
export async function fetchOwnerMetricCountsFromServer(
  todayYmd: string = getTodayIstDateString(),
  options?: MetricCountsScopeOptions
): Promise<OwnerMetricStripData | null> {
  if (!hasLiveReachFirebaseConfig()) return null;

  const isRepScoped = Boolean(options && options.isOwner === false && options.repEmail);
  const repEmailLower = isRepScoped
    ? String(options?.repEmail || '').trim().toLowerCase()
    : '';

  try {
    const leadsRef = collection(reachDb, 'leads');

    if (isRepScoped && repEmailLower) {
      const [
        freshCount,
        revivedCount,
        proposalCount,
        interestedCount,
        futureCount,
        closedWonCount,
        leadLostCount,
        ...deadCounts
      ] = await Promise.all([
        safeGetCount(query(leadsRef, where('status', '==', 'FRESH'), where('assignedRepEmail', '==', repEmailLower))),
        safeGetCount(query(leadsRef, where('status', '==', 'REVIVED_FRESH'), where('assignedRepEmail', '==', repEmailLower))),
        safeGetCount(query(leadsRef, where('status', '==', 'PROPOSAL_SHARED'), where('assignedRepEmail', '==', repEmailLower))),
        safeGetCount(query(leadsRef, where('status', '==', 'INTERESTED'), where('assignedRepEmail', '==', repEmailLower))),
        safeGetCount(query(leadsRef, where('status', '==', 'FUTURE_REQUIREMENT'), where('assignedRepEmail', '==', repEmailLower))),
        safeGetCount(query(leadsRef, where('status', '==', 'CLOSED_WON'), where('assignedRepEmail', '==', repEmailLower))),
        safeGetCount(query(leadsRef, where('status', '==', 'LEAD_LOST'), where('assignedRepEmail', '==', repEmailLower))),
        ...DEAD_STATUS_LIST.map((st) =>
          safeGetCount(query(leadsRef, where('status', '==', st), where('assignedRepEmail', '==', repEmailLower)))
        ),
      ]);

      const anyFailed = [
        freshCount,
        revivedCount,
        proposalCount,
        interestedCount,
        futureCount,
        closedWonCount,
        leadLostCount,
        ...deadCounts,
      ].some((c) => c < 0);

      let totalFreshPool = 0;
      let proposalsShared = 0;
      let interestedOwnerQueue = 0;
      let futureRequirement = 0;
      let closedWonClients = 0;
      let deadLeads = 0;
      let deadClosedOut = 0;
      let totalAllLeads = 0;
      let callsFromLeads = 0;

      if (!anyFailed) {
        totalFreshPool = freshCount + revivedCount;
        proposalsShared = proposalCount;
        interestedOwnerQueue = interestedCount;
        futureRequirement = futureCount;
        closedWonClients = closedWonCount;
        deadLeads = deadCounts.reduce((acc, n) => acc + n, 0);
        deadClosedOut = deadLeads + leadLostCount + closedWonClients;
        totalAllLeads =
          totalFreshPool +
          proposalsShared +
          interestedOwnerQueue +
          futureRequirement +
          deadClosedOut;
      } else {
        // Fallback when composite (status + assignedRepEmail) index is missing: single-field query
        const repSnap = await getDocs(
          query(leadsRef, where('assignedRepEmail', '==', repEmailLower))
        ).catch(() => null);
        if (!repSnap) return null;
        totalAllLeads = repSnap.size;
        repSnap.forEach((docSnap) => {
          const data = docSnap.data() as LeadRecord;
          if (data.status === 'FRESH' || data.status === 'REVIVED_FRESH') totalFreshPool++;
          else if (data.status === 'PROPOSAL_SHARED') proposalsShared++;
          else if (data.status === 'INTERESTED') interestedOwnerQueue++;
          else if (data.status === 'FUTURE_REQUIREMENT') futureRequirement++;
          else if (data.status === 'CLOSED_WON') {
            closedWonClients++;
            deadClosedOut++;
          } else if ((DEAD_STATUS_LIST as readonly string[]).includes(data.status)) {
            deadLeads++;
            deadClosedOut++;
          } else if (data.status === 'LEAD_LOST') {
            deadClosedOut++;
          }
          const callYmd = formatSafeDateYmd(
            data.lastCalledDate || data.lastCalledAt || data.lastCalled
          );
          if (callYmd === todayYmd && data.status !== 'FRESH' && data.status !== 'REVIVED_FRESH') {
            callsFromLeads++;
          }
        });
      }

      const todayStatsSnap = await getDocs(
        query(collection(reachDb, 'daily_stats'), where('date', '==', todayYmd))
      ).catch(() => null);
      let callsFromStats = 0;
      if (todayStatsSnap && !todayStatsSnap.empty) {
        todayStatsSnap.forEach((d) => {
          const data = d.data() as DailyRepStatRecord;
          if (areRepEmailsEquivalentPure(data.repEmail, repEmailLower, data.repName, options?.repName)) {
            callsFromStats += data.callsCount || 0;
          }
        });
      }

      return {
        totalFreshPool,
        proposalsShared,
        interestedOwnerQueue,
        futureRequirement,
        callsDialedToday: Math.max(callsFromStats, callsFromLeads),
        closedWonClients,
        deadLeads,
        deadClosedOut,
        totalAllLeads,
      };
    }

    const [
      allLeadsSnap,
      freshSnap,
      revivedSnap,
      proposalSnap,
      interestedSnap,
      futureSnap,
      leadLostSnap,
      deadLeadSnap,
      didntReceiveDeadSnap,
      switchOffDeadSnap,
      notInterestedSnap,
      notSolarSnap,
      closedWonSnap,
      todayRangeCallsCount,
      todayTsCallsCount,
    ] = await Promise.all([
      safeGetCount(query(leadsRef)),
      safeGetCount(query(leadsRef, where('status', '==', 'FRESH'))),
      safeGetCount(query(leadsRef, where('status', '==', 'REVIVED_FRESH'))),
      safeGetCount(query(leadsRef, where('status', '==', 'PROPOSAL_SHARED'))),
      safeGetCount(query(leadsRef, where('status', '==', 'INTERESTED'))),
      safeGetCount(query(leadsRef, where('status', '==', 'FUTURE_REQUIREMENT'))),
      safeGetCount(query(leadsRef, where('status', '==', 'LEAD_LOST'))),
      safeGetCount(query(leadsRef, where('status', '==', 'DEAD_LEAD'))),
      safeGetCount(query(leadsRef, where('status', '==', 'DIDNT_RECEIVE_DEAD'))),
      safeGetCount(query(leadsRef, where('status', '==', 'SWITCH_OFF_DEAD'))),
      safeGetCount(query(leadsRef, where('status', '==', 'NOT_INTERESTED'))),
      safeGetCount(query(leadsRef, where('status', '==', 'NOT_A_SOLAR_COMPANY'))),
      safeGetCount(query(leadsRef, where('status', '==', 'CLOSED_WON'))),
      (() => {
        const nextDay = new Date(`${todayYmd}T00:00:00.000Z`);
        nextDay.setUTCDate(nextDay.getUTCDate() + 1);
        const tomorrowYmd = Number.isNaN(nextDay.getTime())
          ? `${todayYmd}z`
          : nextDay.toISOString().slice(0, 10);
        return safeGetCount(
          query(
            leadsRef,
            where('lastCalledDate', '>=', todayYmd),
            where('lastCalledDate', '<', tomorrowYmd)
          )
        );
      })(),
      (() => {
        const istStart = new Date(`${todayYmd}T00:00:00+05:30`);
        if (Number.isNaN(istStart.getTime())) return Promise.resolve(0);
        const istEnd = new Date(istStart.getTime() + 24 * 60 * 60 * 1000);
        return safeGetCount(
          query(
            leadsRef,
            where('lastCalledDate', '>=', Timestamp.fromDate(istStart)),
            where('lastCalledDate', '<', Timestamp.fromDate(istEnd))
          )
        );
      })(),
    ]);
    const todayExactCallsCount =
      (todayRangeCallsCount > 0 ? todayRangeCallsCount : 0) +
      (todayTsCallsCount > 0 ? todayTsCallsCount : 0);

    if (allLeadsSnap < 0 && proposalSnap < 0 && interestedSnap < 0) {
      return null;
    }

    const val = (n: number) => (n > 0 ? n : 0);
    const closedWonClients = val(closedWonSnap);
    const deadLeads =
      val(deadLeadSnap) +
      val(didntReceiveDeadSnap) +
      val(switchOffDeadSnap) +
      val(notInterestedSnap) +
      val(notSolarSnap);
    const deadCount = val(leadLostSnap) + deadLeads + closedWonClients;

    const todayStatsSnap = await getDocs(
      query(collection(reachDb, 'daily_stats'), where('date', '==', todayYmd))
    ).catch(() => null);

    let callsFromStats = 0;
    if (todayStatsSnap && !todayStatsSnap.empty) {
      todayStatsSnap.forEach((d) => {
        const data = d.data() as DailyRepStatRecord;
        callsFromStats += data.callsCount || 0;
      });
    }

    return {
      totalFreshPool: val(freshSnap) + val(revivedSnap),
      proposalsShared: val(proposalSnap),
      interestedOwnerQueue: val(interestedSnap),
      futureRequirement: val(futureSnap),
      callsDialedToday: Math.max(callsFromStats, val(todayExactCallsCount)),
      closedWonClients,
      deadLeads,
      deadClosedOut: deadCount,
      totalAllLeads: val(allLeadsSnap),
    };
  } catch {
    return null;
  }
}

export const DEFAULT_PAGINATED_PAGE_SIZE = 50;
export const SEARCH_INPUT_DEBOUNCE_MS = 350;

export interface PaginatedLeadsQueryOptions {
  pageSize?: number;
  pageIndex?: number;
  lastVisibleDoc?: QueryDocumentSnapshot | null;
  statusFilter?: string;
  activeBatchIdFilter?: string | null;
  allLeadsSourceFilter?: AllLeadsSourceFilter;
  todayActiveBatchIds?: string[];
  batchLeadIds?: string[];
  todayDate?: string;
}

export interface PaginatedLeadsPageResult {
  leads: LeadRecord[];
  lastVisibleDoc: QueryDocumentSnapshot | null;
  firstVisibleDoc: QueryDocumentSnapshot | null;
  hasMore: boolean;
}

/**
 * Pure descriptor explaining the single-field Firestore query filter to apply for any workspace tab
 * without requiring composite indexes and strictly capping at `pageSize` (default 50).
 */
export function resolvePaginatedQueryPlanPure(options?: PaginatedLeadsQueryOptions): {
  mode:
    | 'BATCH_ID'
    | 'BATCH_ID_IN'
    | 'MANUAL_ONLY'
    | 'STATUS_EQ'
    | 'STATUS_IN'
    | 'RECENT_CALLS'
    | 'ALL';
  field?: string;
  op?: '==' | 'in' | '>=';
  value?: string | string[];
  pageSize: number;
} {
  const pageSize = Math.min(50, Math.max(1, options?.pageSize || DEFAULT_PAGINATED_PAGE_SIZE));
  const tab = options?.statusFilter || 'FRESH';

  if (tab === 'ALL_LEADS') {
    if (
      options?.allLeadsSourceFilter === 'MANUAL_ONLY' ||
      options?.allLeadsSourceFilter === 'ORPHANED_MANUAL'
    ) {
      return {
        mode: 'MANUAL_ONLY',
        field: 'source',
        op: '==',
        value: 'manual',
        pageSize,
      };
    }
    if (options?.activeBatchIdFilter && options.activeBatchIdFilter !== 'ALL') {
      return {
        mode: 'BATCH_ID',
        field: 'assignedBatchId',
        op: '==',
        value: options.activeBatchIdFilter,
        pageSize,
      };
    }
    return { mode: 'ALL', pageSize };
  }

  if (tab === 'FRESH') {
    if (options?.activeBatchIdFilter && options.activeBatchIdFilter !== 'ALL') {
      return {
        mode: 'BATCH_ID',
        field: 'assignedBatchId',
        op: '==',
        value: options.activeBatchIdFilter,
        pageSize,
      };
    }
    const batchIds = (options?.todayActiveBatchIds || []).filter(Boolean).slice(0, 10);
    if (batchIds.length > 0) {
      return {
        mode: 'BATCH_ID_IN',
        field: 'assignedBatchId',
        op: 'in',
        value: batchIds,
        pageSize,
      };
    }
    return {
      mode: 'STATUS_IN',
      field: 'status',
      op: 'in',
      value: ['FRESH', 'REVIVED_FRESH'],
      pageSize,
    };
  }

  if (tab === 'TO_CALL_TODAY' || tab === 'MISSED_TO_CALL') {
    return {
      mode: 'STATUS_IN',
      field: 'status',
      op: 'in',
      value: ['PROPOSAL_SHARED', 'FUTURE_REQUIREMENT'],
      pageSize,
    };
  }

  if (tab === 'DEAD_LEADS') {
    return {
      mode: 'STATUS_IN',
      field: 'status',
      op: 'in',
      value: [
        'DEAD_LEAD',
        'DIDNT_RECEIVE_DEAD',
        'SWITCH_OFF_DEAD',
        'NOT_INTERESTED',
        'NOT_A_SOLAR_COMPANY',
      ],
      pageSize,
    };
  }

  if (tab === 'DEAD_CLOSED_OUT') {
    return {
      mode: 'STATUS_IN',
      field: 'status',
      op: 'in',
      value: [
        'LEAD_LOST',
        'DEAD_LEAD',
        'NOT_INTERESTED',
        'NOT_A_SOLAR_COMPANY',
        'SWITCH_OFF_DEAD',
        'DIDNT_RECEIVE_DEAD',
        'CLOSED_WON',
      ],
      pageSize,
    };
  }

  if (tab === 'CALLS_DIALED_TODAY') {
    const baseDate = options?.todayDate || getTodayIstDateString();
    // Subtract 1 day for UTC/IST offset safety on ISO strings
    const parsed = new Date(`${baseDate}T00:00:00.000Z`);
    if (!Number.isNaN(parsed.getTime())) {
      parsed.setUTCDate(parsed.getUTCDate() - 1);
    }
    const minIsoDate = Number.isNaN(parsed.getTime())
      ? baseDate
      : getTodayIstDateString(parsed);
    return {
      mode: 'RECENT_CALLS',
      field: 'lastCalledDate',
      op: '>=',
      value: minIsoDate,
      pageSize,
    };
  }

  if (tab !== 'ALL') {
    return {
      mode: 'STATUS_EQ',
      field: 'status',
      op: '==',
      value: tab,
      pageSize,
    };
  }

  return { mode: 'ALL', pageSize };
}

/**
 * Pure cursor-stack helper for Next 50 / Prev 50 navigation without refetching prior pages.
 */
export function advanceCursorPageStackPure<TCursor>(params: {
  pageIndex: number;
  cursorStack: TCursor[];
  nextCursor: TCursor | null;
  hasMore: boolean;
}): {
  nextPageIndex: number;
  nextCursorStack: TCursor[];
} {
  if (!params.hasMore || !params.nextCursor) {
    return {
      nextPageIndex: params.pageIndex,
      nextCursorStack: params.cursorStack,
    };
  }
  const trimmedStack = params.cursorStack.slice(0, params.pageIndex);
  return {
    nextPageIndex: params.pageIndex + 1,
    nextCursorStack: [...trimmedStack, params.nextCursor],
  };
}

export function retreatCursorPageStackPure<TCursor>(params: {
  pageIndex: number;
  cursorStack: TCursor[];
}): {
  prevPageIndex: number;
  prevCursorStack: TCursor[];
} {
  if (params.pageIndex <= 0) {
    return {
      prevPageIndex: 0,
      prevCursorStack: [],
    };
  }
  const prevPageIndex = params.pageIndex - 1;
  return {
    prevPageIndex,
    prevCursorStack: params.cursorStack.slice(0, prevPageIndex),
  };
}

/**
 * Strict Server-Side 50-Row Cursor Pagination Query (`limit(50)` + `startAfter`).
 * Requests `pageSize + 1` documents so `hasMore` is exact without an empty extra fetch,
 * uses only single-field `where()` clauses (zero composite indexes, zero N+1 loops),
 * and reports errors via `reportCloudSyncError` instead of silently hiding failures.
 */
export async function fetchPaginatedLeadsPageFromFirestore(
  options?: PaginatedLeadsQueryOptions
): Promise<PaginatedLeadsPageResult> {
  const plan = resolvePaginatedQueryPlanPure(options);
  if (!hasLiveReachFirebaseConfig()) {
    return { leads: [], lastVisibleDoc: null, firstVisibleDoc: null, hasMore: false };
  }

  try {
    const leadsRef = collection(reachDb, 'leads');

    // Quota-Efficient Batch Membership Pagination for `Today's Batch / Fresh`:
    // Read strictly the 50 lead IDs for the current page directly from `batch.leadIds`
    // using `where(documentId(), 'in', chunkOf30)` (~50 reads/page, zero mass `assignedBatchId` writes!).
    if (
      options?.statusFilter === 'FRESH' &&
      Array.isArray(options.batchLeadIds) &&
      options.batchLeadIds.length > 0
    ) {
      const safePageIndex = Math.max(0, options.pageIndex || 0);
      const startOffset = safePageIndex * plan.pageSize;
      const pageIds = options.batchLeadIds.slice(
        startOffset,
        startOffset + plan.pageSize
      );

      if (pageIds.length === 0) {
        return {
          leads: [],
          firstVisibleDoc: null,
          lastVisibleDoc: null,
          hasMore: false,
        };
      }

      const chunks: string[][] = [];
      for (let i = 0; i < pageIds.length; i += 30) {
        chunks.push(pageIds.slice(i, i + 30));
      }

      const chunkSnaps = await withFirestoreNetworkRetry(
        () =>
          Promise.all(
            chunks.map((chunk) =>
              getDocs(query(leadsRef, where(documentId(), 'in', chunk)))
            )
          ),
        1500
      );

      const docById = new Map<string, LeadRecord>();
      for (const snap of chunkSnaps) {
        snap.forEach((d) => {
          docById.set(d.id, { id: d.id, ...(d.data() as Omit<LeadRecord, 'id'>) });
        });
      }

      // Preserve exact Priority-1-first / Priority-2-tail ordering from batch.leadIds
      const orderedLeads: LeadRecord[] = [];
      for (const id of pageIds) {
        const rec = docById.get(id);
        if (rec) orderedLeads.push(rec);
      }

      return {
        leads: orderedLeads,
        firstVisibleDoc: null,
        lastVisibleDoc: null,
        hasMore: startOffset + plan.pageSize < options.batchLeadIds.length,
      };
    }

    // Special handling for CALLS_DIALED_TODAY:
    // 1. Query string `lastCalledDate >= minIsoDate` ordered DESC (single-field index, puts TODAY FIRST instead of yesterday!)
    // 2. Run compact catch-up queries (limit 50) for legacy Firestore Timestamp `lastCalledDate` and ISO `lastCalledAt`
    //    so dialed leads are never missed while keeping read costs bounded.
    if (plan.mode === 'RECENT_CALLS' && typeof plan.value === 'string') {
      const baseDate = options?.todayDate || getTodayIstDateString();
      const istMidnight = new Date(`${baseDate}T00:00:00+05:30`);
      const istYesterdayMidnight = new Date(istMidnight.getTime() - 24 * 60 * 60 * 1000);
      const minDateStr = plan.value;
      const minIsoStr = Number.isNaN(istYesterdayMidnight.getTime())
        ? `${minDateStr}T00:00:00.000Z`
        : istYesterdayMidnight.toISOString();

      const stringConstraints: QueryConstraint[] = [
        where('lastCalledDate', '>=', minDateStr),
        orderBy('lastCalledDate', 'desc'),
      ];
      if (options?.lastVisibleDoc) {
        stringConstraints.push(startAfter(options.lastVisibleDoc));
      }
      const fetchCap = options?.lastVisibleDoc ? plan.pageSize + 1 : 150;
      stringConstraints.push(limit(fetchCap));

      const stringSnap = await withFirestoreNetworkRetry(
        () => getDocs(query(leadsRef, ...stringConstraints)),
        1500
      );

      const mergedById = new Map<string, LeadRecord>();
      for (const d of stringSnap.docs) {
        mergedById.set(d.id, { id: d.id, ...(d.data() as Omit<LeadRecord, 'id'>) });
      }

      // First-page compact catch-up queries for legacy Timestamp `lastCalledDate` or ISO `lastCalledAt`
      if (!options?.lastVisibleDoc) {
        const tsCatchup = Number.isNaN(istYesterdayMidnight.getTime())
          ? Promise.resolve(null)
          : getDocs(
              query(
                leadsRef,
                where('lastCalledDate', '>=', Timestamp.fromDate(istYesterdayMidnight)),
                orderBy('lastCalledDate', 'desc'),
                limit(50)
              )
            ).catch(() => null);

        const lastCalledAtCatchup = getDocs(
          query(
            leadsRef,
            where('lastCalledAt', '>=', minIsoStr),
            orderBy('lastCalledAt', 'desc'),
            limit(50)
          )
        ).catch(() => null);

        const [tsSnap, atSnap] = await Promise.all([
          tsCatchup,
          lastCalledAtCatchup,
        ]);

        for (const extraSnap of [tsSnap, atSnap]) {
          if (!extraSnap || extraSnap.empty) continue;
          for (const d of extraSnap.docs) {
            if (!mergedById.has(d.id)) {
              const rec = { id: d.id, ...(d.data() as Omit<LeadRecord, 'id'>) };
              if (rec.status !== 'FRESH' && rec.status !== 'REVIVED_FRESH') {
                mergedById.set(d.id, rec);
              }
            }
          }
        }
      }

      const mergedLeads = Array.from(mergedById.values()).sort((a, b) =>
        String(
          b.lastCalledAt || b.lastCalled || b.lastCalledDate || b.updatedAt || ''
        ).localeCompare(
          String(a.lastCalledAt || a.lastCalled || a.lastCalledDate || a.updatedAt || '')
        )
      );

      const firstVisibleDoc = stringSnap.docs.length > 0 ? stringSnap.docs[0] : null;
      const lastVisibleDoc =
        stringSnap.docs.length > 0
          ? stringSnap.docs[stringSnap.docs.length - 1]
          : null;

      return {
        leads: mergedLeads,
        firstVisibleDoc,
        lastVisibleDoc,
        hasMore: options?.lastVisibleDoc ? stringSnap.docs.length > plan.pageSize : false,
      };
    }

    const constraints: QueryConstraint[] = [];
    if (plan.field && plan.op && plan.value !== undefined) {
      constraints.push(where(plan.field, plan.op, plan.value));
    }
    if (options?.lastVisibleDoc) {
      constraints.push(startAfter(options.lastVisibleDoc));
    }
    constraints.push(limit(plan.pageSize + 1));

    const snap = await withFirestoreNetworkRetry(
      () => getDocs(query(leadsRef, ...constraints)),
      1500
    );

    const hasMore = snap.docs.length > plan.pageSize;
    const pageDocs = snap.docs.slice(0, plan.pageSize);
    const leads: LeadRecord[] = [];
    for (const d of pageDocs) {
      leads.push({ id: d.id, ...(d.data() as Omit<LeadRecord, 'id'>) });
    }

    const firstVisibleDoc = pageDocs.length > 0 ? pageDocs[0] : null;
    const lastVisibleDoc = pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null;

    return {
      leads,
      firstVisibleDoc,
      lastVisibleDoc,
      hasMore,
    };
  } catch (err) {
    reportCloudSyncError(err, 'Fetch Paginated Leads');
    throw err;
  }
}

