/**
 * Service Dashboards tab (APM-OVR-02, technical preview in Kibana): Grafana dashboards linked to the
 * service. A dashboard is linked by the tag `service.name:<service>`; a title search finds any other
 * dashboard to open.
 */
import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { config } from '@grafana/runtime';
import { Input, LoadingPlaceholder, Stack, Tag, useStyles2 } from '@grafana/ui';
import { DashboardRef, searchDashboards, serviceDashboardTag } from '../dashboards';
import { useAsync } from '../alerts/useAsync';

const LINKED_HELP = 'Tag a Grafana dashboard with';

export function ServiceDashboardsTab({ service }: { service: string }) {
  const styles = useStyles2(getStyles);
  const tag = serviceDashboardTag(service);
  const linked = useAsync(() => searchDashboards('', tag), [tag]);
  const [query, setQuery] = useState('');
  const found = useAsync(() => (query.trim() ? searchDashboards(query.trim()) : Promise.resolve([])), [query]);

  return (
    <div className={styles.page} data-testid="apm-dashboards-tab">
      <section>
        <h4>Linked to {service}</h4>
        {linked.data === undefined ? (
          <LoadingPlaceholder text="Loading" />
        ) : linked.data.length === 0 ? (
          <p className={styles.help} data-testid="apm-dashboards-empty">
            No dashboards are linked to this service. {LINKED_HELP} <code>{tag}</code> to list it here.
          </p>
        ) : (
          <DashboardList dashboards={linked.data} testId="apm-dashboards-linked" />
        )}
      </section>
      <section>
        <h4>Find a dashboard</h4>
        <Input
          width={40}
          value={query}
          placeholder="Search dashboards by title"
          aria-label="Search dashboards"
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
        {query.trim() && found.data && <DashboardList dashboards={found.data} testId="apm-dashboards-found" />}
      </section>
    </div>
  );
}

function DashboardList({ dashboards, testId }: { dashboards: DashboardRef[]; testId: string }) {
  const styles = useStyles2(getStyles);
  return (
    <ul className={styles.list} data-testid={testId}>
      {dashboards.map((d) => (
        <li key={d.uid}>
          <Stack gap={1} alignItems="center">
            <a href={`${config.appSubUrl}${d.url}`}>{d.title}</a>
            {d.folder && <span className={styles.help}>{d.folder}</span>}
            {d.tags.slice(0, 4).map((t) => (
              <Tag key={t} name={t} />
            ))}
          </Stack>
        </li>
      ))}
    </ul>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(3)};
  `,
  help: css`
    color: ${theme.colors.text.secondary};
  `,
  list: css`
    list-style: none;
    padding: 0;
    margin: ${theme.spacing(1, 0, 0)};
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
  `,
});
