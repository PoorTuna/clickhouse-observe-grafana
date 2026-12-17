/**
 * The metric catalog (APM-MET-17): every metric the service emitted in range, searchable, each row
 * handing off to Visualize / Discover. Search text is in the URL (`cq`).
 */
import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2 } from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { IconButton, InteractiveTable, Input, useStyles2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { APM_URL } from '../constants';
import { CatalogEntry } from '../contracts/metrics';
import { autoPanel } from '../metrics/dispatch';
import { discoverMetricUrl, MetricsHandoffScope, missingViewHint, visualizeMetricUrl } from '../metrics/handoff';

interface Props {
  catalog: CatalogEntry[];
  handoff: MetricsHandoffScope;
}

type Cell = { row: { original: CatalogEntry } };

export function MetricCatalog({ catalog, handoff }: Props) {
  const styles = useStyles2(getStyles);
  const { search } = useApm();
  const query = search.get(APM_URL.catalogQuery) ?? '';
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((c) => !q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q));
  }, [catalog, query]);
  const columns = useMemo(
    () => [
      { id: 'name', header: 'Metric', sortType: 'string' as const, cell: ({ row }: Cell) => <span title={row.original.description}>{row.original.name}</span> },
      { id: 'kind', header: 'Kind', sortType: 'string' as const, cell: ({ row }: Cell) => row.original.kind },
      { id: 'unit', header: 'Unit', cell: ({ row }: Cell) => row.original.unit || '–' },
      { id: 'series', header: 'Series', cell: ({ row }: Cell) => row.original.series },
      { id: 'points', header: 'Points', cell: ({ row }: Cell) => row.original.points },
      { id: 'lastSeen', header: 'Last seen', cell: ({ row }: Cell) => dateTime(row.original.lastSeen).format('YYYY-MM-DD HH:mm:ss') },
      {
        id: 'actions',
        header: '',
        cell: ({ row }: Cell) => {
          const specs = autoPanel(row.original).series;
          const visualize = visualizeMetricUrl(handoff, specs);
          const discover = discoverMetricUrl(handoff, specs);
          const hint = missingViewHint(specs[0].table);
          return (
            <span className={styles.actions}>
              <IconButton
                name="chart-line"
                size="sm"
                tooltip={visualize ? 'Edit in Visualize' : hint}
                disabled={!visualize}
                onClick={() => visualize && locationService.push(visualize.url)}
              />
              <IconButton
                name="compass"
                size="sm"
                tooltip={discover ? 'Explore the points in Discover' : hint}
                disabled={!discover}
                onClick={() => discover && locationService.push(discover)}
              />
            </span>
          );
        },
      },
    ],
    [handoff, styles]
  );
  return (
    <div data-testid="apm-metrics-catalog">
      <Input
        className={styles.search}
        placeholder="Search metrics by name"
        value={query}
        onChange={(e) => search.setApm({ [APM_URL.catalogQuery]: e.currentTarget.value || undefined })}
      />
      <InteractiveTable columns={columns} data={rows.map((r) => ({ ...r, id: r.name }))} getRowId={(r) => r.name} pageSize={15} />
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  search: css`
    max-width: 360px;
    margin-bottom: ${theme.spacing(1)};
  `,
  actions: css`
    display: inline-flex;
    gap: ${theme.spacing(0.5)};
  `,
});
