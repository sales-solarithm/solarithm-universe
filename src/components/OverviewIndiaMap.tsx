'use client';

import React, { useMemo, useState, useRef, useEffect, useCallback } from 'react';
import {
  ZoomIn,
  ZoomOut,
  RotateCcw,
  MapPin,
  Search,
  ChevronRight,
  Layers,
} from 'lucide-react';
import {
  INDIA_STATES,
  INDIA_STATE_BY_NAME,
  INDIA_MAP_WIDTH,
  INDIA_MAP_HEIGHT,
  lonLatToSvg,
  ringsToSvgPath,
  computeStateBounds,
  resolveProjectGeoLocation,
} from '@/src/data/indiaGeoData';

export interface OverviewIndiaMapProps {
  projects: any[];
  clients: any[];
  theme: string;
}

interface CityAggregate {
  key: string;
  city: string;
  state: string;
  lon: number;
  lat: number;
  x: number;
  y: number;
  projectCount: number;
  capacityKwp: number;
  isCityResolved: boolean;
}

interface StateAggregate {
  state: string;
  code: string;
  projectCount: number;
  capacityKwp: number;
  cx: number;
  cy: number;
  cities: CityAggregate[];
}

interface TooltipState {
  x: number;
  y: number;
  title: string;
  subtitle?: string;
  projectsDone: number;
  capacityKwp: number;
  extra?: string;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const CITY_REVEAL_ZOOM = 1.6;

function extractCapacityKwp(proj: any): number {
  const rawCap = proj?.plantCapacity ?? proj?.systemCapacity ?? proj?.capacity ?? 0;
  const rawStr = String(rawCap).trim();
  const parsedNum =
    typeof rawCap === 'number'
      ? rawCap
      : parseFloat(rawStr.replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(parsedNum) || parsedNum <= 0) return 0;

  const unitRaw = String(proj?.capacityUnit || '').trim().toUpperCase();
  const strUpper = rawStr.toUpperCase();
  if (unitRaw === 'MW' || unitRaw === 'MWP' || (!unitRaw && strUpper.includes('MW'))) {
    return parsedNum * 1000;
  }
  if (
    unitRaw === 'W' ||
    unitRaw === 'WP' ||
    (!unitRaw && /\bWP?\b/.test(strUpper) && !strUpper.includes('KW'))
  ) {
    return parsedNum / 1000;
  }
  return parsedNum;
}

function fmtKwp(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0 kWp';
  return `${val.toLocaleString('en-IN', { maximumFractionDigits: 1 })} kWp`;
}

function fmtMwp(val: number): string {
  const mwp = val / 1000;
  return `${mwp.toLocaleString('en-IN', { minimumFractionDigits: mwp >= 1 ? 2 : 3, maximumFractionDigits: 3 })} MWp`;
}

export default function OverviewIndiaMap({
  projects,
  clients,
  theme,
}: OverviewIndiaMapProps) {
  const isDark = theme === 'dark';

  // Map viewport transform state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [selectedState, setSelectedState] = useState<string | null>(null);
  const [hoveredState, setHoveredState] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const mapViewportRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{
    clientX: number;
    clientY: number;
    panX: number;
    panY: number;
    moved: boolean;
  } | null>(null);

  // Precompute SVG paths & bounds for every state once
  const stateGeometry = useMemo(() => {
    return INDIA_STATES.map((feature) => ({
      feature,
      path: ringsToSvgPath(feature.rings),
      bounds: computeStateBounds(feature),
    }));
  }, []);

  // Build fast client lookups by id and normalized name
  const clientLookups = useMemo(() => {
    const byId = new Map<string, any>();
    const byName = new Map<string, any>();
    (clients || []).forEach((c) => {
      if (!c) return;
      if (c.id) byId.set(String(c.id).trim().toLowerCase(), c);
      if (c.clientId) byId.set(String(c.clientId).trim().toLowerCase(), c);
      const name = String(c.companyName || c.name || '').trim().toLowerCase();
      if (name && !byName.has(name)) byName.set(name, c);
    });
    return { byId, byName };
  }, [clients]);

  // Aggregate projects by State & City
  const {
    stateAggregates,
    stateMap,
    allCities,
    totalMappedProjects,
    totalMappedCapacityKwp,
    unmappedCount,
    maxStateProjects,
  } = useMemo(() => {
    const sMap = new Map<
      string,
      {
        state: string;
        code: string;
        projectCount: number;
        capacityKwp: number;
        cx: number;
        cy: number;
        cityMap: Map<string, CityAggregate>;
      }
    >();

    let mapped = 0;
    let totalKwp = 0;
    let unmapped = 0;

    (projects || []).forEach((proj) => {
      if (!proj) return;

      const clientIdKey = String(proj.clientId || proj.matchedClient?.id || '')
        .trim()
        .toLowerCase();
      const clientNameKey = String(
        proj.clientName || proj.client || proj.matchedClient?.companyName || ''
      )
        .trim()
        .toLowerCase();

      const matchedClient =
        proj.matchedClient ||
        (clientIdKey ? clientLookups.byId.get(clientIdKey) : null) ||
        (clientNameKey ? clientLookups.byName.get(clientNameKey) : null) ||
        null;

      const geo = resolveProjectGeoLocation(proj, matchedClient);
      if (!geo || !geo.state) {
        unmapped += 1;
        return;
      }

      const stateFeature = INDIA_STATE_BY_NAME.get(geo.state.toLowerCase());
      if (!stateFeature) {
        unmapped += 1;
        return;
      }

      const capKwp = extractCapacityKwp(proj);
      mapped += 1;
      totalKwp += capKwp;

      let stateBucket = sMap.get(stateFeature.name);
      if (!stateBucket) {
        const centerSvg = lonLatToSvg(stateFeature.center[0], stateFeature.center[1]);
        stateBucket = {
          state: stateFeature.name,
          code: stateFeature.code,
          projectCount: 0,
          capacityKwp: 0,
          cx: centerSvg.x,
          cy: centerSvg.y,
          cityMap: new Map(),
        };
        sMap.set(stateFeature.name, stateBucket);
      }

      stateBucket.projectCount += 1;
      stateBucket.capacityKwp += capKwp;

      const cityLabel = geo.city || `${stateFeature.name} (General)`;
      const cityKey = `${stateFeature.code}::${cityLabel.toLowerCase()}`;
      let cityBucket = stateBucket.cityMap.get(cityKey);
      if (!cityBucket) {
        const pt = lonLatToSvg(geo.lon, geo.lat);
        cityBucket = {
          key: cityKey,
          city: cityLabel,
          state: stateFeature.name,
          lon: geo.lon,
          lat: geo.lat,
          x: pt.x,
          y: pt.y,
          projectCount: 0,
          capacityKwp: 0,
          isCityResolved: geo.isCityResolved,
        };
        stateBucket.cityMap.set(cityKey, cityBucket);
      }
      cityBucket.projectCount += 1;
      cityBucket.capacityKwp += capKwp;
    });

    const list: StateAggregate[] = Array.from(sMap.values())
      .map((s) => ({
        state: s.state,
        code: s.code,
        projectCount: s.projectCount,
        capacityKwp: s.capacityKwp,
        cx: s.cx,
        cy: s.cy,
        cities: Array.from(s.cityMap.values()).sort(
          (a, b) => b.projectCount - a.projectCount || b.capacityKwp - a.capacityKwp
        ),
      }))
      .sort((a, b) => b.projectCount - a.projectCount || b.capacityKwp - a.capacityKwp);

    const aggMap = new Map<string, StateAggregate>();
    const citiesFlat: CityAggregate[] = [];
    let maxProjects = 1;
    list.forEach((item) => {
      aggMap.set(item.state, item);
      if (item.projectCount > maxProjects) maxProjects = item.projectCount;
      citiesFlat.push(...item.cities);
    });

    return {
      stateAggregates: list,
      stateMap: aggMap,
      allCities: citiesFlat,
      totalMappedProjects: mapped,
      totalMappedCapacityKwp: totalKwp,
      unmappedCount: unmapped,
      maxStateProjects: maxProjects,
    };
  }, [projects, clientLookups]);

  const filteredStates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return stateAggregates;
    return stateAggregates.filter((s) => {
      if (s.state.toLowerCase().includes(q) || s.code.toLowerCase().includes(q)) return true;
      return s.cities.some((c) => c.city.toLowerCase().includes(q));
    });
  }, [stateAggregates, searchQuery]);

  // Clamp pan so map cannot be dragged offscreen
  const clampPan = useCallback((nextPan: { x: number; y: number }, targetZoom: number) => {
    const maxOffsetX = (INDIA_MAP_WIDTH * (targetZoom - 0.55)) / 2;
    const maxOffsetY = (INDIA_MAP_HEIGHT * (targetZoom - 0.55)) / 2;
    return {
      x: Math.max(-maxOffsetX, Math.min(maxOffsetX, nextPan.x)),
      y: Math.max(-maxOffsetY, Math.min(maxOffsetY, nextPan.y)),
    };
  }, []);

  const handleResetView = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setSelectedState(null);
    setTooltip(null);
  }, []);

  const handleFocusState = useCallback(
    (stateName: string) => {
      if (selectedState === stateName) {
        handleResetView();
        return;
      }

      const geoEntry = stateGeometry.find((g) => g.feature.name === stateName);
      if (!geoEntry) return;

      const { cx, cy, width, height } = geoEntry.bounds;
      const fitZoomX = (INDIA_MAP_WIDTH * 0.62) / Math.max(width, 32);
      const fitZoomY = (INDIA_MAP_HEIGHT * 0.62) / Math.max(height, 32);
      const targetZoom = Math.min(MAX_ZOOM, Math.max(2.35, Math.min(fitZoomX, fitZoomY)));

      const nextPan = {
        x: (INDIA_MAP_WIDTH / 2 - cx) * targetZoom,
        y: (INDIA_MAP_HEIGHT / 2 - cy) * targetZoom,
      };

      setSelectedState(stateName);
      setZoom(Number(targetZoom.toFixed(2)));
      setPan(clampPan(nextPan, targetZoom));
      setTooltip(null);
    },
    [selectedState, stateGeometry, clampPan, handleResetView]
  );

  const handleZoomBy = useCallback(
    (factor: number) => {
      setZoom((prevZoom) => {
        const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number((prevZoom * factor).toFixed(2))));
        if (nextZoom === MIN_ZOOM) {
          setPan({ x: 0, y: 0 });
          setSelectedState(null);
          return MIN_ZOOM;
        }
        setPan((prevPan) => {
          const ratio = nextZoom / prevZoom;
          return clampPan({ x: prevPan.x * ratio, y: prevPan.y * ratio }, nextZoom);
        });
        return nextZoom;
      });
    },
    [clampPan]
  );

  // Non-passive wheel zoom so page scroll does not hijack zooming
  useEffect(() => {
    const el = mapViewportRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const deltaFactor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      handleZoomBy(deltaFactor);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [handleZoomBy]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement)?.closest('button')) return;
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      panX: pan.x,
      panY: pan.y,
      moved: false,
    };
    setIsDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStartRef.current;
    if (!drag || !mapViewportRef.current) return;

    const rect = mapViewportRef.current.getBoundingClientRect();
    const scaleX = INDIA_MAP_WIDTH / Math.max(rect.width, 1);
    const scaleY = INDIA_MAP_HEIGHT / Math.max(rect.height, 1);
    const dxPx = e.clientX - drag.clientX;
    const dyPx = e.clientY - drag.clientY;
    if (Math.abs(dxPx) > 3 || Math.abs(dyPx) > 3) {
      drag.moved = true;
    }

    const nextPan = {
      x: drag.panX + dxPx * scaleX,
      y: drag.panY + dyPx * scaleY,
    };
    setPan(clampPan(nextPan, zoom));
    if (drag.moved) setTooltip(null);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartRef.current) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    }
    dragStartRef.current = null;
    setIsDragging(false);
  };

  const showTooltipAtEvent = (
    e: React.MouseEvent<SVGElement>,
    data: Omit<TooltipState, 'x' | 'y'>
  ) => {
    const rect = mapViewportRef.current?.getBoundingClientRect();
    if (!rect) return;
    setTooltip({
      ...data,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
  };

  const showCityPins = zoom >= CITY_REVEAL_ZOOM;
  // Smoothly reduce 3D tilt angle as user zooms in for easier pin inspection
  const tiltDegrees = Math.max(4, Math.min(18, 18 - (zoom - 1) * 4.5));
  const invZoom = 1 / Math.sqrt(zoom);

  // Subtle choropleth fill for active states
  const getStateFill = (stateName: string, isHovered: boolean, isSelected: boolean): string => {
    const agg = stateMap.get(stateName);
    if (!agg) {
      if (isHovered) return isDark ? '#2E2E30' : '#E5E7EB';
      return isDark ? '#1D2024' : '#EEF2F6';
    }
    const intensity = Math.min(1, Math.max(0.18, Math.pow(agg.projectCount / maxStateProjects, 0.55)));
    if (isSelected) return isDark ? '#D4AF37' : '#C99B1D';
    if (isHovered) return isDark ? '#E0BE4D' : '#D4AF37';

    if (isDark) {
      // Blend #3A3219 -> #B89328
      const r = Math.round(58 + (184 - 58) * intensity);
      const g = Math.round(50 + (147 - 50) * intensity);
      const b = Math.round(25 + (40 - 25) * intensity);
      return `rgb(${r}, ${g}, ${b})`;
    } else {
      // Blend #F9ECC2 -> #D4AF37
      const r = Math.round(249 + (212 - 249) * intensity);
      const g = Math.round(236 + (175 - 236) * intensity);
      const b = Math.round(194 + (55 - 194) * intensity);
      return `rgb(${r}, ${g}, ${b})`;
    }
  };

  return (
    <section
      aria-label="India Project Footprint Map"
      className="mt-6 grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch"
    >
      {/* Left Half: Interactive 3D-Styled SVG Map of India */}
      <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl overflow-hidden shadow-sm flex flex-col min-h-[500px]">
        {/* Map Header Bar */}
        <div className="px-5 py-3.5 border-b border-gray-100 dark:border-[#2A2A2A] flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#D4AF37]" />
              <h3 className="text-base font-semibold text-gray-900 dark:text-white">
                India Footprint
              </h3>
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 tabular-nums">
              {showCityPins ? 'Regional City View' : 'National State View'}
              <span className="mx-1.5" aria-hidden="true">·</span>
              {zoom.toFixed(1)}x zoom
              {selectedState ? (
                <>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span className="font-medium text-[#B8901A] dark:text-[#D4AF37]">{selectedState}</span>
                </>
              ) : null}
            </p>
          </div>

          {/* Interactive Zoom & Reset Controls */}
          <div className="flex items-center gap-1 p-1 rounded-lg bg-gray-100 dark:bg-[#141414] border border-gray-200 dark:border-[#2A2A2A]">
            <button
              type="button"
              onClick={() => handleZoomBy(1.3)}
              disabled={zoom >= MAX_ZOOM}
              title="Zoom in"
              aria-label="Zoom in map"
              className="p-1.5 rounded-md text-gray-700 dark:text-gray-200 hover:bg-white dark:hover:bg-[#242424] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleZoomBy(1 / 1.3)}
              disabled={zoom <= MIN_ZOOM}
              title="Zoom out"
              aria-label="Zoom out map"
              className="p-1.5 rounded-md text-gray-700 dark:text-gray-200 hover:bg-white dark:hover:bg-[#242424] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <div className="w-px h-4 bg-gray-300 dark:bg-[#333333] mx-0.5" />
            <button
              type="button"
              onClick={handleResetView}
              title="Reset map view"
              aria-label="Reset map view"
              className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-gray-700 dark:text-gray-200 hover:bg-white dark:hover:bg-[#242424] transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset</span>
            </button>
          </div>
        </div>

        {/* Interactive 3D Map Viewport */}
        <div
          ref={mapViewportRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerLeave={() => {
            setTooltip(null);
            setHoveredState(null);
          }}
          className={`relative flex-1 min-h-[410px] select-none overflow-hidden touch-none ${
            isDragging ? 'cursor-grabbing' : 'cursor-grab'
          } ${
            isDark
              ? 'bg-[radial-gradient(ellipse_at_center,_#25231C_0%,_#151618_68%,_#101113_100%)]'
              : 'bg-[radial-gradient(ellipse_at_center,_#FFFDF5_0%,_#F3F5F8_68%,_#E9EDF2_100%)]'
          }`}
        >
          {/* Subtle coordinate graticule */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-30 dark:opacity-20"
            style={{
              backgroundImage: isDark
                ? 'linear-gradient(to right, rgba(212,175,55,0.12) 1px, transparent 1px), linear-gradient(to bottom, rgba(212,175,55,0.12) 1px, transparent 1px)'
                : 'linear-gradient(to right, rgba(15,23,42,0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(15,23,42,0.08) 1px, transparent 1px)',
              backgroundSize: '42px 42px',
            }}
          />

          {/* 3D Perspective Stage */}
          <div
            className="w-full h-full flex items-center justify-center"
            style={{ perspective: '1150px' }}
          >
            <div
              className="w-full h-full max-w-[580px] max-h-[540px] flex items-center justify-center"
              style={{
                transform: `rotateX(${tiltDegrees}deg)`,
                transformStyle: 'preserve-3d',
                transition: isDragging ? 'none' : 'transform 380ms cubic-bezier(0.16, 1, 0.3, 1)',
              }}
            >
              <svg
                viewBox={`0 0 ${INDIA_MAP_WIDTH} ${INDIA_MAP_HEIGHT}`}
                className="w-full h-full overflow-visible"
                role="img"
                aria-label="Interactive 3D map of India showing active project states and cities"
              >
                <defs>
                  <filter id="indiaGroundShadow" x="-15%" y="-10%" width="130%" height="135%">
                    <feGaussianBlur in="SourceAlpha" stdDeviation="10" />
                    <feOffset dx="0" dy="18" result="offsetblur" />
                    <feComponentTransfer>
                      <feFuncA type="linear" slope={isDark ? '0.62' : '0.22'} />
                    </feComponentTransfer>
                    <feMerge>
                      <feMergeNode />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                  <radialGradient id="stateDotGlow" cx="50%" cy="35%" r="65%">
                    <stop offset="0%" stopColor="#F5DC7E" />
                    <stop offset="65%" stopColor="#D4AF37" />
                    <stop offset="100%" stopColor="#9A7614" />
                  </radialGradient>
                </defs>

                <g
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                    transformOrigin: `${INDIA_MAP_WIDTH / 2}px ${INDIA_MAP_HEIGHT / 2}px`,
                    transition: isDragging
                      ? 'none'
                      : 'transform 460ms cubic-bezier(0.16, 1, 0.3, 1)',
                  }}
                >
                  {/* 3D Extruded Plate Base Layers */}
                  <g
                    aria-hidden="true"
                    transform={`translate(0, ${Math.max(4, 13 * invZoom)})`}
                    filter="url(#indiaGroundShadow)"
                  >
                    {stateGeometry.map(({ feature, path }) => (
                      <path
                        key={`base3-${feature.code}`}
                        d={path}
                        fill={isDark ? '#0B0C0E' : '#B8C1CC'}
                      />
                    ))}
                  </g>
                  <g aria-hidden="true" transform={`translate(0, ${Math.max(2.5, 8 * invZoom)})`}>
                    {stateGeometry.map(({ feature, path }) => {
                      const active = stateMap.has(feature.name);
                      return (
                        <path
                          key={`base2-${feature.code}`}
                          d={path}
                          fill={
                            active
                              ? isDark
                                ? '#4A3A10'
                                : '#A78A36'
                              : isDark
                                ? '#131518'
                                : '#CBD3DC'
                          }
                        />
                      );
                    })}
                  </g>
                  <g aria-hidden="true" transform={`translate(0, ${Math.max(1.2, 4 * invZoom)})`}>
                    {stateGeometry.map(({ feature, path }) => {
                      const active = stateMap.has(feature.name);
                      return (
                        <path
                          key={`base1-${feature.code}`}
                          d={path}
                          fill={
                            active
                              ? isDark
                                ? '#6E561A'
                                : '#BE9E42'
                              : isDark
                                ? '#17191D'
                                : '#DCE2E8'
                          }
                        />
                      );
                    })}
                  </g>

                  {/* Top Interactive State Polygons */}
                  <g>
                    {stateGeometry.map(({ feature, path }) => {
                      const agg = stateMap.get(feature.name);
                      const isActive = Boolean(agg);
                      const isHovered = hoveredState === feature.name;
                      const isSelected = selectedState === feature.name;

                      return (
                        <path
                          key={feature.code}
                          d={path}
                          fill={getStateFill(feature.name, isHovered, isSelected)}
                          stroke={
                            isSelected
                              ? isDark
                                ? '#FFF3C4'
                                : '#785A0B'
                              : isHovered && isActive
                                ? '#FFF0B3'
                                : isDark
                                  ? '#2E3238'
                                  : '#FFFFFF'
                          }
                          strokeWidth={(isSelected ? 1.8 : isHovered ? 1.4 : 0.9) * invZoom}
                          strokeLinejoin="round"
                          className={`transition-colors duration-150 ${
                            isActive ? 'cursor-pointer' : 'cursor-default'
                          }`}
                          onMouseEnter={(e) => {
                            setHoveredState(feature.name);
                            if (agg) {
                              showTooltipAtEvent(e, {
                                title: feature.name,
                                subtitle: `${agg.cities.length} ${agg.cities.length === 1 ? 'area' : 'areas'} active`,
                                projectsDone: agg.projectCount,
                                capacityKwp: agg.capacityKwp,
                                extra: 'Click to zoom into cities',
                              });
                            }
                          }}
                          onMouseMove={(e) => {
                            if (agg) {
                              showTooltipAtEvent(e, {
                                title: feature.name,
                                subtitle: `${agg.cities.length} ${agg.cities.length === 1 ? 'area' : 'areas'} active`,
                                projectsDone: agg.projectCount,
                                capacityKwp: agg.capacityKwp,
                                extra: 'Click to zoom into cities',
                              });
                            }
                          }}
                          onMouseLeave={() => {
                            setHoveredState(null);
                            setTooltip(null);
                          }}
                          onClick={(e) => {
                            if (dragStartRef.current?.moved) return;
                            e.stopPropagation();
                            if (isActive) {
                              handleFocusState(feature.name);
                            }
                          }}
                        />
                      );
                    })}
                  </g>

                  {/* Zoomed-Out State Dots with Project Counts */}
                  {!showCityPins && (
                    <g>
                      {stateAggregates.map((st) => {
                        const baseRadius = Math.min(
                          19,
                          Math.max(9.5, 8.5 + Math.sqrt(st.projectCount) * 1.45)
                        );
                        const isHovered = hoveredState === st.state;
                        const isSelected = selectedState === st.state;
                        const r = baseRadius * (isHovered || isSelected ? 1.14 : 1);

                        return (
                          <g
                            key={`dot-${st.code}`}
                            transform={`translate(${st.cx}, ${st.cy})`}
                            className="cursor-pointer"
                            onMouseEnter={(e) => {
                              setHoveredState(st.state);
                              showTooltipAtEvent(e, {
                                title: st.state,
                                subtitle: `${st.cities.length} ${st.cities.length === 1 ? 'city / area' : 'cities / areas'}`,
                                projectsDone: st.projectCount,
                                capacityKwp: st.capacityKwp,
                                extra: 'Click to inspect cities',
                              });
                            }}
                            onMouseMove={(e) => {
                              showTooltipAtEvent(e, {
                                title: st.state,
                                subtitle: `${st.cities.length} ${st.cities.length === 1 ? 'city / area' : 'cities / areas'}`,
                                projectsDone: st.projectCount,
                                capacityKwp: st.capacityKwp,
                                extra: 'Click to inspect cities',
                              });
                            }}
                            onMouseLeave={() => {
                              setHoveredState(null);
                              setTooltip(null);
                            }}
                            onClick={(e) => {
                              if (dragStartRef.current?.moved) return;
                              e.stopPropagation();
                              handleFocusState(st.state);
                            }}
                          >
                            {/* Soft base ring for raised pin effect */}
                            <circle
                              r={r + 3.2}
                              fill={isDark ? 'rgba(212,175,55,0.22)' : 'rgba(184,144,26,0.2)'}
                            />
                            <circle
                              r={r}
                              fill="url(#stateDotGlow)"
                              stroke={isDark ? '#121212' : '#FFFFFF'}
                              strokeWidth={1.6}
                            />
                            <text
                              textAnchor="middle"
                              dominantBaseline="central"
                              fill="#141414"
                              fontSize={st.projectCount >= 100 ? 8.2 : 9.5}
                              fontWeight={800}
                              style={{ fontVariantNumeric: 'tabular-nums', pointerEvents: 'none' }}
                            >
                              {st.projectCount}
                            </text>
                          </g>
                        );
                      })}
                    </g>
                  )}

                  {/* Zoomed-In City / Area Pins */}
                  {showCityPins && (
                    <g>
                      {allCities.map((city) => {
                        const r =
                          Math.min(10.5, Math.max(4.6, 3.8 + Math.sqrt(city.projectCount) * 0.9)) *
                          invZoom;
                        const isDimmed =
                          selectedState !== null && city.state !== selectedState;

                        return (
                          <g
                            key={city.key}
                            transform={`translate(${city.x}, ${city.y})`}
                            opacity={isDimmed ? 0.3 : 1}
                            className="cursor-pointer transition-opacity duration-200"
                            onMouseEnter={(e) => {
                              showTooltipAtEvent(e, {
                                title: city.city,
                                subtitle: city.state,
                                projectsDone: city.projectCount,
                                capacityKwp: city.capacityKwp,
                                extra: city.isCityResolved ? undefined : 'Region centroid',
                              });
                            }}
                            onMouseMove={(e) => {
                              showTooltipAtEvent(e, {
                                title: city.city,
                                subtitle: city.state,
                                projectsDone: city.projectCount,
                                capacityKwp: city.capacityKwp,
                                extra: city.isCityResolved ? undefined : 'Region centroid',
                              });
                            }}
                            onMouseLeave={() => setTooltip(null)}
                          >
                            <circle
                              r={r * 1.65}
                              fill={isDark ? 'rgba(212,175,55,0.22)' : 'rgba(184,144,26,0.2)'}
                            />
                            <circle
                              r={r}
                              fill={isDark ? '#F2CF5B' : '#B8890D'}
                              stroke={isDark ? '#121212' : '#FFFFFF'}
                              strokeWidth={1.3 * invZoom}
                            />
                            {/* Show crisp label for active state cities or higher-volume hubs */}
                            {(!selectedState || city.state === selectedState) && (
                              <text
                                y={-(r + 4 * invZoom)}
                                textAnchor="middle"
                                fill={isDark ? '#F8FAFC' : '#111827'}
                                stroke={isDark ? '#121212' : '#FFFFFF'}
                                strokeWidth={2.6 * invZoom}
                                paintOrder="stroke"
                                fontSize={9.5 * invZoom}
                                fontWeight={700}
                                style={{ pointerEvents: 'none' }}
                              >
                                {city.city.length > 16
                                  ? `${city.city.slice(0, 14)}…`
                                  : city.city}
                              </text>
                            )}
                          </g>
                        );
                      })}
                    </g>
                  )}
                </g>
              </svg>
            </div>
          </div>

          {/* Floating Tooltip */}
          {tooltip && (
            <div
              className="pointer-events-none absolute z-20 min-w-[168px] max-w-[230px] px-3 py-2.5 rounded-lg bg-white/95 dark:bg-[#141414]/95 border border-gray-200 dark:border-[#3A3A3A] shadow-xl backdrop-blur-xs text-xs"
              style={{
                left: Math.min(
                  Math.max(12, tooltip.x + 14),
                  (mapViewportRef.current?.clientWidth || 400) - 210
                ),
                top: Math.max(12, tooltip.y - 76),
              }}
            >
              <div className="font-semibold text-gray-900 dark:text-white leading-tight">
                {tooltip.title}
              </div>
              {tooltip.subtitle && (
                <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                  {tooltip.subtitle}
                </div>
              )}
              <div className="mt-2 pt-1.5 border-t border-gray-100 dark:border-[#2A2A2A] space-y-1 tabular-nums">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-gray-500 dark:text-gray-400">Projects Done</span>
                  <span className="font-bold text-gray-900 dark:text-white">
                    {tooltip.projectsDone.toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-gray-500 dark:text-gray-400">Capacity</span>
                  <span className="font-bold text-[#B8890D] dark:text-[#D4AF37]">
                    {fmtKwp(tooltip.capacityKwp)}
                  </span>
                </div>
                {tooltip.capacityKwp >= 100 && (
                  <div className="flex items-center justify-between gap-4 text-[11px]">
                    <span className="text-gray-400">In MWp</span>
                    <span className="text-gray-600 dark:text-gray-300">
                      {fmtMwp(tooltip.capacityKwp)}
                    </span>
                  </div>
                )}
              </div>
              {tooltip.extra && (
                <div className="text-[10px] text-gray-400 dark:text-gray-500 mt-1.5">
                  {tooltip.extra}
                </div>
              )}
            </div>
          )}

          {/* Subtle Bottom Legend / Hint */}
          <div className="pointer-events-none absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-500 dark:text-gray-400">
            <span className="bg-white/85 dark:bg-[#141414]/85 backdrop-blur-xs px-2.5 py-1 rounded-md border border-gray-200/80 dark:border-[#2E2E2E]">
              {showCityPins
                ? 'Hover city pins for details · Drag to pan'
                : 'Scroll or click a state to reveal city pins'}
            </span>
            <div className="flex items-center gap-2 bg-white/85 dark:bg-[#141414]/85 backdrop-blur-xs px-2.5 py-1 rounded-md border border-gray-200/80 dark:border-[#2E2E2E]">
              <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[#F9ECC2] dark:bg-[#3A3219] border border-black/10 dark:border-white/10" />
              <span>Lower</span>
              <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[#D4AF37]" />
              <span>Higher</span>
            </div>
          </div>
        </div>
      </div>

      {/* Right Half: Scrollable State Summary Cards */}
      <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] rounded-xl shadow-sm flex flex-col min-h-[500px] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-gray-100 dark:border-[#2A2A2A] space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                <MapPin className="w-4 h-4 text-[#D4AF37]" />
                <span>State Summary</span>
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 tabular-nums">
                {stateAggregates.length} active {stateAggregates.length === 1 ? 'state' : 'states'}
                <span className="mx-1.5" aria-hidden="true">·</span>
                {totalMappedProjects.toLocaleString('en-IN')} projects
                <span className="mx-1.5" aria-hidden="true">·</span>
                {fmtMwp(totalMappedCapacityKwp)}
              </p>
            </div>
            {selectedState && (
              <button
                type="button"
                onClick={handleResetView}
                className="text-xs font-medium text-[#B8890D] dark:text-[#D4AF37] hover:underline whitespace-nowrap shrink-0"
              >
                Show all India
              </button>
            )}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search state or city..."
              aria-label="Filter states or cities"
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#2E2E2E] text-gray-900 dark:text-white placeholder:text-gray-400 focus:outline-none focus:border-[#D4AF37]"
            />
          </div>
        </div>

        {/* Scrollable State Cards */}
        <div className="flex-1 overflow-y-auto max-h-[430px] divide-y divide-gray-100 dark:divide-[#2A2A2A]">
          {stateAggregates.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
              <MapPin className="w-8 h-8 text-gray-300 dark:text-gray-600 mb-2" />
              <p className="text-sm font-medium text-gray-700 dark:text-gray-300">
                No mapped project locations yet
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 max-w-xs">
                Add a city, state, or client GSTIN to your projects to plot them across India.
              </p>
            </div>
          ) : filteredStates.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-14 px-6 text-center">
              <p className="text-sm text-gray-600 dark:text-gray-400">
                No states match &ldquo;{searchQuery}&rdquo;.
              </p>
            </div>
          ) : (
            filteredStates.map((st) => {
              const isSelected = selectedState === st.state;
              const sharePct =
                totalMappedCapacityKwp > 0
                  ? Math.round((st.capacityKwp / totalMappedCapacityKwp) * 100)
                  : 0;
              const topCities = st.cities
                .slice(0, 3)
                .map((c) => c.city)
                .join(', ');
              const extraCitiesCount = Math.max(0, st.cities.length - 3);

              return (
                <button
                  key={st.code}
                  type="button"
                  onClick={() => handleFocusState(st.state)}
                  className={`w-full text-left px-5 py-3.5 transition-colors flex flex-col gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#D4AF37] ${
                    isSelected
                      ? 'bg-[#D4AF37]/10 dark:bg-[#D4AF37]/12'
                      : 'hover:bg-gray-50 dark:hover:bg-[#252525]/70'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                          {st.state}
                        </span>
                        <span className="text-[11px] text-gray-400 dark:text-gray-500 tabular-nums shrink-0">
                          {st.code}
                        </span>
                      </div>
                      <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5 truncate">
                        {topCities}
                        {extraCitiesCount > 0 ? ` +${extraCitiesCount} more` : ''}
                      </p>
                    </div>
                    <ChevronRight
                      className={`w-4 h-4 shrink-0 mt-0.5 transition-transform duration-150 ${
                        isSelected
                          ? 'text-[#D4AF37] translate-x-0.5'
                          : 'text-gray-300 dark:text-gray-600'
                      }`}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs tabular-nums">
                    <div>
                      <span className="text-[11px] text-gray-500 dark:text-gray-400">
                        Projects Done
                      </span>
                      <div className="text-sm font-bold text-gray-900 dark:text-white mt-0.5">
                        {st.projectCount.toLocaleString('en-IN')}
                      </div>
                    </div>
                    <div className="text-right">
                      <span className="text-[11px] text-gray-500 dark:text-gray-400">
                        Total Capacity Designed
                      </span>
                      <div className="text-sm font-bold text-[#B8890D] dark:text-[#D4AF37] mt-0.5">
                        {fmtKwp(st.capacityKwp)}
                      </div>
                      <div className="text-[11px] text-gray-500 dark:text-gray-400">
                        {fmtMwp(st.capacityKwp)}
                      </div>
                    </div>
                  </div>

                  {/* Subtle capacity share indicator */}
                  <div className="flex items-center gap-2.5">
                    <div className="flex-1 h-1.5 rounded-full bg-gray-100 dark:bg-[#141414] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#D4AF37] transition-all duration-300"
                        style={{ width: `${Math.max(2, sharePct)}%` }}
                      />
                    </div>
                    <span className="text-[10px] text-gray-500 dark:text-gray-400 tabular-nums shrink-0">
                      {sharePct}% share
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer totals & optional unmapped caption */}
        <div className="px-5 py-2.5 border-t border-gray-100 dark:border-[#2A2A2A] bg-gray-50/70 dark:bg-[#181818] flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-500 dark:text-gray-400 tabular-nums">
          <span>
            Total: <strong className="text-gray-800 dark:text-gray-200">{fmtKwp(totalMappedCapacityKwp)}</strong>
          </span>
          {unmappedCount > 0 ? (
            <span>
              {unmappedCount} {unmappedCount === 1 ? 'project' : 'projects'} without state/city info
            </span>
          ) : (
            <span>All projects mapped</span>
          )}
        </div>
      </div>
    </section>
  );
}
