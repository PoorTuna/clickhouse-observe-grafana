/**
 * DC-INV-01 (service inventory table) and DC-INV-02 (its sparklines), re-based on the collector
 * dataset (docs/spec/apm/rebase/global-inventory.md).
 *
 * Source: spanmetrics for SERVER / CONSUMER spans, plus raw spans for root spans of other kinds
 * (browser, load generator, consumers reached by link): spanmetrics cannot tell a root span, and
 * those services would vanish. Conditions that need span fields move everything to raw spans.
 *
 * One row per service, for its default transaction type: the type with the most transactions in the
 * range (ties go to the PREFERRED_TYPES order); every number in the row is for that type. Spanmetrics
 * cannot see span attributes, so it calls every SERVER span `request`; `untypedServerSql` moves the
 * servers that raw spans type `unknown` (no http / rpc attribute) out of `request`.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { RAW_KIND, RES_ATTR, SM_ATTR, SM_KIND } from '../constants';
import { firstResourceAttr, RAW_DURATION_MS, RAW_FAILED, RAW_NON_SM_ROOT, RAW_TRANSACTION, RAW_TRANSACTION_TYPE } from '../sql/raw';
import { chooseSource } from '../sql/source';
import { SM_AGGREGATES, smBucket, smDeltaSql, smInRange } from '../sql/spanmetrics';
import { isProbeRange, probeWindowsSql } from './probe';
import { toMillis } from './rows';
import { ContractQuery, Row } from './useContract';

export interface InventoryInput {
  database: string;
  tracesTable: string;
  /** Search bar, pills and environment, compiled (ApmContext.conditions). */
  conditions: string[];
  /** Range length; throughput is per minute of it. */
  rangeSeconds: number;
}

export interface ServiceRow {
  service: string;
  transactionType: string;
  /** Average transaction duration, ms; null when no transactions. */
  latencyMs: number | null;
  /** Transactions per minute. */
  throughput: number;
  /** Failed / all transactions, 0..1; null when no transactions. */
  failureRate: number | null;
  /** `telemetry.sdk.language`, '' when the SDK sets none. */
  language: string;
  environments: string[];
}

export interface SparkPoint {
  time: number;
  latencyMs: number | null;
  throughput: number;
  failureRate: number | null;
}

/** Tie-break order between types with the same transaction count (request-like first). */
const PREFERRED_TYPES = ['request', 'page-load', 'mobile'];
const UNKNOWN_TYPE = 'unknown';
const REQUEST_TYPE = 'request';

export function serviceInventoryQuery(input: InventoryInput): ContractQuery<ServiceRow[]> {
  const source = chooseSource({ accepts: ['sm', 'raw'], conditions: input.conditions });
  return {
    id: 'DC-INV-01',
    source,
    sql: source === 'sm' ? smInventorySql(input) : rawInventorySql(input, RAW_TRANSACTION),
    map: (rows) => pickMainTypes(rows.map(toGroup)).map((g) => toServiceRow(g, input.rangeSeconds)),
  };
}

/**
 * Per-service, per-type series over `bucketSeconds` buckets. `types` maps each service to the type
 * its table row shows, so a sparkline draws the same transactions as its row.
 */
export function serviceSparklinesQuery(
  input: InventoryInput & { bucketSeconds: number; services: string[] }
): ContractQuery<Map<string, SparkPoint[]>> {
  const source = chooseSource({ accepts: ['sm', 'raw'], conditions: input.conditions, bucketSeconds: input.bucketSeconds });
  const scoped = [...input.conditions, `ServiceName IN (${input.services.map(quoteString).join(', ') || "''"})`];
  const scopedInput = { ...input, conditions: scoped };
  const sql =
    source === 'sm'
      ? smInventorySql(scopedInput, input.bucketSeconds)
      : rawInventorySql(scopedInput, RAW_TRANSACTION, input.bucketSeconds);
  return {
    id: 'DC-INV-02',
    source,
    sql,
    map: (rows) => toSparklines(rows.map(toGroup), input.bucketSeconds),
  };
}

