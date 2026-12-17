/**
 * Exit spans and their destination (DC-DEP-01, docs/spec/apm/rebase/dependencies-map.md): the raw
 * CLIENT / PRODUCER spans a service makes, named by what they call (database, queue, host or
 * another service). Spanmetrics have no destination and the service graph cannot exclude browser
 * spans or take filters, so every dependency panel reads raw spans.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { RAW_KIND, RAW_STATUS_ERROR, RES_ATTR } from '../constants';
import { firstResourceAttr } from './raw';

/** Browser (RUM) spans are not dependencies of a backend service (DC-DEP-01). */
export const RUM_SDK_LANGUAGE = 'webjs';
/**
 * Browser services are looked up in the first and last this-many minutes of the range only:
 * reading `ResourceAttributes` on every exit span cost ~8 s of a 9 s scan on 24 h (lab).
 */
export const RUM_PROBE_MINUTES = 30;
/** How far past the range a callee's SERVER span is looked up (clock skew and queueing). */
export const CHILD_LOOKAHEAD_MINUTES = 5;
/** Exit spans per destination checked for a child SERVER span (service or backend). */
export const CLASSIFICATION_SAMPLE = 50;
/** The sample comes from the last this-many minutes of the range. */
export const CLASSIFICATION_MINUTES = 30;
/** Span names per dependency page cap (DC-DEP-09 MAX_NUM_OPERATIONS). */
export const MAX_OPERATIONS = 500;
/** Samples listed on the operation page (DC-DEP-10 MAX_NUM_SPANS, lowered: the list is not paged server side). */
export const MAX_SAMPLES = 1000;

/** Span attribute keys read to name and classify a destination (old and new semconv both occur). */
const ATTR = {
  dbSystem: 'db.system',
  dbSystemName: 'db.system.name',
  messagingSystem: 'messaging.system',
  messagingDestination: 'messaging.destination.name',
  rpcSystem: 'rpc.system',
  serverAddress: 'server.address',
  serverPort: 'server.port',
  upstreamCluster: 'upstream_cluster',
  httpUrl: 'http.url',
  peerService: 'peer.service',
} as const;

export interface ExitSpanInput {
  database: string;
  tracesTable: string;
  /** Search bar, pills and environment, compiled (ApmContext.conditions). */
  conditions: string[];
  /** More conditions on the exit span (a service, a destination, a span name...). */
  extra?: string[];
  /** Join the callee: the service whose SERVER / CONSUMER span is the exit span's child. */
  withCallee?: boolean;
  /** Extra columns to select from the exit span (`SpanName`, `Timestamp`...). */
  columns?: string[];
  /** Probe mode: a time predicate replacing the whole range (a few short windows); see contracts/probe.ts. */
  windowSql?: string;
  /** Probe mode: keep exit-kind spans that name no destination too (`dep` = ''), so their share is known. */
  anyDestination?: boolean;
  /** Probe mode: a predicate replacing `ServiceName NOT IN (browser services)`, so the lookup runs once per query. */
  notRum?: string;
  /** Probe mode: callees are classified from this many of the last minutes instead of CLASSIFICATION_MINUTES. */
  classifyMinutes?: number;
}

const attr = (key: string) => `SpanAttributes[${quoteString(key)}]`;

/** The destination a client / producer span calls; '' when it names none (not an exit span). */
export const DESTINATION = `multiIf(
    ${attr(ATTR.dbSystem)} != '', ${attr(ATTR.dbSystem)},
    ${attr(ATTR.dbSystemName)} != '', ${attr(ATTR.dbSystemName)},
    ${attr(ATTR.messagingSystem)} != '', if(${attr(ATTR.messagingDestination)} != '', concat(${attr(ATTR.messagingSystem)}, '/', ${attr(ATTR.messagingDestination)}), ${attr(ATTR.messagingSystem)}),
    ${attr(ATTR.serverAddress)} != '', if(${attr(ATTR.serverPort)} != '', concat(${attr(ATTR.serverAddress)}, ':', ${attr(ATTR.serverPort)}), ${attr(ATTR.serverAddress)}),
    ${attr(ATTR.upstreamCluster)} != '', ${attr(ATTR.upstreamCluster)},
    ${attr(ATTR.httpUrl)} != '', extract(${attr(ATTR.httpUrl)}, '^[a-z]+://([^/]+)'),
    ${attr(ATTR.peerService)})`;

/**
 * A condition on the exit spans' `dep` that also accepts the names the service graph (and so the map)
 * gives a backend: the server address or peer service the SDK recorded (`astronomy-db`,
 * `valkey-cart`) and the bare messaging system (`kafka`, every topic of it), next to the raw
 * destination (`postgresql`, `redis`, `kafka/orders`).
 */
export function destinationIn(names: string[]): string {
  const list = names.map(quoteString).join(', ');
  return `(dep IN (${list}) OR ${attr(ATTR.serverAddress)} IN (${list}) OR ${attr(ATTR.peerService)} IN (${list}) OR ${attr(ATTR.messagingSystem)} IN (${list}))`;
}

