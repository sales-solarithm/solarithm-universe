import { FirebaseApp, FirebaseOptions, getApps, initializeApp } from 'firebase/app';
import {
  Firestore,
  doc,
  getDoc,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  setLogLevel,
} from 'firebase/firestore';
import { Auth, getAuth } from 'firebase/auth';
import {
  app as adminApp,
  db as adminDb,
  auth as adminAuth,
} from '@/src/lib/firebase';

try {
  setLogLevel('error');
} catch {
  // Ignore if unsupported in environment
}

export const ADMIN_APP_NAME = 'solarithm-master';
export const REACH_APP_NAME = 'solarithm-reach-operations';

/**
 * 1. Admin / Org Directory Configuration (`solarithm-master`)
 * Reuses the already-initialized primary Universe Firebase instance (`@/src/lib/firebase`).
 * STRICTLY READ-ONLY for Reach operations: used solely to verify login email,
 * check active employee status, and fetch active sales rep rosters from `/employees` and `/users`.
 */
export const ADMIN_FIREBASE_CONFIG: FirebaseOptions = {
  apiKey:
    process.env.NEXT_PUBLIC_ADMIN_FIREBASE_API_KEY ||
    process.env.ADMIN_FIREBASE_API_KEY ||
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY ||
    'AIzaSyBMQYHq8sqI9eiDEqiImNAjiRrCuLJoTMQ',
  authDomain:
    process.env.NEXT_PUBLIC_ADMIN_FIREBASE_AUTH_DOMAIN ||
    process.env.ADMIN_FIREBASE_AUTH_DOMAIN ||
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ||
    'solarithm-master.firebaseapp.com',
  projectId:
    process.env.NEXT_PUBLIC_ADMIN_FIREBASE_PROJECT_ID ||
    process.env.ADMIN_FIREBASE_PROJECT_ID ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    'solarithm-master',
  storageBucket:
    process.env.NEXT_PUBLIC_ADMIN_FIREBASE_STORAGE_BUCKET ||
    process.env.ADMIN_FIREBASE_STORAGE_BUCKET ||
    process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ||
    'solarithm-master.firebasestorage.app',
  messagingSenderId:
    process.env.NEXT_PUBLIC_ADMIN_FIREBASE_MESSAGING_SENDER_ID ||
    process.env.ADMIN_FIREBASE_MESSAGING_SENDER_ID ||
    process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID ||
    '560851710395',
  appId:
    process.env.NEXT_PUBLIC_ADMIN_FIREBASE_APP_ID ||
    process.env.ADMIN_FIREBASE_APP_ID ||
    process.env.NEXT_PUBLIC_FIREBASE_APP_ID ||
    '1:560851710395:web:14f29e7ab994666870d49e',
};

/**
 * 2. Reach Operations Configuration (`solarithm-tools-370ed`)
 * Initialized using dedicated Reach operational environment variables (`NEXT_PUBLIC_REACH_FIREBASE_*`)
 * with hardcoded production fallback constants for static export reliability.
 * READ & WRITE for all lead records, daily batches, Excel uploads,
 * call notes, dispositions, audit logs, and owner closing metrics.
 */
export const REACH_FIREBASE_CONFIG: FirebaseOptions = {
  apiKey:
    process.env.NEXT_PUBLIC_REACH_FIREBASE_API_KEY ||
    process.env.REACH_FIREBASE_API_KEY ||
    'AIzaSyDnSrWcVt-eOKTm1_ncz5eYdIqeO4HKlsE',
  authDomain:
    process.env.NEXT_PUBLIC_REACH_FIREBASE_AUTH_DOMAIN ||
    process.env.REACH_FIREBASE_AUTH_DOMAIN ||
    'solarithm-tools-370ed.firebaseapp.com',
  projectId:
    process.env.NEXT_PUBLIC_REACH_FIREBASE_PROJECT_ID ||
    process.env.REACH_FIREBASE_PROJECT_ID ||
    'solarithm-tools-370ed',
  storageBucket:
    process.env.NEXT_PUBLIC_REACH_FIREBASE_STORAGE_BUCKET ||
    process.env.REACH_FIREBASE_STORAGE_BUCKET ||
    'solarithm-tools-370ed.firebasestorage.app',
  messagingSenderId:
    process.env.NEXT_PUBLIC_REACH_FIREBASE_MESSAGING_SENDER_ID ||
    process.env.REACH_FIREBASE_MESSAGING_SENDER_ID ||
    '76083145868',
  appId:
    process.env.NEXT_PUBLIC_REACH_FIREBASE_APP_ID ||
    process.env.REACH_FIREBASE_APP_ID ||
    '1:76083145868:web:2061d43078c6c9fc8cdfa9',
};

