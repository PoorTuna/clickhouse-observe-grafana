/** The overview's bottom row (D4): errors, dependencies and service map, equal height, stacked below 1200 px. */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2 } from '@grafana/ui';
import { DependenciesPanel } from './DependenciesPanel';
import { ErrorsPanel } from './ErrorsPanel';
import { MapPanel } from './MapPanel';

const STACK_BELOW_PX = 1200;

export function OverviewPanels({ service, comparisonSeconds }: { service: string; comparisonSeconds: number }) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.row} data-testid="apm-overview-panels">
      <ErrorsPanel service={service} comparisonSeconds={comparisonSeconds} />
      <DependenciesPanel service={service} comparisonSeconds={comparisonSeconds} />
      <MapPanel service={service} />
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  row: css`
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    align-items: stretch;
    gap: ${theme.spacing(2)};
    @media (max-width: ${STACK_BELOW_PX}px) {
      grid-template-columns: minmax(0, 1fr);
    }
  `,
});
