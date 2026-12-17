/**
 * "Investigate" dropdown (APM-TXN-09, APM-WATERFALL-06) on the trace sample card, the span flyout
 * and the operation sample. Items come from `investigateItems` and only exist when the data allows
 * them. Every in-app link keeps the page's search context.
 *
 * The service map has no trace filter here: "Show trace in service map" opens the map focused on
 * the span's service with one hop, which shows its direct callers and callees.
 */
import React from 'react';
import { dateTime, TimeRange } from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { Button, Dropdown, Menu } from '@grafana/ui';
import { useLocation } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { APM_ROUTE, APM_URL, ENVIRONMENT_ALL, ENVIRONMENT_NOT_DEFINED, RES_ATTR } from '../constants';
import { customLinksFor, LinkContext } from '../customLinks';
import { resourceLogsDiscoverUrl, traceDiscoverUrl } from '../handoff';
import { InvestigateItem, investigateItems, InvestigateTarget } from '../investigate';
import { useApmSettings } from '../settings';
import { ApmSearch } from '../state/useApmSearch';
import { useLogsScope } from '../state/useLogsScope';
import { traceLogsDiscoverUrl, traceLogsRange } from './TraceLogs';

interface Props {
  traceId: string;
  /** The span / sample's resource attributes; empty while unknown. */
  resource?: Record<string, string>;
  service: string | undefined;
  /** Trace window, ms. */
  start: number;
  end: number;
  /** The span the logs / Discover hand-offs narrow to (flyout only). */
  spanId?: string;
}

const CUSTOM_LINKS_SECTION = 'Custom links';
const MAP_HOPS = '1';
const DISCOVER_PADDING_MS = 60_000;

export function InvestigateMenu({ traceId, resource, service, start, end, spanId }: Props) {
  const { view, search } = useApm();
  const settings = useApmSettings();
  const logsScope = useLogsScope();
  const location = useLocation();
  const items = investigateItems({ resource: resource ?? {}, service, hasLogsView: Boolean(logsScope.view) });
  const href = (target: InvestigateTarget): string => {
    switch (target.kind) {
      case 'traceLogs':
        return traceLogsDiscoverUrl(logsScope.view!, traceId, start, end, spanId, logsScope.roles.spanId);
      case 'resourceLogs':
        return resourceLogsDiscoverUrl(logsScope.view!, traceLogsRange(start, end), target.attribute, target.value);
      case 'metrics':
        return appHref(`services/${encodeURIComponent(service ?? '')}/metrics`, location.search, {
          [APM_URL.instance]: target.node,
        });
      case 'map':
        return appHref('service-map', location.search, {
          [APM_URL.mapFocus]: service ?? '',
          [APM_URL.mapHops]: MAP_HOPS,
        });
      case 'discover':
        return traceDiscoverUrl(view, paddedRange(start, end), traceId, spanId);
    }
  };

  const customLinks = customLinksFor(settings.customLinks, linkContext({ resource, service, traceId, spanId, search }));

  const menu = (
    <Menu>
      {sections(items).map(([section, group]) => (
        <Menu.Group key={section} label={section}>
          {group.map((item) => (
            <Menu.Item
              key={item.id}
              label={item.label}
              testId={`apm-investigate-${item.id}`}
              onClick={() => locationService.push(href(item.target))}
            />
          ))}
        </Menu.Group>
      ))}
      {customLinks.length > 0 && (
        <Menu.Group label={CUSTOM_LINKS_SECTION}>
          {customLinks.map((l) => (
            <Menu.Item key={l.id} label={l.label} url={l.href} target="_blank" icon="external-link-alt" testId={`apm-custom-link-${l.label}`} />
          ))}
        </Menu.Group>
      )}
    </Menu>
  );

  return (
    <Dropdown overlay={menu} placement="bottom-end">
      <Button size="sm" variant="secondary" icon="angle-down" data-testid="apm-investigate-menu">
        Investigate
      </Button>
    </Dropdown>
  );
}

/** The values custom-link placeholders resolve to, from the span / sample and the page's URL context. */
function linkContext({
  resource,
  service,
  traceId,
  spanId,
  search,
}: {
  resource?: Record<string, string>;
  service?: string;
  traceId: string;
  spanId?: string;
  search: ApmSearch;
}): LinkContext {
  const fromResource = RES_ATTR.environment.map((k) => resource?.[k]).find(Boolean);
  const urlEnvironment = search.environment === ENVIRONMENT_ALL || search.environment === ENVIRONMENT_NOT_DEFINED ? undefined : search.environment;
  return {
    'service.name': service,
    'service.environment': fromResource ?? urlEnvironment,
    'transaction.type': search.get(APM_URL.transactionType),
    'transaction.name': search.get(APM_URL.transactionName),
    'trace.id': traceId,
    'span.id': spanId,
  };
}

/** Items grouped by section, in first-seen order. */
function sections(items: InvestigateItem[]): Array<[string, InvestigateItem[]]> {
  const groups = new Map<string, InvestigateItem[]>();
  items.forEach((i) => groups.set(i.section, [...(groups.get(i.section) ?? []), i]));
  return Array.from(groups.entries());
}

function appHref(path: string, search: string, set: Record<string, string>): string {
  const params = new URLSearchParams(search);
  Object.entries(set).forEach(([k, v]) => params.set(k, v));
  return `${prefixRoute(`${APM_ROUTE}/${path}`)}?${params.toString()}`;
}

function paddedRange(start: number, end: number): TimeRange {
  const from = dateTime(start - DISCOVER_PADDING_MS);
  const to = dateTime(end + DISCOVER_PADDING_MS);
  return { from, to, raw: { from, to } };
}
