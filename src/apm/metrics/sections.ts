/**
 * Sections of the Metrics tab that are not runtime dashboards, as data: Database (APM-MET-14),
 * Messaging (APM-MET-15) and SDK health (APM-MET-16). A section is drawn only when the service
 * emitted one of its metrics; a panel only for the series whose metric exists.
 */
import { SeriesSpec } from '../sql/metrics';
import { PanelDef } from './panels';

export interface SectionDef {
  id: 'database' | 'messaging' | 'sdk';
  label: string;
  /** Metric name prefixes that make the section visible. */
  prefixes: string[];
  /** Collapsed until opened (SDK health answers "missing data" questions only). */
  collapsed: boolean;
  panels: PanelDef[];
}

const MS_TO_S = 0.001;
const attr = (k: string) => `Attributes['${k}']`;
const rateNote = 'Rate of a cumulative counter, computed between the last points of consecutive buckets.';
const levelNote =
  'Level: average of the points in a bucket; summed over the series of an instance, averaged over instances.';
const histNote = 'Histogram buckets, interpolated: percentiles are estimated.';
const kafkaGaugeNote = 'Kafka client gauge, plotted as received (already a rate or an average).';

type Spec = Partial<SeriesSpec> & Pick<SeriesSpec, 'label' | 'metrics' | 'table' | 'kind'>;
const spec = (s: Spec): SeriesSpec => s;
const level = (s: Omit<Spec, 'kind'>) => spec({ ...s, kind: 'level' });
const rate = (s: Omit<Spec, 'kind' | 'table'>) => spec({ ...s, kind: 'rate', table: 'sum' });
const hist = (s: Omit<Spec, 'kind' | 'table'>) => spec({ ...s, kind: 'hist', table: 'histogram' });

/** Pool name when the SDK sets one, so several pools of a service stay apart. */
const POOL = attr('db.client.connection.pool.name');
const withPool = (label: string) => `if(${POOL} != '', concat(${POOL}, ' / ', ${label}), ${label})`;
/** `postgresql SELECT`, `postgresql (all)` when the driver reports no operation name. */
const DB_OPERATION = `concat(${attr('db.system.name')}, ' ', coalesce(nullIf(${attr('db.operation.name')}, ''), '(all)'))`;
const DB_DURATION = 'db.client.operation.duration';
const DB_WAIT_TIME = 'db.client.connection.wait_time';

function databasePanels(): PanelDef[] {
  return [
    {
      id: 'D01',
      title: 'Operations / s by operation',
      note: `${DB_DURATION} histogram count per second, by system and operation. Go otelsql reports the driver method (sql.conn.query, sql.rows) as the operation, not the SQL verb; Npgsql reports none.`,
      format: 'number',
      series: [hist({ label: 'operations', metrics: [DB_DURATION], keyExpr: DB_OPERATION, stat: 'per_s' })],
    },
    {
      id: 'D08',
      title: 'Operation latency',
      note: `${DB_DURATION}, seconds. ${histNote}`,
      format: 'seconds',
      series: [
        hist({ label: 'avg', metrics: [DB_DURATION], stat: 'avg_v' }),
        hist({ label: 'p95', metrics: [DB_DURATION], stat: 'p95' }),
        hist({ label: 'p99', metrics: [DB_DURATION], stat: 'p99' }),
      ],
    },
    {
      id: 'D09',
      title: 'Failed operations / s',
      note: `db.client.operation.failed (counter). ${rateNote}`,
      format: 'number',
      series: [rate({ label: 'failed', metrics: ['db.client.operation.failed'], keyExpr: attr('db.system.name') })],
    },
    {
      id: 'D03',
      title: 'Connection pool (semconv)',
      note: `db.client.connection.count by state (idle, used) and db.client.connection.max, per pool. ${levelNote}`,
      format: 'number',
      series: [
        level({
          label: 'connections',
          table: 'sum',
          metrics: ['db.client.connection.count'],
          keyExpr: withPool(`coalesce(nullIf(${attr('db.client.connection.state')}, ''), 'connections')`),
        }),
        level({ label: 'max', table: 'sum', metrics: ['db.client.connection.max'], keyExpr: withPool(`'max'`) }),
      ],
    },
    {
      id: 'D06',
      title: 'Pending connection requests',
      note: `db.client.connection.pending_requests: requests waiting for a connection of the pool. ${levelNote}`,
      format: 'number',
      series: [
        level({
          label: 'pending',
          table: 'sum',
          metrics: ['db.client.connection.pending_requests'],
          keyExpr: withPool(`'pending'`),
        }),
      ],
    },
    {
      id: 'D07',
      title: 'Connection wait time',
      note: `${DB_WAIT_TIME} histogram, seconds, per pool. ${histNote}`,
      format: 'seconds',
      series: [
        hist({ label: 'avg', metrics: [DB_WAIT_TIME], keyExpr: withPool(`'avg'`), stat: 'avg_v' }),
        hist({ label: 'p95', metrics: [DB_WAIT_TIME], keyExpr: withPool(`'p95'`), stat: 'p95' }),
      ],
    },
    {
      id: 'D04',
      title: 'Connection pool (Go database/sql)',
      note: `db.sql.connection.open by status (idle, in_use) and db.sql.connection.max_open; max open 0 means unlimited and is not drawn. ${levelNote}`,
      format: 'number',
      series: [
        level({
          label: 'open',
          table: 'gauge',
          metrics: ['db.sql.connection.open'],
          keyExpr: `concat('open / ', ${attr('status')})`,
        }),
        level({ label: 'max open', table: 'gauge', metrics: ['db.sql.connection.max_open'], where: 'Value > 0' }),
      ],
    },
    {
      id: 'D05',
      title: 'Pool waits and closes / s',
      note: `db.sql.connection.wait and closed_max_idle / closed_max_idle_time / closed_max_lifetime (counters). ${rateNote}`,
      format: 'number',
      series: ['wait', 'closed_max_idle', 'closed_max_idle_time', 'closed_max_lifetime'].map((m) =>
        rate({ label: m, metrics: [`db.sql.connection.${m}`] })
      ),
    },
    {
      id: 'D10',
      title: 'Time waiting for a connection',
      note: `db.sql.connection.wait_duration (counter, seconds waited per second). ${rateNote}`,
      format: 'seconds',
      series: [rate({ label: 'wait', metrics: ['db.sql.connection.wait_duration'] })],
    },
  ];
}