/** Spanmetrics groups (SERVER -> request, CONSUMER -> messaging) + raw roots of other kinds. */
function smInventorySql(input: InventoryInput, bucketSeconds?: number): string {
  const delta = smDeltaSql({ database: input.database, conditions: input.conditions, transactionsOnly: true });
  const smType = `if(Attributes[${quoteString(SM_ATTR.spanKind)}] = ${quoteString(SM_KIND.consumer)}, 'messaging', 'request')`;
  const bucketCol = bucketSeconds ? `, ${smBucket(bucketSeconds)} AS bucket` : '';
  const sm = `SELECT ServiceName AS service, ${smType} AS ttype${bucketCol},
    ${SM_AGGREGATES},
    any(${firstResourceAttr(RES_ATTR.language)}) AS language,
    groupUniqArray(${firstResourceAttr(RES_ATTR.environment)}) AS environments
  FROM (${delta})
  WHERE ${smInRange()}
  GROUP BY service, ttype${bucketSeconds ? ', bucket' : ''}`;
  const probe = isProbeRange(input.rangeSeconds);
  const raw = probe ? probeRawSql(input, bucketSeconds) : exactRawSql(input, bucketSeconds);
  return `SELECT service, ttype${bucketSeconds ? ', bucket' : ''}, calls, failures, sumMs, language, environments FROM (${sm})
UNION ALL
${raw}`;
}

/** Exact raw parts of the spanmetrics path: roots of other kinds, then the untyped-server correction. */
function exactRawSql(input: InventoryInput, bucketSeconds?: number): string {
  return `${rawInventorySql(input, RAW_NON_SM_ROOT, bucketSeconds)}
UNION ALL
${untypedServerSql(input, bucketSeconds)}`;
}

/**
 * Correction rows for spanmetrics: SERVER spans whose raw type is `unknown` are added as `unknown`
 * and subtracted from `request` (sign +1 / -1), so each type's numbers are its own.
 */
function untypedServerSql(input: InventoryInput, bucketSeconds?: number): string {
  const table = `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
  const where = [
    'Timestamp >= $__fromTime AND Timestamp <= $__toTime',
    `SpanKind = ${quoteString(RAW_KIND.server)}`,
    `${RAW_TRANSACTION_TYPE} = ${quoteString(UNKNOWN_TYPE)}`,
    ...input.conditions,
  ];
  const bucketCol = bucketSeconds
    ? `, toStartOfInterval(Timestamp, INTERVAL ${Math.round(bucketSeconds)} SECOND) AS bucket`
    : '';
  return `SELECT service, if(sign = 1, ${quoteString(UNKNOWN_TYPE)}, ${quoteString(REQUEST_TYPE)}) AS ttype${bucketSeconds ? ', bucket' : ''},
    toInt64(sign * n) AS calls, toInt64(sign * f) AS failures, sign * ms AS sumMs, language, environments
  FROM (SELECT ServiceName AS service, arrayJoin([1, -1]) AS sign${bucketCol},
    count() AS n,
    countIf(${RAW_FAILED}) AS f,
    sum(${RAW_DURATION_MS}) AS ms,
    any(${firstResourceAttr(RES_ATTR.language)}) AS language,
    groupUniqArray(${firstResourceAttr(RES_ATTR.environment)}) AS environments
  FROM ${table}
  WHERE ${where.join('\n    AND ')}
  GROUP BY service, sign${bucketSeconds ? ', bucket' : ''})`;
}

function rawInventorySql(input: InventoryInput, scope: string, bucketSeconds?: number): string {
  const table = `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
  const where = ['Timestamp >= $__fromTime AND Timestamp <= $__toTime', scope, ...input.conditions];
  const bucketCol = bucketSeconds
    ? `, toStartOfInterval(Timestamp, INTERVAL ${Math.round(bucketSeconds)} SECOND) AS bucket`
    : '';
  return `SELECT ServiceName AS service, ${RAW_TRANSACTION_TYPE} AS ttype${bucketCol},
    toInt64(count()) AS calls,
    toInt64(countIf(${RAW_FAILED})) AS failures,
    sum(${RAW_DURATION_MS}) AS sumMs,
    any(${firstResourceAttr(RES_ATTR.language)}) AS language,
    groupUniqArray(${firstResourceAttr(RES_ATTR.environment)}) AS environments
  FROM ${table}
  WHERE ${where.join('\n    AND ')}
  GROUP BY service, ttype${bucketSeconds ? ', bucket' : ''}`;
}

