/**
 * Latency, throughput and failure sparklines of a popover (Kibana: the mini charts of the service
 * flyout). The component mounts when the popover opens, so the query runs only then; a scope without
 * spans of its own (a dependency) draws nothing.
 */
import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2 } from '@grafana/ui';
import { useApm } from '../../../ApmContext';
import { Spark } from '../../../components/Spark';
import { mapSparklinesQuery, SparkScope } from '../../../contracts/mapSparklines';
import { useContract } from '../../../contracts/useContract';
import { seriesOf } from './sparkScope';
import { bucketSeconds, rangeSecondsOf, SPARKLINE_BUCKETS } from '../../../sql/buckets';

export const MINI_CHART_WIDTH = 220;
export const MINI_CHART_HEIGHT = 28;

export function MiniCharts({ scope }: { scope: SparkScope | undefined }) {
  const styles = useStyles2(miniStyles);
  const { config, database, conditions, search, refreshNonce } = useApm();
  const bucket = bucketSeconds(rangeSecondsOf(search.timeRange), SPARKLINE_BUCKETS);
  const query = scope
    ? mapSparklinesQuery({ database, tracesTable: config.logsTable, conditions, bucketSeconds: bucket, scope })
    : null;
  const { data, loading, error } = useContract(query, config.datasourceUid, search.timeRange, refreshNonce);
  const series = useMemo(() => seriesOf(data ?? []), [data]);
  if (!scope) {
    return null;
  }
  if (error) {
    return <p className={styles.note}>Charts unavailable.</p>;
  }
  if (!data) {
    return loading ? <p className={styles.note}>Loading charts...</p> : null;
  }
  if (data.length === 0) {
    return <p className={styles.note}>No calls over this range.</p>;
  }
  const times = data.map((p) => p.time);
  return (
    <div className={styles.box} data-testid="apm-map-popover-charts">
      {series.map((s) => (
        <div key={s.key} className={styles.row} data-testid={`apm-map-popover-chart-${s.key}`}>
          <span className={styles.label}>{s.label}</span>
          <span className={styles.total}>{s.total}</span>
          <div className={styles.spark}>
            <Spark times={times} values={s.values} width={MINI_CHART_WIDTH} height={MINI_CHART_HEIGHT} />
          </div>
        </div>
      ))}
    </div>
  );
}

const miniStyles = (theme: GrafanaTheme2) => ({
  box: css({ display: 'grid', gap: theme.spacing(0.5), margin: theme.spacing(0, 0, 1.5) }),
  row: css({
    display: 'grid',
    gridTemplateColumns: '1fr auto',
    columnGap: theme.spacing(1),
    alignItems: 'center',
  }),
  spark: css({ gridColumn: '1 / -1' }),
  label: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
  total: css({ textAlign: 'right', fontVariantNumeric: 'tabular-nums', fontSize: theme.typography.bodySmall.fontSize }),
  note: css({
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
    margin: theme.spacing(0, 0, 1),
  }),
});
