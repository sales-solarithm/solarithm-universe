'use client';

import React, { createContext, useContext, useMemo, useCallback } from 'react';
import { AuthorizedUser } from '@/src/modules/reach/lib/types';
import {
  CANONICAL_NEXUS_EMPLOYEES,
  ReachSessionUser,
} from '@/src/modules/reach/lib/authService';
import { filterAndSortReachSalesRepsPure } from '@/src/modules/reach/lib/employeeQueries';

export {
  safeReadStorageItem,
  safeRemoveStorageItem,
  safeWriteStorageItem,
} from '@/src/modules/reach/lib/authService';

export const REACH_SESSION_STORAGE_KEY = 'solarithm_reach_session';

export interface UniverseCurrentUser {
  email: string;
  name: string;
  role: string;
  department?: string;
  designation?: string;
  employeeId?: string;
  uid?: string | null;
}

export function buildReachSessionUserFromUniverse(
  currentUser: UniverseCurrentUser
): ReachSessionUser {
  const email = String(currentUser.email || '').trim().toLowerCase();
  const roleLower = String(currentUser.role || '').trim().toLowerCase();
  const isOwnerTier = ['owner', 'admin'].includes(roleLower);
  const isSalesTier = !isOwnerTier;

  return {
    employeeId:
      currentUser.employeeId ||
      currentUser.uid ||
      email.toUpperCase() ||
      'UNIVERSE_USER',
    uid: currentUser.uid ?? null,
    name: String(currentUser.name || email || 'Solarithm User').trim(),
    email,
    role: isOwnerTier ? (roleLower === 'admin' ? 'ADMIN' : 'OWNER') : 'SALES',
    department:
      currentUser.department ||
      (isOwnerTier ? 'Executive Management' : 'Sales & Business Development'),
    designation:
      currentUser.designation || (isOwnerTier ? 'Owner' : 'Sales Executive'),
    isOwnerTier,
    isSalesTier,
    status: 'ACTIVE',
  };
}

interface AuthContextValue {
  user: ReachSessionUser | null;
  loading: boolean;
  isLoading: boolean;
  authInitError: string | null;
  retrySessionInit: () => void;
  authorizedUsers: AuthorizedUser[];
  universeUsers: unknown[];
  login: (email: string) => Promise<ReachSessionUser>;
  loginWithEmail: (
    email: string
  ) => Promise<{ success: boolean; error?: string; user?: ReachSessionUser }>;
  logout: () => void;
  switchRoleProfile: (email: string) => void;
  addAuthorizedUser: (newUser: AuthorizedUser) => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function mapUsersToAuthorizedUsers(sourceUsers?: unknown[]): AuthorizedUser[] {
  const pool =
    Array.isArray(sourceUsers) && sourceUsers.length > 0
      ? sourceUsers
      : CANONICAL_NEXUS_EMPLOYEES;

  const reps = filterAndSortReachSalesRepsPure(pool as Record<string, unknown>[], {
    includeOwners: true,
  });

  return reps.map((rep) => {
    const roleUpper = String(rep.role || '').trim().toUpperCase();
    const isOwnerTier = roleUpper === 'OWNER' || roleUpper === 'ADMIN';
    return {
      email: rep.email,
      name: rep.name,
      role: (isOwnerTier
        ? roleUpper === 'ADMIN'
          ? 'ADMIN'
          : 'OWNER'
        : 'SALES') as AuthorizedUser['role'],
      status: 'ACTIVE',
      employeeId: rep.employeeId,
      uid: rep.uid,
      designation: rep.designation,
      isOwnerTier,
      isSalesTier: !isOwnerTier,
    };
  });
}

export interface AuthProviderProps {
  children: React.ReactNode;
  currentUser?: UniverseCurrentUser | null;
  universeUsers?: unknown[];
}

export function AuthProvider({
  children,
  currentUser = null,
  universeUsers = [],
}: AuthProviderProps) {
  const user = useMemo<ReachSessionUser | null>(() => {
    if (!currentUser || !currentUser.email) return null;
    return buildReachSessionUserFromUniverse(currentUser);
  }, [currentUser]);

  const authorizedUsers = useMemo<AuthorizedUser[]>(
    () => mapUsersToAuthorizedUsers(universeUsers),
    [universeUsers]
  );

  const retrySessionInit = useCallback(() => {
    // Session is owned by Solarithm Universe
  }, []);

  const login = useCallback(async (): Promise<ReachSessionUser> => {
    if (user) return user;
    throw new Error('Sign in is managed by Solarithm Universe.');
  }, [user]);

  const loginWithEmail = useCallback(async () => {
    if (user) return { success: true, user };
    return {
      success: false,
      error: 'Sign in is managed by Solarithm Universe.',
    };
  }, [user]);

  const logout = useCallback(() => {
    // Sign-out is managed by Solarithm Universe; no /login redirect inside Reach
  }, []);

  const switchRoleProfile = useCallback(() => {
    // Profile switching is managed by Solarithm Universe
  }, []);

  const addAuthorizedUser = useCallback(() => {
    // Managed by Solarithm Universe Workforce directory
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading: false,
        isLoading: false,
        authInitError: null,
        retrySessionInit,
        authorizedUsers,
        universeUsers,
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
