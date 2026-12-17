/**
 * Service Alerts tab (APM-SIG-10): the service's rules with their state, and the alert instances.
 * Status filter defaults to "active" (firing + pending) as in Kibana; "recovered" comes from
 * Grafana's alert state history. Rows sort by any column and open a details flyout.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2 } from '@grafana/data';
import { config } from '@grafana/runtime';
import {
  Alert,
  Badge,
  BadgeColor,
  Combobox,
  Drawer,
  IconButton,
  InteractiveTable,
  Stack,
  useStyles2,
} from '@grafana/ui';
import { Link } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { environmentLabel } from '../contracts/environments';
import { formatDuration } from '../format';
import { APM_ROUTE, APM_URL, ENVIRONMENT_ALL } from '../constants';
import { deleteApmRule, listAlertHistory, setRulePaused } from './api';
import { AlertRow, buildAlertRows, filterRows, StatusFilter } from './alertRows';
import { ALERT_API } from './constants';
import { recoveredAlerts } from './history';
import { GuideMarkdown } from './GuideMarkdown';
import { KIND_LABEL, KIND_UNIT } from './ruleModel';
import { RuleFlyout } from './RuleFlyout';
import { AlertKind, ApmRule, ApmRuleState } from './types';
import { useApmAlerts } from './useApmAlerts';
import { useAsync } from './useAsync';

const STATUS_FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'active', label: 'Active' },
  { value: 'all', label: 'All' },
  { value: 'recovered', label: 'Recovered' },
];
const DEFAULT_STATUS: StatusFilter = 'active';
const ALL_KINDS = 'all';
const KIND_FILTERS: Array<{ value: AlertKind | typeof ALL_KINDS; label: string }> = [
  { value: ALL_KINDS, label: 'All rule types' },
  ...(Object.keys(KIND_LABEL) as AlertKind[]).map((k) => ({ value: k, label: KIND_LABEL[k] })),
];
const FIRING = 'firing';
const PENDING = 'pending';
const DATE_FORMAT = 'YYYY-MM-DD HH:mm:ss';
const RULE_VIEW_PATH = '/alerting/grafana';

export function ServiceAlertsTab({ service }: { service: string }) {
  const styles = useStyles2(getStyles);
  const { search, refreshNonce } = useApm();
  const alerts = useApmAlerts(refreshNonce);
  const status = statusOf(search.get(APM_URL.alertStatus));
  const [editing, setEditing] = useState<ApmRule>();
  const [kind, setKind] = useState<AlertKind | typeof ALL_KINDS>(ALL_KINDS);
  const [opened, setOpened] = useState<AlertRow>();

  const rules = useMemo(
    () =>
      alerts.rules.filter(
        (r) =>
          r.params.service === service &&
          (search.environment === ENVIRONMENT_ALL ||
            r.params.environment === search.environment ||
            r.params.environment === ENVIRONMENT_ALL)
      ),
    [alerts.rules, service, search.environment]
  );
  // The history is only read when recovered alerts can be shown.
  const ruleUids = rules.map((r) => r.uid).join(',');
  const history = useAsync(
    () =>
      status === 'active'
        ? Promise.resolve([])
        : listAlertHistory(rules).then(recoveredAlerts),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the uids identify the rule set; `rules` is rebuilt every render
    [status, ruleUids, refreshNonce]
  );
  // Durations of active alerts run to the time of the last poll.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(Date.now());
  }, [alerts.states]);
  const shown = useMemo(
    () => filterRows(buildAlertRows(rules, alerts.states, history.data ?? [], now), status, kind),
    [rules, alerts.states, history.data, status, kind, now]
  );

  return (
    <div className={styles.page} data-testid="apm-alerts-tab">
      <Stack gap={2} alignItems="center">
        <label className={styles.label} htmlFor="apm-alert-status">
          Status
        </label>
        <Combobox
          id="apm-alert-status"
          width={16}
          value={status}
          options={[...STATUS_FILTERS]}
          onChange={(o) => search.setApm({ [APM_URL.alertStatus]: o.value === DEFAULT_STATUS ? undefined : o.value })}
        />
        <label className={styles.label} htmlFor="apm-alert-kind">
          Rule
        </label>
        <Combobox
          id="apm-alert-kind"
          width={32}
          value={kind}
          options={KIND_FILTERS}
          onChange={(o) => setKind(o.value)}
        />
        <span className={styles.label}>Environment: {environmentLabel(search.environment)}</span>
        <a className={styles.manage} href={`${config.appSubUrl}${ALERT_API.manageRules}`}>
          Manage rules in Grafana
        </a>
      </Stack>
      {alerts.error && (
        <Alert severity="error" title="Could not read Grafana alerting">
          {alerts.error}
        </Alert>
      )}

      <h4 className={styles.heading}>Alerts</h4>
      {shown.length === 0 ? (
        <div className={styles.empty} data-testid="apm-alerts-empty">
          No alerts match your search criteria. Rules that exceed their threshold show up here.
        </div>
      ) : (
        <InteractiveTable
          data-testid="apm-alerts-table"
          getRowId={(r: AlertRow) => r.key}
          data={shown}
          initialSortBy={[{ id: 'lastUpdate', desc: true }]}
          columns={[
            {
              id: 'status',
              header: 'Status',
              sortType: by((r) => r.status),
              cell: ({ row }) => <StateBadge state={row.original.status} />,
            },
            {
              id: 'lastUpdate',
              header: 'Last status update',
              sortType: by((r) => r.end ?? r.start),
              cell: ({ row }) => lastUpdate(row.original),
            },
            {
              id: 'duration',
              header: 'Duration',
              sortType: by((r) => r.durationMs),
              cell: ({ row }) => durationOf(row.original),
            },
            {
              id: 'ruleName',
              header: 'Rule name',
              sortType: by((r) => r.rule.title),
              cell: ({ row }) => row.original.rule.title,
            },
            { id: 'group', header: 'Group', sortType: by((r) => r.group), cell: ({ row }) => row.original.group },
            {
              id: 'reason',
              header: 'Reason',
              sortType: by((r) => r.reason),
              cell: ({ row }) => (
                <button className={styles.link} onClick={() => setOpened(row.original)}>
                  {row.original.reason}
                </button>
              ),
            },
          ]}
        />
      )}

      <h4 className={styles.heading}>Rules</h4>
      {alerts.loading && rules.length === 0 ? null : rules.length === 0 ? (
        <div className={styles.empty}>No alert rules for this service yet. Use the Alerts menu to create one.</div>
      ) : (
        // InteractiveTable does not forward data-testid.
        <div data-testid="apm-rules-table">
          <InteractiveTable
            getRowId={(r: ApmRule) => r.uid}
            data={rules}
            columns={[
              { id: 'name', header: 'Name', cell: ({ row }) => row.original.title },
              { id: 'type', header: 'Type', cell: ({ row }) => KIND_LABEL[row.original.params.kind] },
              {
                id: 'cond',
                header: 'Condition',
                cell: ({ row }) =>
                  `> ${row.original.params.threshold} ${KIND_UNIT[row.original.params.kind]} / ${row.original.params.windowSize}${row.original.params.windowUnit}`,
              },
              { id: 'every', header: 'Interval', cell: ({ row }) => `${row.original.params.intervalMinutes} m` },
              {
                id: 'state',
                header: 'State',
                cell: ({ row }) => <RuleState rule={row.original} state={alerts.states.get(row.original.uid)} />,
              },
              {
                id: 'actions',
                header: '',
                cell: ({ row }) => (
                  <Stack gap={0.5}>
                    <IconButton name="pen" tooltip="Edit rule" onClick={() => setEditing(row.original)} />
                    <IconButton
                      name={row.original.paused ? 'play' : 'pause'}
                      tooltip={row.original.paused ? 'Resume rule' : 'Pause rule'}
                      onClick={() => setRulePaused(row.original.uid, !row.original.paused).then(alerts.reload)}
                    />
                    <IconButton
                      name="trash-alt"
                      tooltip="Delete rule"
                      onClick={() => deleteApmRule(row.original.uid).then(alerts.reload)}
                    />
                  </Stack>
                ),
              },
            ]}
          />
        </div>
      )}
      {opened && <AlertDetails row={opened} onClose={() => setOpened(undefined)} />}
      {editing && (
        <RuleFlyout
          initial={editing.params}
          uid={editing.uid}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            alerts.reload();
          }}
        />
      )}
    </div>
  );
}

/** URL values are untrusted: anything unknown is the default. */
function statusOf(raw: string | undefined): StatusFilter {
  return STATUS_FILTERS.find((f) => f.value === raw)?.value ?? DEFAULT_STATUS;
}

