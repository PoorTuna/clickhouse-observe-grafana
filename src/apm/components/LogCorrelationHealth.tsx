/**
 * Admin panel "Correlation health" (APM-LOGS-10), in Configuration > APM: per service, how many
 * logs of the last hour carry a trace id and reach a trace and the exact span. On demand: the
 * query joins logs to spans, so it runs only when asked.
 */
import React, { useState } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2, TimeRange } from '@grafana/data';
import { Alert, Badge, Button, useStyles2 } from '@grafana/ui';
import { DataView } from '../../types';
import { CorrelationRow, logCorrelationQuery, LogRoles, poorlyCorrelated } from '../contracts/logs';
import { useContract } from '../contracts/useContract';

const WINDOW_MS = 3_600_000;
const PERCENT = 100;

interface Props {
  logsView: DataView;
  tracesView: DataView;
  roles: LogRoles;
}

export function LogCorrelationHealth({ logsView, tracesView, roles }: Props) {
  const styles = useStyles2(getStyles);
  const [range, setRange] = useState<TimeRange | undefined>();
  const run = () => {
    const to = dateTime();
    const from = dateTime(to.valueOf() - WINDOW_MS);
    setRange({ from, to, raw: { from, to } });
  };
  const result = useContract(range ? logCorrelationQuery(logsView, tracesView, roles) : null, logsView.datasourceUid, range ?? EMPTY_RANGE);
  return (
    <div className={styles.wrap} data-testid="apm-log-correlation">
      <Button size="sm" variant="secondary" icon="heart-rate" onClick={run} disabled={result.loading}>
        {result.loading ? 'Checking...' : 'Check log correlation (last hour)'}
      </Button>
      {result.error && (
        <Alert severity="error" title="The correlation check failed">
          {result.error}
        </Alert>
      )}
      {result.data && (
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Service</th>
              <th>Logs</th>
              <th>With trace id</th>
              <th>Trace found</th>
              <th>Span found</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {result.data.map((r) => (
              <tr key={r.service}>
                <td>{r.service || '(no service)'}</td>
                <td>{r.logs}</td>
                <td>{share(r.withTrace, r.logs)}</td>
                <td>{share(r.traceFound, r.logs)}</td>
                <td>{share(r.spanFound, r.logs)}</td>
                <td>{poorlyCorrelated(r) && <Badge color="orange" text="Logs not correlated to traces" />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Percent of the service's logs, as the admin reads it. */
export function share(part: CorrelationRow['logs'], whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * PERCENT)}%` : '-';
}

const EMPTY_RANGE: TimeRange = { from: dateTime(0), to: dateTime(0), raw: { from: '0', to: '0' } };

const getStyles = (theme: GrafanaTheme2) => ({
  wrap: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(1), marginBottom: theme.spacing(2) }),
  table: css({
    borderCollapse: 'collapse',
    'th, td': { padding: theme.spacing(0.5, 1.5), textAlign: 'left', borderBottom: `1px solid ${theme.colors.border.weak}` },
    th: { color: theme.colors.text.secondary, fontWeight: theme.typography.fontWeightMedium },
  }),
});
