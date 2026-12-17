/**
 * Correlation contracts (APM-CORR-01 / APM-LIC-06/07; DC-TXN-05..09 re-based in
 * docs/spec/apm/rebase/transactions-correlations.md). Every query reads raw `otel_traces` of one
 * transaction group; the candidate fields are the resource and span attribute keys, read by
 * ARRAY JOIN over both maps. The statistics are in ../correlations/stats.ts.
 */
import { quoteString } from '../../sql/queryBuilder';
import { MIN_DOCS, MIN_FAILED_DOCS, percentileLevels } from '../correlations/stats';
import { RAW_FAILED } from '../sql/raw';
import { GroupInput, groupScope, table } from './transaction';
import { ContractQuery } from './useContract';

export type AttributeScope = 'resource' | 'span';

export interface FieldValue {
  field: string;
  value: string;
  scope: AttributeScope;
}

export interface LatencyStats {
  total: number;
  /** Latency percentiles 2..98 in microseconds. */
  percentiles: number[];
}

export interface PairCounts extends FieldValue {
  /** Transactions of the value per latency range. */
  counts: number[];
}

export interface LatencyPairs {
  /** Transactions of the (sampled) group per latency range. */
  overall: number[];
  pairs: PairCounts[];
}

export interface FailedPair extends FieldValue {
  /** Failed transactions with the value. */
  failed: number;
  /** All transactions with the value. */
  total: number;
}

export interface FieldTopValues {
  values: Array<{ value: string; count: number }>;
  sampleSize: number;
}

/** Values kept per field (Kibana: top 20 pairs per field for latency). */
export const VALUES_PER_FIELD = 20;
/** Top values listed in the field popover. */
export const TOP_VALUES = 10;
/** Transactions the field popover samples (Kibana samplerShardSize). */
export const FIELD_SAMPLE_SIZE = 5000;
/** Largest number of transactions the pair scan reads; bigger groups are sampled by span id hash. */
export const MAX_SCAN_DOCS = 100_000;
/** Safety cap of failed (field, value) rows. */
const MAX_FAILED_PAIRS = 5000;
/** Longest value that is a candidate (longer ones are identifiers or payloads). */
const MAX_VALUE_LENGTH = 200;
const SETTINGS = 'SETTINGS max_execution_time = 30, max_memory_usage = 2000000000';

/** Identity and free-form keys: every value is unique, so they never explain anything (DC-TXN-05). */
export const EXCLUDED_FIELDS = [
  'session.id',
  'enduser.id',
  'user.id',
  'process.pid',
  'process.parent_pid',
  'process.command_args',
  'process.command_line',
  'process.command',
  'url.query',
  'url.full',
  'network.peer.port',
  'network.peer.address',
  'client.port',
  'client.address',
  'thread.id',
  'thread.name',
  'rpc.request.metadata.traceparent',
  'http.request.header.traceparent',
  'exception.stacktrace',
  'exception.message',
  'db.statement',
  'db.query.text',
] as const;

/** Rows of (field, value, scope) for every attribute of every transaction in scope. */
const ATTRIBUTE_JOIN = `ARRAY JOIN arrayConcat(
  arrayMap(a -> (a.1, a.2, 'resource'), CAST(ResourceAttributes AS Array(Tuple(String, String)))),
  arrayMap(a -> (a.1, a.2, 'span'), CAST(SpanAttributes AS Array(Tuple(String, String))))) AS kv`;

/** Attribute rows that can be candidates. */
const CANDIDATE_FILTER = `kv.2 != '' AND length(kv.2) <= ${MAX_VALUE_LENGTH} AND kv.1 NOT IN (${EXCLUDED_FIELDS.map(quoteString).join(', ')})`;

