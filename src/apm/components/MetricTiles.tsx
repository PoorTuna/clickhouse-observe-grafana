/**
 * Stat tiles at the top of a runtime section (Go: goroutines, heap in use, GC pause p99): the last
 * value of each tile's series, over the same scope and range as the panels below.
 */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Badge, Tooltip, useStyles2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { panelQuery, PanelSeries } from '../contracts/metrics';
import { useContract } from '../contracts/useContract';
import { NOT_AVAILABLE } from '../format';
import { formatTile } from '../metrics/format';
import { ESTIMATED_NOTE, isEstimated, PanelDef } from '../metrics/panels';
import { MetricsScope } from '../sql/metrics';

export function MetricTiles({ tiles, scope }: { tiles: PanelDef[]; scope: MetricsScope }) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.row} data-testid="apm-metric-tiles">
      {tiles.map((def) => (
        <MetricTile key={def.id} def={def} scope={scope} />
      ))}
    </div>
  );
}

function MetricTile({ def, scope }: { def: PanelDef; scope: MetricsScope }) {
  const styles = useStyles2(getStyles);
  const { config, search, refreshNonce } = useApm();
  const res = useContract(panelQuery(scope, def), config.datasourceUid, search.timeRange, refreshNonce);
  const value = lastValue(res.data ?? []);
  const estimated = isEstimated(def);
  return (
    <div className={styles.tile} data-testid={`apm-metric-tile-${def.id}`}>
      <Tooltip content={def.note}>
        <span className={styles.title}>{def.title}</span>
      </Tooltip>
      <span className={styles.value}>{value === null ? NOT_AVAILABLE : `${estimated ? '~' : ''}${formatTile(value, def.format)}`}</span>
      {estimated && <Badge text="estimated" color="orange" tooltip={ESTIMATED_NOTE} />}
    </div>
  );
}

/** The newest non-null value over all series of a tile (the series' points at that time, summed). */
export function lastValue(data: PanelSeries[]): number | null {
  let latest = -Infinity;
  for (const s of data) {
    for (const p of s.points) {
      if (p.value !== null && p.time > latest) {
        latest = p.time;
      }
    }
  }
  if (latest === -Infinity) {
    return null;
  }
  return data.reduce((sum, s) => sum + (s.points.find((p) => p.time === latest)?.value ?? 0), 0);
}

const getStyles = (theme: GrafanaTheme2) => ({
  row: css`
    display: flex;
    flex-wrap: wrap;
    gap: ${theme.spacing(1)};
    margin-bottom: ${theme.spacing(1)};
  `,
  tile: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(0.5)};
    min-width: 160px;
    padding: ${theme.spacing(1, 1.5)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.primary};
  `,
  title: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  value: css`
    font-size: ${theme.typography.h3.fontSize};
    font-variant-numeric: tabular-nums;
  `,
});
