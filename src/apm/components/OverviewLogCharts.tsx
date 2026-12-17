/**
 * Log charts of the service overview (APM-LOGS-12): log rate by level and the error-log line, from
 * the logs data view. Opt-in (APM settings) and hidden when the service has no logs in the range.
 * "Open Logs" carries the range and search to the Logs tab.
 */
import React from 'react';
import { css } from '@emotion/css';
import { IconButton, useStyles2 } from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { APM_ROUTE } from '../constants';
import { logVolumeQuery } from '../contracts/logs';
import { pending, useContract } from '../contracts/useContract';
import { bucketSeconds, CHART_BUCKETS, rangeSecondsOf } from '../sql/buckets';
import { useLogsScope } from '../state/useLogsScope';
import { LogVolumeChart } from './LogVolumeChart';

export function OverviewLogCharts({ service }: { service: string }) {
  const styles = useStyles2(getStyles);
  const { search, refreshNonce } = useApm();
  const logs = useLogsScope();
  const location = useLocation();
  const bucket = bucketSeconds(rangeSecondsOf(search.timeRange), CHART_BUCKETS);
  const volume = useContract(
    logs.view ? logVolumeQuery({ view: logs.view, conditions: logs.conditions, service, roles: logs.roles }, bucket) : null,
    logs.view?.datasourceUid ?? '',
    search.timeRange,
    refreshNonce
  );
  if (!logs.view || (volume.data && volume.data.length === 0)) {
    return null;
  }
  const open = (
    <Link to={{ pathname: prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(service)}/logs`), search: location.search }}>
      <IconButton name="file-alt" size="sm" tooltip="Open Logs" />
    </Link>
  );
  return (
    <div className={styles.row} data-testid="apm-overview-logs">
      <LogVolumeChart points={volume.data} loading={pending(volume)} bucketSeconds={bucket} title="Log rate" actions={open} />
      <LogVolumeChart points={volume.data} loading={pending(volume)} bucketSeconds={bucket} kind="errors" actions={open} />
    </div>
  );
}

const getStyles = () => ({
  row: css({ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 16 }),
});
