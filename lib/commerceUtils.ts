/**
 * Solarithm Universe - Commerce, Client & Design Assignment Utilities
 * Zero external dependencies (no date-fns). Reuses canonical scope helpers from projectUtils.
 */

import { parseSafeDate, toCanonicalScopeKey } from '@/src/lib/projectUtils';

export interface ScopeItem {
  id?: string;
  name: string;
  label?: string;
  scope?: string;
  scopeOfWork?: string;
  hasSubServices?: boolean;
  subServices?: string[];
  isHidden?: boolean;
  hidden?: boolean;
  isInternal?: boolean;
  visibleInAdmin?: boolean;
  status?: string;
  active?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
  [key: string]: unknown;
}

export interface DesignerPerson {
  id?: string;
  employeeId?: string;
  name: string;
  email: string;
  role?: string;
  designation?: string;
  department?: string;
  status?: string;
  active?: boolean;
  isOwner?: boolean;
  isPartner?: boolean;
}

const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/**
 * Returns today's local calendar date formatted as YYYY-MM-DD.
 */
export function getTodayDateString(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Generates uppercase 1-3 character initials from a client/company name.
 */
export function generateClientInitials(clientName: string | undefined | null): string {
  const trimmed = String(clientName || '').trim();
  if (!trimmed) return 'SOL';

  const initials = trimmed
    .split(/\s+/)
    .map((word) => word.replace(/[^a-zA-Z0-9]/g, ''))
    .filter(Boolean)
    .map((word) => word[0])
    .join('')
    .substring(0, 3)
    .toUpperCase();

  return initials || 'SOL';
}

/**
 * Returns cohesive Tailwind badge/pill classes for project, client, invoice, or request statuses.
 */
export function getStatusColor(status: string | undefined | null): string {
  const normalized = String(status || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  switch (normalized) {
    case 'completed':
    case 'complete':
    case 'finished':
    case 'done':
    case 'delivered':
    case 'approved':
    case 'design_approved':
    case 'paid':
    case 'settled':
    case 'active':
      return 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30';

    case 'in_progress':
    case 'submitted':
    case 'under_review':
    case 'in_verification':
    case 'verification_pending':
    case 'pending_approval':
    case 'pending_design_approval':
    case 'pending':
    case 'partially_paid':
    case 'partial':
      return 'bg-amber-500/10 text-amber-400 border-amber-500/30';

    case 'in_revision':
    case 'revision_requested':
    case 'revision':
    case 'rework':
    case 'required_data_pending':
    case 'on_hold':
      return 'bg-[#D4AF37]/10 text-[#D4AF37] border-[#D4AF37]/30';

    case 'assigned':
      return 'bg-sky-500/10 text-sky-400 border-sky-500/30';

    case 'rejected':
    case 'cancelled':
    case 'delayed':
    case 'not_started':
    case 'unpaid':
    case 'overdue':
    case 'inactive':
    case 'disabled':
      return 'bg-rose-500/10 text-rose-400 border-rose-500/30';

    default:
      return 'bg-zinc-500/10 text-zinc-400 border-zinc-500/30';
  }
}

/**
 * Normalizes a scope name or ScopeItem into a stable lowercase deduplication key
 * by delegating to canonical toCanonicalScopeKey().
 */
export function normalizeScopeDeduplicationKey(
  scope: string | Partial<ScopeItem> | undefined | null
): string {
  const raw =
    typeof scope === 'string'
      ? scope
      : scope?.name || scope?.scopeOfWork || scope?.scope || scope?.label || '';

  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';

  return toCanonicalScopeKey(trimmed).trim().toLowerCase();
}

/**
 * Determines whether a scope item should be surfaced in Admin / Commerce selectors.
 */
export function isScopeVisibleInAdmin(
  scope: string | Partial<ScopeItem> | undefined | null
): boolean {
  if (!scope) return false;

  if (typeof scope === 'string') {
    return scope.trim().length > 0;
  }

  const label = String(
    scope.name || scope.label || scope.scopeOfWork || scope.scope || ''
  ).trim();
  if (!label) return false;

  if (
    scope.isHidden === true ||
    scope.hidden === true ||
    scope.isInternal === true ||
    scope.visibleInAdmin === false ||
    scope.active === false
  ) {
    return false;
  }

  if (typeof scope.status === 'string') {
    const cleanStatus = scope.status.trim().toLowerCase();
    if (
      cleanStatus === 'inactive' ||
      cleanStatus === 'archived' ||
      cleanStatus === 'deleted' ||
      cleanStatus === 'hidden'
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Parses compound or delimited package scopes into deduplicated scope names
 * while preserving original order.
 */
export function parsePackageScopes(
  scopeInput: string | string[] | Partial<ScopeItem> | undefined | null
): string[] {
  if (!scopeInput) return [];

  const rawChunks: string[] = [];

  if (Array.isArray(scopeInput)) {
    for (const entry of scopeInput) {
      if (typeof entry === 'string') {
        rawChunks.push(...entry.split(/[+,;\n]+/));
      }
    }
  } else if (typeof scopeInput === 'string') {
    rawChunks.push(...scopeInput.split(/[+,;\n]+/));
  } else if (typeof scopeInput === 'object') {
    const raw =
      scopeInput.name ||
      scopeInput.scopeOfWork ||
      scopeInput.scope ||
      scopeInput.label ||
      '';
    if (raw) {
      rawChunks.push(...String(raw).split(/[+,;\n]+/));
    }
  }

  const seen = new Set<string>();
  const result: string[] = [];

  for (const chunk of rawChunks) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const dedupeKey = normalizeScopeDeduplicationKey(trimmed) || trimmed.toLowerCase();
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      result.push(trimmed);
    }
  }

  return result;
}

/**
 * Safely extracts epoch milliseconds from Dates, Firestore Timestamps,
 * serialized { seconds, nanoseconds } / { _seconds, _nanoseconds }, numbers, or date strings.
 * Returns 0 if the value cannot be parsed.
 */
export function getSafeTimestampMillis(val: unknown): number {
  if (val === null || val === undefined || val === '') return 0;

  try {
    if (val instanceof Date) {
      const ms = val.getTime();
      return Number.isFinite(ms) ? ms : 0;
    }

    if (typeof val === 'number') {
      if (!Number.isFinite(val) || val <= 0) return 0;
      return val < 1e11 ? Math.round(val * 1000) : Math.round(val);
    }

    if (typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      if (typeof obj.toDate === 'function') {
        const d = (obj.toDate as () => Date)();
        const ms = d instanceof Date ? d.getTime() : NaN;
        return Number.isFinite(ms) ? ms : 0;
      }
      if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
        const nano =
          typeof obj.nanoseconds === 'number' && Number.isFinite(obj.nanoseconds)
            ? Math.round(obj.nanoseconds / 1e6)
            : 0;
        return obj.seconds * 1000 + nano;
      }
      if (typeof obj._seconds === 'number' && Number.isFinite(obj._seconds)) {
        const nano =
          typeof obj._nanoseconds === 'number' && Number.isFinite(obj._nanoseconds)
            ? Math.round(obj._nanoseconds / 1e6)
            : 0;
        return obj._seconds * 1000 + nano;
      }
    }

    if (typeof val === 'string') {
      const parsed = parseSafeDate(val);
      if (parsed) {
        const ms = parsed.getTime();
        return Number.isFinite(ms) ? ms : 0;
      }
    }

    return 0;
  } catch {
    return 0;
  }
}

/**
 * Resolves a project's canonical timestamp in milliseconds using precedence:
 * projectDate -> date -> completedDate -> createdAt -> dateCreated -> created_at -> timestamp.
 */
export function getProjectTimestampMillis(project: any): number {
  if (!project || typeof project !== 'object') return 0;

  const candidates = [
    project.projectDate,
    project.date,
    project.completedDate,
    project.createdAt,
    project.dateCreated,
    project.created_at,
    project.timestamp,
  ];

  for (const candidate of candidates) {
    const ms = getSafeTimestampMillis(candidate);
    if (ms > 0) return ms;
  }

  return 0;
}

/**
 * Formats any supported date/timestamp input into local YYYY-MM-DD (returns '' if invalid).
 */
export function formatSafeDateYmd(val: unknown): string {
  const ms = getSafeTimestampMillis(val);
  if (ms <= 0) return '';

  const d = new Date(ms);
  if (isNaN(d.getTime())) return '';

  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Formats a project's resolved date for display ('DD/MM/YYYY', 'DD MMM YYYY', or 'YYYY-MM-DD').
 * Returns '—' if no valid project date exists.
 */
export function getProjectDisplayDate(
  project: any,
  format: 'slash' | 'display' | 'ymd' = 'slash'
): string {
  const ms = getProjectTimestampMillis(project);
  if (ms <= 0) return '—';

  const d = new Date(ms);
  if (isNaN(d.getTime())) return '—';

  const year = d.getFullYear();
  const monthNum = d.getMonth() + 1;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(monthNum).padStart(2, '0');

  if (format === 'ymd') {
    return `${year}-${month}-${day}`;
  }
  if (format === 'display') {
    const monthShort = MONTH_SHORT_NAMES[d.getMonth()] || month;
    return `${day} ${monthShort} ${year}`;
  }
  return `${day}/${month}/${year}`;
}

/**
 * Filters active Design / Engineering personnel (and optionally executive owners)
 * from raw employee/user records and deduplicates them by email.
 */
export function filterAndDeduplicateDesigners(
  records: any[] = [],
  options: { includeOwners?: boolean } = {}
): DesignerPerson[] {
  const { includeOwners = true } = options;
  const byEmail = new Map<string, DesignerPerson>();

  for (const raw of records || []) {
    if (!raw || typeof raw !== 'object') continue;

    const status = String(raw.status || '').trim().toLowerCase();
    if (status === 'inactive' || status === 'disabled' || raw.active === false) {
      continue;
    }

    const email = String(
      raw.email ||
        raw.officialWorkEmail ||
        raw.workEmail ||
        raw.officialEmail ||
        raw.authEmail ||
        ''
    )
      .trim()
      .toLowerCase();

    if (
      !email ||
      !email.includes('@') ||
      email.includes('unassigned') ||
      email.includes('noreply') ||
      email.includes('no-reply')
    ) {
      continue;
    }

    const roleStr = String(raw.role || '').trim().toLowerCase();
    const assignedRoleStr = String(raw.assignedRole || '').trim().toLowerCase();
    const systemRoleStr = String(raw.systemRole || '').trim().toLowerCase();
    const desigStr = String(raw.designation || '').trim().toLowerCase();
    const deptStr = String(raw.department || raw.dept || '').trim().toLowerCase();

    const isOwner =
      Boolean(raw.isOwner) ||
      Boolean(raw.isPartner) ||
      roleStr === 'owner' ||
      assignedRoleStr === 'owner' ||
      systemRoleStr === 'owner' ||
      desigStr.includes('owner') ||
      desigStr.includes('co-founder') ||
      desigStr.includes('partner') ||
      deptStr.includes('executive');

    if (isOwner && !includeOwners) {
      continue;
    }

    if (!isOwner) {
      const isNonDesignDept =
        deptStr.includes('sales') ||
        deptStr.includes('marketing') ||
        deptStr.includes('business') ||
        deptStr.includes('accounts') ||
        deptStr.includes('hr');
      const isNonDesignRole =
        roleStr.includes('sales') ||
        roleStr.includes('marketing') ||
        roleStr.includes('accountant') ||
        roleStr.includes('hr');

      if (isNonDesignDept || isNonDesignRole) {
        continue;
      }
    }

    const isDesigner =
      isOwner ||
      deptStr.includes('design') ||
      deptStr.includes('engineering') ||
      desigStr.includes('designer') ||
      desigStr.includes('engineer') ||
      desigStr.includes('draftsman') ||
      desigStr.includes('cad') ||
      roleStr.includes('designer') ||
      roleStr.includes('engineer');

    if (!isDesigner) continue;

    const existing = byEmail.get(email);
    const resolvedName =
      String(
        raw.name || raw.employeeName || raw.displayName || raw.fullName || ''
      ).trim() ||
      existing?.name ||
      email.split('@')[0];

    byEmail.set(email, {
      id: existing?.id || (raw.id ? String(raw.id) : undefined),
      employeeId:
        existing?.employeeId ||
        (raw.employeeId || raw.empId ? String(raw.employeeId || raw.empId) : undefined),
      name: resolvedName,
      email,
      role:
        String(raw.designation || raw.role || '').trim() ||
        existing?.role ||
        (isOwner ? 'Owner / Partner' : 'Designer'),
      designation:
        String(raw.designation || '').trim() || existing?.designation,
      department:
        String(raw.department || raw.dept || '').trim() ||
        existing?.department ||
        (isOwner ? 'Executive' : 'Design & Engineering'),
      status: raw.status ? String(raw.status) : existing?.status || 'active',
      active: raw.active !== false,
      isOwner: isOwner || Boolean(existing?.isOwner),
      isPartner: Boolean(raw.isPartner) || isOwner || Boolean(existing?.isPartner),
    });
  }

  return Array.from(byEmail.values()).sort((a, b) => {
    if (Boolean(a.isOwner) !== Boolean(b.isOwner)) {
      return a.isOwner ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });
}
