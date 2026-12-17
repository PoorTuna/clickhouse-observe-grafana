import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DialogHint } from './a11y/dialog';
import { copyToClipboard, valueActions } from '../actions/registry';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import { useTimeZoneSettings, zonedDateTime } from '../utils/timeZone';
import { Button, Icon, IconButton, Portal, useStyles2 } from '@grafana/ui';
import { FilterPill, VolumeDataPoint } from '../types';
import { BucketActionsPopover, bucketEnd } from './BucketActionsPopover';
import {
  brushRange,
  isPartialBucket,
  histogramDomain,
  domainSpan,
  pctToTime,
  barIndexAtTime,
} from './_histogramInterval';
import { AxisTick, timeTicks } from './_histogramTicks';
import { formatAxisNumber } from '../utils/axisNumber';
import {
  SEVERITY_COLORS,
  SEVERITY_ORDER,
  BREAKDOWN_PALETTE,
  OTHER_COLOR,
  SINGLE_STACK_COLOR,
} from '../constants';
// Bucket-interval math (resolveInterval, calcBucketInterval, fillEmptyBuckets,
// estimateBucketCount) lives in _histogramInterval.ts — pure, no React, so it's testable and
// importable without pulling in this component. Re-exported here so existing call sites
// (LogsExplorer, IntervalPicker) that import them from this module keep working unchanged.
export type { ResolvedInterval } from './_histogramInterval';
export {
  resolveInterval,
  calcBucketInterval,
  estimateBucketCount,
  fillEmptyBuckets,
  isCalendarUnit,
  isPartialBucket,
  brushRange,
  MAX_BUCKETS,
} from './_histogramInterval';

// ─── Component ───────────────────────────────────────────────────────────────

/** Minimum rendered height (px) for any non-zero stacked segment — see the render loop below. */
const MIN_SEGMENT_PX = 2;

/** Height (px) reserved below the plot for x-axis tick labels (4px gap + ~20px label band).
 *  `height` prop is the *total* block height; the plotted SVG gets `height - X_AXIS_BAND`. */
const X_AXIS_BAND = 24;

/** Height of the axis row when some tick has a second line (date / month): two 13px lines plus
 *  the 4px gap, so the second line never runs into the caption under the chart. */
const X_AXIS_BAND_TWO_LINES = 32;

/** Clear space (px) above the topmost gridline, so the tallest bar never touches the block's top
 *  edge. */
const TOP_HEADROOM = 14;

/** Target px pitch between x-axis tick labels. */
const X_TICK_TARGET_PX = 110;

export type HistogramColorMode = 'single' | 'severity' | 'breakdown';

interface VolumeHistogramProps {
  data: VolumeDataPoint[];
  timeRange: TimeRange;
  height?: number;
  /**
   * Controls how bars are colored:
   * - 'single'    → one accent color, no legend (No breakdown selected).
   * - 'severity'  → SEVERITY_COLORS ordered by SEVERITY_ORDER, no legend (default).
   * - 'breakdown' → categorical palette + legend (field breakdown active).
   */
  colorMode: HistogramColorMode;
  /** Bucket width in ms — drives single-click zoom width. */
  bucketMs: number;
  /** True while the volume query backing `data` is refetching — shows a dim overlay + spinner
   *  over the existing (stale) bars instead of silently leaving them on screen with no cue. */
  loading?: boolean;
  onSelectRange?: (from: number, to: number) => void;
  /** Fired when the user picks "Filter for value" / "Filter out value" from the popup shown
   *  after clicking a breakdown segment directly, or shift-clicking a legend entry — see
   *  BreakdownClickPopover below. Reachable in both 'breakdown' and 'severity' colorModes —
   *  severity used to be excluded, which is why the severity breakdown couldn't be filtered from
   *  the chart at all. */
  /** Field the breakdown splits on (filter target for segment/legend actions); omit to disable. */
  breakdownTarget?: { field: string };
  onAddFilter?: (pill: FilterPill) => void;
  /** Week / month / year buckets (calendar widths): bars aren't linear in time, so the axis
   *  labels bars by index and partial-bucket shading is skipped. */
  calendarBuckets?: boolean;
}

interface HoveredBucket {
  index: number;
  clientX: number;
  clientY: number;
}

interface BreakdownClickPopover {
  level: string;
  clientX: number;
  clientY: number;
}

/** Exact counts with thousands separators for the tooltip ("1,920", like Kibana; was "1.92 K"). */
function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}

/** Classic "nice number" rounding (Heckbert) — rounds to 1/2/5 × 10^n so axis ticks read like
 *  round numbers (0/1/2, 0/5/10/15/20, …) instead of raw fractions of an arbitrary max. */
function niceNumber(value: number, round: boolean): number {
  const exponent = Math.floor(Math.log10(value));
  const fraction = value / 10 ** exponent;
  let niceFraction: number;
  if (round) {
    niceFraction = fraction < 1.5 ? 1 : fraction < 3 ? 2 : fraction < 7 ? 5 : 10;
  } else {
    niceFraction = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  }
  return niceFraction * 10 ** exponent;
}

/** Evenly-spaced, round-number y-axis ticks from 0 up to a rounded max ≥ `max`. */
function niceYTicks(max: number, targetTicks = 5): number[] {
  if (max <= 0) {
    return [0];
  }
  // Counts are always integers, so a sub-1 step can only ever produce duplicate rounded ticks
  // (e.g. max=2 → step 0.5 → 0, 0.5, 1, 1.5, 2 all round to 0/1/1/2/2) — which then collide as
  // React keys below and corrupt the whole axis's rendering. Floor the step at 1.
  const step = Math.max(1, niceNumber(niceNumber(max, false) / (targetTicks - 1), true));
  const niceMax = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= niceMax + step * 0.5; v += step) {
    ticks.push(Math.round(v));
  }
  // Belt-and-suspenders: dedupe in case of any other float-rounding collision.
  return [...new Set(ticks)];
}