function RuleState({ rule, state }: { rule: ApmRule; state: ApmRuleState | undefined }) {
  if (rule.paused) {
    return <Badge text="Paused" color="orange" />;
  }
  if (!state || state.lastEvaluation.startsWith('0001')) {
    return <Badge text="Not evaluated yet" color="blue" />;
  }
  if (state.health === 'error') {
    return <Badge text="Error" color="red" tooltip={state.lastError} />;
  }
  return <StateBadge state={state.state} />;
}

function StateBadge({ state }: { state: string }) {
  const color: BadgeColor = state === FIRING || state === 'alerting' ? 'red' : state === PENDING ? 'orange' : 'green';
  const text =
    state === 'alerting'
      ? 'Firing'
      : state === 'inactive' || state === 'normal'
        ? 'OK'
        : state.charAt(0).toUpperCase() + state.slice(1);
  return <Badge text={text} color={color} />;
}

/** Column sort over a derived value (the rows have no field per column). */
function by(value: (r: AlertRow) => number | string) {
  return (a: { original: AlertRow }, b: { original: AlertRow }) => {
    const [x, y] = [value(a.original), value(b.original)];
    return x < y ? -1 : x > y ? 1 : 0;
  };
}

/** Recovered alerts show when they recovered, active ones when they started. */
function lastUpdate(r: AlertRow): string {
  const t = r.end ?? r.start;
  return t > 0 ? dateTime(t).format(DATE_FORMAT) : '';
}

