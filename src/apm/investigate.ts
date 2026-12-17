/**
 * The Investigate menu's items (APM-TXN-09, APM-WATERFALL-06): which hand-offs a span or sample
 * offers, from what its resource attributes and the setup allow. Pure: the menu resolves each
 * target to a URL with the hand-off helpers.
 */
import { RES_ATTR } from './constants';

export type InvestigateTarget =
  | { kind: 'traceLogs' }
  | { kind: 'resourceLogs'; attribute: string; value: string }
  | { kind: 'metrics'; node: string }
  | { kind: 'map' }
  | { kind: 'discover' };

export interface InvestigateItem {
  id: string;
  section: string;
  label: string;
  target: InvestigateTarget;
}

export interface InvestigateInput {
  /** The span's resource attributes (empty when not loaded: only the trace items remain). */
  resource: Record<string, string>;
  /** The service of the span / sample (the map and metrics hand-offs need it). */
  service: string | undefined;
  /** An APM logs data view is set. */
  hasLogsView: boolean;
}

const SECTION = {
  container: 'Container details',
  pod: 'Pod details',
  host: 'Host details',
  trace: 'Trace details',
  map: 'Service map',
} as const;

const ATTR = { host: 'host.name', container: 'container.id', pod: 'k8s.pod.name' } as const;

/** Menu items in display order. Metrics hand-offs go to the service Metrics tab filtered to the instance the spans report. */
export function investigateItems({ resource, service, hasLogsView }: InvestigateInput): InvestigateItem[] {
  const items: InvestigateItem[] = [];
  const node = instanceOf(resource);
  const logs = (id: string, section: string, label: string, attribute: string): void => {
    const value = resource[attribute];
    if (hasLogsView && value) {
      items.push({ id, section, label, target: { kind: 'resourceLogs', attribute, value } });
    }
  };
  const metrics = (id: string, section: string, label: string, attribute: string): void => {
    if (service && node && resource[attribute]) {
      items.push({ id, section, label, target: { kind: 'metrics', node } });
    }
  };
  logs('container-logs', SECTION.container, 'Container logs', ATTR.container);
  metrics('container-metrics', SECTION.container, 'Container metrics', ATTR.container);
  logs('pod-logs', SECTION.pod, 'Pod logs', ATTR.pod);
  logs('host-logs', SECTION.host, 'Host logs', ATTR.host);
  metrics('host-metrics', SECTION.host, 'Host metrics', ATTR.host);
  if (hasLogsView) {
    items.push({ id: 'trace-logs', section: SECTION.trace, label: 'Trace logs', target: { kind: 'traceLogs' } });
  }
  items.push({
    id: 'trace-discover',
    section: SECTION.trace,
    label: 'View trace in Discover',
    target: { kind: 'discover' },
  });
  if (service) {
    items.push({
      id: 'service-map',
      section: SECTION.map,
      label: 'Show trace in service map',
      target: { kind: 'map' },
    });
  }
  return items;
}

/** The instance key the Metrics tab filters on (the first instance attribute the resource has). */
export function instanceOf(resource: Record<string, string>): string | undefined {
  const key = RES_ATTR.instance.find((k) => resource[k]);
  return key ? resource[key] : undefined;
}
