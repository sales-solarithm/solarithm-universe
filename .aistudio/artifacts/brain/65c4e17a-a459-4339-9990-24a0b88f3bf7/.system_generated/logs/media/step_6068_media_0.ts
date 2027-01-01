'use client';

import React, { useMemo, useState } from 'react';

export interface ChartPoint {
  x: number;
  y: number;
}

/**
 * Generates a smooth horizontal-tangent cubic bezier path that stays within
 * point Y bounds (no vertical overshoot below zero or above peak).
 */
export function buildSmoothSplinePath(pts: ChartPoint[]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) {
    return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  }
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const cx = (p0.x + p1.x) / 2;
    d += ` C ${cx.toFixed(1)} ${p0.y.toFixed(1)}, ${cx.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

/**
 * Computes clean integer Y-axis ticks from 0 up to a rounded ceiling.
 */
export function computeIntegerYTicks(maxValue: number, segments = 4): number[] {
  const safeMax = Math.max(0, maxValue);
  if (safeMax <= segments) {
    const top = Math.max(segments, Math.ceil(safeMax));
    return Array.from({ length: top + 1 }, (_, i) => i);
  }
  const rawStep = Math.ceil(safeMax / segments);
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const normalized = rawStep / magnitude;
  const niceFactor =
    normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  const step = Math.max(1, niceFactor * magnitude);
  const count = Math.ceil(safeMax / step);
  return Array.from({ length: count + 1 }, (_, i) => i * step);
}

/**
 * Computes index spacing so X-axis labels remain legible across wide date ranges.
 */
export function computeXAxisLabelIndices(
  totalPoints: number,
  maxLabels = 7
): Set<number> {
  const set = new Set<number>();
  if (totalPoints <= 0) return set;
  if (totalPoints <= maxLabels) {
    for (let i = 0; i < totalPoints; i++) set.add(i);
    return set;
  }
  const step = Math.ceil((totalPoints - 1) / (maxLabels - 1));
  for (let i = 0; i < totalPoints; i += step) {
    set.add(i);
  }
  set.add(totalPoints - 1);
  return set;
}

export interface AreaSeriesConfig<T> {
  key: string;
  name: string;
  color: string;
  getValue: (row: T) => number;
  dashed?: boolean;
  noFill?: boolean;
  gradientStops?: { offset: string; color: string; opacity: number }[];
  dotFill?: string;
}

export interface LightweightAreaChartProps<T> {
  data: T[];
  getXLabel: (row: T) => string;
  series: AreaSeriesConfig<T>[];
  idPrefix: string;
  heightClassName?: string;
  showLegend?: boolean;
  emptyText?: string;
}

export function LightweightAreaChart<T>({
  data,
  getXLabel,
  series,
  idPrefix,
  heightClassName = 'h-64',
  showLegend = false,
  emptyText = 'No activity logged for the selected range.',
}: LightweightAreaChartProps<T>) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const viewWidth = 640;
  const viewHeight = 220;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 28;
  const plotW = viewWidth - padLeft - padRight;
  const plotH = viewHeight - padTop - padBottom;

  const { yTicks, maxTick, labelIndices, plottedSeries } = useMemo(() => {
    let maxVal = 0;
    for (const row of data) {
      for (const s of series) {
        const val = Number(s.getValue(row) ?? 0);
        if (Number.isFinite(val) && val > maxVal) {
          maxVal = val;
        }
      }
    }
    const ticks = computeIntegerYTicks(maxVal, 4);
    const topTick = ticks[ticks.length - 1] || 4;
    const indices = computeXAxisLabelIndices(data.length, 8);

    const mapped = series.map((s) => {
      const pts = data.map((row, i) => {
        const raw = Number(s.getValue(row) ?? 0);
        const val = Number.isFinite(raw) ? Math.max(0, raw) : 0;
        const x =
          data.length > 1
            ? padLeft + (i / (data.length - 1)) * plotW
            : padLeft + plotW / 2;
        const y = padTop + plotH - (val / topTick) * plotH;
        return { x, y, val };
      });
      const linePath = buildSmoothSplinePath(pts);
      const areaPath =
        !s.noFill && !s.dashed && pts.length > 1
          ? `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
          : '';
      return { config: s, pts, linePath, areaPath };
    });

    return {
      yTicks: ticks,
      maxTick: topTick,
      labelIndices: indices,
      plottedSeries: mapped,
    };
  }, [data, series, plotW, plotH]);

  if (data.length === 0) {
    return (
      <div
        className={`${heightClassName} w-full flex items-center justify-center rounded-lg border border-dashed border-neutral-200 dark:border-neutral-800 text-xs text-slate-500 dark:text-slate-400`}
      >
        {emptyText}
      </div>
    );
  }

  const activeIdx =
    hoverIndex !== null && hoverIndex >= 0 && hoverIndex < data.length
      ? hoverIndex
      : null;
  const activeX =
    activeIdx !== null
      ? data.length > 1
        ? padLeft + (activeIdx / (data.length - 1)) * plotW
        : padLeft + plotW / 2
      : null;

  return (
    <div className="w-full flex flex-col">
      <div className={`relative ${heightClassName} w-full`}>
        <svg
          viewBox={`0 0 ${viewWidth} ${viewHeight}`}
          className="w-full h-full overflow-visible"
          role="img"
          aria-label="Trend area chart"
          onMouseLeave={() => setHoverIndex(null)}
        >
          <defs>
            {plottedSeries.map(({ config }, idx) => {
              if (config.dashed || config.noFill) return null;
              const safeGradId = `${idPrefix}-grad-${idx}`;
              const stops = config.gradientStops ?? [
                { offset: '5%', color: config.color, opacity: 0.22 },
                { offset: '95%', color: config.color, opacity: 0.0 },
              ];
              return (
                <linearGradient
                  key={safeGradId}
                  id={safeGradId}
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="1"
                >
                  {stops.map((st) => (
                    <stop
                      key={st.offset}
                      offset={st.offset}
                      stopColor={st.color}
                      stopOpacity={st.opacity}
                    />
                  ))}
                </linearGradient>
              );
            })}
          </defs>

          {/* Horizontal dashed gridlines & Y ticks */}
          {yTicks.map((tick) => {
            const y = padTop + plotH - (tick / maxTick) * plotH;
            return (
              <g key={tick}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={viewWidth - padRight}
                  y2={y}
                  stroke="rgba(148, 163, 184, 0.16)"
                  strokeDasharray="3 3"
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fontSize={10}
                  fill="#94A3B8"
                  className="font-mono"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {/* Baseline axis */}
          <line
            x1={padLeft}
            y1={padTop + plotH}
            x2={viewWidth - padRight}
            y2={padTop + plotH}
            stroke="rgba(148, 163, 184, 0.24)"
          />

          {/* Area fills */}
          {plottedSeries.map(({ config, areaPath }, idx) =>
            areaPath ? (
              <path
                key={`area-${config.key}`}
                d={areaPath}
                fill={`url(#${idPrefix}-grad-${idx})`}
              />
            ) : null
          )}

          {/* Lines & dots */}
          {plottedSeries.map(({ config, pts, linePath }) => (
            <g key={`line-${config.key}`}>
              {linePath && (
                <path
                  d={linePath}
                  fill="none"
                  stroke={config.color}
                  strokeWidth={config.dashed ? 1.8 : 2.3}
                  strokeDasharray={config.dashed ? '4 4' : undefined}
                  strokeLinecap="round"
                />
              )}
              {!config.dashed &&
                data.length <= 18 &&
                pts.map((pt, i) => (
                  <circle
                    key={i}
                    cx={pt.x}
                    cy={pt.y}
                    r={activeIdx === i ? 4.5 : 2.6}
                    fill={config.dotFill || config.color}
                    stroke="#0F131A"
                    strokeWidth={1.2}
                  />
                ))}
              {!config.dashed &&
                data.length > 18 &&
                activeIdx !== null &&
                pts[activeIdx] && (
                  <circle
                    cx={pts[activeIdx].x}
                    cy={pts[activeIdx].y}
                    r={4.5}
                    fill={config.dotFill || config.color}
                    stroke="#0F131A"
                    strokeWidth={1.5}
                  />
                )}
            </g>
          ))}

          {/* Hover vertical guideline */}
          {activeX !== null && (
            <line
              x1={activeX}
              y1={padTop}
              x2={activeX}
              y2={padTop + plotH}
              stroke="rgba(212, 175, 55, 0.45)"
              strokeDasharray="3 3"
            />
          )}

          {/* X-axis labels */}
          {data.map((row, i) => {
            if (!labelIndices.has(i)) return null;
            const x =
              data.length > 1
                ? padLeft + (i / (data.length - 1)) * plotW
                : padLeft + plotW / 2;
            return (
              <text
                key={`xl-${i}`}
                x={x}
                y={viewHeight - 8}
                textAnchor="middle"
                fontSize={10}
                fill="#94A3B8"
                className="font-mono"
              >
                {getXLabel(row)}
              </text>
            );
          })}

          {/* Invisible hit columns for responsive pointer hover */}
          {data.map((_, i) => {
            const segW = data.length > 1 ? plotW / (data.length - 1) : plotW;
            const centerX =
              data.length > 1
                ? padLeft + (i / (data.length - 1)) * plotW
                : padLeft + plotW / 2;
            const rectX = Math.max(padLeft, centerX - segW / 2);
            const rectW = Math.min(viewWidth - padRight - rectX, segW);
            return (
              <rect
                key={`hit-${i}`}
                x={rectX}
                y={padTop}
                width={Math.max(rectW, 1)}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHoverIndex(i)}
                onClick={() => setHoverIndex((prev) => (prev === i ? null : i))}
              />
            );
          })}
        </svg>

        {/* Floating hover tooltip */}
        {activeIdx !== null && data[activeIdx] && (
          <div
            className="pointer-events-none absolute top-2 z-20 min-w-[148px] rounded-lg border border-white/15 bg-[#0F131A]/95 px-2.5 py-2 text-[11px] text-slate-100 shadow-xl backdrop-blur"
            style={{
              left:
                activeIdx > data.length * 0.6
                  ? 'auto'
                  : `calc(${((activeX ?? 0) / viewWidth) * 100}% + 10px)`,
              right:
                activeIdx > data.length * 0.6
                  ? `calc(${((viewWidth - (activeX ?? 0)) / viewWidth) * 100}% + 10px)`
                  : 'auto',
            }}
          >
            <div className="font-mono text-[10px] font-semibold text-amber-300 mb-1">
              {getXLabel(data[activeIdx])}
            </div>
            <div className="space-y-0.5">
              {series.map((s) => (
                <div
                  key={s.key}
                  className="flex items-center justify-between gap-3"
                >
                  <span className="inline-flex items-center gap-1.5 text-slate-300 truncate max-w-[140px]">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: s.color }}
                    />
                    <span className="truncate">{s.name}</span>
                  </span>
                  <span className="font-mono font-semibold tabular-nums text-white">
                    {Number(s.getValue(data[activeIdx]) ?? 0).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {showLegend && series.length > 0 && (
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-2 text-[11px] text-slate-600 dark:text-slate-300">
          {series.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <span
                className={
                  s.dashed
                    ? 'w-3 border-t-2 border-dashed inline-block'
                    : 'w-2.5 h-2.5 rounded-xs inline-block'
                }
                style={
                  s.dashed
                    ? { borderColor: s.color }
                    : { backgroundColor: s.color }
                }
              />
              <span>{s.name}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export interface EffortVsYieldDatum {
  shortName: string;
  batchCallsDialed: number;
  positiveOutcomes: number;
  unreachableRatePct: number;
}

export function LightweightEffortYieldChart({
  data,
}: {
  data: EffortVsYieldDatum[];
}) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const viewWidth = 640;
  const viewHeight = 200;
  const padLeft = 36;
  const padRight = 38;
  const padTop = 14;
  const padBottom = 28;
  const plotW = viewWidth - padLeft - padRight;
  const plotH = viewHeight - padTop - padBottom;

  const { leftTicks, maxLeft, rightTicks, linePath, linePts } = useMemo(() => {
    let maxBar = 0;
    for (const row of data) {
      maxBar = Math.max(maxBar, row.batchCallsDialed, row.positiveOutcomes);
    }
    const ticks = computeIntegerYTicks(maxBar, 4);
    const topLeft = ticks[ticks.length - 1] || 4;
    const pctTicks = [0, 25, 50, 75, 100];

    const slotW = data.length > 0 ? plotW / data.length : plotW;
    const pts = data.map((row, idx) => {
      const clampedPct = Math.max(0, Math.min(100, row.unreachableRatePct || 0));
      return {
        x: padLeft + slotW * idx + slotW / 2,
        y: padTop + plotH - (clampedPct / 100) * plotH,
        pct: clampedPct,
      };
    });

    return {
      leftTicks: ticks,
      maxLeft: topLeft,
      rightTicks: pctTicks,
      linePath: buildSmoothSplinePath(pts),
      linePts: pts,
    };
  }, [data, plotW, plotH]);

  if (data.length === 0) {
    return (
      <div className="h-52 w-full flex items-center justify-center rounded-lg border border-dashed border-neutral-200 dark:border-neutral-800 text-xs text-slate-500 dark:text-slate-400">
        No rep effort records in the selected range.
      </div>
    );
  }

  const slotW = plotW / data.length;
  const barW = Math.max(6, Math.min(22, slotW * 0.28));
  const activeIdx =
    hoverIndex !== null && hoverIndex >= 0 && hoverIndex < data.length
      ? hoverIndex
      : null;

  return (
    <div className="w-full flex flex-col">
      <div className="relative h-52 w-full">
        <svg
          viewBox={`0 0 ${viewWidth} ${viewHeight}`}
          className="w-full h-full overflow-visible"
          role="img"
          aria-label="Rep effort versus positive yield chart"
          onMouseLeave={() => setHoverIndex(null)}
        >
          {/* Gridlines & left/right Y axes */}
          {leftTicks.map((tick, idx) => {
            const y = padTop + plotH - (tick / maxLeft) * plotH;
            return (
              <g key={`lg-${idx}`}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={viewWidth - padRight}
                  y2={y}
                  stroke="rgba(148, 163, 184, 0.16)"
                  strokeDasharray="3 3"
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fontSize={10}
                  fill="#94A3B8"
                  className="font-mono"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {rightTicks.map((pct) => {
            const y = padTop + plotH - (pct / 100) * plotH;
            return (
              <text
                key={`rt-${pct}`}
                x={viewWidth - padRight + 8}
                y={y + 3.5}
                textAnchor="start"
                fontSize={10}
                fill="#F59E0B"
                className="font-mono"
              >
                {pct}%
              </text>
            );
          })}

          {/* Baseline */}
          <line
            x1={padLeft}
            y1={padTop + plotH}
            x2={viewWidth - padRight}
            y2={padTop + plotH}
            stroke="rgba(148, 163, 184, 0.24)"
          />

          {/* Bars */}
          {data.map((row, idx) => {
            const cx = padLeft + slotW * idx + slotW / 2;
            const callH = (Math.max(0, row.batchCallsDialed) / maxLeft) * plotH;
            const posH = (Math.max(0, row.positiveOutcomes) / maxLeft) * plotH;
            return (
              <g key={`bar-${idx}`}>
                {activeIdx === idx && (
                  <rect
                    x={padLeft + slotW * idx + 2}
                    y={padTop}
                    width={Math.max(slotW - 4, 2)}
                    height={plotH}
                    rx={4}
                    fill="rgba(148, 163, 184, 0.08)"
                  />
                )}
                <rect
                  x={cx - barW - 2}
                  y={padTop + plotH - callH}
                  width={barW}
                  height={Math.max(callH, 0)}
                  rx={3}
                  fill="#64748B"
                />
                <rect
                  x={cx + 2}
                  y={padTop + plotH - posH}
                  width={barW}
                  height={Math.max(posH, 0)}
                  rx={3}
                  fill="#10B981"
                />
                <text
                  x={cx}
                  y={viewHeight - 8}
                  textAnchor="middle"
                  fontSize={10}
                  fill="#94A3B8"
                  className="font-mono"
                >
                  {row.shortName.length > 9
                    ? `${row.shortName.slice(0, 8)}…`
                    : row.shortName}
                </text>
              </g>
            );
          })}

          {/* Unreachable rate % line */}
          {linePath && (
            <path
              d={linePath}
              fill="none"
              stroke="#F59E0B"
              strokeWidth={2.2}
              strokeLinecap="round"
            />
          )}
          {linePts.map((pt, idx) => (
            <circle
              key={`dot-${idx}`}
              cx={pt.x}
              cy={pt.y}
              r={activeIdx === idx ? 4.8 : 3}
              fill="#F59E0B"
              stroke="#0F131A"
              strokeWidth={1.2}
            />
          ))}

          {/* Hit targets */}
          {data.map((_, idx) => (
            <rect
              key={`slot-${idx}`}
              x={padLeft + slotW * idx}
              y={padTop}
              width={slotW}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setHoverIndex(idx)}
              onClick={() => setHoverIndex((prev) => (prev === idx ? null : idx))}
            />
          ))}
        </svg>

        {activeIdx !== null && data[activeIdx] && (
          <div
            className="pointer-events-none absolute top-2 z-20 min-w-[170px] rounded-lg border border-white/15 bg-[#0F131A]/95 px-2.5 py-2 text-[11px] text-slate-100 shadow-xl backdrop-blur"
            style={{
              left: activeIdx > data.length * 0.55 ? 'auto' : '12px',
              right: activeIdx > data.length * 0.55 ? '12px' : 'auto',
            }}
          >
            <div className="font-mono text-[10px] font-semibold text-amber-300 mb-1">
              {data[activeIdx].shortName}
            </div>
            <div className="space-y-0.5">
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 text-slate-300">
                  <span className="w-2 h-2 rounded-xs bg-[#64748B]" />
                  Batch Calls Dialed
                </span>
                <span className="font-mono font-semibold tabular-nums">
                  {data[activeIdx].batchCallsDialed.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 text-slate-300">
                  <span className="w-2 h-2 rounded-xs bg-[#10B981]" />
                  Positive Outcomes
                </span>
                <span className="font-mono font-semibold tabular-nums">
                  {data[activeIdx].positiveOutcomes.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 text-slate-300">
                  <span className="w-2 h-2 rounded-full bg-[#F59E0B]" />
                  Unreachable Rate
                </span>
                <span className="font-mono font-semibold tabular-nums">
                  {data[activeIdx].unreachableRatePct.toFixed(1)}%
                </span>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-2 text-[11px] text-slate-600 dark:text-slate-300">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-[#64748B]" />
          <span>Batch Calls Dialed</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-[#10B981]" />
          <span>Positive Outcomes (Prop + Int)</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#F59E0B]" />
          <span>Unreachable Rate (%)</span>
        </span>
      </div>
    </div>
  );
}

export interface DonutSegmentDatum {
  name: string;
  count: number;
  color: string;
}

export function LightweightDonutChart({
  data,
  totalCount,
}: {
  data: DonutSegmentDatum[];
  totalCount: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const size = 180;
  const cx = size / 2;
  const cy = size / 2;
  const radius = 62;
  const strokeWidth = 24;
  const circumference = 2 * Math.PI * radius;

  const segments = useMemo(() => {
    const valid =
      totalCount > 0
        ? data.filter((d) => d.count > 0)
        : [{ name: 'No Calls Yet', count: 1, color: '#334155' }];
    const denom = totalCount > 0 ? totalCount : 1;
    const gap = valid.length > 1 ? 2.5 : 0;

    return valid.reduce<
      Array<DonutSegmentDatum & { dashLen: number; offset: number; pct: number }>
    >((acc, item) => {
      const prevOffset =
        acc.length > 0 ? acc[acc.length - 1].offset + acc[acc.length - 1].dashLen + gap : 0;
      const pct = (item.count / denom) * 100;
      const rawLen = (item.count / denom) * circumference;
      const dashLen = Math.max(0, rawLen - gap);
      acc.push({
        ...item,
        dashLen,
        offset: prevOffset,
        pct,
      });
      return acc;
    }, []);
  }, [data, totalCount, circumference]);

  const active = hoverIdx !== null ? segments[hoverIdx] : null;

  return (
    <div className="relative h-52 w-full flex items-center justify-center">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        className="w-44 h-44 -rotate-90 overflow-visible"
        role="img"
        aria-label="Call disposition breakdown donut chart"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <circle
          cx={cx}
          cy={cy}
          r={radius}
          fill="none"
          stroke="rgba(148, 163, 184, 0.12)"
          strokeWidth={strokeWidth}
        />
        {segments.map((seg, idx) => (
          <circle
            key={seg.name}
            cx={cx}
            cy={cy}
            r={radius}
            fill="none"
            stroke={seg.color}
            strokeWidth={hoverIdx === idx ? strokeWidth + 5 : strokeWidth}
            strokeDasharray={`${seg.dashLen} ${circumference}`}
            strokeDashoffset={-seg.offset}
            className="transition-all duration-150 cursor-pointer"
            onMouseEnter={() => setHoverIdx(idx)}
            onClick={() => setHoverIdx((prev) => (prev === idx ? null : idx))}
          />
        ))}
      </svg>

      {/* Center total readout */}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-4">
        <span className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white leading-tight">
          {active && totalCount > 0
            ? active.count.toLocaleString()
            : totalCount.toLocaleString()}
        </span>
        <span className="text-[10px] text-slate-500 dark:text-slate-400 max-w-[92px] truncate">
          {active && totalCount > 0 ? `${active.name} (${active.pct.toFixed(1)}%)` : 'Logged Outcomes'}
        </span>
      </div>
    </div>
  );
}
