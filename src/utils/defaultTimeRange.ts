import { createContext } from 'react';
import { dateMath, dateTime, TimeRange } from '@grafana/data';
import { getTimeZoneSettings } from './timeZone';

/**
 * Admin default time range (app config `jsonData.defaultTimeRange`), the counterpart of Kibana's
 * `timepicker:timeDefaults`: the range Discover and Visualize open on when the URL carries none.
 * Each bound is a Grafana time expression (`now-1h`, `now`) or an absolute ISO date.
 */
export interface DefaultTimeRangeSetting {
  from: string;
  to: string;
}

const FALLBACK: DefaultTimeRangeSetting = { from: 'now-1h', to: 'now' };
const MAX_LEN = 64;

/**
 * jsonData is admin-editable and could hold anything: keep the setting only when both bounds are
 * short strings that parse as times and `from` is before `to`; otherwise fall back to the last hour.
 */
export function cleanDefaultTimeRange(raw: unknown): DefaultTimeRangeSetting {
  if (!raw || typeof raw !== 'object') {
    return FALLBACK;
  }
  const { from, to } = raw as Record<string, unknown>;
  if (typeof from !== 'string' || typeof to !== 'string') {
    return FALLBACK;
  }
  const f = from.trim();
  const t = to.trim();
  if (!f || !t || f.length > MAX_LEN || t.length > MAX_LEN) {
    return FALLBACK;
  }
  const { timeZone, fiscalYearStartMonth } = getTimeZoneSettings();
  const pf = dateMath.parse(f, false, timeZone, fiscalYearStartMonth);
  const pt = dateMath.parse(t, true, timeZone, fiscalYearStartMonth);
  if (!pf?.isValid() || !pt?.isValid() || pf.valueOf() >= pt.valueOf()) {
    return FALLBACK;
  }
  return { from: f, to: t };
}

/**
 * The range last used on any page of the app in this browser tab (Kibana keeps one time range across
 * apps): APM -> Discover / Visualize opens on the same range instead of the admin default.
 */
const LAST_RANGE_KEY = 'clickhouse-observe.lastTimeRange';

/** Records a page's URL range (`from` / `to` as written in the URL: `now-1h` or epoch ms). */
export function rememberTimeRange(from: string | null, to: string | null): void {
  if (!from || !to) {
    return;
  }
  const value = { from: urlBoundToSetting(from), to: urlBoundToSetting(to) };
  // cleanDefaultTimeRange hands back the FALLBACK object itself only for an invalid range.
  if (cleanDefaultTimeRange(value) === FALLBACK) {
    return;
  }
  try {
    sessionStorage.setItem(LAST_RANGE_KEY, JSON.stringify(value));
  } catch {
    // storage unavailable (private mode): the admin default applies
  }
}

function rememberedTimeRange(): DefaultTimeRangeSetting | undefined {
  try {
    const raw = sessionStorage.getItem(LAST_RANGE_KEY);
    return raw ? (JSON.parse(raw) as DefaultTimeRangeSetting) : undefined;
  } catch {
    return undefined;
  }
}

/** URL bounds are relative expressions or epoch ms; the setting format takes expressions or ISO dates. */
function urlBoundToSetting(bound: string): string {
  return /^\d{10,}$/.test(bound) ? new Date(Number(bound)).toISOString() : bound;
}

/** The setting resolved to a TimeRange now (relative bounds are evaluated at call time); the range last used in this tab wins. */
export function resolveDefaultTimeRange(setting: DefaultTimeRangeSetting = FALLBACK): TimeRange {
  const s = cleanDefaultTimeRange(rememberedTimeRange() ?? setting);
  const { timeZone, fiscalYearStartMonth } = getTimeZoneSettings();
  const from = dateMath.parse(s.from, false, timeZone, fiscalYearStartMonth) ?? dateTime(Date.now() - 3600 * 1000);
  const to = dateMath.parse(s.to, true, timeZone, fiscalYearStartMonth) ?? dateTime(Date.now());
  return { from, to, raw: { from: s.from, to: s.to } };
}

/** Provided by App from the plugin's jsonData (already cleaned). */
export const DefaultTimeRangeContext = createContext<DefaultTimeRangeSetting>(FALLBACK);