export const adminConfig = ADMIN_FIREBASE_CONFIG;
export const reachConfig = REACH_FIREBASE_CONFIG;

/**
 * Initializes Reach Firestore with `experimentalAutoDetectLongPolling: true`
 * and multi-tab IndexedDB `persistentLocalCache` on the client for fast cached loads.
 */
function getOrInitializeReachFirestore(targetApp: FirebaseApp): Firestore {
  const settings =
    typeof window !== 'undefined'
      ? {
          experimentalAutoDetectLongPolling: true,
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        }
      : {
          experimentalAutoDetectLongPolling: true,
        };

  try {
    return initializeFirestore(targetApp, settings);
  } catch {
    try {
      return initializeFirestore(targetApp, {
        experimentalAutoDetectLongPolling: true,
      });
    } catch {
      return getFirestore(targetApp);
    }
  }
}

/**
 * Admin / Org Directory App (`solarithm-master`) — STRICTLY READ-ONLY
 * Re-exported directly from Universe (`@/src/lib/firebase`). No second app initialized.
 */
export { adminApp, adminDb, adminAuth };

/**
 * Reach Operations App (`solarithm-tools-370ed`) — READ & WRITE
 */
export const reachApp: FirebaseApp =
  getApps().find((a) => a.name === REACH_APP_NAME) ||
  initializeApp(reachConfig, REACH_APP_NAME);
export const reachDb: Firestore = getOrInitializeReachFirestore(reachApp);
export const reachAuth: Auth = getAuth(reachApp);

// Operational aliases bound strictly to Reach (`solarithm-tools-370ed`)
export const app: FirebaseApp = reachApp;
export const db: Firestore = reachDb;
export const auth: Auth = reachAuth;

/**
 * Returns whether the Admin / Org Directory Firebase configuration has a valid non-placeholder API key.
 */
export function hasLiveAdminFirebaseConfig(): boolean {
  return Boolean(
    ADMIN_FIREBASE_CONFIG.apiKey &&
      !ADMIN_FIREBASE_CONFIG.apiKey.includes('DummyKey') &&
      ADMIN_FIREBASE_CONFIG.projectId === 'solarithm-master'
  );
}

/**
 * Returns whether the Reach Operations Firebase configuration has a valid non-placeholder API key.
 */
export function hasLiveReachFirebaseConfig(): boolean {
  return Boolean(
    REACH_FIREBASE_CONFIG.apiKey &&
      !REACH_FIREBASE_CONFIG.apiKey.includes('DummyKey') &&
      REACH_FIREBASE_CONFIG.projectId === 'solarithm-tools-370ed'
  );
}

/**
 * Guard helper enforcing that `adminDb` is strictly read-only within Solarithm Reach.
 */
export function assertAdminDbReadOnlyOperation(operationName: string): never {
  throw new Error(
    `Write Forbidden (${operationName}): adminDb (solarithm-master) is strictly READ-ONLY for Solarithm Reach operations.`
  );
}

export interface CloudSyncErrorEvent {
  projectId: string;
  errorCode: string;
  errorMessage: string;
  operation: string;
  guidanceHint: string;
  formattedBanner: string;
  timestamp: string;
}

type CloudSyncErrorListener = (error: CloudSyncErrorEvent | null) => void;
const cloudSyncErrorListeners = new Set<CloudSyncErrorListener>();
let latestCloudSyncError: CloudSyncErrorEvent | null = null;

/**
 * Detects transient cellular/mobile network or WebChannel offline errors (`unavailable`, `client is offline`, etc.).
 */
export function isTransientNetworkOrOfflineFirestoreError(err: unknown): boolean {
  const rawCode =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code).toLowerCase()
      : '';
  const rawMessage =
    err instanceof Error
      ? err.message.toLowerCase()
      : err && typeof err === 'object' && 'message' in err
      ? String((err as { message?: unknown }).message).toLowerCase()
      : String(err || '').toLowerCase();

  return (
    rawCode.includes('unavailable') ||
    rawCode.includes('deadline-exceeded') ||
    rawCode.includes('cancelled') ||
    rawMessage.includes('client is offline') ||
    rawMessage.includes('unavailable') ||
    rawMessage.includes('network')
  );
}

/**
 * Hard 8-Second Cloud Write Timeout Guard to eliminate indefinite UI hangs ("Saving to Cloud...")
 */
export const CLOUD_WRITE_TIMEOUT_MS = 8000;

export class FirestoreWriteTimeoutError extends Error {
  code: string;
  isTimeout: boolean;
  constructor(
    operationName: string = 'Cloud Write',
    timeoutMs: number = CLOUD_WRITE_TIMEOUT_MS
  ) {
    super(
      `${operationName} timed out after ${timeoutMs / 1000} seconds. Operation aborted to protect against indefinite UI lock.`
    );
    this.name = 'FirestoreWriteTimeoutError';
    this.code = 'deadline-exceeded';
    this.isTimeout = true;
  }
}

