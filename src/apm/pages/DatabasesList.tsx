/**
 * Databases list: every query the services run, grouped by (system, namespace, normalised
 * statement), with calls, throughput, latency, total time (and its share), failed rate and the
 * services that run it. Sort, filters and page are URL state.
 */
import React, { useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import {
  Alert,
  Button,
  Combobox,
  Icon,
  InteractiveTable,
  LoadingPlaceholder,
  Pagination,
  RadioButtonGroup,
  Tooltip,
  useStyles2,
} from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { useApm } from '../ApmContext';
import { DbStatement } from '../components/DbStatement';
import { APM_URL } from '../constants';
import { dbQueriesQuery, DbQueryRow } from '../contracts/databases';
import { APPROXIMATE_NOTE, isProbeRange } from '../contracts/probe';
import { useContract } from '../contracts/useContract';
import { DB_QUERY_NOT_FOUND, dbQueryLink } from '../databasesLinks';
import {
  DB_SORTS,
  DEFAULT_DB_SORT,
  distinct,
  filterAndSort,
  pageOf,
  parseSort,
  truncateMiddle,
} from '../databasesTable';
import { formatDuration, formatRate, formatThroughput } from '../format';
import { rangeSecondsOf } from '../sql/buckets';

const SOURCE_NOTE =
  'From raw spans: client spans with a db.system. The statement is db.query.text or db.statement (the span name when there is none), normalised so literals do not split a query.';
const LOADING_KEY = 'databases';
/** Characters of a statement shown in a table cell (head and tail; the full text is in the tooltip). */
const DB_STATEMENT_CHARS = 90;
/** The query column shrinks with the viewport so the metric columns stay on screen (1280 px: ~330 px). */
const QUERY_COLUMN_MAX_WIDTH = 'min(560px, 26vw)';
const SERVICES_COLUMN_MAX_WIDTH = '140px';
const NOT_FOUND_NOTE = 'That query was not found (the link is invalid). Showing all queries.';

export function DatabasesList() {
  const styles = useStyles2(getStyles);
  const { config, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { setApm } = search;
  const location = useLocation();
  const timeRange = search.timeRange;
  const query = dbQueriesQuery({
    database,
    tracesTable: config.logsTable,
    conditions,
    rangeSeconds: rangeSecondsOf(timeRange),
  });
  const sourceNote = isProbeRange(rangeSecondsOf(timeRange)) ? SOURCE_NOTE + APPROXIMATE_NOTE : SOURCE_NOTE;
  const list = useContract(query, config.datasourceUid, timeRange, refreshNonce);
  const notFound = Boolean((location.state as Record<string, unknown> | null)?.[DB_QUERY_NOT_FOUND]);
  useEffect(() => setLoading(LOADING_KEY, list.loading), [list.loading, setLoading]);
  useEffect(() => () => setLoading(LOADING_KEY, false), [setLoading]);

  const sort = parseSort(search.get(APM_URL.dbSort));
  const system = search.get(APM_URL.dbSystem);
  const namespace = search.get(APM_URL.dbNamespace);
  const all = list.data;
  const filtered = useMemo(
    () => filterAndSort([...(all ?? [])], { sort, system, namespace }),
    [all, sort, system, namespace]
  );
  const page = pageOf(filtered, Number(search.get(APM_URL.page) ?? 0));
  const columns = useColumns();

  if (list.error) {
    return (
      <Alert severity="error" title="Databases could not be loaded">
        {list.error}
      </Alert>
    );
  }
  if (!all) {
    return <LoadingPlaceholder text="Loading queries…" data-testid="apm-databases-loading" />;
  }
  if (all.length === 0) {
    return (
      <div className={styles.empty} data-testid="apm-databases-empty">
        <strong>No database queries found</strong>
        <div>Try another time range or reset the search filter.</div>
      </div>
    );
  }
  const options = (values: string[]) => values.map((v) => ({ label: v, value: v }));
  return (
    <div className={list.loading ? styles.stale : undefined} data-testid="apm-databases">
      {notFound && <Alert severity="info" title={NOT_FOUND_NOTE} data-testid="apm-databases-not-found" />}
      <div className={styles.toolbar}>
        <RadioButtonGroup
          aria-label="Sort queries"
          value={sort}
          options={DB_SORTS.map((s) => ({ label: s.label, value: s.value, description: s.description }))}
          onChange={(v) =>
            setApm({ [APM_URL.dbSort]: v === DEFAULT_DB_SORT ? undefined : v, [APM_URL.page]: undefined })
          }
        />
        <Combobox
          aria-label="Database system"
          placeholder="All systems"
          isClearable
          width={20}
          value={system ?? null}
          options={options(distinct(all, (r) => r.system))}
          onChange={(o) => setApm({ [APM_URL.dbSystem]: o?.value, [APM_URL.page]: undefined })}
        />
        <Combobox
          aria-label="Database namespace"
          placeholder="All databases"
          isClearable
          width={20}
          value={namespace ?? null}
          options={options(distinct(all, (r) => r.namespace))}
          onChange={(o) => setApm({ [APM_URL.dbNamespace]: o?.value, [APM_URL.page]: undefined })}
        />
        <span className={styles.caption}>
          {filtered.length} queries
          <Tooltip content={sourceNote}>
            <Icon name="info-circle" size="sm" aria-label={sourceNote} />
          </Tooltip>
        </span>
      </div>
      {filtered.length === 0 ? (
        <div className={styles.empty} data-testid="apm-databases-no-match">
          <strong>No queries match the filters</strong>
          <div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                setApm({ [APM_URL.dbSystem]: undefined, [APM_URL.dbNamespace]: undefined, [APM_URL.page]: undefined })
              }
            >
              Reset filters
            </Button>
          </div>
        </div>
      ) : (
        <InteractiveTable
          columns={columns}
          data={page.rows}
          getRowId={(r: DbQueryRow) => `${r.system}/${r.namespace}/${r.hash}`}
        />
      )}
      <div className={styles.pager}>
        <Pagination
          currentPage={page.page + 1}
          numberOfPages={page.pages}
          onNavigate={(p) => setApm({ [APM_URL.page]: p > 1 ? String(p - 1) : undefined })}
          hideWhenSinglePage
        />
      </div>
    </div>
  );
}

function useColumns() {
  const styles = useStyles2(getStyles);
  const location = useLocation();
  return useMemo(() => {
    type Cell = { row: { original: DbQueryRow } };
    return [
      {
        id: 'statement',
        header: 'Query',
        cell: ({ row }: Cell) => (
          <div className={styles.queryCell}>
            <Tooltip
              content={<div className={styles.fullStatement}>{row.original.statement}</div>}
              placement="top-start"
            >
              <Link className={styles.link} to={dbQueryLink(location.search, row.original.system, row.original.hash)}>
                <DbStatement
                  statement={truncateMiddle(row.original.statement, DB_STATEMENT_CHARS)}
                  compact
                  maxChars={DB_STATEMENT_CHARS * 2}
                />
              </Link>
            </Tooltip>
            <span className={styles.database}>
              {[row.original.system, row.original.namespace].filter(Boolean).join(' / ')}
            </span>
          </div>
        ),
      },
      {
        id: 'calls',
        header: 'Calls',
        cell: ({ row }: Cell) => (
          <div className={styles.calls}>
            <span>{row.original.calls.toLocaleString()}</span>
            <span className={styles.database}>{formatThroughput(row.original.throughput)}</span>
          </div>
        ),
      },
      { id: 'avg', header: 'Avg.', cell: ({ row }: Cell) => formatDuration(row.original.avgMs) },
      { id: 'p95', header: 'P95', cell: ({ row }: Cell) => formatDuration(row.original.p95Ms) },
      {
        id: 'total',
        header: 'Total time',
        cell: ({ row }: Cell) => (
          <div className={styles.total}>
            <span className={styles.totalText}>{formatDuration(row.original.totalMs)}</span>
            <div
              className={styles.track}
              role="meter"
              aria-label="Share of the largest total time"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(row.original.impact)}
            >
              <div className={styles.fill} style={{ width: `${Math.max(0, Math.min(100, row.original.impact))}%` }} />
            </div>
          </div>
        ),
      },
      { id: 'failed', header: 'Failed rate', cell: ({ row }: Cell) => formatRate(row.original.failureRate) },
      {
        id: 'services',
        header: 'Services',
        cell: ({ row }: Cell) => {
          const services = row.original.services.join(', ');
          return (
            <span className={styles.services} title={services}>
              {services}
            </span>
          );
        },
      },
    ];
  }, [styles, location.search]);
}

