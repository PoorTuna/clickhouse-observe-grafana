/** Firing-alert count of a service as a red badge linking to its Alerts tab; nothing when none fire. */
import React from 'react';
import { Badge } from '@grafana/ui';
import { Link } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { APM_ROUTE } from '../constants';
import { useFiringAlerts } from './useFiringAlerts';

export function ServiceAlertBadge({ service, count }: { service: string; count: number }) {
  const { search } = useApm();
  if (count <= 0) {
    return null;
  }
  const to = {
    pathname: prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(service)}/alerts`),
    search: search.params.toString(),
  };
  return (
    <Link to={to} data-testid="apm-alert-badge" aria-label={`${count} active alerts of ${service}`}>
      <Badge color="red" icon="bell" text={count} tooltip={`${count} active alert${count === 1 ? '' : 's'}`} />
    </Link>
  );
}

/** For the service page header: loads the counts itself. One line in ServicePage: `<ServiceHeaderAlertBadge service={service} />`. */
export function ServiceHeaderAlertBadge({ service }: { service: string }) {
  const { search, refreshNonce } = useApm();
  const counts = useFiringAlerts(refreshNonce, search.environment);
  return <ServiceAlertBadge service={service} count={counts.get(service) ?? 0} />;
}
