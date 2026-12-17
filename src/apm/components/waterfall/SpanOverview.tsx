/**
 * Overview tab of the span flyout: the semconv blocks (Database with the statement, HTTP, RPC,
 * Messaging) and the span's exceptions.
 */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, LinkButton, useStyles2 } from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../../utils/utils.routing';
import { APM_ROUTE, APM_URL } from '../../constants';
import { KeyValue, SpanDetail, TraceError } from '../../contracts/trace';
import { DbStatement } from '../DbStatement';
import { viewErrorLink } from './links';
import { attr, dbSystemOf, errorMessageToShow, pluralize, SemconvBlock, semconvBlocks } from './spanInfo';

const DB_STATEMENT_KEYS = ['db.query.text', 'db.statement'] as const;
const DB_SYSTEM_KEYS = ['db.system.name', 'db.system'] as const;

interface Props {
  detail: SpanDetail;
  errors: TraceError[];
  service: string;
  traceId: string;
  spanId: string;
}

export function SpanOverview({ detail, errors, service, traceId, spanId }: Props) {
  const styles = useStyles2(getStyles);
  const location = useLocation();
  const blocks = semconvBlocks(detail.spanAttributes);
  return (
    <div data-testid="apm-span-overview" className={styles.wrap}>
      {errors.length > 0 && (
        <div data-testid="apm-span-errors">
          <div className={styles.heading}>
            {pluralize(errors.length, 'error')}
            {errors.some((e) => !e.fromStatus) && (
              <Link className={styles.link} to={viewErrorLink(service, traceId, spanId, location.search)}>
                View error
              </Link>
            )}
          </div>
          {errors.map((e, i) => (
            <div key={`${e.timestampUs}-${i}`} className={styles.error}>
              <Alert severity="error" title={e.type || 'Error'}>
                {errorMessageToShow(e)}
              </Alert>
              {e.stack && (
                <section aria-label="Stack trace">
                  <div className={styles.stackLabel}>Stack trace</div>
                  <pre className={styles.stack}>{e.stack}</pre>
                </section>
              )}
            </div>
          ))}
        </div>
      )}
      {blocks.map((b) => (
        <Block key={b.id} block={b} detail={detail} search={location.search} />
      ))}
      {blocks.length === 0 && errors.length === 0 && (
        <div className={styles.muted}>No database, HTTP, RPC or messaging attributes on this span. See Attributes.</div>
      )}
    </div>
  );
}

function Block({ block, detail, search }: { block: SemconvBlock; detail: SpanDetail; search: string }) {
  const styles = useStyles2(getStyles);
  const statement = block.id === 'db' ? attr(detail.spanAttributes, DB_STATEMENT_KEYS) : '';
  return (
    <section className={styles.block} data-testid={`apm-span-block-${block.id}`}>
      <div className={styles.heading}>{block.title}</div>
      <dl className={styles.facts}>
        {block.rows.map((r) => (
          <React.Fragment key={r.label}>
            <dt className={styles.dt}>{r.label}</dt>
            <dd className={styles.dd}>{r.value}</dd>
          </React.Fragment>
        ))}
      </dl>
      {statement && (
        <div className={styles.statement}>
          <DbStatement statement={statement} system={dbSystemOf(detail.spanAttributes)} />
          {detail.dbQueryHash && (
            <LinkButton
              size="sm"
              variant="secondary"
              icon="database"
              data-testid="apm-span-db-link"
              href={databasesHref(detail, search)}
            >
              Open in Databases
            </LinkButton>
          )}
        </div>
      )}
    </section>
  );
}

/** The Databases query page for this span's statement (URL contract `dbq` + `dbsys`). */
export function databasesLink(detail: { spanAttributes: KeyValue[]; dbQueryHash: string }, search: string) {
  const params = new URLSearchParams(search);
  params.set(APM_URL.dbQuery, detail.dbQueryHash);
  params.set(APM_URL.dbSystem, attr(detail.spanAttributes, DB_SYSTEM_KEYS));
  params.delete(APM_URL.spanId);
  params.delete(APM_URL.traceId);
  params.delete(APM_URL.flyoutTab);
  return { pathname: prefixRoute(`${APM_ROUTE}/databases/query`), search: params.toString() };
}

function databasesHref(detail: SpanDetail, search: string): string {
  const { pathname, search: query } = databasesLink(detail, search);
  return `${pathname}?${query}`;
}

function getStyles(theme: GrafanaTheme2) {
  return {
    wrap: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(2) }),
    block: css({
      border: `1px solid ${theme.colors.border.weak}`,
      borderRadius: theme.shape.radius.default,
      padding: theme.spacing(1.5),
    }),
    heading: css({ fontWeight: theme.typography.fontWeightMedium, marginBottom: theme.spacing(1) }),
    link: css({ marginLeft: theme.spacing(2), fontWeight: theme.typography.fontWeightRegular }),
    facts: css({
      display: 'grid',
      gridTemplateColumns: 'max-content 1fr',
      columnGap: theme.spacing(2),
      rowGap: theme.spacing(0.5),
      margin: 0,
    }),
    dt: css({ color: theme.colors.text.secondary }),
    dd: css({ margin: 0, wordBreak: 'break-word' }),
    statement: css({
      display: 'flex',
      flexDirection: 'column',
      gap: theme.spacing(1),
      alignItems: 'flex-start',
      marginTop: theme.spacing(1.5),
      '& > div:first-child': { alignSelf: 'stretch' },
    }),
    error: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(1), marginBottom: theme.spacing(1) }),
    stackLabel: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
    stack: css({
      margin: 0,
      whiteSpace: 'pre-wrap',
      fontSize: theme.typography.bodySmall.fontSize,
      maxHeight: 240,
      overflow: 'auto',
    }),
    muted: css({ color: theme.colors.text.secondary }),
  };
}