const KAFKA_CONSUMER = 'kafka.consumer.';
/** `kafka.consumer.fetch_rate` -> `fetch`. */
const CONSUMER_RATE_KEY = `replaceRegexpOne(replaceOne(MetricName, '${KAFKA_CONSUMER}', ''), '_rate$', '')`;
const KAFKA_REQUEST_KEY = `multiIf(MetricName = 'kafka.message.count', 'messages in', MetricName = 'kafka.request.count', concat('requests / ', ${attr('type')}), concat('failed / ', ${attr('type')}))`;

function messagingPanels(): PanelDef[] {
  const consumer = (m: string) => `${KAFKA_CONSUMER}${m}`;
  const destination = attr('messaging.destination.name');
  return [
    {
      id: 'M01',
      title: 'Messages published / s',
      note: `messaging.client.sent.messages (counter), by destination. ${rateNote}`,
      format: 'number',
      series: [rate({ label: 'published', metrics: ['messaging.client.sent.messages'], keyExpr: destination })],
    },
    {
      id: 'M02',
      title: 'Messages received / s',
      note: `messaging.client.consumed.messages (counter), by destination. ${rateNote}`,
      format: 'number',
      series: [rate({ label: 'received', metrics: ['messaging.client.consumed.messages'], keyExpr: destination })],
    },
    {
      id: 'M03',
      title: 'Messages processed / s',
      note: `messaging.process.duration histogram count per second, by destination. ${histNote}`,
      format: 'number',
      series: [
        hist({ label: 'processed', metrics: ['messaging.process.duration'], keyExpr: destination, stat: 'per_s' }),
      ],
    },
    {
      id: 'M04',
      title: 'Process duration',
      note: `messaging.process.duration, seconds. ${histNote}`,
      format: 'seconds',
      series: [
        hist({ label: 'avg', metrics: ['messaging.process.duration'], stat: 'avg_v' }),
        hist({ label: 'p95', metrics: ['messaging.process.duration'], stat: 'p95' }),
      ],
    },
    {
      id: 'M05',
      title: 'Publish / receive duration',
      note: `messaging.client.operation.duration, average seconds, by operation type. ${histNote}`,
      format: 'seconds',
      series: [
        hist({
          label: 'duration',
          metrics: ['messaging.client.operation.duration'],
          keyExpr: attr('messaging.operation.type'),
          stat: 'avg_v',
        }),
      ],
    },
    {
      id: 'KC1',
      title: 'Consumer lag by topic / partition',
      note: `kafka.consumer.records_lag_max (gauge): messages behind the log end, per topic and partition. Not replica lag (see Max replica lag).`,
      format: 'number',
      series: [
        level({
          label: 'lag',
          table: 'gauge',
          metrics: [consumer('records_lag_max')],
          keyExpr: `concat(${attr('topic')}, ' / ', ${attr('partition')})`,
          inner: 'max',
          within: 'max',
          across: 'max',
        }),
      ],
    },
    {
      id: 'KC2',
      title: 'Consumer throughput',
      note: `${kafkaGaugeNote} records_consumed_rate, fetch_rate, commit_rate (per second).`,
      format: 'number',
      series: ['records_consumed_rate', 'fetch_rate', 'commit_rate'].map((m) =>
        level({ label: m, table: 'gauge', metrics: [consumer(m)], keyExpr: CONSUMER_RATE_KEY, across: 'sum' })
      ),
    },
    {
      id: 'KC3',
      title: 'Consumer latency',
      note: `${kafkaGaugeNote} fetch_latency_avg / max, commit_latency_avg (ms, shown in seconds).`,
      format: 'seconds',
      series: ['fetch_latency_avg', 'fetch_latency_max', 'commit_latency_avg'].map((m) =>
        level({ label: m, table: 'gauge', metrics: [consumer(m)], scale: MS_TO_S, within: 'avg' })
      ),
    },
    {
      id: 'KC4',
      title: 'Consumer assignment and polling',
      note: `kafka.consumer.assigned_partitions and last_poll_seconds_ago (a growing value means the consumer stopped polling). ${levelNote}`,
      format: 'number',
      series: [
        level({ label: 'assigned_partitions', table: 'gauge', metrics: [consumer('assigned_partitions')] }),
        level({
          label: 'last_poll_seconds_ago',
          table: 'gauge',
          metrics: [consumer('last_poll_seconds_ago')],
          within: 'max',
          across: 'max',
        }),
      ],
    },
    {
      id: 'KB1',
      title: 'Broker traffic / s',
      note: `kafka.message.count, kafka.request.count and kafka.request.failed (counters) by request type. ${rateNote}`,
      format: 'number',
      series: [
        rate({
          label: 'broker',
          metrics: ['kafka.message.count', 'kafka.request.count', 'kafka.request.failed'],
          keyExpr: KAFKA_REQUEST_KEY,
        }),
      ],
    },
    {
      id: 'KB2',
      title: 'Broker network I/O',
      note: `kafka.network.io (counter, bytes) by direction. ${rateNote}`,
      format: 'bytes',
      series: [rate({ label: 'io', metrics: ['kafka.network.io'], keyExpr: attr('state') })],
    },
    {
      id: 'KB3',
      title: 'Broker request time p50 / p99',
      note: `kafka.request.time.50p and .99p (gauges, ms shown in seconds) by request type. ${levelNote}`,
      format: 'seconds',
      series: ['50', '99'].map((q) =>
        level({
          label: `p${q}`,
          table: 'gauge',
          metrics: [`kafka.request.time.${q}p`],
          keyExpr: `concat('p${q} / ', ${attr('type')})`,
          scale: MS_TO_S,
        })
      ),
    },
    {
      id: 'KB4',
      title: 'Controller, partitions, purgatory',
      note: `kafka.partition.count / offline / underReplicated, kafka.controller.active.count, kafka.purgatory.size (up-down counters). ${levelNote}`,
      format: 'number',
      series: [
        'partition.count',
        'partition.offline',
        'partition.underReplicated',
        'controller.active.count',
        'purgatory.size',
      ].map((m) => level({ label: m, table: 'sum', metrics: [`kafka.${m}`] })),
    },
    {
      id: 'KB5',
      title: 'Max replica lag',
      note: 'kafka.lag.max (gauge): replica lag in messages, not consumer-group lag (see Consumer lag).',
      format: 'number',
      series: [
        level({
          label: 'max lag (messages)',
          table: 'gauge',
          metrics: ['kafka.lag.max'],
          inner: 'max',
          within: 'max',
          across: 'max',
        }),
      ],
    },
  ];
}

