'use client';

import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
} from 'react';
import { useRouter } from 'next/navigation';
import { AuthorizedUser } from '@/lib/types';
import {
  authenticateEmployeeByEmail,
  CANONICAL_NEXUS_EMPLOYEES,
  evaluateEmployeeAccessPure,
  parseStoredSessionUserPure,
  ReachSessionUser,
  safeReadStorageItem,
  safeRemoveStorageItem,
  safeWriteStorageItem,
} from '@/lib/authService';

export {
  safeReadStorageItem,
  safeRemoveStorageItem,
  safeWriteStorageItem,
} from '@/lib/authService';

export const REACH_SESSION_STORAGE_KEY = 'solarithm_reach_session';
const LEGACY_SESSION_KEY = 'solarithm_reach_active_session_v1';

interface AuthContextValue {
  user: ReachSessionUser | null;
  loading: boolean;
  isLoading: boolean;
  authInitError: string | null;
  retrySessionInit: () => void;
  authorizedUsers: AuthorizedUser[];
  login: (email: string) => Promise<ReachSessionUser>;
  loginWithEmail: (
    email: string
  ) => Promise<{ success: boolean; error?: string; user?: ReachSessionUser }>;
  logout: () => void;
  switchRoleProfile: (email: string) => void;
  addAuthorizedUser: (newUser: AuthorizedUser) => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function mapCanonicalEmployeesToAuthorizedUsers(): AuthorizedUser[] {
  const result: AuthorizedUser[] = [];
  for (const emp of CANONICAL_NEXUS_EMPLOYEES) {
    try {
      const evaluated = evaluateEmployeeAccessPure(emp, emp.employeeId);
      result.push({
        email: evaluated.email,
        name: evaluated.name,
        role: evaluated.role,
        status: 'ACTIVE',
        employeeId: evaluated.employeeId,
        uid: evaluated.uid,
        department: evaluated.department,
        designation: evaluated.designation,
        isOwnerTier: evaluated.isOwnerTier,
        isSalesTier: evaluated.isSalesTier,
      });
    } catch {
      // Skip inactive or non-reach roles
    }
  }
  return result;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<ReachSessionUser | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [authInitError, setAuthInitError] = useState<string | null>(null);
  const [initAttempt, setInitAttempt] = useState<number>(0);
  const [authorizedUsers, setAuthorizedUsers] = useState<AuthorizedUser[]>(() =>
    mapCanonicalEmployeesToAuthorizedUsers()
  );

  const retrySessionInit = useCallback(() => {
    setAuthInitError(null);
    setLoading(true);
    setInitAttempt((prev) => prev + 1);
  }, []);

  useEffect(() => {
    let mounted = true;
    const failSafeTimer = setTimeout(() => {
      if (mounted) {
        setLoading(false);
      }
    }, 2500);

    function hydrateSession() {
      try {
        if (typeof window !== 'undefined') {
          const storedRaw =
            safeReadStorageItem(REACH_SESSION_STORAGE_KEY) ||
            safeReadStorageItem(LEGACY_SESSION_KEY);

          if (storedRaw) {
            const hydratedUser = parseStoredSessionUserPure(storedRaw);
            if (hydratedUser) {
              if (mounted) {
                setUser(hydratedUser);
                safeWriteStorageItem(
                  REACH_SESSION_STORAGE_KEY,
                  JSON.stringify(hydratedUser)
                );
              }
            } else {
              safeRemoveStorageItem(REACH_SESSION_STORAGE_KEY);
              safeRemoveStorageItem(LEGACY_SESSION_KEY);
            }
          }
        }
        if (mounted) {
          setAuthInitError(null);
        }
      } catch (err) {
        if (mounted) {
          setAuthInitError(
            err instanceof Error
              ? err.message
              : 'Unable to verify local session. Please sign in again.'
          );
        }
      } finally {
        if (mounted) {
          clearTimeout(failSafeTimer);
          setLoading(false);
        }
      }
    }

    hydrateSession();
    return () => {
      mounted = false;
      clearTimeout(failSafeTimer);
    };
  }, [initAttempt]);

  const login = useCallback(async (rawEmail: string): Promise<ReachSessionUser> => {
    const sessionUser = await authenticateEmployeeByEmail(rawEmail);
    setUser(sessionUser);
    setAuthInitError(null);
    safeWriteStorageItem(
      REACH_SESSION_STORAGE_KEY,
      JSON.stringify(sessionUser)
    );
    safeRemoveStorageItem(LEGACY_SESSION_KEY);
    return sessionUser;
  }, []);

  const loginWithEmail = useCallback(
    async (
      rawEmail: string
    ): Promise<{ success: boolean; error?: string; user?: ReachSessionUser }> => {
      try {
        const sessionUser = await login(rawEmail);
        return { success: true, user: sessionUser };
      } catch (err) {
        return {
          success: false,
          error:
            err instanceof Error
              ? err.message
              : 'Access Denied: Unregistered organization email.',
        };
      }
    },
    [login]
  );

  const logout = useCallback(() => {
    setUser(null);
    setAuthInitError(null);
    safeRemoveStorageItem(REACH_SESSION_STORAGE_KEY);
    safeRemoveStorageItem(LEGACY_SESSION_KEY);
    router.push('/login');
  }, [router]);

  const switchRoleProfile = useCallback(
    (email: string) => {
      void login(email).catch(() => {
        // Ignore invalid profile switch
      });
    },
    [login]
  );

  const addAuthorizedUser = useCallback((newUser: AuthorizedUser) => {
    setAuthorizedUsers((prev) => [
      ...prev.filter(
        (u) => u.email.toLowerCase() !== newUser.email.toLowerCase()
      ),
      newUser,
    ]);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isLoading: loading,
        authInitError,
        retrySessionInit,
        authorizedUsers,
        login,
        loginWithEmail,
        logout,
        switchRoleProfile,
        addAuthorizedUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
