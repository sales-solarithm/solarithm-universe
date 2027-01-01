import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatRepName(fullName: string | null | undefined): string {
  if (!fullName) return '—';
  const cleaned = String(fullName).split(' (')[0].trim();
  if (!cleaned) return '—';
  const parts = cleaned.split(/\s+/);
  // Keep only the first and middle names (first 2 words), drop the surname/last name
  return parts.slice(0, 2).join(' ');
}

export { sanitizeFirestorePayload } from './firestoreSanitizer';

export interface ScopeItem {
  id?: string;
  key?: string;
  canonicalKey?: string;
  name?: string;
  label?: string;
  title?: string;
  category?: string;
  status?: string;
  description?: string;
  isHidden?: boolean;
  hidden?: boolean;
  visibleInAdmin?: boolean;
  [key: string]: unknown;
}

export function toCanonicalScopeKey(value: string | null | undefined): string {
  if (!value) return '';
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function normalizeScopeDeduplicationKey(
  value: string | ScopeItem | null | undefined
): string {
  if (!value) return '';
  if (typeof value === 'string') {
    return toCanonicalScopeKey(value);
  }
  const raw =
    value.canonicalKey ??
    value.key ??
    value.name ??
    value.label ??
    value.title ??
    value.id ??
    '';
  return toCanonicalScopeKey(String(raw));
}

export function parsePackageScopes(input: unknown): ScopeItem[] {
  if (!input) return [];

  if (Array.isArray(input)) {
    const seen = new Set<string>();
    const result: ScopeItem[] = [];

    for (const entry of input) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (!trimmed) continue;
        const canonicalKey = toCanonicalScopeKey(trimmed);
        if (!canonicalKey || seen.has(canonicalKey)) continue;
        seen.add(canonicalKey);
        result.push({
          key: canonicalKey,
          canonicalKey,
          name: trimmed,
          label: trimmed,
        });
      } else if (entry && typeof entry === 'object') {
        const obj = entry as ScopeItem;
        const rawLabel = String(
          obj.name ?? obj.label ?? obj.title ?? obj.key ?? obj.id ?? ''
        ).trim();
        const canonicalKey = normalizeScopeDeduplicationKey(obj);
        if (!canonicalKey || seen.has(canonicalKey)) continue;
        seen.add(canonicalKey);
        result.push({
          ...obj,
          key: obj.key ?? canonicalKey,
          canonicalKey,
          name: obj.name ?? (rawLabel || canonicalKey),
          label: obj.label ?? (rawLabel || canonicalKey),
        });
      }
    }

    return result;
  }

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return [];
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsePackageScopes(parsed);
      }
    } catch {
      // Fall back to delimited string parsing
    }
    return parsePackageScopes(
      trimmed
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    );
  }

  return [];
}

export function isScopeVisibleInAdmin(
  scope: ScopeItem | string | null | undefined
): boolean {
  if (!scope) return false;
  if (typeof scope === 'string') {
    return scope.trim().length > 0;
  }
  if (scope.visibleInAdmin === false) return false;
  if (scope.isHidden === true || scope.hidden === true) return false;
  const status = String(scope.status ?? '').trim().toUpperCase();
  if (status === 'HIDDEN' || status === 'DELETED' || status === 'ARCHIVED') {
    return false;
  }
  return true;
}