/** Kibana's span.type: db, messaging or external. */
export const DESTINATION_TYPE = `multiIf(
    ${attr(ATTR.dbSystem)} != '' OR ${attr(ATTR.dbSystemName)} != '', 'db',
    ${attr(ATTR.messagingSystem)} != '', 'messaging',
    'external')`;

/** Kibana's span.subtype: the database or broker, or grpc / http for external calls. */
export const DESTINATION_SUBTYPE = `multiIf(
    ${attr(ATTR.dbSystem)} != '', ${attr(ATTR.dbSystem)},
    ${attr(ATTR.dbSystemName)} != '', ${attr(ATTR.dbSystemName)},
    ${attr(ATTR.messagingSystem)} != '', ${attr(ATTR.messagingSystem)},
    ${attr(ATTR.rpcSystem)} != '', 'grpc',
    'http')`;

/**
 * A subquery with one row per exit span: service, spanId, dep, dtype, dsub, us (duration, μs),
 * failed (0 / 1), and optionally callee plus the requested raw columns.
 */
export function exitSpansSql(input: ExitSpanInput): string {
  const exit = exitSelect(input, false);
  return input.withCallee ? withCallee(input, exit) : exit;
}

function exitSelect(input: ExitSpanInput, recentOnly: boolean): string {
  const table = tableOf(input);
  const where = [
    recentOnly
      ? `Timestamp >= greatest($__fromTime, $__toTime - INTERVAL ${classificationMinutes(input)} MINUTE) AND Timestamp <= $__toTime`
      : input.windowSql ?? 'Timestamp >= $__fromTime AND Timestamp <= $__toTime',
    `SpanKind IN (${quoteString(RAW_KIND.client)}, ${quoteString(RAW_KIND.producer)})`,
    input.notRum ?? `ServiceName NOT IN (${rumServicesSql(table)})`,
    ...(input.anyDestination && !recentOnly ? [] : ["dep != ''"]),
    ...input.conditions,
    ...(input.extra ?? []),
  ];
  const extra = (input.columns ?? []).map((c) => `, ${c}`).join('');
  return `SELECT ServiceName AS service, SpanId AS spanId, ${DESTINATION} AS dep,
    ${DESTINATION_TYPE} AS dtype, ${DESTINATION_SUBTYPE} AS dsub,
    Duration / 1000 AS us, toUInt8(StatusCode = ${quoteString(RAW_STATUS_ERROR)}) AS failed${extra}
  FROM ${table}
  WHERE ${where.join('\n    AND ')}`;
}

/**
 * Adds `callee` (the service behind the destination, '' for a backend) to every exit span.
 * Classification samples a few of the latest exit spans per destination (Kibana samples too):
 * joining every server span of an 8 h range took 12 s on the lab, and re-scanning the exit spans
 * for the sample 4 s each time.
 */
function withCallee(input: ExitSpanInput, exit: string): string {
  const table = tableOf(input);
  const lookahead = `$__toTime + INTERVAL ${CHILD_LOOKAHEAD_MINUTES} MINUTE`;
  const consumers = `${quoteString(RAW_KIND.server)}, ${quoteString(RAW_KIND.consumer)}`;
  const sample = `SELECT dep, spanId FROM (${exitSelect(input, true)}) LIMIT ${CLASSIFICATION_SAMPLE} BY dep`;
  const callee = `SELECT s.dep AS dep, any(c.callee) AS callee
  FROM (${sample}) AS s
  INNER JOIN (
    SELECT ParentSpanId, any(ServiceName) AS callee
    FROM ${table}
    WHERE SpanKind IN (${consumers}) AND ParentSpanId IN (SELECT spanId FROM (${sample}))
      AND Timestamp >= greatest($__fromTime, $__toTime - INTERVAL ${classificationMinutes(input)} MINUTE) AND Timestamp <= ${lookahead}
    GROUP BY ParentSpanId
  ) AS c ON c.ParentSpanId = s.spanId
  GROUP BY s.dep`;
  return `SELECT e.*, k.callee AS callee FROM (${exit}) AS e LEFT JOIN (${callee}) AS k ON k.dep = e.dep`;
}

/** Services whose SDK is the browser one, probed at both ends of the range (ordering-key time slices). */
export function rumServicesSql(table: string, minutes = RUM_PROBE_MINUTES): string {
  const probe = `INTERVAL ${minutes} MINUTE`;
  return `SELECT DISTINCT ServiceName FROM ${table}
      WHERE ((Timestamp >= greatest($__fromTime, $__toTime - ${probe}) AND Timestamp <= $__toTime)
          OR (Timestamp >= $__fromTime AND Timestamp < least($__toTime, $__fromTime + ${probe})))
        AND ${firstResourceAttr(RES_ATTR.language)} = ${quoteString(RUM_SDK_LANGUAGE)}`;
}

function classificationMinutes(input: ExitSpanInput): number {
  return input.classifyMinutes ?? CLASSIFICATION_MINUTES;
}

function tableOf(input: ExitSpanInput): string {
  return `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
}