function durationOf(r: AlertRow): string {
  return r.durationMs > 0 ? formatDuration(r.durationMs) : '';
}

/** Flyout of one alert: reason, value, threshold, start / end, and links to the rule and the service. */
function AlertDetails({ row, onClose }: { row: AlertRow; onClose: () => void }) {
  const styles = useStyles2(getStyles);
  const { search } = useApm();
  const { params } = row.rule;
  const unit = KIND_UNIT[params.kind];
  const serviceTo = {
    pathname: prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(params.service)}/overview`),
    search: search.params.toString(),
  };
  const facts: Array<[string, React.ReactNode]> = [
    ['Status', <StateBadge key="s" state={row.status} />],
    ['Rule', row.rule.title],
    ['Rule type', KIND_LABEL[params.kind]],
    ['Group', row.group],
    ['Reason', row.reason],
    ['Value', row.value === null ? 'Not recorded' : `${row.value} ${unit}`],
    ['Threshold', `${params.threshold} ${unit}`],
    ['Started', row.start > 0 ? dateTime(row.start).format(DATE_FORMAT) : 'Before the history'],
    ['Ended', row.end === null ? 'Still active' : dateTime(row.end).format(DATE_FORMAT)],
    ['Duration', durationOf(row)],
  ];
  return (
    <Drawer title={`Alert: ${row.rule.title}`} onClose={onClose} size="md">
      <div data-testid="apm-alert-details">
        <dl className={styles.facts}>
          {facts.map(([k, v]) => (
            <React.Fragment key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </React.Fragment>
          ))}
        </dl>
        <Stack gap={2}>
          <a href={`${config.appSubUrl}${RULE_VIEW_PATH}/${encodeURIComponent(row.rule.uid)}/view`}>
            Open the rule in Grafana
          </a>
          <Link to={serviceTo}>Open {params.service}</Link>
        </Stack>
        {params.guide?.trim() && (
          <section data-testid="apm-alert-guide">
            <h5>Investigation guide</h5>
            <GuideMarkdown text={params.guide} />
          </section>
        )}
        {(params.dashboards ?? []).length > 0 && (
          <section data-testid="apm-alert-dashboards">
            <h5>Related dashboards</h5>
            {(params.dashboards ?? []).map((d) => (
              <div key={d.uid}>
                <a href={`${config.appSubUrl}/d/${encodeURIComponent(d.uid)}`}>{d.title}</a>
              </div>
            ))}
          </section>
        )}
      </div>
    </Drawer>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
  `,
  label: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin: 0;
  `,
  link: css`
    background: none;
    border: 0;
    padding: 0;
    color: ${theme.colors.text.link};
    cursor: pointer;
    text-align: left;
  `,
  facts: css`
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: ${theme.spacing(1, 3)};
    margin: 0 0 ${theme.spacing(2)};
    dt {
      color: ${theme.colors.text.secondary};
    }
    dd {
      margin: 0;
    }
  `,
  manage: css`
    margin-left: auto;
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  heading: css`
    margin: ${theme.spacing(1, 0, 0)};
  `,
  empty: css`
    padding: ${theme.spacing(3)};
    text-align: center;
    color: ${theme.colors.text.secondary};
    border: 1px dashed ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
  `,
});
