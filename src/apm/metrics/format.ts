/** Value formatting of the Metrics / Infrastructure tables (same formatter as Visualize). */
import { formatValue, ValueFormat } from '../../lens/metricOptions';
import { formatDuration, NOT_AVAILABLE } from '../format';

export type CellFormat = 'bytes' | 'percent' | 'number' | 'cores';

const FORMATS: Record<CellFormat, ValueFormat> = {
  bytes: { id: 'bytes', decimals: 1 },
  percent: { id: 'percent', decimals: 1 },
  number: { id: 'custom', pattern: '0,0.00' },
  cores: { id: 'custom', pattern: '0.000' },
};

export function formatCell(v: number | null | undefined, format: CellFormat): string {
  if (v === null || v === undefined) {
    return NOT_AVAILABLE;
  }
  return format === 'number' ? formatPlain(v) : formatValue(v, FORMATS[format], String);
}

/** A stat tile's value in the panel's format (`seconds` panels are drawn as a duration). */
export function formatTile(v: number | null | undefined, format: string): string {
  if (format === 'seconds') {
    return v === null || v === undefined ? NOT_AVAILABLE : formatDuration(v * 1000);
  }
  return formatCell(v, format === 'bytes' || format === 'percent' ? format : 'number');
}

/** Counts without decimals, fractions with up to 2 (3 below 1) and no trailing zeros. */
function formatPlain(v: number): string {
  if (!Number.isFinite(v)) {
    return NOT_AVAILABLE;
  }
  const maximumFractionDigits = Number.isInteger(v) ? 0 : Math.abs(v) < 1 ? 3 : 2;
  return v.toLocaleString('en-US', { maximumFractionDigits });
}

/** `ea78e92c-c4d9-...` -> `ea78e92c...` (APM-MET-05). */
export function shortInstance(v: string): string {
  return v.length > 12 ? `${v.slice(0, 8)}...` : v;
}
