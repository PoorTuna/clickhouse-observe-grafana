/**
 * Service header metadata badges (Kibana's `/services/{svc}/metadata/icons` + details): language / runtime,
 * SDK / agent, container / Kubernetes, host / cloud and instances. One cheap probe query (DC-OVR-09).
 *
 * ResourceAttributes is never read over the whole range: only the first and last minutes of it are probed
 * (like serviceLanguagesQuery), and the ordering key (ServiceName, ...) prunes the scan to one service.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { ContractQuery, Row } from './useContract';

/** The service's attributes are read from the first and last this-many minutes of the range only. */
export const METADATA_PROBE_MINUTES = 5;
/** Distinct values kept per attribute (the popover lists a few; the `_n` column holds the total). */
export const METADATA_MAX_VALUES = 5;

/** Result column -> resource attribute. Every attribute becomes `<col>` (values) and `<col>_n` (distinct count). */
export const METADATA_ATTRS = {
  language: 'telemetry.sdk.language',
  sdkName: 'telemetry.sdk.name',
  sdkVersion: 'telemetry.sdk.version',
  distroName: 'telemetry.distro.name',
  distroVersion: 'telemetry.distro.version',
  runtimeName: 'process.runtime.name',
  runtimeVersion: 'process.runtime.version',
  serviceVersion: 'service.version',
  containerId: 'container.id',
  containerImage: 'container.image.name',
  namespace: 'k8s.namespace.name',
  deployment: 'k8s.deployment.name',
  pod: 'k8s.pod.name',
  host: 'host.name',
  osType: 'os.type',
  cloudProvider: 'cloud.provider',
  cloudRegion: 'cloud.region',
  cloudZone: 'cloud.availability_zone',
  instance: 'service.instance.id',
} as const;

type MetadataKey = keyof typeof METADATA_ATTRS;

/** Distinct values of one attribute: the first few and how many there are. */
export interface AttrValues {
  values: string[];
  count: number;
}

export type ServiceMetadata = Record<MetadataKey, AttrValues>;

export type BadgeKind = 'language' | 'sdk' | 'container' | 'host' | 'instances';

export interface MetadataBadge {
  kind: BadgeKind;
  label: string;
  /** Popover rows. */
  rows: Array<{ label: string; value: string }>;
}

export interface ServiceMetadataInput {
  database: string;
  tracesTable: string;
  service: string;
}

export function serviceMetadataQuery(input: ServiceMetadataInput): ContractQuery<ServiceMetadata> {
  const table = `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
  const probe = `INTERVAL ${METADATA_PROBE_MINUTES} MINUTE`;
  const columns = (Object.keys(METADATA_ATTRS) as MetadataKey[]).map((key) => {
    const value = `ResourceAttributes[${quoteString(METADATA_ATTRS[key])}]`;
    return `groupUniqArrayIf(${METADATA_MAX_VALUES})(${value}, ${value} != '') AS ${key}, uniqIf(${value}, ${value} != '') AS ${key}_n`;
  });
  const sql = `SELECT ${columns.join(',\n  ')}
FROM ${table}
WHERE ServiceName = ${quoteString(input.service)}
  AND ((Timestamp >= greatest($__fromTime, $__toTime - ${probe}) AND Timestamp <= $__toTime)
    OR (Timestamp >= $__fromTime AND Timestamp < least($__toTime, $__fromTime + ${probe})))`;
  return { id: 'DC-OVR-09', source: 'raw', sql, map: metadataMap };
}

export function metadataMap(rows: Row[]): ServiceMetadata {
  const row = rows[0] ?? {};
  const out = {} as ServiceMetadata;
  for (const key of Object.keys(METADATA_ATTRS) as MetadataKey[]) {
    const raw = row[key];
    const values = Array.isArray(raw) ? raw.map(String).filter((v) => v !== '') : [];
    out[key] = { values, count: Math.max(Number(row[`${key}_n`] ?? 0) || 0, values.length) };
  }
  return out;
}

/** The badges that have data, in display order. */
export function metadataBadges(meta: ServiceMetadata): MetadataBadge[] {
  const badges: MetadataBadge[] = [
    {
      kind: 'language',
      label: meta.language.values[0] ?? meta.runtimeName.values[0] ?? 'Runtime',
      rows: [
        listRow('Language', meta.language),
        listRow('Runtime', joinNameVersion(meta.runtimeName, meta.runtimeVersion)),
        listRow('Service version', meta.serviceVersion),
      ],
    },
    {
      kind: 'sdk',
      label: meta.sdkName.values[0] ?? 'SDK',
      rows: [
        listRow('SDK', joinNameVersion(meta.sdkName, meta.sdkVersion)),
        listRow('Distro', joinNameVersion(meta.distroName, meta.distroVersion)),
      ],
    },
    {
      kind: 'container',
      label: meta.namespace.count ? 'Kubernetes' : 'Container',
      rows: [
        countRow('Containers', meta.containerId),
        listRow('Container image', meta.containerImage),
        listRow('Namespaces', meta.namespace),
        countRow('Deployments', meta.deployment),
        countRow('Pods', meta.pod),
      ],
    },
    {
      kind: 'host',
      label: meta.cloudProvider.values[0] ?? 'Host',
      rows: [
        countRow('Hosts', meta.host),
        listRow('OS', meta.osType),
        listRow('Cloud provider', meta.cloudProvider),
        listRow('Region', meta.cloudRegion),
        listRow('Availability zone', meta.cloudZone),
      ],
    },
    { kind: 'instances', label: `${meta.instance.count} ${meta.instance.count === 1 ? 'instance' : 'instances'}`, rows: [countRow('Instances', meta.instance)] },
  ];
  return badges.map((b) => ({ ...b, rows: b.rows.filter((r) => r.value !== '') })).filter((b) => b.rows.length > 0);
}

function listRow(label: string, v: AttrValues) {
  const more = v.count - v.values.length;
  const value = more > 0 ? `${v.values.join(', ')}, +${more} more` : v.values.join(', ');
  return { label, value };
}

function countRow(label: string, v: AttrValues) {
  return { label, value: v.count > 0 ? String(v.count) : '' };
}

/** `name version`: the version follows the first name (a runtime has one name per service). */
function joinNameVersion(name: AttrValues, version: AttrValues): AttrValues {
  const first = name.values[0];
  if (!first) {
    return { values: [], count: 0 };
  }
  const v = version.values[0];
  return { values: [v ? `${first} ${v}` : first], count: 1 };
}
