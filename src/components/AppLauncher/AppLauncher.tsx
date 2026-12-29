'use client';

import React, { useState, useMemo, useRef, useCallback, useEffect } from 'react';
import {
  Compass,
  Search,
  Sparkles,
  AppWindow,
  ShieldCheck,
  CheckCircle2,
  Lock,
  ArrowRight,
  Layers,
  Zap,
  Globe,
  Plus,
  X,
  RotateCcw,
  Maximize2,
  Minimize2,
  ChevronRight,
  Shield,
  LayoutGrid
} from 'lucide-react';
import { httpsCallable } from 'firebase/functions';
import { useDataCache } from '@/src/components/DataCacheContext';
import { AppDocument } from '@/src/config/schema';
import { auth, functions } from '@/src/lib/firebase';
import { useTheme } from '@/src/context/ThemeContext';
import { recordActivity } from '@/src/lib/inactivity';
import { IFRAME_ACTIVITY_EVENT } from '@/src/hooks/useInactivityLogout';
import { useDebounce } from '@/src/hooks/useDebounce';

export interface BrowserTab {
  id: string;
  appId: string;
  title: string;
  url: string;
  category?: string;
  icon?: string;
  iframeKey: number;
}

interface LauncherTabButtonProps {
  tab: BrowserTab;
  isActive: boolean;
  onSelect: (tabId: string) => void;
  onClose: (e: React.MouseEvent, tabId: string) => void;
}

const LauncherTabButton = React.memo(function LauncherTabButton({
  tab,
  isActive,
  onSelect,
  onClose
}: LauncherTabButtonProps) {
  return (
    <div
      onClick={() => onSelect(tab.id)}
      className={`group flex items-center space-x-2 px-3.5 py-1.5 rounded-t-xl text-xs font-medium transition-all shrink-0 cursor-pointer max-w-[200px] sm:max-w-[240px] border-t-2 ${
        isActive
          ? 'bg-white dark:bg-[#1E232A] text-gray-900 dark:text-white shadow-sm border-[#D4AF37]'
          : 'bg-gray-200/40 dark:bg-[#181B22] text-gray-600 dark:text-gray-400 hover:bg-gray-200/80 dark:hover:bg-[#20252E] border-transparent'
      }`}
      title={tab.title}
    >
      <div className="w-3.5 h-3.5 rounded flex items-center justify-center shrink-0 text-[#D4AF37]">
        <Zap className="w-3.5 h-3.5" />
      </div>
      <span className="truncate flex-1 font-semibold">{tab.title}</span>
      <button
        type="button"
        onClick={(e) => onClose(e, tab.id)}
        className="p-0.5 rounded-md text-gray-400 hover:text-rose-500 hover:bg-rose-500/10 transition-colors shrink-0"
        title="Close Tab"
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  );
});

interface AppLauncherProps {
  currentEmail?: string | null;
  currentRole?: string;
  currentDepartment?: string;
  currentDesignation?: string;
  currentEmployeeId?: string;
  onNavigateToRegistry?: () => void;
  portalMode?: 'executive' | 'employee';
}

function coerceAppStringArray(val: any, fallback: string[] = []): string[] {
  if (Array.isArray(val)) {
    return Array.from(new Set(val.map((v) => String(v ?? '').trim()).filter(Boolean)));
  }
  if (typeof val === 'string') {
    const parts = val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return parts.length > 0 ? Array.from(new Set(parts)) : [...fallback];
  }
  return [...fallback];
}

const GENERIC_DESCRIPTOR_STOPWORDS = new Set([
  'lead',
  'senior',
  'junior',
  'associate',
  'assistant',
  'head',
  'chief',
  'team',
  'staff',
  'department',
  'dept',
  'general',
  'solar',
  'solarithm'
]);