/**
 * Accurately detects Firestore Daily Quota Exhaustion (`resource-exhausted`).
 */
export function isFirestoreQuotaExceededError(err: unknown): boolean {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code).toLowerCase()
      : '';
  const message =
    err instanceof Error
      ? err.message.toLowerCase()
      : err && typeof err === 'object' && 'message' in err
      ? String((err as { message?: unknown }).message).toLowerCase()
      : String(err || '').toLowerCase();

  return (
    code.includes('resource-exhausted') ||
    code.includes('quota-exceeded') ||
    message.includes('resource-exhausted') ||
    message.includes('quota') ||
    message.includes('exceeded your quota') ||
    message.includes('daily limit')
  );
}

/**
 * Wraps any Firestore write or mutation in a strict hard timeout guard (default 8,000ms / 8s).
 * If Firestore hangs or throttles without resolving, Promise.race rejects promptly,
 * allowing UI spinners to abort, data to be preserved, and explicit error banners to surface.
 */
export async function withFirestoreWriteTimeout<T>(
  operationFn: () => Promise<T>,
  timeoutMs: number = CLOUD_WRITE_TIMEOUT_MS,
  operationName: string = 'Cloud Write'
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new FirestoreWriteTimeoutError(operationName, timeoutMs));
    }, timeoutMs);
  });

  try {
    return await Promise.race([operationFn(), timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Extracts a canonical lowercase Firebase/Firestore error code when present
 * (`resource-exhausted`, `unavailable`, `deadline-exceeded`, `permission-denied`, etc.).
 */
export function extractFirestoreErrorCode(err: unknown): string {
  if (err instanceof FirestoreWriteTimeoutError) {
    return 'deadline-exceeded';
  }
  if (isFirestoreQuotaExceededError(err)) {
    return 'resource-exhausted';
  }
  const rawCode =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '').trim().toLowerCase()
      : '';
  if (rawCode) {
    return rawCode.replace(/^firestore\//, '');
  }
  const rawMsg =
    err instanceof Error
      ? err.message.toLowerCase()
      : err && typeof err === 'object' && 'message' in err
      ? String((err as { message?: unknown }).message || '').toLowerCase()
      : String(err || '').toLowerCase();
  if (rawMsg.includes('resource-exhausted') || rawMsg.includes('quota')) {
    return 'resource-exhausted';
  }
  if (rawMsg.includes('deadline-exceeded') || rawMsg.includes('timed out')) {
    return 'deadline-exceeded';
  }
  if (rawMsg.includes('unavailable') || rawMsg.includes('client is offline')) {
    return 'unavailable';
  }
  if (rawMsg.includes('permission-denied') || rawMsg.includes('insufficient permissions')) {
    return 'permission-denied';
  }
  return 'unknown';
}

/**
 * Formats an explicit user-facing error message that always surfaces the exact Firebase error code.
 */
export function formatFirestoreActionErrorMessage(
  err: unknown,
  operationName: string = 'Cloud Write'
): string {
  const code = extractFirestoreErrorCode(err);
  if (code === 'resource-exhausted') {
    return `[resource-exhausted] ${operationName} blocked: Firestore daily quota exceeded. Your changes were not saved — please retry once quota resets.`;
  }
  if (code === 'deadline-exceeded') {
    return `[deadline-exceeded] ${operationName} timed out after 8 seconds. Please check your connection and retry.`;
  }
  if (code === 'unavailable') {
    return `[unavailable] ${operationName} failed: Cloud DB unreachable or client offline. Your changes were not saved — please retry.`;
  }
  const baseMessage =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err
      ? String((err as { message?: unknown }).message)
      : String(err || 'Unknown Cloud DB error');
  return code !== 'unknown' ? `[${code}] ${baseMessage}` : baseMessage;
}

/**
 * Executes a Firestore read/check operation with a single lightweight retry (~1.5s delay)
 * when a transient mobile network or `unavailable` offline error occurs.
 * Never retries 8-second write timeouts (`deadline-exceeded`) or daily quota exhaustion (`resource-exhausted`).
 */
export async function withFirestoreNetworkRetry<T>(
  operationFn: () => Promise<T>,
  retryDelayMs: number = 1500
): Promise<T> {
  try {
    return await operationFn();
  } catch (err) {
    const code = extractFirestoreErrorCode(err);
    const shouldSkipRetry =
      err instanceof FirestoreWriteTimeoutError ||
      isFirestoreQuotaExceededError(err) ||
      code.includes('deadline-exceeded') ||
      code.includes('resource-exhausted');

    if (!shouldSkipRetry && isTransientNetworkOrOfflineFirestoreError(err)) {
      await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs));
      return await operationFn();
    }
    throw err;
  }
}

/**
 * Surfaces any Firestore permission-denied, quota-exceeded, timeout, or network write/read error to the UI alert banner,
 * accurately distinguishing network/offline connectivity issues from actual `permission-denied` rule errors or quota limits.
 */
export function reportCloudSyncError(
  err: unknown,
  operation: string = 'Firestore Sync'
): CloudSyncErrorEvent {
  const rawCode =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  const rawMessage =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err
      ? String((err as { message?: unknown }).message)
      : String(err || 'Unknown Firestore Error');

  const errorCode = rawCode || rawMessage || 'firestore/error';
  const projectId = String(REACH_FIREBASE_CONFIG.projectId || 'solarithm-tools-370ed');

  const lowerCode = errorCode.toLowerCase();
  const lowerMsg = rawMessage.toLowerCase();
  const isPermissionError =
    lowerCode.includes('permission-denied') ||
    lowerCode.includes('unauthenticated') ||
    lowerMsg.includes('missing or insufficient permissions') ||
    lowerMsg.includes('permission_denied');
  const isQuota = isFirestoreQuotaExceededError(err);
  const isTimeout =
    err instanceof FirestoreWriteTimeoutError ||
    lowerCode.includes('deadline-exceeded') ||
    lowerMsg.includes('timed out');
  const isNetworkOfflineError = isTransientNetworkOrOfflineFirestoreError(err);

  const guidanceHint = isQuota
    ? 'Firestore Daily Quota Exceeded (resource-exhausted) — please wait for quota reset or upgrade Firestore plan'
    : isTimeout
    ? `Cloud Write Timed Out (${operation} exceeded 8s limit — slow network or Firestore throttled)`
    : isPermissionError
    ? 'Check Firestore Rules'
    : isNetworkOfflineError
    ? 'Network / Offline Connectivity Issue (Check Internet or Cellular Connection)'
    : 'Check Network Connection or Firestore Rules';

  const formattedBanner = isQuota
    ? `Cloud Sync Error on project ${projectId}: resource-exhausted — Firestore Daily Quota Exceeded`
    : isTimeout
    ? `Cloud Write Timeout on project ${projectId}: deadline-exceeded — ${operation} timed out after 8s`
    : `Cloud Sync Error on project ${projectId}: ${errorCode} — ${guidanceHint}`;

  const event: CloudSyncErrorEvent = {
    projectId,
    errorCode: isQuota ? 'resource-exhausted' : isTimeout ? 'deadline-exceeded' : errorCode,
    errorMessage: rawMessage,
    operation,
    guidanceHint,
    formattedBanner,
    timestamp: new Date().toISOString(),
  };

  latestCloudSyncError = event;
  for (const listener of cloudSyncErrorListeners) {
    try {
      listener(event);
    } catch {
      // Ignore listener error
    }
  }
  return event;
}

export function clearCloudSyncError(): void {
  latestCloudSyncError = null;
  for (const listener of cloudSyncErrorListeners) {
    try {
      listener(null);
    } catch {
      // Ignore
    }
  }
}

export function getLatestCloudSyncError(): CloudSyncErrorEvent | null {
  return latestCloudSyncError;
}

export function subscribeToCloudSyncErrors(
  listener: CloudSyncErrorListener
): () => void {
  cloudSyncErrorListeners.add(listener);
  if (latestCloudSyncError) {
    listener(latestCloudSyncError);
  }
  return () => {
    cloudSyncErrorListeners.delete(listener);
  };
}

/**
 * Verifies live cloud server connectivity (`getDoc` with `memoryLocalCache()` + 1.5s retry)
 * against `solarithm-tools-370ed`.
 */
export async function verifyReachCloudConnectionFromServer(): Promise<{
  connected: boolean;
  projectId: string;
  errorCode?: string;
  errorMessage?: string;
}> {
  const projectId = String(REACH_FIREBASE_CONFIG.projectId || 'solarithm-tools-370ed');
  try {
    await withFirestoreNetworkRetry(
      () => getDoc(doc(reachDb, 'system_meta', 'daily_state')),
      1500
    );
    clearCloudSyncError();
    return {
      connected: true,
      projectId,
    };
  } catch (err) {
    const rawCode =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code)
        : 'unreachable';
    const rawMessage =
      err instanceof Error ? err.message : String(err || 'Connection failed');
    reportCloudSyncError(err, 'Cloud DB Server Ping');
    return {
      connected: false,
      projectId,
      errorCode: rawCode,
      errorMessage: rawMessage,
    };
  }
}