/** DC-TXN-07 (a): group size and the 2nd..98th latency percentiles. */
export function latencyStatsQuery(input: GroupInput): ContractQuery<LatencyStats> {
  return {
    id: 'DC-TXN-07a',
    source: 'raw',
    sql: `SELECT count() AS total, quantilesExact(${percentileLevels().join(', ')})(dur) AS qs
FROM (SELECT intDiv(Duration, 1000) AS dur FROM ${table(input)} WHERE ${groupScope(input).join('\n  AND ')})
${SETTINGS}`,
    map: (rows) => ({
      total: Number(rows[0]?.total ?? 0),
      percentiles: (Array.isArray(rows[0]?.qs) ? (rows[0].qs as unknown[]) : []).map(Number),
    }),
  };
}

/**
 * DC-TXN-06 + 07 (b): per-range counts of the whole group and of the top values of every field.
 * `edges` are the range bounds in microseconds; `sampleMod` > 1 reads every n-th transaction.
 */
export function latencyPairsQuery(input: GroupInput, edges: number[], sampleMod: number): ContractQuery<LatencyPairs> {
  const scope = [...groupScope(input), ...sampling(sampleMod)].join('\n  AND ');
  const bucket = `arrayCount(e -> e <= intDiv(Duration, 1000), [${edges.map((e) => Math.round(e)).join(', ')}])`;
  return {
    id: 'DC-TXN-07b',
    source: 'raw',
    sql: `SELECT '' AS field, '' AS value, '' AS scope, ${bucket} AS idx, count() AS c
FROM ${table(input)} WHERE ${scope}
GROUP BY idx
UNION ALL
SELECT kv.1 AS field, kv.2 AS value, kv.3 AS scope, ${bucket} AS idx, count() AS c
FROM ${table(input)} ${ATTRIBUTE_JOIN}
WHERE ${scope} AND ${CANDIDATE_FILTER}
  AND (kv.1, kv.2, kv.3) IN (${topPairs(input, scope, MIN_DOCS)})
GROUP BY field, value, scope, idx
${SETTINGS}`,
    map: (rows) => {
      const size = edges.length + 1;
      const overall = new Array<number>(size).fill(0);
      const byPair = new Map<string, PairCounts>();
      for (const r of rows) {
        const idx = Number(r.idx);
        if (idx < 0 || idx >= size) {
          continue;
        }
        if (r.field === '') {
          overall[idx] += Number(r.c);
          continue;
        }
        const key = pairKey(asPair(r));
        const pair = byPair.get(key) ?? { ...asPair(r), counts: new Array<number>(size).fill(0) };
        pair.counts[idx] += Number(r.c);
        byPair.set(key, pair);
      }
      return { overall, pairs: [...byPair.values()] };
    },
  };
}

/** DC-TXN-08: every (field, value) with at least 3 failed transactions, with its failed and total counts. */
export function failedPairsQuery(input: GroupInput): ContractQuery<FailedPair[]> {
  return {
    id: 'DC-TXN-08',
    source: 'raw',
    sql: `SELECT kv.1 AS field, kv.2 AS value, kv.3 AS scope, countIf(${RAW_FAILED}) AS a, count() AS k
FROM ${table(input)} ${ATTRIBUTE_JOIN}
WHERE ${groupScope(input).join('\n  AND ')} AND ${CANDIDATE_FILTER}
GROUP BY field, value, scope
HAVING a >= ${MIN_FAILED_DOCS}
ORDER BY a DESC, field, value
LIMIT ${MAX_FAILED_PAIRS}
${SETTINGS}`,
    map: (rows) => rows.map((r) => ({ ...asPair(r), failed: Number(r.a ?? 0), total: Number(r.k ?? 0) })),
  };
}

/**
 * DC-TXN-07 (c): the latency histogram of the transactions having one of `pairs`, on the bins of the
 * distribution chart (`bounds` in microseconds, idx k = [bounds[k-1], bounds[k])). Key = pairKey().
 */