const getStyles = (theme: GrafanaTheme2) => ({
  toolbar: css`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${theme.spacing(1)};
    margin-bottom: ${theme.spacing(1)};
  `,
  caption: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    margin-left: auto;
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  pager: css`
    display: flex;
    align-items: center;
    justify-content: flex-end;
    margin-top: ${theme.spacing(1)};
  `,
  queryCell: css`
    display: flex;
    flex-direction: column;
    min-width: 0;
    /* The statement takes what the other columns leave: it truncates instead of widening the table. */
    max-width: ${QUERY_COLUMN_MAX_WIDTH};
  `,
  fullStatement: css`
    max-width: 70vw;
    max-height: 50vh;
    overflow: auto;
    font-family: ${theme.typography.fontFamilyMonospace};
    white-space: pre-wrap;
    word-break: break-word;
  `,
  database: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    white-space: nowrap;
    /* Truncates inside the query column (it ran over the Calls column at phone width). */
    overflow: hidden;
    text-overflow: ellipsis;
  `,
  calls: css`
    display: flex;
    flex-direction: column;
    font-variant-numeric: tabular-nums;
  `,
  services: css`
    display: inline-block;
    max-width: ${SERVICES_COLUMN_MAX_WIDTH};
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    vertical-align: bottom;
  `,
  link: css`
    display: block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: ${theme.colors.text.link};
    &:hover {
      text-decoration: underline;
    }
  `,
  total: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(0.5)};
    min-width: 96px;
  `,
  totalText: css`
    font-variant-numeric: tabular-nums;
  `,
  track: css`
    width: 96px;
    height: 6px;
    border-radius: ${theme.shape.radius.pill};
    background: ${theme.colors.background.secondary};
    overflow: hidden;
  `,
  fill: css`
    height: 100%;
    background: ${theme.colors.primary.main};
  `,
  stale: css`
    opacity: 0.6;
    transition: opacity 0.2s;
  `,
  empty: css`
    padding: ${theme.spacing(4)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
});