function extractValidOrigin(rawUrl?: string | null): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed === '#' ||
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('data:')
  ) {
    return null;
  }
  try {
    const parsed =
      typeof window !== 'undefined'
        ? new URL(trimmed, window.location.origin)
        : new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (!parsed.origin || parsed.origin === 'null') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export default function AppLauncher({
  currentEmail = '',
  currentRole = 'owner',
  currentDepartment = '',
  currentDesignation = '',
  currentEmployeeId = '',
  onNavigateToRegistry,
  portalMode = 'executive'
}: AppLauncherProps) {
  const { apps: cachedApps } = useDataCache();
  const { theme } = useTheme();
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebounce(searchQuery, 150);
  const effectiveSearchQuery = searchQuery === '' ? '' : debouncedSearchQuery;
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [openTabs, setOpenTabs] = useState<BrowserTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [iframeLoading, setIframeLoading] = useState<Record<string, boolean>>({});

  const iframeRefs = useRef<Record<string, HTMLIFrameElement | null>>({});
  const openTabsRef = useRef<BrowserTab[]>(openTabs);
  const themeRef = useRef(theme);
  const prevThemeRef = useRef(theme);

  const isOwner = currentRole.toLowerCase().trim() === 'owner' || portalMode === 'executive';

  // Format and normalize registered apps from cache
  const allApps: AppDocument[] = useMemo(() => {
    return (cachedApps || [])
      .filter((app: any) => app && typeof app === 'object')
      .map((app: any) => {
        const rawStatus = String(app.status ?? '').toLowerCase().trim();
        const isExplicitInactive =
          rawStatus === 'inactive' || rawStatus === 'disabled' || app.active === false;
        const normalizedStatus: 'active' | 'inactive' = isExplicitInactive
          ? 'inactive'
          : rawStatus === 'active' || app.active === true || rawStatus === ''
            ? 'active'
            : 'inactive';

        const hasAllowedRoles = app.allowedRoles !== undefined && app.allowedRoles !== null;
        return {
          ...app,
          id: String(app.id || app.appId || '').trim() || 'tool',
          appName: String(app.appName || app.name || 'Solarithm Tool').trim(),
          appId: String(app.appId || app.id || 'tool').trim(),
          url: String(app.url || '#').trim(),
          description: String(
            app.description || 'Enterprise satellite application for Solarithm Universe.'
          ),
          status: normalizedStatus,
          category: String(app.category || 'Engineering').trim(),
          allowedRoles: hasAllowedRoles
            ? coerceAppStringArray(app.allowedRoles, [])
            : ['owner', 'admin', 'designer', 'sales'],
          allowedEmployees: coerceAppStringArray(app.allowedEmployees, []),
          createdAt: app.createdAt || new Date().toISOString()
        };
      });
  }, [cachedApps]);

  // Evaluate permission for an app based on employee email/ID, role, department, and designation
  const isAppPermitted = useCallback((app: AppDocument): boolean => {
    if (isOwner) return true;
    const rawStatus = String(app.status ?? '').toLowerCase().trim();
    const isActive = rawStatus === 'active' || (app as any).active === true;
    if (!isActive) return false;

    const cleanEmail = (currentEmail || '').toLowerCase().trim();
    const cleanRole = (currentRole || '').toLowerCase().trim();
    const cleanDept = (currentDepartment || '').toLowerCase().trim();
    const cleanDesig = (currentDesignation || '').toLowerCase().trim();
    const cleanEmpId = (currentEmployeeId || '').toLowerCase().trim();

    const allowedEmployees = coerceAppStringArray(app.allowedEmployees, []);
    const allowedRoles = coerceAppStringArray(app.allowedRoles, []);

    // 1. Check individual employee whitelist (by email or employeeId such as SOL-PS-002)
    if (allowedEmployees.length > 0) {
      const matchEmp = allowedEmployees.some((entry: string) => {
        const c = entry.toLowerCase().trim();
        if (!c) return false;
        return (Boolean(cleanEmail) && c === cleanEmail) || (Boolean(cleanEmpId) && c === cleanEmpId);
      });
      if (matchEmp) return true;
    }

    // 2. Check roles, departments, designations, and keyword matches
    if (allowedRoles.length > 0) {
      const rawDescriptors = [cleanRole, cleanDept, cleanDesig]
        .map((v) => v.replace(/[_-]+/g, ' ').trim())
        .filter(Boolean);

      const keywordTokens = new Set<string>();
      rawDescriptors.forEach((desc) => {
        if (desc && desc !== 'employee' && desc !== 'staff') {
          keywordTokens.add(desc);
        }
        desc
          .split(/[^a-z0-9]+/i)
          .map((w) => w.trim().toLowerCase())
          .filter((w) => w.length >= 4 && !GENERIC_DESCRIPTOR_STOPWORDS.has(w))
          .forEach((w) => keywordTokens.add(w));
      });

      const matchRole = allowedRoles.some((r: string) => {
        const c = r.toLowerCase().trim();
        const cNorm = c.replace(/[_-]+/g, ' ').trim();
        if (!cNorm) return false;

        if (
          cNorm === 'all' ||
          cNorm === '*' ||
          cNorm === 'everyone' ||
          cNorm === 'employee' ||
          cNorm === 'employees' ||
          cNorm === 'staff'
        ) {
          return true;
        }

        if (
          (cleanRole && (c === cleanRole || cNorm === cleanRole.replace(/[_-]+/g, ' '))) ||
          (cleanDept && (c === cleanDept || cNorm === cleanDept.replace(/[_-]+/g, ' '))) ||
          (cleanDesig && (c === cleanDesig || cNorm === cleanDesig.replace(/[_-]+/g, ' ')))
        ) {
          return true;
        }

        for (const token of keywordTokens) {
          if (token === cNorm) return true;
          if (cNorm.length >= 4 && token.length >= 4) {
            if (token.includes(cNorm) || cNorm.includes(token)) {
              return true;
            }
          }
        }

        return false;
      });
      if (matchRole) return true;
    }

    // 3. If neither roles nor individual employees are restricted, accessible to staff by default
    if (allowedRoles.length === 0 && allowedEmployees.length === 0) {
      return true;
    }

    return false;
  }, [isOwner, currentEmail, currentRole, currentDepartment, currentDesignation, currentEmployeeId]);

  // Filter apps list based on user access and search keywords
  const visibleApps = useMemo(() => {
    return allApps.filter((app) => {
      // In employee mode, completely hide apps the employee has no permission for
      if (!isOwner && !isAppPermitted(app)) {
        return false;
      }

      const q = effectiveSearchQuery.toLowerCase().trim();
      const matchesSearch =
        !q ||
        app.appName.toLowerCase().includes(q) ||
        app.description.toLowerCase().includes(q) ||
        (app.category && app.category.toLowerCase().includes(q));

      const matchesCat =
        selectedCategory === 'all' ||
        (app.category && app.category.toLowerCase() === selectedCategory.toLowerCase());

      return matchesSearch && matchesCat;
    });
  }, [allApps, isOwner, isAppPermitted, effectiveSearchQuery, selectedCategory]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    visibleApps.forEach((a) => {
      if (a.category) set.add(a.category);
    });
    return ['all', ...Array.from(set)];
  }, [visibleApps]);

  // Keep refs synchronized for async / window event callbacks
  useEffect(() => {
    openTabsRef.current = openTabs;
  }, [openTabs]);

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  // Allowed satellite origins derived strictly from active registered apps & open tabs
  const allowedOrigins = useMemo(() => {
    const origins = new Set<string>();
    allApps.forEach((app) => {
      if (String(app.status || '').toLowerCase().trim() === 'active') {
        const origin = extractValidOrigin(app.url);
        if (origin) origins.add(origin);
      }
    });
    openTabs.forEach((tab) => {
      const origin = extractValidOrigin(tab.url);
      if (origin) origins.add(origin);
    });
    return origins;
  }, [allApps, openTabs]);

  const allowedOriginsRef = useRef<Set<string>>(allowedOrigins);
  useEffect(() => {
    allowedOriginsRef.current = allowedOrigins;
  }, [allowedOrigins]);

  // Broadcast theme updates to all mounted satellite iframes
  useEffect(() => {
    if (prevThemeRef.current === theme) return;
    prevThemeRef.current = theme;

    openTabsRef.current.forEach((tab) => {
      const iframe = iframeRefs.current[tab.id];
      const targetOrigin = extractValidOrigin(tab.url);
      if (iframe?.contentWindow && targetOrigin && allowedOriginsRef.current.has(targetOrigin)) {
        try {
          iframe.contentWindow.postMessage(
            { type: 'SOLARITHM_THEME_SYNC', theme },
            targetOrigin
          );
        } catch (err) {
          console.warn('[AppLauncher] Failed to sync theme to satellite:', err);
        }
      }
    });
  }, [theme]);

  // Broadcast logout to all mounted satellite iframes right before Universe signs out
  const broadcastLogoutToSatellites = useCallback(() => {
    openTabsRef.current.forEach((tab) => {
      const iframe = iframeRefs.current[tab.id];
      const targetOrigin = extractValidOrigin(tab.url);
      if (iframe?.contentWindow && targetOrigin && allowedOriginsRef.current.has(targetOrigin)) {
        try {
          iframe.contentWindow.postMessage(
            { type: 'SOLARITHM_SSO_LOGOUT' },
            targetOrigin
          );
        } catch (err) {
          console.warn('[AppLauncher] Failed to broadcast SSO logout to satellite:', err);
        }
      }
    });
  }, []);

  useEffect(() => {
    window.addEventListener('solarithm_sso_logout_request', broadcastLogoutToSatellites);
    return () => {
      window.removeEventListener('solarithm_sso_logout_request', broadcastLogoutToSatellites);
    };
  }, [broadcastLogoutToSatellites]);

  // Universe-to-Satellite postMessage SSO & Activity Bridge
  useEffect(() => {
    let isMounted = true;

    const mintSatelliteCustomToken = async (
      idToken: string,
      origin: string,
      appId: string
    ): Promise<string | null> => {
      if (functions) {
        try {
          const callable = httpsCallable<
            { idToken: string; origin: string; appId: string },
            { customToken?: string; token?: string } | string
          >(functions, 'mintSatelliteSsoToken');
          const res = await callable({ idToken, origin, appId });
          const data = res.data;
          if (typeof data === 'string' && data) return data;
          if (data && typeof data === 'object') {
            if (data.customToken) return data.customToken;
            if (data.token) return data.token;
          }
        } catch (callableErr: any) {
          const code = String(callableErr?.code || '').toLowerCase();
          if (code === 'functions/unauthenticated' || code === 'functions/permission-denied') {
            throw callableErr;
          }
          // Fall through to HTTP endpoint fallback if deployed as onRequest
        }
      }

      const region = process.env.NEXT_PUBLIC_FIREBASE_FUNCTIONS_REGION || 'us-central1';
      const projectId = auth?.app?.options?.projectId || 'solarithm-master';
      const functionUrl =
        process.env.NEXT_PUBLIC_SSO_FUNCTION_URL ||
        `https://${region}-${projectId}.cloudfunctions.net/mintSatelliteSsoToken`;

      const response = await fetch(functionUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({ idToken, origin, appId })
      });

      if (!response.ok) {
        throw new Error(`mintSatelliteSsoToken failed (${response.status})`);
      }

      const json = await response.json();
      const payload = json?.result ?? json?.data ?? json;
      if (typeof payload === 'string' && payload) return payload;
      return payload?.customToken || payload?.token || null;
    };

    const handleWindowMessage = async (event: MessageEvent) => {
      if (!event.origin || event.origin === 'null') return;
      if (!allowedOriginsRef.current.has(event.origin)) return;

      const msgData = event.data;
      if (!msgData || typeof msgData !== 'object') return;
      const msgType = (msgData as { type?: unknown }).type;
      if (typeof msgType !== 'string') return;

      // Verify message came from one of our registered open tab iframes
      const matchingTab = openTabsRef.current.find((tab) => {
        const iframeEl = iframeRefs.current[tab.id];
        return Boolean(iframeEl?.contentWindow && iframeEl.contentWindow === event.source);
      });
      if (!matchingTab) return;

      if (msgType === 'SOLARITHM_IFRAME_ACTIVITY') {
        recordActivity();
        window.dispatchEvent(new CustomEvent(IFRAME_ACTIVITY_EVENT));
        return;
      }

      if (msgType === 'SOLARITHM_SSO_READY') {
        const targetIframe = iframeRefs.current[matchingTab.id];
        const targetWindow = targetIframe?.contentWindow;
        if (!targetWindow) return;

        try {
          const idToken = await auth?.currentUser?.getIdToken();
          if (!idToken || !isMounted) return;

          const customToken = await mintSatelliteCustomToken(
            idToken,
            event.origin,
            matchingTab.appId
          );
          if (!customToken || !isMounted) return;

          // Ensure tab & iframe remained mounted across the async token exchange
          const currentIframe = iframeRefs.current[matchingTab.id];
          if (!currentIframe?.contentWindow || currentIframe.contentWindow !== targetWindow) {
            return;
          }

          targetWindow.postMessage(
            {
              type: 'SOLARITHM_SSO_TOKEN',
              customToken,
              theme: themeRef.current
            },
            event.origin
          );
        } catch (err) {
          console.warn('[AppLauncher] Satellite SSO token exchange error:', err);
        }
      }
    };

    window.addEventListener('message', handleWindowMessage);
    return () => {
      isMounted = false;
      window.removeEventListener('message', handleWindowMessage);
    };
  }, []);

  const handleSelectTab = useCallback((tabId: string) => {
    setActiveTabId(tabId);
  }, []);

  // Open an application in a Chrome-style tab
  const handleOpenInTab = useCallback((app: AppDocument) => {
    if (!app.url || app.url === '#') return;

    // If tab is already open, simply switch to it
    const existingIndex = openTabsRef.current.findIndex((t) => t.appId === app.appId);
    if (existingIndex >= 0) {
      setActiveTabId(openTabsRef.current[existingIndex].id);
      return;
    }

    // Otherwise, create new tab
    const newTab: BrowserTab = {
      id: `tab-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      appId: app.appId,
      title: app.appName,
      url: app.url,
      category: app.category,
      iframeKey: 1
    };

    setOpenTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
    setIframeLoading((prev) => ({ ...prev, [newTab.id]: true }));
  }, []);

  // Close an active or background tab
  const handleCloseTab = useCallback((e: React.MouseEvent, tabId: string) => {
    e.stopPropagation();
    delete iframeRefs.current[tabId];
    const remaining = openTabsRef.current.filter((t) => t.id !== tabId);
    setOpenTabs(remaining);
    setIframeLoading((prev) => {
      const next = { ...prev };
      delete next[tabId];
      return next;
    });

    setActiveTabId((prevActive) => {
      if (prevActive !== tabId) return prevActive;
      return remaining.length > 0 ? remaining[remaining.length - 1].id : null;
    });
  }, []);

  // Reload current iframe
  const handleReloadCurrentTab = () => {
    if (!activeTabId) return;
    setOpenTabs((prev) =>
      prev.map((t) => (t.id === activeTabId ? { ...t, iframeKey: t.iframeKey + 1 } : t))
    );
    setIframeLoading((prev) => ({ ...prev, [activeTabId]: true }));
  };

  const activeTab = useMemo(() => {
    return openTabs.find((t) => t.id === activeTabId) || null;
  }, [openTabs, activeTabId]);

  return (
    <div
      className={`w-full h-full flex-1 flex flex-col min-h-0 transition-all duration-200 ${
        isFullscreen
          ? 'fixed inset-0 z-50 bg-white dark:bg-[#121212] p-1.5'
          : activeTab
            ? 'gap-0'
            : 'gap-2.5'
      }`}
    >
      {/* 1. Chrome-Style Browser Tab Strip */}
      <div className="bg-gray-100 dark:bg-[#16181D] border border-gray-200 dark:border-[#262A33] rounded-t-2xl px-2 pt-1.5 flex items-center justify-between gap-2 overflow-x-auto select-none shadow-xs shrink-0">
        {/* Left Tabs List */}
        <div className="flex items-center space-x-1.5 flex-1 min-w-0 overflow-x-auto scrollbar-none py-0.5">
          {/* App Catalog / Launchpad Tab */}
          <button
            onClick={() => setActiveTabId(null)}
            className={`flex items-center space-x-2 px-3.5 py-1.5 rounded-t-xl text-xs font-semibold transition-all shrink-0 cursor-pointer ${
              activeTabId === null
                ? 'bg-white dark:bg-[#1E232A] text-gray-900 dark:text-white shadow-sm border-t-2 border-[#D4AF37]'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200/60 dark:hover:bg-[#20252E]'
            }`}
          >
            <LayoutGrid className="w-4 h-4 text-[#D4AF37]" />
            <span>Launchpad Catalog</span>
            <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-gray-200 dark:bg-[#2C323D] text-gray-700 dark:text-gray-300">
              {visibleApps.length}
            </span>
          </button>

          {/* Open App Tabs */}
          {openTabs.map((tab) => (
            <LauncherTabButton
              key={tab.id}
              tab={tab}
              isActive={tab.id === activeTabId}
              onSelect={handleSelectTab}
              onClose={handleCloseTab}
            />
          ))}

          {/* New Tab Button (+) */}
          <button
            onClick={() => setActiveTabId(null)}
            className="p-1.5 rounded-lg text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-[#20252E] transition-colors shrink-0 cursor-pointer"
            title="Open App Catalog (New Tab)"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>

        {/* Right Tab Strip Controls (Active Tab Actions) */}
        {activeTab && (
          <div className="flex items-center space-x-1 shrink-0 pb-1 pr-1">
            <button
              onClick={handleReloadCurrentTab}
              className="p-1.5 rounded-lg text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-[#252A35] transition-colors cursor-pointer"
              title="Reload Frame"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              onClick={() => setIsFullscreen(!isFullscreen)}
              className="p-1.5 rounded-lg text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-[#252A35] transition-colors cursor-pointer"
              title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen Browser'}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>
        )}
      </div>

      {/* 2. TAB CONTENT VIEW */}
      {!activeTab && (
        /* ================= LAUNCHPAD CATALOG VIEW ================= */
        <div className="flex-1 overflow-y-auto space-y-3.5 animate-fade-in min-h-0">
          {/* Streamlined Launchpad Control Bar */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 bg-white dark:bg-[#1A1D24] border border-gray-200 dark:border-[#2A2F3A] rounded-xl px-3 py-2 shadow-sm transition-colors">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                placeholder="Search satellite tools..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-4 py-1.5 bg-gray-50 dark:bg-[#121418] border border-gray-200 dark:border-[#333844] rounded-lg text-xs text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:border-[#D4AF37] transition-colors"
              />
            </div>

            <div className="flex items-center space-x-1.5 overflow-x-auto py-0.5">
              {categories.map((cat) => (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap capitalize cursor-pointer ${
                    selectedCategory === cat
                      ? 'bg-[#D4AF37] text-black font-semibold shadow-xs'
                      : 'bg-gray-100 dark:bg-[#1F232B] text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  {cat === 'all' ? 'All Applications' : cat}
                </button>
              ))}

              {isOwner && onNavigateToRegistry && (
                <button
                  onClick={onNavigateToRegistry}
                  className="ml-2 flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-gray-100 dark:bg-[#1F232B] hover:bg-gray-200 dark:hover:bg-[#282E39] text-gray-700 dark:text-gray-300 text-xs font-semibold border border-gray-200 dark:border-[#333844] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <AppWindow className="w-3.5 h-3.5 text-[#D4AF37]" />
                  <span>Registry</span>
                </button>
              )}
            </div>
          </div>

          {/* Apps Cards Grid */}
          {visibleApps.length === 0 ? (
            <div className="bg-white dark:bg-[#1A1D24] border border-gray-200 dark:border-[#2A2F3A] rounded-xl p-8 text-center shadow-sm">
              <div className="w-10 h-10 rounded-xl bg-[#D4AF37]/10 border border-[#D4AF37]/20 flex items-center justify-center mx-auto mb-2.5 text-[#D4AF37]">
                <Compass className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-gray-900 dark:text-white mb-1">
                No Satellite Applications Assigned
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 max-w-sm mx-auto mb-3.5">
                {searchQuery
                  ? 'No tools match your active filter keywords. Try searching for a different keyword.'
                  : 'No satellite tools have been assigned to your department yet. You can refresh the catalog or launch Solarithm Flow.'}
              </p>
              <div className="flex items-center justify-center gap-2">
                <button
                  onClick={() => setSearchQuery('')}
                  className="px-3 py-1.5 rounded-lg bg-gray-100 dark:bg-[#252A35] hover:bg-gray-200 dark:hover:bg-[#2D3342] text-gray-800 dark:text-gray-200 text-xs font-semibold border border-gray-300 dark:border-[#333844] transition-colors cursor-pointer"
                >
                  Refresh Catalog
                </button>
                <button
                  onClick={() => {
                    handleOpenInTab({
                      id: 'flow-entry',
                      appId: 'flow-entry',
                      appName: 'Solarithm Flow',
                      url: 'https://ais-dev-oad4b6k6i3m7ztfudizu5q-812710750570.asia-southeast1.run.app',
                      description: 'Project Entry & Workflow Management',
                      status: 'active',
                      allowedRoles: ['all'],
                      allowedEmployees: [],
                      createdAt: new Date().toISOString()
                    });
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-[#D4AF37] hover:bg-[#c49f2c] text-black font-bold text-xs transition-colors shadow-xs cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Zap className="w-3.5 h-3.5 text-black" />
                  <span>Launch Solarithm Flow</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
              {visibleApps.map((app) => (
                <div
                  key={app.id}
                  className="bg-white dark:bg-[#161616] border border-gray-200 dark:border-[#27272a] hover:border-[#D4AF37]/50 rounded-2xl p-4 shadow-sm transition-all flex flex-col justify-between group"
                >
                  <div>
                    <div className="flex items-start justify-between gap-3 mb-2.5">
                      <div className="flex items-center space-x-3">
                        <div className="w-9 h-9 rounded-xl bg-gray-100 dark:bg-[#222226] border border-gray-200 dark:border-[#333338] flex items-center justify-center text-[#D4AF37] group-hover:border-[#D4AF37]/40 transition-colors">
                          <Zap className="w-4 h-4 text-[#D4AF37]" />
                        </div>
                        <div>
                          <h3 className="font-bold text-sm text-gray-900 dark:text-white group-hover:text-[#D4AF37] transition-colors">
                            {app.appName}
                          </h3>
                          <span className="text-[10px] text-gray-500 dark:text-gray-400 font-mono">
                            {app.category}
                          </span>
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-500/20">
                        Active
                      </span>
                    </div>

                    <p className="text-xs text-gray-600 dark:text-gray-400 line-clamp-3 mb-3.5 leading-relaxed">
                      {app.description}
                    </p>
                  </div>

                  <div className="pt-3 border-t border-gray-100 dark:border-[#242428]">
                    <button
                      onClick={() => handleOpenInTab(app)}
                      disabled={!app.url || app.url === '#'}
                      className={`w-full inline-flex items-center justify-center space-x-1.5 px-4 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                        app.url && app.url !== '#'
                          ? 'bg-[#D4AF37] hover:bg-[#e5be3e] text-black shadow-sm'
                          : 'bg-gray-100 dark:bg-[#222222] text-gray-400 cursor-not-allowed'
                      }`}
                    >
                      <span>Open Application</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ================= EMBEDDED IFRAME BROWSER TAB VIEW (PERSISTENT MOUNT) ================= */}
      {openTabs.length > 0 && (
        <div
          className={
            activeTab
              ? 'flex-1 flex flex-col min-h-0 bg-white dark:bg-[#1A1D24] border border-t-0 border-gray-200 dark:border-[#262A33] rounded-b-2xl shadow-sm overflow-hidden'
              : 'hidden'
          }
        >
          {/* Browser Address / Security Toolbar */}
          {activeTab && (
            <div className="px-3 py-1.5 bg-gray-50 dark:bg-[#14171E] border-b border-gray-200 dark:border-[#262A33] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center space-x-2 flex-1 min-w-0">
                <span className="p-1 rounded bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 shrink-0">
                  <ShieldCheck className="w-3.5 h-3.5" />
                </span>
                <div className="flex items-center space-x-2 bg-white dark:bg-[#1F232B] border border-gray-200 dark:border-[#2E3440] px-2.5 py-1 rounded-lg flex-1 min-w-0">
                  <span className="text-[11px] font-semibold text-gray-800 dark:text-gray-200 shrink-0">
                    {activeTab.title}
                  </span>
                  <span className="text-gray-400 dark:text-gray-600">·</span>
                  <span className="text-[11px] font-mono text-gray-500 dark:text-gray-400 truncate">
                    {activeTab.url}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Iframe Container (all open tabs stay mounted to preserve SSO & state) */}
          <div className="relative flex-1 w-full h-full min-h-0 bg-white dark:bg-[#101216] overflow-hidden">
            {openTabs.map((tab) => {
              const isTabActive = tab.id === activeTabId;
              return (
                <div
                  key={`${tab.id}-${tab.iframeKey}`}
                  className={isTabActive ? 'relative w-full h-full' : 'hidden'}
                >
                  {iframeLoading[tab.id] && (
                    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-white/80 dark:bg-[#121212]/80 backdrop-blur-xs">
                      <span className="h-8 w-8 border-2 border-[#D4AF37]/30 border-t-[#D4AF37] rounded-full animate-spin mb-3" />
                      <span className="text-xs text-gray-600 dark:text-gray-300 font-medium">
                        Connecting to {tab.title}...
                      </span>
                    </div>
                  )}

                  <iframe
                    ref={(el) => {
                      if (el) {
                        iframeRefs.current[tab.id] = el;
                      } else {
                        delete iframeRefs.current[tab.id];
                      }
                    }}
                    src={tab.url}
                    title={tab.title}
                    sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
                    allow="camera; microphone; geolocation; clipboard-read; clipboard-write; fullscreen"
                    className="w-full h-full border-0"
                    onLoad={() => {
                      setIframeLoading((prev) => ({ ...prev, [tab.id]: false }));
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
