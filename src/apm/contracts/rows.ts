/** Row value readers shared by the APM contracts (ClickHouse values as the datasource returns them). */

/** DateTime values arrive as epoch ms (number) or a date string, depending on the frame. */
export function toMillis(v: unknown): number {
  if (typeof v === 'number') {
    return v;
  }
  const s = String(v);
  const n = Date.parse(s.includes('T') ? s : `${s.replace(' ', 'T')}Z`);
  return Number.isNaN(n) ? 0 : n;
}

/** An Array(number) column; anything else reads as empty. */
export function numbers(v: unknown): number[] {
  return Array.isArray(v) ? v.map(Number) : [];
}