/** `otel.sdk.<exporter|processor>.<signal>.…` -> signal (span, metric_data_point, log). */
const SDK_SIGNAL = `splitByChar('.', MetricName)[4]`;
const SDK_SIGNALS = ['span', 'metric_data_point', 'log'];
const SDK_QUEUED_SIGNALS = ['span', 'log'];
const SDK_EXPORT_DURATION = 'otel.sdk.exporter.operation.duration';
const OTELCOL_SIGNALS = ['spans', 'metric_points', 'log_records'];
const failedOr = (ok: string, bad: string) => `if(${attr('error.type')} != '', '${bad}', '${ok}')`;

function sdkPanels(): PanelDef[] {
  const queue = (suffix: string) => SDK_QUEUED_SIGNALS.map((s) => `otel.sdk.processor.${s}.queue.${suffix}`);
  return [
    {
      id: 'S01',
      title: 'Telemetry exported / s by signal and result',
      note: `otel.sdk.exporter.{span,metric_data_point,log}.exported; a row with error.type is a failed export. ${rateNote}`,
      format: 'number',
      series: [
        rate({
          label: 'exports',
          metrics: SDK_SIGNALS.map((s) => `otel.sdk.exporter.${s}.exported`),
          keyExpr: `concat(${SDK_SIGNAL}, ' / ', ${failedOr('ok', 'failed')})`,
        }),
      ],
    },
    {
      id: 'S04',
      title: 'Processed vs dropped / s',
      note: `otel.sdk.processor.{span,log}.processed; a row with error.type (queue_full) was dropped before export. ${rateNote}`,
      format: 'number',
      series: [
        rate({
          label: 'processed',
          metrics: SDK_QUEUED_SIGNALS.map((s) => `otel.sdk.processor.${s}.processed`),
          keyExpr: `concat(${SDK_SIGNAL}, ' / ', ${failedOr('processed', 'dropped')})`,
        }),
      ],
    },
    {
      id: 'S02',
      title: 'Processor queue size and capacity',
      note: `otel.sdk.processor.{span,log}.queue.size and .capacity (up-down counters). A size near its capacity drops data. ${levelNote}`,
      format: 'number',
      series: [
        level({ label: 'size', table: 'sum', metrics: queue('size'), keyExpr: `concat(${SDK_SIGNAL}, ' size')` }),
        level({
          label: 'capacity',
          table: 'sum',
          metrics: queue('capacity'),
          keyExpr: `concat(${SDK_SIGNAL}, ' capacity')`,
        }),
      ],
    },
    {
      id: 'S03',
      title: 'Export duration',
      note: `${SDK_EXPORT_DURATION}, average seconds, by exporter; failed exports are listed apart. ${histNote}`,
      format: 'seconds',
      series: [
        hist({
          label: 'export',
          metrics: [SDK_EXPORT_DURATION],
          keyExpr: `concat(${attr('otel.component.name')}, if(${attr('error.type')} != '', ' (failed)', ''))`,
          stat: 'avg_v',
        }),
      ],
    },
    {
      id: 'S05',
      title: 'Collector exporters: sent vs failed / s',
      note: `otelcol_exporter_sent_* and send_failed_* (the collector's own metrics) by exporter. ${rateNote}`,
      format: 'number',
      series: [
        rate({
          label: 'sent',
          metrics: OTELCOL_SIGNALS.map((s) => `otelcol_exporter_sent_${s}`),
          keyExpr: `concat(${attr('exporter')}, ' sent')`,
        }),
        rate({
          label: 'failed',
          metrics: OTELCOL_SIGNALS.map((s) => `otelcol_exporter_send_failed_${s}`),
          keyExpr: `concat(${attr('exporter')}, ' failed')`,
        }),
      ],
    },
  ];
}

/** Defined last: the panel builders read the constants above at load time. */
export const SECTIONS: SectionDef[] = [
  { id: 'database', label: 'Database', prefixes: ['db.'], collapsed: false, panels: databasePanels() },
  {
    id: 'messaging',
    label: 'Messaging',
    prefixes: ['kafka.', 'messaging.'],
    collapsed: false,
    panels: messagingPanels(),
  },
  { id: 'sdk', label: 'SDK health', prefixes: ['otel.sdk.', 'otelcol_'], collapsed: true, panels: sdkPanels() },
];

/** Sections with at least one emitted metric, each with the panels that can be drawn. */
export function visibleSections(emitted: Set<string>): SectionDef[] {
  const names = [...emitted];
  return SECTIONS.filter((s) => names.some((n) => s.prefixes.some((p) => n.startsWith(p))));
}