/** True when `next` is a different window than `prev` (an edge moved by over 10% of the span),
 *  as opposed to a relative range sliding forward by an auto-refresh. */
export function isRangeChange(prev: TimeRange, next: TimeRange): boolean {
  const span = Math.max(1, prev.to.valueOf() - prev.from.valueOf());
  return (
    Math.abs(next.from.valueOf() - prev.from.valueOf()) > span * 0.1 ||
    Math.abs(next.to.valueOf() - prev.to.valueOf()) > span * 0.1
  );
}

export function VolumeHistogram({
  data,
  timeRange: liveTimeRange,
  height = 120,
  colorMode,
  bucketMs: liveBucketMs,
  loading,
  onSelectRange,
  breakdownTarget,
  onAddFilter,
  calendarBuckets = false,
}: VolumeHistogramProps) {
  const styles = useStyles2(getStyles);
  const { timeZone } = useTimeZoneSettings();
  // The range and bucket width the bars were queried for. The time picker and interval change the
  // moment a brush / bar click lands, but the bars only follow once the refetch returns; the
  // chart keeps its old frame (old bars, old domain, old ticks) until then instead of drawing
  // the old bars against the new range, then switches to the new range in the same render as the data.
  const frame = useMemo(
    () => ({ timeRange: liveTimeRange, bucketMs: liveBucketMs }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data]
  );
  // R12-HIST: a refetch for a clearly different range (brush, bar click, picker) must not leave
  // the old full-scale chart on screen for as long as the query runs (minutes on a huge table):
  // show the new range's axis at once with no bars (the dim overlay marks it as loading) and
  // swap the buckets in when they arrive. Same-span refreshes (auto-refresh) keep their bars.
  const stale = !!loading && isRangeChange(frame.timeRange, liveTimeRange);
  const { timeRange, bucketMs } = stale ? { timeRange: liveTimeRange, bucketMs: liveBucketMs } : frame;
  // x-axis domain = exactly the queried range (null for calendar buckets: one slot per bar).
  const domain = useMemo(() => histogramDomain(timeRange, calendarBuckets), [timeRange, calendarBuckets]);
  const svgRef = useRef<SVGSVGElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Legend interaction: click a series to isolate it (hide the rest); ctrl/cmd-
  // click to toggle just that one series without touching the others. Purely a client-side view
  // filter — doesn't affect the underlying query or the "N events" total shown elsewhere.
  const [hiddenLevels, setHiddenLevels] = useState<Set<string>>(new Set());
  // Hovering a legend row dims every other series' bars. Independent of hiddenLevels
  // (isolate/toggle): a series can be hovered while others are already hidden.
  const [hoveredLevel, setHoveredLevel] = useState<string | null>(null);
  const [breakdownPopover, setBreakdownPopover] = useState<BreakdownClickPopover | null>(null);
  const canFilterBreakdown = !!breakdownTarget && !!onAddFilter;
  // A new breakdown means new series: drop hidden/hovered names and any open legend menu so an
  // isolate from the previous breakdown can't hide everything (or match a same-named value).
  const breakdownKey = `${colorMode}|${breakdownTarget?.field ?? ''}`;
  const [seenBreakdownKey, setSeenBreakdownKey] = useState(breakdownKey);
  if (seenBreakdownKey !== breakdownKey) {
    setSeenBreakdownKey(breakdownKey);
    setHiddenLevels(new Set());
    setHoveredLevel(null);
    setBreakdownPopover(null);
  }
  /** Filter for / out is offered for real values only — never the synthetic top-N "other" rest. */
  const isFilterableLevel = (level: string) =>
    canFilterBreakdown && colorMode !== 'single' && !(colorMode === 'breakdown' && level === 'other');
  // Portal content sits at the end of the document: move focus into it so a keyboard user who
  // opened it from the legend ⋮ lands on Filter for, not back at the page start.
  const popoverRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!breakdownPopover) {
      return;
    }
    // SHARED-A11Y-01: focus goes back to the legend ⋮ (the opener) when the popover closes.
    const opener = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => popoverRef.current?.querySelector<HTMLButtonElement>('button')?.focus());
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setBreakdownPopover(null);
    document.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
      if ((!document.activeElement || document.activeElement === document.body) && opener?.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [breakdownPopover]);
  const popoverHintId = useId();
  // dragStart holds the live drag-anchor value used by the imperative mouse-move math below.
  // isDragging mirrors "is a drag in progress" into state so the render below (hover band
  // visibility) doesn't read a ref during render.
  const dragStart = useRef<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const selectionRef = useRef<SVGRectElement | null>(null);
  const [hovered, setHovered] = useState<HoveredBucket | null>(null);
  // Right-click pinned tooltip (DISC-CHART-01): which bucket, and where.
  // Keyed by the bucket's start time, so a data refresh never retargets it to another bucket.
  const [pinned, setPinned] = useState<{ time: number; clientX: number; clientY: number } | null>(null);
  // Measured after each render so the tooltip can be clamped/flipped away from the right edge —
  // its content-driven width (level names, counts) isn't known until it's actually painted.
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const [tooltipWidth, setTooltipWidth] = useState(0);
  // Tracked so bars can be laid out in whole px (1px gap) instead of the coarser % math that
  // used to leave uneven-looking gaps at odd container widths. 0 until the first
  // ResizeObserver callback fires, at which point the render loop below falls back to % math for
  // that single frame.
  const [containerWidth, setContainerWidth] = useState(0);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) {
        setContainerWidth(w);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Plot height leaves room for a two-line axis; a one-line axis just leaves a little more air.
  const svgHeight = Math.max(0, height - X_AXIS_BAND_TWO_LINES);
  const plotHeight = Math.max(0, svgHeight - TOP_HEADROOM);

  const { bars, maxTotal, allLevels, colorMap } = useMemo(() => {
    if (!data.length || stale) {
      return { bars: [], maxTotal: 0, allLevels: [] as string[], colorMap: {} as Record<string, string> };
    }

    const levelSet = new Set<string>();
    let maxTotal = 0;
    const levelTotals: Record<string, number> = {};

    const bars = data.map((d) => {
      let bucketTotal = 0;
      for (const [level, count] of Object.entries(d.levels)) {
        // No case folding on the key itself — 'ERROR' and 'error' are kept as distinct series if
        // that's genuinely what the data has. Lowercasing here used to silently rewrite the
        // displayed/legend/filterable value, which is its own bug (see color/order lookups below
        // for the one place lowercase is still legitimate — a cosmetic-only lookup key, never
        // the stored/displayed value).
        levelSet.add(level);
        bucketTotal += count;
        levelTotals[level] = (levelTotals[level] ?? 0) + count;
      }
      maxTotal = Math.max(maxTotal, bucketTotal);
      return d;
    });

    let allLevels: string[];
    let colorMap: Record<string, string>;

    if (colorMode === 'breakdown') {
      // Categorical coloring: sort by total count desc, 'other' always last. 'other' is an
      // app-generated catch-all label (top-N field breakdown), not user data, so an exact-case
      // check against it is correct as-is.
      const otherKey = 'other';
      const seriesKeys = [...levelSet].filter((l) => l !== otherKey);
      seriesKeys.sort((a, b) => (levelTotals[b] ?? 0) - (levelTotals[a] ?? 0));
      if (levelSet.has(otherKey)) {
        seriesKeys.push(otherKey);
      }
      allLevels = seriesKeys;
      colorMap = {};
      let paletteIdx = 0;
      for (const key of allLevels) {
        if (key === otherKey) {
          colorMap[key] = OTHER_COLOR;
        } else {
          colorMap[key] = BREAKDOWN_PALETTE[paletteIdx % BREAKDOWN_PALETTE.length];
          paletteIdx++;
        }
      }
    } else if (colorMode === 'severity') {
      // Severity stacking ordered by SEVERITY_ORDER. SEVERITY_ORDER/SEVERITY_COLORS are lowercase
      // lookup tables for color/sort-position ONLY — .toLowerCase() here is a transient lookup
      // key, never stored and never what's displayed or filtered. 'ERROR' and 'Error' both land
      // in the same sort slot and get the same color (cosmetic convenience); the real casing is
      // preserved in `allLevels`/`colorMap`'s actual keys.
      // For each canonical order slot, keep every real-case value that matches it (case-
      // insensitively) — if data has both 'ERROR' and 'Error', both appear, in order, at
      // 'error''s position; the canonical lowercase string itself is never used as an entry.
      allLevels = [
        ...SEVERITY_ORDER.flatMap((lower) => [...levelSet].filter((l) => l.toLowerCase() === lower)),
        ...[...levelSet].filter((l) => !SEVERITY_ORDER.includes(l.toLowerCase())),
      ];
      colorMap = Object.fromEntries(
        allLevels.map((l) => [l, SEVERITY_COLORS[l.toLowerCase()] ?? SEVERITY_COLORS['unknown']])
      );
    } else {
      // Single-stack ('none'): one accent color, no legend.
      allLevels = [...levelSet];
      colorMap = Object.fromEntries(allLevels.map((l) => [l, SINGLE_STACK_COLOR]));
    }

    return { bars, maxTotal, allLevels, colorMap };
  }, [data, colorMode, stale]);

  const visibleLevels = useMemo(() => allLevels.filter((l) => !hiddenLevels.has(l)), [allLevels, hiddenLevels]);

  // The right-clicked bucket (looked up by time) and its filterable series. The synthetic "other"
  // rest-series of a field breakdown isn't a real value, so it's never offered.
  const pinnedBar = useMemo(() => (pinned ? bars.find((b) => b.time === pinned.time) ?? null : null), [pinned, bars]);
  const pinnedSeries = useMemo(
    () =>
      pinnedBar && canFilterBreakdown && colorMode !== 'single'
        ? visibleLevels
            .filter((l) => (pinnedBar.levels[l] ?? 0) > 0 && !(colorMode === 'breakdown' && l === 'other'))
            .map((l) => ({ name: l, count: pinnedBar.levels[l], color: colorMap[l] ?? OTHER_COLOR }))
        : [],
    [pinnedBar, canFilterBreakdown, colorMode, visibleLevels, colorMap]
  );

  // Re-derive the stacked max against only the currently-visible series, so isolating/hiding a
  // series rescales the chart to the remaining data instead of leaving dead headroom.
  const visibleMaxTotal = useMemo(() => {
    if (hiddenLevels.size === 0) {
      return maxTotal;
    }
    let m = 0;
    for (const bar of bars) {
      let sum = 0;
      for (const level of visibleLevels) {
        sum += bar.levels[level] ?? 0;
      }
      m = Math.max(m, sum);
    }
    return m;
  }, [bars, visibleLevels, hiddenLevels, maxTotal]);

  // Round-number y-axis (0/1/2, 0/5/10/15/20, …) instead of raw min/mid/max —
  // niceMax (the last tick) is what bar heights actually scale against, so bars and gridlines
  // always agree. Tick *count* is capped by how much vertical room there actually is. A label's
  // own line-height needs ~18px of clearance, not just its font-size, or adjacent ticks collide.
  const maxTicksForHeight = Math.max(2, Math.min(5, Math.floor(plotHeight / 18)));
  const yTicks = useMemo(
    () => niceYTicks(visibleMaxTotal, maxTicksForHeight),
    [visibleMaxTotal, maxTicksForHeight]
  );
  const niceMax = yTicks[yTicks.length - 1] || 0;

  /** y (px, from the block's top) for a given y-axis value — shared by gridlines, y-tick labels,
   *  and the bar-stacking math below so they can never drift apart. */
  function yForValue(value: number): number {
    return niceMax > 0 ? TOP_HEADROOM + plotHeight - (value / niceMax) * plotHeight : TOP_HEADROOM + plotHeight;
  }
  const baselineY = TOP_HEADROOM + plotHeight;

  const onLegendClick = (level: string, e: React.MouseEvent) => {
    // Shift-click a legend entry to filter by it — previously the legend only ever isolated/hid
    // series client-side and had no way to add a real filter, unlike clicking a bar segment.
    if (e.shiftKey && isFilterableLevel(level)) {
      setBreakdownPopover({ level, clientX: e.clientX, clientY: e.clientY });
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setHiddenLevels((prev) => {
        const next = new Set(prev);
        if (next.has(level)) {
          next.delete(level);
        } else {
          next.add(level);
        }
        return next;
      });
      return;
    }
    setHiddenLevels((prev) => {
      // Already isolated to exactly this level → clicking again shows all.
      const isolatedToThis = prev.size === allLevels.length - 1 && !prev.has(level);
      return isolatedToThis ? new Set() : new Set(allLevels.filter((l) => l !== level));
    });
  };

  // X-axis ticks. Fixed-width buckets make the axis linear in time, so ticks fall on round
  // times (15 min, 1 h, midnight, …) spaced so labels never collide (timeTicks). Calendar-width
  // buckets (week/month/year) fall back to labelling every k-th bar by its date.
  // Computed before the early return below so hook order stays stable across renders.
  const xTicks = useMemo<AxisTick[]>(() => {
    if (domain && stale) {
      return timeTicks(domain.t0, domain.t1, containerWidth, timeZone);
    }
    if (bars.length === 0) {
      return [];
    }
    const n = bars.length;
    if (domain) {
      return timeTicks(domain.t0, domain.t1, containerWidth, timeZone);
    }
    if (!calendarBuckets) {
      return timeTicks(bars[0].time, bars[n - 1].time + bucketMs, containerWidth, timeZone);
    }
    const approxCount = containerWidth > 0 ? Math.max(2, Math.floor(containerWidth / X_TICK_TARGET_PX)) : 5;
    const step = Math.max(1, Math.round(n / Math.min(n, approxCount)));
    const ticks: AxisTick[] = [];
    for (let i = 0; i < n; i += step) {
      ticks.push({
        time: bars[i].time,
        pct: (i / n) * 100,
        label: zonedDateTime(bars[i].time, timeZone).format('MMM D'),
        subLabel: i === 0 ? zonedDateTime(bars[i].time, timeZone).format('YYYY') : null,
        anchor: i === 0 ? 'start' : 'center',
      });
    }
    return ticks;
  }, [bars, containerWidth, bucketMs, calendarBuckets, timeZone, domain, stale]);
  const axisBand = xTicks.some((t) => t.subLabel) ? X_AXIS_BAND_TWO_LINES : X_AXIS_BAND;

  // A hovered bucket index is only meaningful against the `bars` array it was computed from.
  // Auto-refresh (or any new data prop) can reflow buckets under an unmoved cursor — the sliding
  // time window shifts which bucket sits at a given pixel, most noticeably at the trailing edge —
  // so a stale index would then read data from a *different* bucket than what's actually drawn
  // there. Clearing on every data change forces a fresh mousemove to re-resolve it.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHovered(null);
  }, [data]);

  const hoveredBar = hovered !== null ? bars[hovered.index] : null;

  // Measures the tooltip's actual rendered width so the position calc below can flip it to the
  // left of the cursor when it would otherwise overflow the viewport's right edge. Must stay
  // above the early return below — hooks can't be called conditionally.
  useLayoutEffect(() => {
    if (tooltipRef.current) {
      setTooltipWidth(tooltipRef.current.offsetWidth);
    }
  }, [hoveredBar]);

  if (!data.length) {
    return null;
  }

  /** Percent span (0-100) bar `i` occupies across the chart: its time span clipped to the domain,
   *  or one equal slot per bar for calendar buckets. p1 <= p0 means it lies outside the chart. */
  function slotPct(i: number): { p0: number; p1: number } {
    if (domain) {
      return domainSpan(domain, bars[i].time, bars[i].time + bucketMs);
    }
    return { p0: (i / bars.length) * 100, p1: ((i + 1) / bars.length) * 100 };
  }

  /** Whether bucket `i` is only partly inside the selected range (shaded, like Kibana). */
  function isPartialBar(i: number): boolean {
    if (calendarBuckets) {
      return false;
    }
    return isPartialBucket(bars[i].time, bucketMs, timeRange);
  }

  /** Percent across the chart's x-axis for a raw clientX — not tied to a React SVG event, so it
   *  can be reused by both the SVG's own handlers and the window-level listeners a drag attaches
   *  (see handleMouseDown) once the pointer has left the SVG's bounds. Deliberately NOT clamped
   *  to 0-100: dragging past either edge should still register as "select to the edge", which the
   *  x1/x2 min/max math below already handles regardless of sign or overshoot. */
  function getXPctFromClientX(clientX: number): number {
    const svg = svgRef.current;
    if (!svg) {
      return 0;
    }
    const rect = svg.getBoundingClientRect();
    return ((clientX - rect.left) / rect.width) * 100;
  }

  function getSvgXPct(e: React.MouseEvent<SVGSVGElement>): number {
    return getXPctFromClientX(e.clientX);
  }

  function updateSelectionRect(cur: number) {
    if (dragStart.current === null) {
      return;
    }
    const x1 = Math.min(dragStart.current, cur);
    const x2 = Math.max(dragStart.current, cur);
    if (selectionRef.current) {
      selectionRef.current.setAttribute('x', `${x1}%`);
      selectionRef.current.setAttribute('width', `${x2 - x1}%`);
      selectionRef.current.setAttribute('display', 'block');
    }
  }

  /** Bar under an x position (percent of the chart width), clamped to the bars. */
  function barIndexAtPct(pct: number): number {
    if (domain) {
      return barIndexAtTime(bars, pctToTime(domain, pct));
    }
    return Math.max(0, Math.min(bars.length - 1, Math.floor((pct / 100) * bars.length)));
  }

  const handleMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    // Ctrl+click is a right-click on macOS (it fires contextmenu too): never start a brush.
    if (!onSelectRange || e.button !== 0 || e.ctrlKey) {
      return;
    }
    dragStart.current = getSvgXPct(e);
    setIsDragging(true);
    setHovered(null);

    // A drag that leaves the SVG's bounds (mouse dips below the chart, say) shouldn't cancel —
    // tracking should continue as long as the button is held, wherever the pointer wanders.
    // Window-level listeners (not the SVG's own onMouseMove/onMouseUp) are what make that possible.
    const onWindowMouseMove = (ev: MouseEvent) => {
      updateSelectionRect(getXPctFromClientX(ev.clientX));
    };
    const onWindowMouseUp = (ev: MouseEvent) => {
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
      finishDrag(ev.clientX, ev.clientY);
    };
    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
  };

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    // While dragging, the window-level listener attached in handleMouseDown owns the selection
    // rect — this handler only needs to run for hover, which is irrelevant during a drag anyway.
    if (dragStart.current !== null) {
      return;
    }
    const pct = getSvgXPct(e);

    if (bars.length > 0) {
      const idx = barIndexAtPct(pct);
      setHovered((prev) => {
        if (prev?.index === idx && prev.clientX === e.clientX && prev.clientY === e.clientY) {
          return prev;
        }
        return { index: idx, clientX: e.clientX, clientY: e.clientY };
      });
    }
  };

  /** Which stacked segment (level) a click landed on, reconstructing the same offsets the render
   *  loop below uses so the two never drift apart. */
  function pickLevelAtY(bar: VolumeDataPoint, clientY: number): string | null {
    const svg = svgRef.current;
    if (!svg) {
      return null;
    }
    const relY = clientY - svg.getBoundingClientRect().top;
    let yOffset = baselineY;
    for (const level of visibleLevels) {
      const count = bar.levels[level] ?? 0;
      if (!count) {
        continue;
      }
      const rawH = niceMax > 0 ? (count / niceMax) * plotHeight : 0;
      const barH = Math.max(rawH, MIN_SEGMENT_PX);
      yOffset -= barH;
      if (relY >= yOffset && relY <= yOffset + barH) {
        return level;
      }
    }
    return null;
  }

  /** Shared end-of-drag logic — called from the window-level mouseup listener attached in
   *  handleMouseDown, wherever the pointer ends up (inside or outside the SVG). */
  function finishDrag(clientX: number, clientY: number) {
    if (dragStart.current === null || !onSelectRange) {
      dragStart.current = null;
      setIsDragging(false);
      return;
    }
    const end = getXPctFromClientX(clientX);
    const x1 = Math.min(dragStart.current, end);
    const x2 = Math.max(dragStart.current, end);
    dragStart.current = null;
    setIsDragging(false);
    if (selectionRef.current) {
      selectionRef.current.setAttribute('display', 'none');
    }
    if (x2 - x1 < 0.5) {
      const idx = barIndexAtPct(end);
      if ((colorMode === 'breakdown' || colorMode === 'severity') && canFilterBreakdown) {
        const level = bars[idx] ? pickLevelAtY(bars[idx], clientY) : null;
        if (level && isFilterableLevel(level)) {
          setHovered(null);
          setBreakdownPopover({ level, clientX, clientY });
          return;
        }
      }
      // Single click off any segment (or non-breakdown mode): zoom to that bucket, start to end
      // (the same range as the right-click "Filter by time").
      const t = bars[idx].time;
      onSelectRange(t, bucketEnd(t, bucketMs));
    } else {
      // A drag: the exact dragged times (whole seconds, at least one second wide), not snapped
      // to buckets; the new range is then re-bucketed like any other (Kibana's brush).
      const range = brushRange(x1, x2, bars, bucketMs, svgRef.current?.getBoundingClientRect().width ?? 0, domain);
      if (range) {
        onSelectRange(range.from, range.to);
      }
    }
  }

  const hasLegend = (colorMode === 'breakdown' || colorMode === 'severity') && allLevels.length > 0;
  const usePxBars = containerWidth > 0;

  return (
    <div className={styles.wrapper}>
      <div className={styles.mainRow}>
      <div className={styles.chartCol}>
      {/* Dim overlay + spinner while a volume refetch is in flight — without this the chart
          silently kept showing the previous (now stale) bars with no loading cue at all. */}
      {loading && (
        <div className={styles.chartLoadingOverlay} data-testid="histogram-refreshing" />
      )}
      {/* SVG bar chart, with a y-axis gutter to its left for scale reference */}
      <div className={styles.chartRow}>
        <div className={styles.yAxis} style={{ height: svgHeight }} data-testid="histogram-y-axis">
          {[...yTicks].reverse().map((tick) => (
            <span key={tick} style={{ top: `${yForValue(tick)}px` }}>
              {formatAxisNumber(tick)}
            </span>
          ))}
        </div>
        <div className={styles.container} style={{ height: svgHeight }} ref={containerRef}>
        <svg
          ref={svgRef}
          width="100%"
          height={svgHeight}
          className={`${styles.svg} ${onSelectRange ? styles.svgZoomable : ''}`}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onContextMenu={(e) => {
            if (bars.length === 0 || (!onSelectRange && !canFilterBreakdown)) {
              return;
            }
            e.preventDefault();
            // Cancel any brush a platform started for the same gesture.
            dragStart.current = null;
            setIsDragging(false);
            selectionRef.current?.setAttribute('display', 'none');
            const bar = bars[barIndexAtPct(getXPctFromClientX(e.clientX))];
            setHovered(null);
            setPinned({ time: bar.time, clientX: e.clientX, clientY: e.clientY });
          }}
          onMouseLeave={() => {
            // Only clear hover state here — an active drag is tracked by the window-level
            // listeners from handleMouseDown regardless of whether the pointer is still over the
            // SVG, so leaving must NOT cancel it (see finishDrag / getXPctFromClientX).
            setHovered(null);
          }}
        >
          {/* One horizontal gridline per round-number y-axis tick, so bars visually line up with
              the scale they're actually plotted against (niceMax), not an arbitrary split. */}
          {yTicks.map((tick) => (
            <line
              key={tick}
              x1="0%"
              x2="100%"
              y1={yForValue(tick)}
              y2={yForValue(tick)}
              className={styles.gridline}
            />
          ))}

          {/* Light vertical gridlines under each x-axis tick. */}
          {xTicks.map((tick) => (
            <line
              key={`v-${tick.time}`}
              x1={`${tick.pct}%`}
              x2={`${tick.pct}%`}
              y1={TOP_HEADROOM}
              y2={baselineY}
              className={styles.gridline}
            />
          ))}

          {/* Y-axis domain line — the solid left edge of the plot area. */}
          <line x1={0} x2={0} y1={TOP_HEADROOM} y2={baselineY} className={styles.domainLine} />

          {/* Hover highlight band — sits behind bars, hidden during drag */}
          {hovered !== null && !isDragging && (
            <rect
              x={`${slotPct(hovered.index).p0}%`}
              y={TOP_HEADROOM}
              width={`${slotPct(hovered.index).p1 - slotPct(hovered.index).p0}%`}
              height={plotHeight}
              className={styles.highlightBand}
              style={{ pointerEvents: 'none' }}
            />
          )}

          {/* Partial buckets (only partly inside the time range) get a grey band and faded bars,
              like Kibana, so a short edge bar isn't read as a real dip in volume. */}
          {bars.map((d, i) =>
            isPartialBar(i) && slotPct(i).p1 > slotPct(i).p0 ? (
              <rect
                key={`p-${d.time}`}
                data-testid="histogram-partial-bucket"
                x={`${slotPct(i).p0}%`}
                y={TOP_HEADROOM}
                width={`${slotPct(i).p1 - slotPct(i).p0}%`}
                height={plotHeight}
                className={styles.partialBand}
                style={{ pointerEvents: 'none' }}
              />
            ) : null
          )}

          {bars.map((d, i) => {
            const { p0, p1 } = slotPct(i);
            if (p1 <= p0) {
              return null; // outside the domain (e.g. the bucket that starts exactly at the range end)
            }
            const x = usePxBars ? (p0 / 100) * containerWidth : p0;
            const w = usePxBars ? Math.max(1, ((p1 - p0) / 100) * containerWidth - 1) : p1 - p0 - 0.15;
            let yOffset = baselineY;
            const partial = isPartialBar(i);

            return (
              <g key={d.time} data-testid="histogram-bar" opacity={partial ? 0.45 : undefined}>
                {visibleLevels.map((level) => {
                  const count = d.levels[level] ?? 0;
                  if (!count) {
                    return null;
                  }
                  const rawH = niceMax > 0 ? (count / niceMax) * plotHeight : 0;
                  // Any non-zero segment gets floored to MIN_SEGMENT_PX so a handful of errors
                  // stacked against tens of thousands of info logs still render as a visible
                  // sliver instead of rounding to a sub-pixel — and disappearing — segment.
                  // Stacking still works normally; this only ever grows the segment, never shrinks
                  // a larger one, so bars can slightly overshoot the top gridline in extreme
                  // imbalance cases — an acceptable tradeoff for "the error color is never invisible."
                  const barH = Math.max(rawH, MIN_SEGMENT_PX);
                  yOffset -= barH;
                  const color = colorMap[level] ?? OTHER_COLOR;
                  const dimmed = hoveredLevel !== null && level !== hoveredLevel;
                  return (
                    <rect
                      key={level}
                      x={usePxBars ? x : `${x}%`}
                      y={yOffset}
                      width={usePxBars ? w : `${w}%`}
                      height={barH}
                      fill={color}
                      opacity={dimmed ? 0.25 : 1}
                      className={styles.bar}
                    />
                  );
                })}
              </g>
            );
          })}
          {/* Selection overlay */}
          <rect
            ref={selectionRef}
            x="0%"
            y={TOP_HEADROOM}
            width="0%"
            height={plotHeight}
            className={styles.selectionRect}
            display="none"
            style={{ pointerEvents: 'none' }}
          />
        </svg>
        </div>
      </div>

      {/* x-axis ticks — width-aware reference points across the selected time range, offset by
          the same gutter width as the y-axis so they stay aligned under the bars. */}
      <div className={styles.axisRow}>
        <div className={styles.yAxisSpacer} />
        <div
          className={styles.axis}
          style={{ height: axisBand }}
          data-testid="histogram-x-axis"
          data-domain-from={domain?.t0}
          data-domain-to={domain?.t1}
        >
          {xTicks.map((tick) => (
            <span
              key={tick.time}
              className={styles.axisTick}
              style={{
                left: `${tick.pct}%`,
                transform: `translateX(${tick.anchor === 'start' ? '0' : tick.anchor === 'end' ? '-100%' : '-50%'})`,
                alignItems: tick.anchor === 'start' ? 'flex-start' : tick.anchor === 'end' ? 'flex-end' : 'center',
              }}
            >
              <span data-testid="histogram-x-tick">{tick.label}</span>
              {tick.subLabel && <span className={styles.axisTickDate}>{tick.subLabel}</span>}
            </span>
          ))}
        </div>
      </div>
      </div>

      {/* Legend — severity mode and field-breakdown mode both benefit from it; 'single' has
          only one color so a legend would add nothing (color-not-only is still satisfied via
          the numeric tooltip, which never depends on color alone). Click a series to isolate it,
          ctrl/cmd-click to toggle just that one; hover dims every other series' bars. */}
      {hasLegend && (
        <div className={styles.legend} role="list" aria-label="Histogram legend">
          {allLevels.map((level) => {
            const isHidden = hiddenLevels.has(level);
            const label = level || '(empty)';
            return (
              <div
                key={level}
                role="listitem"
                className={styles.legendRow}
                onMouseEnter={() => setHoveredLevel(level)}
                onMouseLeave={() => setHoveredLevel((prev) => (prev === level ? null : prev))}
              >
              <button
                type="button"
                aria-pressed={!isHidden}
                className={cx(styles.legendItem, isHidden && styles.legendItemHidden)}
                onClick={(e) => onLegendClick(level, e)}
                // Level name first — the narrower legend column (see styles.legend) truncates
                // longer values more readily now, so the full value needs to be recoverable on
                // hover, not just the click-behavior hint that used to be the whole tooltip.
                title={`${level || '(empty)'} — ${
                  isHidden
                    ? 'Hidden — click to isolate, ctrl/cmd-click to show'
                    : canFilterBreakdown
                    ? 'Click to isolate, ctrl/cmd-click to hide, ⋮ to filter'
                    : 'Click to isolate, ctrl/cmd-click to hide'
                }`}
              >
                <span className={styles.legendSwatchSlot}>
                  {isHidden ? (
                    <span className={styles.legendHiddenIcon} data-testid="legend-hidden-icon">
                      <Icon name="eye-slash" size="sm" />
                    </span>
                  ) : (
                    <span
                      className={styles.legendSwatch}
                      style={{ background: colorMap[level] ?? OTHER_COLOR }}
                    />
                  )}
                </span>
                <span className={styles.legendLabel}>{label}</span>
              </button>
              {isFilterableLevel(level) && (
                <IconButton
                  name="ellipsis-v"
                  size="sm"
                  className={styles.legendMenuBtn}
                  data-legend-menu
                  aria-label={`Legend actions for ${label}`}
                  aria-haspopup="true"
                  aria-expanded={breakdownPopover?.level === level}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setBreakdownPopover({ level, clientX: r.left + r.width / 2, clientY: r.bottom });
                  }}
                />
              )}
              </div>
            );
          })}
        </div>
      )}
      </div>

      {/* Hover tooltip */}
      {hoveredBar && hovered && (
        <div
          ref={tooltipRef}
          className={styles.tooltip}
          style={{
            position: 'fixed',
            // Default to the right of the cursor; flip to the left if it would overflow the
            // viewport's right edge (e.g. hovering buckets near the far-right of the chart).
            left:
              tooltipWidth && hovered.clientX + 14 + tooltipWidth > window.innerWidth
                ? Math.max(8, hovered.clientX - 14 - tooltipWidth)
                : hovered.clientX + 14,
            // Clamp so the tooltip never gets clipped off the top of the viewport.
            top: Math.max(8, hovered.clientY - 80),
            zIndex: 1000,
            pointerEvents: 'none',
          }}
        >
          <div className={styles.tooltipTime}>
            {zonedDateTime(hoveredBar.time, timeZone).format('MMM D, YYYY HH:mm:ss')}
          </div>
          {hovered && isPartialBar(hovered.index) && (
            <div className={styles.tooltipHint}>Partial bucket: only part of it is in the time range</div>
          )}
          <div className={styles.tooltipTotal}>
            Count of records {formatCount(Object.values(hoveredBar.levels).reduce((a, b) => a + b, 0))}
          </div>
          {colorMode !== 'single' &&
            visibleLevels
              .filter((level) => (hoveredBar.levels[level] ?? 0) > 0)
              .map((level) => (
                <div key={level} className={styles.tooltipRow}>
                  <span
                    className={styles.tooltipSwatch}
                    style={{ background: colorMap[level] ?? OTHER_COLOR }}
                  />
                  <span className={styles.tooltipLevel}>{level || '(empty)'}</span>
                  <span className={styles.tooltipCount}>
                    {formatCount(hoveredBar.levels[level])}
                  </span>
                </div>
              ))}
          {(onSelectRange || canFilterBreakdown) && <div className={styles.tooltipHint}>Right-click to show actions</div>}
        </div>
      )}

      {pinned && pinnedBar && (
        <BucketActionsPopover
          time={pinnedBar.time}
          bucketMs={bucketMs}
          clientX={pinned.clientX}
          clientY={pinned.clientY}
          series={pinnedSeries}
          field={breakdownTarget?.field}
          onAddFilter={onAddFilter}
          onSelectRange={onSelectRange}
          onClose={() => setPinned(null)}
        />
      )}

      {/* Breakdown-segment click popover — shown instead of instantly applying a filter, so the
          user picks "for"/"out" rather than guessing what a bare click will do. */}
      {breakdownPopover && breakdownTarget && onAddFilter && (
        <Portal>
          <div className={styles.popoverBackdrop} onClick={() => setBreakdownPopover(null)} />
          <div
            ref={popoverRef}
            className={styles.popover}
            role="dialog"
            aria-label={`Actions for ${breakdownPopover.level || '(empty)'}`}
            aria-describedby={popoverHintId}
            style={{ left: breakdownPopover.clientX, top: breakdownPopover.clientY }}
            onClick={(e) => e.stopPropagation()}
          >
            <DialogHint id={popoverHintId} />
            <div className={styles.popoverTitle} title={breakdownPopover.level}>
              {breakdownPopover.level || '(empty)'}
            </div>
            {valueActions(
              { field: breakdownTarget.field, value: breakdownPopover.level },
              { addFilter: onAddFilter, copyText: copyToClipboard },
              ['filterFor', 'filterOut']
            ).map((a) => (
              <Button
                key={a.id}
                size="sm"
                variant="secondary"
                icon={a.icon}
                fill="text"
                aria-label={a.ariaLabel}
                onClick={() => {
                  a.run();
                  setBreakdownPopover(null);
                }}
              >
                {a.tooltip}
              </Button>
            ))}
          </div>
        </Portal>
      )}
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  popoverBackdrop: css`
    position: fixed;
    inset: 0;
    z-index: 9999;
  `,
  popover: css`
    position: fixed;
    z-index: 10000;
    transform: translate(-50%, 8px);
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: ${theme.spacing(0.5)};
    background: ${theme.colors.background.primary};
    border: 1px solid ${theme.colors.border.medium};
    border-radius: ${theme.shape.radius.default};
    box-shadow: ${theme.shadows.z3};
    min-width: 180px;
  `,
  popoverTitle: css`
    padding: ${theme.spacing(0.5)} ${theme.spacing(0.5)} ${theme.spacing(0.25)};
    font-size: ${theme.typography.bodySmall.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
    color: ${theme.colors.text.primary};
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 260px;
  `,
  wrapper: css`
    display: flex;
    flex-direction: column;
    gap: 2px;
  `,
  mainRow: css`
    display: flex;
    align-items: stretch;
    gap: ${theme.spacing(1)};
  `,
  chartCol: css`
    position: relative;
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
  `,
  chartLoadingOverlay: css`
    position: absolute;
    inset: 0;
    z-index: 5;
    display: flex;
    align-items: center;
    justify-content: center;
    background: ${theme.colors.background.primary}55;
    pointer-events: none;
  `,
  chartRow: css`
    display: flex;
    align-items: stretch;
  `,
  // Fixed width (not content-sized: children below are position:absolute, out of flow, so an
  // "auto" width here would just collapse to 0). Sized for the widest y-axis label it can
  // realistically produce ("999.9 K", "1.5 M", …) plus a deliberate gap before the plot area —
  // labels sitting nearly flush against the axis line reads as cramped, so this pads it out.
  // yAxisSpacer must match exactly so the axis row below stays aligned with the bars above it.
  yAxis: css`
    position: relative;
    width: 56px;
    flex-shrink: 0;
    text-align: right;
    padding-right: ${theme.spacing(1.5)};
    font-size: 11px;
    color: ${theme.colors.text.disabled};
    font-variant-numeric: tabular-nums;
    & > span {
      position: absolute;
      right: ${theme.spacing(1.5)};
      transform: translateY(-50%);
      white-space: nowrap;
    }
  `,
  yAxisSpacer: css`
    width: 56px;
    flex-shrink: 0;
  `,
  container: css`
    width: 100%;
    flex: 1;
    min-width: 0;
  `,
  svg: css`
    display: block;
  `,
  gridline: css`
    stroke: ${theme.colors.border.weak};
    stroke-width: 1;
    shape-rendering: crispEdges;
  `,
  domainLine: css`
    stroke: ${theme.colors.border.medium};
    stroke-width: 1;
    shape-rendering: crispEdges;
  `,
  highlightBand: css`
    fill: ${theme.colors.action.hover};
  `,
  bar: css`
    transition: opacity 80ms ease;
  `,
  selectionRect: css`
    fill: ${theme.colors.primary.transparent};
    stroke: ${theme.colors.primary.border};
    stroke-width: 1;
  `,
  svgZoomable: css`
    cursor: crosshair;
    user-select: none;
  `,
  // No border — sits flush next to the chart, separated only by whitespace.
  legend: css`
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    align-self: flex-start;
    width: 200px;
    max-width: 30%;
    max-height: 100%;
    overflow-y: auto;
    padding: ${theme.spacing(1.25)} ${theme.spacing(1)} ${theme.spacing(1.25)} 0;
  `,
  axisRow: css`
    display: flex;
    align-items: flex-start;
  `,
  axis: css`
    position: relative;
    flex: 1;
    min-width: 0;
    height: ${X_AXIS_BAND}px;
    font-size: 11px;
    line-height: 13px;
    color: ${theme.colors.text.disabled};
    font-variant-numeric: tabular-nums;
  `,
  axisTick: css`
    position: absolute;
    top: ${theme.spacing(0.5)};
    display: flex;
    flex-direction: column;
    white-space: nowrap;
  `,
  axisTickDate: css`
    font-size: 11px;
  `,
  partialBand: css`
    fill: ${theme.colors.text.disabled};
    opacity: 0.12;
  `,
  legendRow: css`
    display: flex;
    align-items: center;
    min-width: 0;
    &:hover [data-legend-menu],
    &:focus-within [data-legend-menu] {
      opacity: 1;
    }
  `,
  // ⋮ appears on hover / keyboard focus of its row (spec: "Hover shows ⋮").
  legendMenuBtn: css`
    opacity: 0;
    flex-shrink: 0;
    margin: 0;
  `,
  legendItem: css`
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    background: transparent;
    border: none;
    cursor: pointer;
    padding: ${theme.spacing(0.25, 0)};
    border-radius: ${theme.shape.radius.default};
    text-align: left;
    &:hover { background: ${theme.colors.action.hover}; }
  `,
  legendItemHidden: css`
    opacity: 0.4;
  `,
  legendSwatchSlot: css`
    width: 16px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
  `,
  legendHiddenIcon: css`
    display: flex;
    color: ${theme.colors.text.secondary};
  `,
  legendSwatch: css`
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex-shrink: 0;
  `,
  legendLabel: css`
    font-size: 12px;
    color: ${theme.colors.text.primary};
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  tooltip: css`
    background: ${theme.colors.background.primary};
    border: 1px solid ${theme.colors.border.medium};
    border-radius: ${theme.shape.radius.default};
    box-shadow: ${theme.shadows.z2};
    padding: ${theme.spacing(1)};
    min-width: 160px;
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  tooltipHint: css`
    margin-top: ${theme.spacing(0.5)};
    font-size: ${theme.typography.bodySmall.fontSize};
    color: ${theme.colors.text.secondary};
  `,
  tooltipTime: css`
    font-weight: ${theme.typography.fontWeightMedium};
    color: ${theme.colors.text.primary};
    margin-bottom: ${theme.spacing(0.5)};
    white-space: nowrap;
  `,
  tooltipTotal: css`
    color: ${theme.colors.text.secondary};
    margin-bottom: ${theme.spacing(0.25)};
    font-variant-numeric: tabular-nums;
  `,
  tooltipRow: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    padding: 1px 0;
  `,
  tooltipSwatch: css`
    width: 8px;
    height: 8px;
    border-radius: 2px;
    flex-shrink: 0;
  `,
  tooltipLevel: css`
    flex: 1;
    color: ${theme.colors.text.primary};
  `,
  tooltipCount: css`
    color: ${theme.colors.text.secondary};
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  `,
});
