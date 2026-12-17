/** Events and links of a span (flyout "Events & links" tab). Exceptions are shown in the overview; here every event with its offset in the span. */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2 } from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../../utils/utils.routing';
import { APM_ROUTE, APM_URL } from '../../constants';
import { SpanDetail } from '../../contracts/trace';
import { formatDuration } from '../../format';
import { withParam } from './links';

interface Props {
  detail: SpanDetail;
  spanStartUs: number;
}

export function SpanEvents({ detail, spanStartUs }: Props) {
  const styles = useStyles2(getStyles);
  const location = useLocation();
  return (
    <div data-testid="apm-span-events" className={styles.wrap}>
      <div className={styles.heading}>Events ({detail.events.length})</div>
      {detail.events.length === 0 && <div className={styles.muted}>This span has no events.</div>}
      {detail.events.map((e, i) => {
        const label = `${e.name}  +${formatDuration(Math.max(0, e.timestampUs - spanStartUs) / 1000)}`;
        // An event without attributes is one line; with attributes a compact fold (exceptions start closed).
        return e.attributes.length === 0 ? (
          <div key={`${e.name}-${i}`} className={styles.eventLine}>
            {label}
          </div>
        ) : (
          <details key={`${e.name}-${i}`} className={styles.event} open={e.name !== 'exception'}>
            <summary className={styles.eventLine}>{label}</summary>
            <table className={styles.table}>
              <tbody>
                {e.attributes.map((p) => (
                  <tr key={p.key}>
                    <th>{p.key}</th>
                    <td>{p.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        );
      })}
      <div className={styles.heading}>Links ({detail.links.length})</div>
      {detail.links.length === 0 && <div className={styles.muted}>This span has no outgoing links.</div>}
      {detail.links.map((l) => (
        <div key={`${l.traceId}-${l.spanId}`}>
          <Link
            to={{
              pathname: prefixRoute(`${APM_ROUTE}/traces/${encodeURIComponent(l.traceId)}`),
              search: withParam(location.search, APM_URL.spanId, l.spanId),
            }}
          >
            {l.traceId}:{l.spanId}
          </Link>
        </div>
      ))}
      {detail.incomingLinks > 0 && (
        <div className={styles.muted}>{detail.incomingLinks} span(s) in other traces link to this one.</div>
      )}
    </div>
  );
}

function getStyles(theme: GrafanaTheme2) {
  return {
    wrap: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(1) }),
    heading: css({ fontWeight: theme.typography.fontWeightMedium, marginTop: theme.spacing(1) }),
    muted: css({ color: theme.colors.text.secondary }),
    event: css({ borderBottom: `1px solid ${theme.colors.border.weak}` }),
    eventLine: css({
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: theme.typography.fontWeightMedium,
      padding: theme.spacing(0.5, 0),
    }),
    table: css({
      width: '100%',
      borderCollapse: 'collapse',
      'th, td': {
        textAlign: 'left',
        verticalAlign: 'top',
        padding: theme.spacing(0.5, 1),
        wordBreak: 'break-word',
        fontSize: theme.typography.bodySmall.fontSize,
      },
      th: { width: '36%', fontWeight: theme.typography.fontWeightMedium, color: theme.colors.text.secondary },
      td: { fontFamily: theme.typography.fontFamilyMonospace, whiteSpace: 'pre-wrap' },
    }),
  };
}