/**
 * Probe mode (ranges over EXACT_MAX_SECONDS, contracts/probe.ts): the two raw parts of the spanmetrics
 * path (roots of other kinds, and `unknown` servers moved out of `request`) read span and resource
 * attributes on millions of spans (24 h: 10-12 s each). Here the type of a span is learned per
 * (service, span name) from the probe windows, both parts are counted in one pass over the range on
 * ordering-key columns only, and each (service, span name)'s volume is split over its types by the
 * probed share. A service's language and environments come from the newest minutes.
 */
/** Language and environments are read from the last this-many minutes only: ResourceAttributes is the costly column. */
const PROBE_RESOURCE_MINUTES = 3;

function probeRawSql(input: InventoryInput, bucketSeconds?: number): string {
  const table = `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
  const windows = probeWindowsSql(input.rangeSeconds);
  const isServer = `SpanKind = ${quoteString(RAW_KIND.server)}`;
  const scope = [`(${RAW_NON_SM_ROOT} OR ${isServer})`, ...input.conditions].join(' AND ');
  const bucket = bucketSeconds ? `toStartOfInterval(Timestamp, INTERVAL ${Math.round(bucketSeconds)} SECOND)` : '0';
  const bucketOut = bucketSeconds ? ', bucket' : '';
  const joined = `SELECT v.service AS service, v.isServer AS isServer, r.ttype AS ttype${bucketSeconds ? ', v.bucket AS bucket' : ''},
      round(sum(v.n * r.w)) AS n, round(sum(v.f * r.w)) AS f, sum(v.ms * r.w) AS ms,
      any(x.language) AS language, any(x.environments) AS environments
    FROM (SELECT ServiceName AS service, SpanName AS spanName, ${isServer} AS isServer, ${bucket} AS bucket, count() AS n,
        countIf(${RAW_FAILED}) AS f, sum(${RAW_DURATION_MS}) AS ms
      FROM ${table} WHERE Timestamp >= $__fromTime AND Timestamp <= $__toTime AND ${scope}
      GROUP BY service, spanName, isServer, bucket) AS v
    INNER JOIN (
      SELECT service, spanName, isServer, ttype, n / sum(n) OVER (PARTITION BY service, spanName, isServer) AS w FROM (
        SELECT ServiceName AS service, SpanName AS spanName, ${isServer} AS isServer, ${RAW_TRANSACTION_TYPE} AS ttype, count() AS n
        FROM ${table} WHERE ${windows} AND ${scope}
        GROUP BY service, spanName, isServer, ttype)
    ) AS r ON v.service = r.service AND v.spanName = r.spanName AND v.isServer = r.isServer
    LEFT JOIN (SELECT ServiceName AS service, any(${firstResourceAttr(RES_ATTR.language)}) AS language,
        groupUniqArray(${firstResourceAttr(RES_ATTR.environment)}) AS environments
      FROM ${table} WHERE Timestamp >= greatest($__fromTime, $__toTime - INTERVAL ${PROBE_RESOURCE_MINUTES} MINUTE) AND Timestamp <= $__toTime GROUP BY service) AS x ON x.service = v.service
    GROUP BY service, isServer, ttype${bucketOut}`;
  // Other-kind roots count as they are; servers typed `unknown` move from `request` to `unknown` (signed rows, as untypedServerSql).
  return `SELECT service, multiIf(sign = 0, ttype, sign = 1, ${quoteString(UNKNOWN_TYPE)}, ${quoteString(REQUEST_TYPE)}) AS ttype${bucketOut},
    toInt64(if(sign = 0, 1, sign) * n) AS calls, toInt64(if(sign = 0, 1, sign) * f) AS failures, if(sign = 0, 1, sign) * ms AS sumMs,
    language, environments
  FROM (SELECT *, arrayJoin(if(isServer, if(ttype = ${quoteString(UNKNOWN_TYPE)}, [1, -1], []), [0])) AS sign FROM (${joined}))`;
}

interface Group {
  service: string;
  type: string;
  bucket?: number;
  calls: number;
  failures: number;
  sumMs: number;
  language: string;
  environments: string[];
}

function toGroup(r: Row): Group {
  return {
    service: String(r.service ?? ''),
    type: String(r.ttype ?? 'unknown'),
    bucket: r.bucket === undefined ? undefined : toMillis(r.bucket),
    calls: Number(r.calls ?? 0),
    failures: Number(r.failures ?? 0),
    sumMs: Number(r.sumMs ?? 0),
    language: String(r.language ?? ''),
    environments: Array.isArray(r.environments) ? r.environments.map(String) : [],
  };
}

/** One group per service: its main type, with the spanmetrics and raw-root parts of that type summed. */
export function pickMainTypes(groups: Group[]): Group[] {
  const byService = new Map<string, Map<string, Group>>();
  for (const g of groups) {
    const types = byService.get(g.service) ?? new Map<string, Group>();
    const prev = types.get(g.type);
    types.set(g.type, prev ? mergeGroups(prev, g) : { ...g });
    byService.set(g.service, types);
  }
  return [...byService.values()].map((types) => mainType([...types.values()]));
}

/**
 * The default transaction type of a service: most transactions, ties to the PREFERRED_TYPES order
 * (then name). Used by the inventory row and, via `transactionTypesQuery`, the service page.
 */
export function pickDefaultType(types: Array<{ type: string; calls: number }>): string | undefined {
  return pickTypesByVolume(types)[0];
}

/** Every type, default first: most transactions, then PREFERRED_TYPES order, then name. */
export function pickTypesByVolume(types: Array<{ type: string; calls: number }>): string[] {
  return [...types]
    .sort((a, b) => b.calls - a.calls || typeRank(a.type) - typeRank(b.type) || a.type.localeCompare(b.type))
    .map((t) => t.type);
}

function typeRank(type: string): number {
  const i = PREFERRED_TYPES.indexOf(type);
  return i < 0 ? PREFERRED_TYPES.length : i;
}

function mainType(types: Group[]): Group {
  // Correction rows can leave a type at or below zero: the service has no such type.
  const present = types.filter((t) => t.calls > 0);
  const pool = present.length > 0 ? present : types;
  const type = pickDefaultType(pool.map((t) => ({ type: t.type, calls: t.calls })));
  return pool.find((t) => t.type === type) ?? pool[0];
}

function mergeGroups(a: Group, b: Group): Group {
  return {
    ...a,
    calls: a.calls + b.calls,
    failures: a.failures + b.failures,
    sumMs: a.sumMs + b.sumMs,
    language: a.language || b.language,
    environments: [...new Set([...a.environments, ...b.environments])],
  };
}

function toServiceRow(g: Group, rangeSeconds: number): ServiceRow {
  return {
    service: g.service,
    transactionType: g.type,
    latencyMs: g.calls > 0 ? g.sumMs / g.calls : null,
    throughput: rangeSeconds > 0 ? g.calls / (rangeSeconds / 60) : 0,
    failureRate: g.calls > 0 ? g.failures / g.calls : null,
    language: g.language,
    environments: g.environments.filter((e) => e !== ''),
  };
}

function toSparklines(groups: Group[], bucketSeconds: number): Map<string, SparkPoint[]> {
  // The main type per service over the whole range, then that type's buckets.
  const totals = pickMainTypes(groups.map((g) => ({ ...g, bucket: undefined })));
  const out = new Map<string, SparkPoint[]>();
  for (const main of totals) {
    const byBucket = new Map<number, Group>();
    for (const g of groups) {
      if (g.service !== main.service || g.type !== main.type || g.bucket === undefined) {
        continue;
      }
      const prev = byBucket.get(g.bucket);
      byBucket.set(g.bucket, prev ? mergeGroups(prev, g) : g);
    }
    out.set(
      main.service,
      [...byBucket.values()]
        .sort((a, b) => (a.bucket ?? 0) - (b.bucket ?? 0))
        .map((g) => ({
          time: g.bucket ?? 0,
          latencyMs: g.calls > 0 ? g.sumMs / g.calls : null,
          throughput: g.calls / (bucketSeconds / 60),
          failureRate: g.calls > 0 ? g.failures / g.calls : null,
        }))
    );
  }
  return out;
}
