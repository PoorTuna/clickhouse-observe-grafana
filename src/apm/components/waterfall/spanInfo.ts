/** What the span flyout derives from a span's attributes (APM-WATERFALL-04): statement, HTTP line, dependency. */
import { KeyValue } from '../../contracts/trace';

/** Attribute keys per fact; the new semconv name first, the old one second. */
const KEYS = {
  dbStatement: ['db.query.text', 'db.statement'],
  dbName: ['db.namespace', 'db.name'],
  dbSystem: ['db.system.name', 'db.system'],
  httpMethod: ['http.request.method', 'http.method'],
  httpUrl: ['url.full', 'http.url'],
  httpPath: ['url.path', 'http.target', 'http.route'],
  peerService: ['peer.service'],
  serverAddress: ['server.address', 'net.peer.name', 'network.peer.address'],
  serverPort: ['server.port', 'net.peer.port'],
  messagingSystem: ['messaging.system'],
  messagingDestination: ['messaging.destination.name', 'messaging.destination'],
  rpcService: ['rpc.service'],
} as const;

export interface SpanFacts {
  dbStatement: string;
  httpLine: string;
  /** The dependency a client span calls (Dependencies page key), '' for other spans. */
  dependency: string;
}

export function attr(pairs: KeyValue[], keys: readonly string[]): string {
  for (const key of keys) {
    const hit = pairs.find((p) => p.key === key && p.value !== '');
    if (hit) {
      return hit.value;
    }
  }
  return '';
}

export function spanFacts(attrs: KeyValue[], kind: string): SpanFacts {
  const method = attr(attrs, KEYS.httpMethod);
  const url = attr(attrs, KEYS.httpUrl) || attr(attrs, KEYS.httpPath);
  return {
    dbStatement: attr(attrs, KEYS.dbStatement),
    httpLine: method || url ? [method, url].filter(Boolean).join(' ') : '',
    dependency: kind === 'Client' || kind === 'Producer' ? dependencyOf(attrs) : '',
  };
}

/** peer.service, else the database or broker, else host[:port] (Kibana's span.destination.service.resource). */
function dependencyOf(attrs: KeyValue[]): string {
  const peer = attr(attrs, KEYS.peerService);
  if (peer) {
    return peer;
  }
  const dbSystem = attr(attrs, KEYS.dbSystem);
  if (dbSystem) {
    return dbSystem;
  }
  const messaging = attr(attrs, KEYS.messagingSystem);
  if (messaging) {
    return messaging;
  }
  const host = attr(attrs, KEYS.serverAddress);
  const port = attr(attrs, KEYS.serverPort);
  if (host) {
    return port ? `${host}:${port}` : host;
  }
  return attr(attrs, KEYS.rpcService);
}

/** Groups flat resource attributes by their first dotted segment (`service.name` -> `service`). */
export function groupByPrefix(pairs: KeyValue[]): Array<{ group: string; items: KeyValue[] }> {
  const groups = new Map<string, KeyValue[]>();
  for (const p of pairs) {
    const group = p.key.includes('.') ? p.key.split('.')[0] : p.key;
    groups.set(group, [...(groups.get(group) ?? []), p]);
  }
  return Array.from(groups, ([group, items]) => ({ group, items })).sort((a, b) => a.group.localeCompare(b.group));
}

/** HTTP status text for the badge colour: success 2xx, warning 4xx, danger 5xx. */
export function statusSeverity(status: number): 'success' | 'warning' | 'error' | 'info' {
  if (status >= 500) {
    return 'error';
  }
  if (status >= 400) {
    return 'warning';
  }
  return status >= 200 ? 'success' : 'info';
}

/** Duration share as shown in the flyout: tiny shares read "< 0.1" instead of a misleading 0.0. */
export function formatShare(percent: number): string {
  return percent > 0 && percent < 0.05 ? '< 0.1' : percent.toFixed(1);
}

