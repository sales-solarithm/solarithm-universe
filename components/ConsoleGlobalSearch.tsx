'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Search, X } from 'lucide-react';

interface ConsoleGlobalSearchProps {
  navTargets: string[];
  projects: any[];
  clients: any[];
  onSelectModule: (tabName: string) => void;
  onJumpProject: (query: string) => void;
  onJumpClient: (query: string) => void;
}

const ConsoleGlobalSearch = React.memo(function ConsoleGlobalSearch({
  navTargets,
  projects,
  clients,
  onSelectModule,
  onJumpProject,
  onJumpClient,
}: ConsoleGlobalSearchProps) {
  const [consoleSearch, setConsoleSearch] = useState('');
  const [isConsoleSearchOpen, setIsConsoleSearchOpen] = useState(false);
  const consoleSearchRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (consoleSearchRef.current && !consoleSearchRef.current.contains(event.target as Node)) {
        setIsConsoleSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const consoleSearchResults = useMemo(() => {
    const q = consoleSearch.trim().toLowerCase();
    if (!q) return [];

    const items: Array<{
      id: string;
      type: 'Module' | 'Project' | 'Client';
      label: string;
      subtitle: string;
      onSelect: () => void;
    }> = [];

    for (const navName of navTargets) {
      if (navName.toLowerCase().includes(q)) {
        items.push({
          id: `nav-${navName}`,
          type: 'Module',
          label: navName === 'Settings' ? 'Company Settings' : navName,
          subtitle: 'Jump to workspace module',
          onSelect: () => onSelectModule(navName),
        });
        if (items.length >= 10) return items;
      }
    }

    for (const p of projects || []) {
      const pName = String(p.projectName || p.name || '').trim();
      const pNum = String(p.projectNumber || p.projectNo || '').trim();
      const cName = String(p.clientName || '').trim();
      if (
        pName.toLowerCase().includes(q) ||
        pNum.toLowerCase().includes(q) ||
        cName.toLowerCase().includes(q)
      ) {
        items.push({
          id: `proj-${p.id || pNum || pName}`,
          type: 'Project',
          label: pName || pNum || 'Untitled Project',
          subtitle: [pNum, cName].filter(Boolean).join(' · ') || 'Project Directory',
          onSelect: () => onJumpProject(pName || pNum),
        });
        if (items.length >= 10) return items;
      }
    }

    for (const c of clients || []) {
      const cName = String(c.companyName || c.name || '').trim();
      const contact = String(c.contactPerson || c.email || '').trim();
      if (cName.toLowerCase().includes(q) || contact.toLowerCase().includes(q)) {
        items.push({
          id: `client-${c.id || cName}`,
          type: 'Client',
          label: cName || 'Unnamed Client',
          subtitle: [c.pricingCategory || 'Standard', contact].filter(Boolean).join(' · '),
          onSelect: () => onJumpClient(cName),
        });
        if (items.length >= 10) return items;
      }
    }

    return items;
  }, [consoleSearch, navTargets, projects, clients, onSelectModule, onJumpProject, onJumpClient]);

  return (
    <div ref={consoleSearchRef} className="hidden md:block relative w-64 lg:w-80 mr-2">
      <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
        <Search className="h-4 w-4 text-gray-400" />
      </div>
      <input
        type="text"
        value={consoleSearch}
        onChange={(e) => {
          setConsoleSearch(e.target.value);
          setIsConsoleSearchOpen(true);
        }}
        onFocus={() => setIsConsoleSearchOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setIsConsoleSearchOpen(false);
          } else if (e.key === 'Enter' && consoleSearchResults.length > 0) {
            e.preventDefault();
            consoleSearchResults[0].onSelect();
            setConsoleSearch('');
            setIsConsoleSearchOpen(false);
          }
        }}
        className="block w-full pl-9 pr-8 py-1.5 border border-gray-300 dark:border-[#333333] rounded-lg text-xs bg-gray-50 dark:bg-[#121212] text-gray-900 dark:text-gray-200 placeholder-gray-400 focus:outline-none focus:border-[#D4AF37] transition-colors"
        placeholder="Search console..."
        aria-label="Search modules, projects, and clients"
      />
      {consoleSearch && (
        <button
          type="button"
          onClick={() => {
            setConsoleSearch('');
            setIsConsoleSearchOpen(false);
          }}
          className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 cursor-pointer"
          aria-label="Clear console search"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
      {isConsoleSearchOpen && consoleSearch.trim().length > 0 && (
        <div className="absolute left-0 right-0 mt-1.5 bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl shadow-xl overflow-hidden z-50 max-h-80 overflow-y-auto">
          {consoleSearchResults.length === 0 ? (
            <div className="px-3.5 py-3 text-xs text-gray-500 dark:text-gray-400">
              No matching modules, projects, or clients.
            </div>
          ) : (
            <ul className="divide-y divide-gray-100 dark:divide-[#2A2A2A]">
              {consoleSearchResults.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => {
                      item.onSelect();
                      setConsoleSearch('');
                      setIsConsoleSearchOpen(false);
                    }}
                    className="w-full px-3.5 py-2 text-left hover:bg-gray-50 dark:hover:bg-[#262626] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-gray-900 dark:text-white truncate">{item.label}</p>
                      <p className="text-[10px] text-gray-500 dark:text-gray-400 truncate">{item.subtitle}</p>
                    </div>
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-gray-100 dark:bg-[#2C2C2C] text-gray-600 dark:text-gray-300 shrink-0">
                      {item.type}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
});

export default ConsoleGlobalSearch;
