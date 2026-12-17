/**
 * Full trace page /apm/traces/:traceId (feature 4): the whole trace as a TraceWaterfall; target of
 * trace links from Discover and errors. URL: `span` = the selected row (flyout open), `ftab` = its
 * flyout tab, `cp=1` = critical path, `ttab=logs` = the trace's logs.
 */
import React, { useContext, useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, LinkButton, Tab, TabsBar, useStyles2 } from '@grafana/ui';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { DataViewContext } from '../../components/App/App';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { TraceLogs } from '../components/TraceLogs';
import { TraceWaterfall } from '../components/TraceWaterfall';
import { APM_ROUTE, APM_URL } from '../constants';
import { isTraceId } from '../contracts/trace';
import { traceDiscoverUrl } from '../handoff';
import { resolveApmSettings, useApmSettings } from '../settings';

/** Trace page tab key; the page's own, not shared with other pages. */
const TRACE_TAB_KEY = 'ttab';

export function TracePage() {
  const styles = useStyles2(getStyles);
  const traceId = decodeURIComponent(useParams().traceId ?? '');
  const location = useLocation();
  const navigate = useNavigate();
  const { search, view } = useApm();
  const { views } = useContext(DataViewContext);
  const settings = useApmSettings();
  const { logsView } = useMemo(() => resolveApmSettings(settings, views), [settings, views]);
  const params = new URLSearchParams(location.search);
  const tab = params.get(TRACE_TAB_KEY) === 'logs' && logsView ? 'logs' : 'timeline';
  const selected = search.get(APM_URL.spanId);
  const [missing, setMissing] = useState(false);

  if (!isTraceId(traceId)) {
    return (
      <Alert severity="error" title="Not a trace id">
        “{traceId}” is not a valid trace id.
      </Alert>
    );
  }
  return (
    <div data-testid="apm-trace-page">
      <div className={styles.header}>
        <Link className={styles.back} to={{ pathname: prefixRoute(`${APM_ROUTE}/services`), search: location.search }}>
          Services
        </Link>
        <h2 className={styles.title}>
          Trace <code>{traceId}</code>
        </h2>
        {!missing && (
          <LinkButton size="sm" variant="secondary" icon="compass" href={traceDiscoverUrl(view, search.timeRange, traceId)}>
            Open in Discover
          </LinkButton>
        )}
      </div>
      {!missing && (
        <TabsBar>
          <Tab label="Timeline" active={tab === 'timeline'} onChangeTab={() => setTab(undefined)} />
          {logsView && <Tab label="Logs" active={tab === 'logs'} onChangeTab={() => setTab('logs')} />}
        </TabsBar>
      )}
      {(tab === 'timeline' || missing) && (
        <TraceWaterfall
          traceId={traceId}
          timeRange={search.timeRange}
          selectedSpanId={selected}
          onSelectSpan={(id) => search.setApm({ [APM_URL.spanId]: id, ...(id ? {} : { [APM_URL.flyoutTab]: undefined }) })}
          focusSpanId={selected}
          scrollToFocus
          onEmpty={setMissing}
        />
      )}
      {tab === 'logs' && logsView && !missing && (
        <TraceLogs traceId={traceId} start={search.timeRange.from.valueOf()} end={search.timeRange.to.valueOf()} fit />
      )}
    </div>
  );

  function setTab(next: string | undefined) {
    const p = new URLSearchParams(location.search);
    if (next) {
      p.set(TRACE_TAB_KEY, next);
    } else {
      p.delete(TRACE_TAB_KEY);
    }
    navigate({ pathname: location.pathname, search: p.toString() });
  }
}

function getStyles(theme: GrafanaTheme2) {
  return {
    header: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(2), marginBottom: theme.spacing(1), flexWrap: 'wrap' }),
    back: css({ color: theme.colors.text.secondary }),
    title: css({ margin: 0, fontSize: theme.typography.h4.fontSize, flex: 1, wordBreak: 'break-all' }),
  };
}