/** `1 error`, `2 errors`. */
export function pluralize(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** The first line a stack trace repeats the exception as: `Type: message`. */
function stackRepeats(stack: string, message: string): boolean {
  return message !== '' && stack.split('\n', 1)[0].includes(message);
}

/** Exception message to show under the card title: not again when the stack's first line has it. */
export function errorMessageToShow(e: { message: string; stack: string }): string {
  return stackRepeats(e.stack, e.message) ? '' : e.message;
}

/** The span's status message as a banner: only when no error entry of the span shows it already. */
export function showStatusMessage(statusMessage: string, errors: Array<{ message: string }>): boolean {
  return statusMessage !== '' && errors.length === 0;
}

export type SemconvBlockId = 'db' | 'http' | 'rpc' | 'messaging';

export interface SemconvBlock {
  id: SemconvBlockId;
  title: string;
  rows: Array<{ label: string; value: string }>;
}

/** One block per semantic convention present on the span: label -> attribute keys (new name first). */
const BLOCK_DEFS: Array<{
  id: SemconvBlockId;
  title: string;
  trigger: readonly string[];
  rows: Array<[string, readonly string[]]>;
}> = [
  {
    id: 'db',
    title: 'Database',
    trigger: KEYS.dbSystem,
    rows: [
      ['System', KEYS.dbSystem],
      ['Namespace', KEYS.dbName],
      ['Operation', ['db.operation.name', 'db.operation']],
      ['Collection / table', ['db.collection.name', 'db.sql.table']],
      ['Database index', ['db.redis.database_index']],
      ['Server', ['server.address', 'net.peer.name', 'network.peer.address']],
      ['User', ['db.user']],
      ['Rows returned', ['db.response.returned_rows']],
    ],
  },
  {
    id: 'http',
    title: 'HTTP',
    trigger: [...KEYS.httpMethod, ...KEYS.httpUrl],
    rows: [
      ['Method', KEYS.httpMethod],
      ['URL', KEYS.httpUrl],
      ['Route', ['http.route']],
      ['Target', ['url.path', 'http.target']],
      ['Status code', ['http.response.status_code', 'http.status_code']],
      ['Scheme', ['url.scheme', 'http.scheme']],
      ['Server', ['server.address', 'net.peer.name', 'http.host']],
      ['User agent', ['user_agent.original', 'http.user_agent']],
    ],
  },
  {
    id: 'rpc',
    title: 'RPC',
    trigger: ['rpc.system', 'rpc.system.name'],
    rows: [
      ['System', ['rpc.system.name', 'rpc.system']],
      ['Service', KEYS.rpcService],
      ['Method', ['rpc.method']],
      ['Status code', ['rpc.grpc.status_code', 'rpc.response.status_code']],
    ],
  },
  {
    id: 'messaging',
    title: 'Messaging',
    trigger: KEYS.messagingSystem,
    rows: [
      ['System', KEYS.messagingSystem],
      ['Destination', KEYS.messagingDestination],
      ['Operation', ['messaging.operation.type', 'messaging.operation']],
      ['Consumer group', ['messaging.consumer.group.name', 'messaging.kafka.consumer.group']],
      ['Partition', ['messaging.destination.partition.id', 'messaging.kafka.destination.partition']],
      ['Offset', ['messaging.kafka.message.offset', 'messaging.kafka.offset']],
      ['Message id', ['messaging.message.id']],
    ],
  },
];

/** The semconv blocks (Database, HTTP, RPC, Messaging) a span's attributes call for; empty rows left out. */
export function semconvBlocks(attrs: KeyValue[]): SemconvBlock[] {
  return BLOCK_DEFS.filter((d) => attr(attrs, d.trigger) !== '')
    .map((d) => ({
      id: d.id,
      title: d.title,
      rows: d.rows.map(([label, keys]) => ({ label, value: attr(attrs, keys) })).filter((r) => r.value !== ''),
    }))
    .filter((b) => b.rows.length > 0);
}

/** The database system of a span ('' when it is not a database span). */
export function dbSystemOf(attrs: KeyValue[]): string {
  return attr(attrs, KEYS.dbSystem);
}

/** Case-insensitive match of an attribute row against the search box (key or value). */
export function matchesAttribute(p: KeyValue, needle: string): boolean {
  const n = needle.trim().toLowerCase();
  return n === '' || p.key.toLowerCase().includes(n) || p.value.toLowerCase().includes(n);
}