export function pairHistogramsQuery(input: GroupInput, bounds: number[], pairs: FieldValue[]): ContractQuery<Map<string, number[]>> {
  const tuples = pairs.map((p) => `(${quoteString(p.field)}, ${quoteString(p.value)}, ${quoteString(p.scope)})`).join(', ');
  return {
    id: 'DC-TXN-07c',
    source: 'raw',
    sql: `SELECT kv.1 AS field, kv.2 AS value, kv.3 AS scope,
  arrayCount(b -> b <= intDiv(Duration, 1000), [${bounds.map((b) => Math.round(b)).join(', ')}]) AS idx, count() AS c
FROM ${table(input)} ${ATTRIBUTE_JOIN}
WHERE ${groupScope(input).join('\n  AND ')} AND (kv.1, kv.2, kv.3) IN (${tuples})
GROUP BY field, value, scope, idx
${SETTINGS}`,
    map: (rows) => {
      const out = new Map<string, number[]>();
      for (const r of rows) {
        const key = pairKey(asPair(r));
        const counts = out.get(key) ?? new Array<number>(bounds.length + 1).fill(0);
        counts[Number(r.idx)] = Number(r.c);
        out.set(key, counts);
      }
      return out;
    },
  };
}

/** DC-TXN-09: the most frequent values of one field in a stable sample of the group. */
export function fieldTopValuesQuery(input: GroupInput, field: string, scope: AttributeScope): ContractQuery<FieldTopValues> {
  const column = scope === 'resource' ? 'ResourceAttributes' : 'SpanAttributes';
  return {
    id: 'DC-TXN-09',
    source: 'raw',
    sql: `WITH sample AS (
  SELECT ${column}[${quoteString(field)}] AS v FROM ${table(input)}
  WHERE ${groupScope(input).join('\n    AND ')}
  ORDER BY cityHash64(SpanId) LIMIT ${FIELD_SAMPLE_SIZE})
SELECT v AS value, count() AS c, (SELECT count() FROM sample) AS n
FROM sample WHERE v != '' GROUP BY v ORDER BY c DESC, v LIMIT ${TOP_VALUES}
${SETTINGS}`,
    map: (rows) => ({
      values: rows.map((r) => ({ value: String(r.value ?? ''), count: Number(r.c ?? 0) })),
      sampleSize: Number(rows[0]?.n ?? 0),
    }),
  };
}

/** Every n-th transaction of a group bigger than the scan cap (1 = no sampling). */
export function sampleModulus(total: number): number {
  return Math.max(1, Math.ceil(total / MAX_SCAN_DOCS));
}

/** Identity of a pair in maps and row ids. */
export function pairKey(p: FieldValue): string {
  return `${p.scope}\u0000${p.field}\u0000${p.value}`;
}

/** The SQL expression a filter pill uses for the field (the same maps Discover filters on). */
export function attributeExpression(p: Pick<FieldValue, 'field' | 'scope'>): string {
  return `${p.scope === 'resource' ? 'ResourceAttributes' : 'SpanAttributes'}[${quoteString(p.field)}]`;
}

function topPairs(input: GroupInput, scope: string, minDocs: number): string {
  return `SELECT kv.1, kv.2, kv.3 FROM ${table(input)} ${ATTRIBUTE_JOIN}
  WHERE ${scope} AND ${CANDIDATE_FILTER}
  GROUP BY kv.1, kv.2, kv.3 HAVING count() >= ${minDocs}
  ORDER BY kv.1, count() DESC, kv.2 LIMIT ${VALUES_PER_FIELD} BY kv.1, kv.3`;
}

function sampling(mod: number): string[] {
  return mod > 1 ? [`cityHash64(SpanId) % ${Math.floor(mod)} = 0`] : [];
}

function asPair(r: Record<string, unknown>): FieldValue {
  return { field: String(r.field ?? ''), value: String(r.value ?? ''), scope: r.scope === 'resource' ? 'resource' : 'span' };
}
