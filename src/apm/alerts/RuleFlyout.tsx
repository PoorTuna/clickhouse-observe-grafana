/**
 * "Create rule" flyout (APM-SIG-09): the definition (service, type, environment, name, aggregation,
 * threshold, window), the schedule and alert delay, the notification (an existing Grafana contact
 * point, or a new email / webhook one: the deployment is air-gapped) and a preview of what the rule's
 * query returns right now.
 */
import React, { useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2, TimeRange } from '@grafana/data';
import { Alert, Button, Combobox, Drawer, Field, Input, MultiCombobox, Stack, TagsInput, TextArea, useStyles2 } from '@grafana/ui';
import { useFields } from '../../components/FieldsContext';
import { buildFieldIndex } from '../../sql/fields';
import { useApm } from '../ApmContext';
import { BASELINE_LEVELS } from '../baseline/model';
import { ApmChart, ApmSeries } from '../components/ApmChart';
import { bucketSeconds, CHART_BUCKETS } from '../sql/buckets';
import { environmentLabel } from '../contracts/environments';
import { ContractQuery, pending, Row, useContract } from '../contracts/useContract';
import { errMsg } from '../../errMsg';
import { formatDuration } from '../format';
import { searchDashboards } from '../dashboards';
import { GuideMarkdown } from './GuideMarkdown';
import { createApmRule, createContactPoint, listContactPoints, RuleContext, updateApmRule } from './api';
import { CONTACT_POINT_TYPES, WINDOW_UNITS, WindowUnit } from './constants';
import { ALERT_LABEL_COLUMNS, executorSource, executorSql } from './executors';
import { defaultTags, effectiveGroupBy, groupByOptions } from './groupBy';
import { compileKql } from './kqlFilter';
import { previewSeriesQuery } from './previewSeries';
import { KIND_LABEL, KIND_UNIT, ruleName } from './ruleModel';
import { serviceNamesQuery } from './serviceNames';
import { GroupByField, LatencyAggregation, RuleParams } from './types';
import { useAsync } from './useAsync';

interface Props {
  initial: RuleParams;
  /** Set when editing: the rule keeps its uid. */
  uid?: string;
  onClose: () => void;
  onSaved: () => void;
}

const AGGREGATIONS: Array<{ value: LatencyAggregation; label: string }> = [
  { value: 'avg', label: 'Average' },
  { value: 'p95', label: '95th percentile' },
  { value: 'p99', label: '99th percentile' },
];
const UNIT_LABELS: Record<WindowUnit, string> = { s: 'seconds', m: 'minutes', h: 'hours', d: 'days' };
const NO_CONTACT_POINT = '';
const NEW_CONTACT_POINT = '__new__';
const PREVIEW_LIMIT = 8;
/** The preview chart shows the metric over this long, ending now. */
const PREVIEW_HOURS = 24;
const HOUR_MS = 3_600_000;
const PREVIEW_SECONDS = PREVIEW_HOURS * 3600;
const LINE_COLOR = '#6092C0';
const THRESHOLD_COLOR = '#E7664C';
const PERCENT = 100;

export function RuleFlyout({ initial, uid, onClose, onSaved }: Props) {
  const styles = useStyles2(getStyles);
  const { config, database, search, refreshNonce } = useApm();
  const { fields } = useFields();
  const fieldIndex = useMemo(() => buildFieldIndex(fields), [fields]);
  const [draft, setP] = useState<RuleParams>(initial);
  // The KQL filter is compiled on every edit and travels with the rule as SQL.
  const kql = useMemo(() => compileKql(draft.kql ?? '', config, fieldIndex), [draft.kql, config, fieldIndex]);
  const p = useMemo<RuleParams>(() => ({ ...draft, kqlCondition: kql.condition }), [draft, kql.condition]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [contact, setContact] = useState({
    name: '',
    type: 'email' as (typeof CONTACT_POINT_TYPES)[number],
    target: '',
  });
  const contactPoints = useAsync(listContactPoints, [saving]);
  const ctx: RuleContext = { datasourceUid: config.datasourceUid, database };
  const patch = (next: Partial<RuleParams>) => setP((cur) => ({ ...cur, ...next }));
  const creatingContact = p.contactPoint === NEW_CONTACT_POINT;
  // Opened from a global page (no service on screen): the service is picked here.
  const pickService = !uid && initial.service === '';
  const services = useContract(pickService ? serviceNamesQuery(database) : null, config.datasourceUid, search.timeRange, refreshNonce);
  const chooseService = (service: string) => patch({ service, name: ruleName(p.kind, service), tags: defaultTags(service) });

  const preview = useContract(previewQuery(database, p), config.datasourceUid, search.timeRange, refreshNonce);
  const invalid = !p.service || Boolean(kql.error) || !p.name.trim() || !(p.threshold >= 0) || p.windowSize < 1 || (creatingContact && (!contact.name.trim() || !contact.target.trim()));

  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      const params = creatingContact ? { ...p, contactPoint: contact.name.trim() } : p;
      if (creatingContact) {
        await createContactPoint({ name: contact.name.trim(), type: contact.type, target: contact.target.trim() });
      }
      if (uid) {
        await updateApmRule(uid, params, ctx);
      } else {
        await createApmRule(params, ctx);
      }
      onSaved();
    } catch (e) {
      setError(errMsg(e));
      setSaving(false);
    }
  };

  return (
    <Drawer title={uid ? `Edit rule: ${KIND_LABEL[p.kind]}` : `Create rule: ${KIND_LABEL[p.kind]}`} onClose={onClose} size="md">
      <div className={styles.form} data-testid="apm-rule-flyout" onKeyDown={keepFlyoutOpen}>
        <h4 className={styles.section}>Definition</h4>
        <Field label="Rule name">
          <Input value={p.name} aria-label="Rule name" onChange={(e) => patch({ name: e.currentTarget.value })} />
        </Field>
        <div className={styles.facts}>
          <div>
            <div className={styles.factLabel}>Service</div>
            {pickService ? (
              <Combobox
                width={30}
                value={p.service || null}
                placeholder="Select a service"
                loading={pending(services)}
                options={(services.data ?? []).map((s) => ({ value: s, label: s }))}
                onChange={(o) => chooseService(o.value)}
                id="apm-rule-service-select"
              />
            ) : (
              <div data-testid="apm-rule-service">{p.service}</div>
            )}
          </div>
          <div>
            <div className={styles.factLabel}>Environment</div>
            <div data-testid="apm-rule-environment">{environmentLabel(p.environment)}</div>
          </div>
        </div>
        {p.kind !== 'errorCount' && p.kind !== 'baseline' && (
          <Stack gap={2} wrap="wrap">
            <Field label="Type">
              <Input
                value={p.transactionType}
                width={22}
                placeholder="request or messaging; empty = all"
                aria-label="Transaction type"
                onChange={(e) => patch({ transactionType: e.currentTarget.value })}
              />
            </Field>
            <Field label="Name">
              <Input
                value={p.transactionName}
                width={30}
                placeholder="empty = all transactions"
                aria-label="Transaction name"
                onChange={(e) => patch({ transactionName: e.currentTarget.value })}
              />
            </Field>
          </Stack>
        )}
        <Field
          label="KQL filter"
          description="Optional. Same syntax as the APM search bar, on the span columns; the rule then reads raw spans."
          invalid={Boolean(kql.error)}
          error={kql.error}
        >
          <Input
            value={p.kql ?? ''}
            aria-label="KQL filter"
            placeholder='SpanName:"GET /api" and ResourceAttributes.service.version:3.2.0'
            onChange={(e) => patch({ kql: e.currentTarget.value })}
          />
        </Field>
        <Stack gap={2} wrap="wrap" alignItems="flex-end">
          {p.kind === 'latency' && (
            <Field label="When">
              <Combobox
                width={22}
                value={p.aggregation}
                options={AGGREGATIONS}
                onChange={(o) => patch({ aggregation: o.value as LatencyAggregation })}
                id="apm-rule-agg"
              />
            </Field>
          )}
          {p.kind === 'baseline' && (
            <Field label="Severity" description="Current hour against the same hour of the previous days (median and MAD).">
              <Combobox
                width={22}
                value={BASELINE_LEVELS.find((l) => l.minScore === p.threshold)?.id ?? null}
                options={BASELINE_LEVELS.filter((l) => l.minScore > 0).map((l) => ({ value: l.id, label: `${l.label} (score ${l.minScore}+)` }))}
                onChange={(o) => patch({ threshold: BASELINE_LEVELS.find((l) => l.id === o.value)?.minScore ?? p.threshold })}
                id="apm-rule-severity"
              />
            </Field>
          )}
          <Field label={`Is above (${KIND_UNIT[p.kind]})`}>
            <Input
              type="number"
              min={0}
              width={14}
              value={p.threshold}
              aria-label="Threshold"
              onChange={(e) => patch({ threshold: Number(e.currentTarget.value) })}
            />
          </Field>
          {p.kind !== 'baseline' && (
          <Field label="For the last">
            <Stack gap={1}>
              <Input
                type="number"
                min={1}
                width={10}
                value={p.windowSize}
                aria-label="Window size"
                onChange={(e) => patch({ windowSize: Number(e.currentTarget.value) })}
              />
              <Combobox
                width={14}
                value={p.windowUnit}
                options={(Object.keys(WINDOW_UNITS) as WindowUnit[]).map((u) => ({ value: u, label: UNIT_LABELS[u] }))}
                onChange={(o) => patch({ windowUnit: o.value as WindowUnit })}
                id="apm-rule-unit"
              />
            </Stack>
          </Field>
          )}
        </Stack>
        {p.kind !== 'baseline' && <PreviewChart params={p} />}
        <Field label="Group alerts by" description="One alert per distinct value of these fields.">
          <MultiCombobox
            width={60}
            id="apm-rule-groupby"
            value={effectiveGroupBy(p)}
            options={groupByOptions(p.kind).map((f) => ({ value: f, label: f }))}
            onChange={(opts) => patch({ groupBy: opts.map((o) => o.value as GroupByField) })}
          />
        </Field>
        <Preview rows={preview.data} loading={preview.loading} error={preview.error} params={p} />

        <h4 className={styles.section}>Schedule</h4>
        <Stack gap={2} wrap="wrap">
          <Field label="Check every (minutes)">
            <Input
              type="number"
              min={1}
              width={12}
              value={p.intervalMinutes}
              aria-label="Check every"
              onChange={(e) => patch({ intervalMinutes: Math.max(1, Number(e.currentTarget.value)) })}
            />
          </Field>
          <Field label="Alert after N consecutive matches">
            <Input
              type="number"
              min={1}
              width={12}
              value={p.alertDelay}
              aria-label="Alert delay"
              onChange={(e) => patch({ alertDelay: Math.max(1, Number(e.currentTarget.value)) })}
            />
          </Field>
        </Stack>

        <h4 className={styles.section}>Details</h4>
        <Field label="Tags">
          <TagsInput tags={p.tags ?? []} placeholder="Add a tag" onChange={(tags) => patch({ tags })} />
        </Field>
        <Field label="Investigation guide" description="Markdown. Shown with the alert and in its notifications.">
          <TextArea
            rows={4}
            value={p.guide ?? ''}
            aria-label="Investigation guide"
            placeholder="What to check when this alert fires"
            onChange={(e) => patch({ guide: e.currentTarget.value })}
          />
        </Field>
        {p.guide?.trim() && (
          <div className={styles.guidePreview} data-testid="apm-rule-guide-preview">
            <GuideMarkdown text={p.guide} />
          </div>
        )}
        <Field label="Related dashboards" description="Grafana dashboards linked from the rule's Alerts tab details.">
          <MultiCombobox
            width={60}
            id="apm-rule-dashboards"
            placeholder="Search dashboards"
            value={(p.dashboards ?? []).map((d) => ({ value: d.uid, label: d.title }))}
            options={dashboardOptions}
            onChange={(opts) => patch({ dashboards: opts.map((o) => ({ uid: String(o.value), title: o.label ?? String(o.value) })) })}
          />
        </Field>

        <h4 className={styles.section}>Notification</h4>
        <Field label="Contact point" description="Grafana contact points (email or webhook). Empty: the notification policy decides.">
          <Combobox
            width={40}
            value={p.contactPoint}
            id="apm-rule-contact"
            options={[
              { value: NO_CONTACT_POINT, label: 'Notification policy default' },
              ...(contactPoints.data ?? []).map((c) => ({ value: c, label: c })),
              { value: NEW_CONTACT_POINT, label: 'New contact point…' },
            ]}
            onChange={(o) => patch({ contactPoint: o.value })}
          />
        </Field>
        {creatingContact && (
          <Stack gap={2} wrap="wrap">
            <Field label="Name">
              <Input
                width={22}
                aria-label="Contact point name"
                value={contact.name}
                onChange={(e) => setContact({ ...contact, name: e.currentTarget.value })}
              />
            </Field>
            <Field label="Type">
              <Combobox
                width={16}
                id="apm-rule-contact-type"
                value={contact.type}
                options={CONTACT_POINT_TYPES.map((t) => ({ value: t, label: t }))}
                onChange={(o) => setContact({ ...contact, type: o.value as (typeof CONTACT_POINT_TYPES)[number] })}
              />
            </Field>
            <Field label={contact.type === 'email' ? 'Addresses (; separated)' : 'Webhook URL'}>
              <Input
                width={36}
                aria-label="Contact point target"
                value={contact.target}
                onChange={(e) => setContact({ ...contact, target: e.currentTarget.value })}
              />
            </Field>
          </Stack>
        )}

        {error && (
          <Alert severity="error" title="The rule could not be saved">
            {error}
          </Alert>
        )}
        <Stack gap={1}>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={invalid || saving} data-testid="apm-rule-save">
            {saving ? 'Saving…' : uid ? 'Save rule' : 'Create rule'}
          </Button>
        </Stack>
      </div>
    </Drawer>
  );
}

/** Esc inside an open dropdown closes the dropdown only, not the flyout (and the form with it). */
function keepFlyoutOpen(e: React.KeyboardEvent) {
  if (e.key === 'Escape' && (e.target as HTMLElement).getAttribute('aria-expanded') === 'true') {
    e.stopPropagation();
  }
}

/** The rule's metric over the last 24 h with the threshold as a dashed line (empty when there is no data). */
function PreviewChart({ params }: { params: RuleParams }) {
  const { config, database, refreshNonce } = useApm();
  const [range] = useState<TimeRange>(() => {
    const to = Date.now();
    return { from: dateTime(to - PREVIEW_HOURS * HOUR_MS), to: dateTime(to), raw: { from: `now-${PREVIEW_HOURS}h`, to: 'now' } };
  });
  const bucket = bucketSeconds(PREVIEW_SECONDS, CHART_BUCKETS);
  const query = useMemo(() => previewSeriesQuery(database, params, bucket), [database, params, bucket]);
  const result = useContract(query, config.datasourceUid, range, refreshNonce);
  const scale = params.kind === 'failedRate' ? PERCENT : 1;
  const series = useMemo<ApmSeries[]>(() => {
    const points = (result.data ?? []).map((pt) => ({ time: pt.time, value: pt.value === null ? null : pt.value / scale }));
    const threshold = points.map((pt) => ({ time: pt.time, value: params.threshold / scale }));
    return [
      { name: KIND_LABEL[params.kind], color: LINE_COLOR, points },
      { name: 'Threshold', color: THRESHOLD_COLOR, points: threshold, dashed: true },
    ];
  }, [result.data, params.kind, params.threshold, scale]);
  return (
    <div data-testid="apm-rule-chart">
      <ApmChart
        title={`${KIND_LABEL[params.kind]} over the last ${PREVIEW_HOURS} h`}
        series={series}
        format={params.kind === 'latency' ? 'duration' : params.kind === 'failedRate' ? 'percent' : 'count'}
        timeRange={range}
        bucketMs={bucket * 1000}
        onBrush={noBrush}
        loading={pending(result)}
        height={160}
        note={result.error ?? `From ${result.source === 'sm' ? 'spanmetrics' : 'raw spans'}; all groups together.`}
      />
    </div>
  );
}

function noBrush() {}

/** The groups the rule's query returns now, with the ones above the threshold marked. */
function Preview({ rows, loading, error, params }: { rows: PreviewRow[] | undefined; loading: boolean; error?: string; params: RuleParams }) {
  const styles = useStyles2(getStyles);
  if (error) {
    return (
      <Alert severity="warning" title="Preview failed">
        {error}
      </Alert>
    );
  }
  const shown = (rows ?? []).slice(0, PREVIEW_LIMIT);
  return (
    <div className={styles.preview} data-testid="apm-rule-preview">
      <div className={styles.previewTitle}>
        {loading
          ? 'Evaluating…'
          : `Current value over the last ${params.windowSize}${params.windowUnit} (${executorSource(params) === 'sm' ? 'spanmetrics' : 'raw spans'})`}
      </div>
      {!loading && shown.length === 0 && <div className={styles.muted}>No data in the window: the rule would not fire.</div>}
      {shown.map((r) => (
        <div key={`${r.service}/${r.transaction}`} className={r.value > params.threshold ? styles.above : undefined}>
          <span>{r.transaction || r.service}</span>
          <span className={styles.value}>{formatValue(r.value, params)}</span>
        </div>
      ))}
    </div>
  );
}

interface PreviewRow {
  service: string;
  transaction: string;
  value: number;
}

function previewQuery(database: string, p: RuleParams): ContractQuery<PreviewRow[]> {
  return {
    id: 'DC-ALERT-PREVIEW',
    source: executorSource(p),
    sql: executorSql(database, p),
    map: (rows: Row[]) =>
      rows.map((r) => ({
        service: String(r[ALERT_LABEL_COLUMNS.service] ?? ''),
        transaction: String(r[ALERT_LABEL_COLUMNS.transaction] ?? ''),
        value: Number(r.value ?? 0),
      })),
  };
}

function formatValue(v: number, p: RuleParams): string {
  if (p.kind === 'latency') {
    return formatDuration(v);
  }
  return p.kind === 'failedRate' ? `${v} %` : String(v);
}

const getStyles = (theme: GrafanaTheme2) => ({
  form: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
  `,
  facts: css`
    display: flex;
    gap: ${theme.spacing(4)};
  `,
  factLabel: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin-bottom: ${theme.spacing(0.5)};
  `,
  section: css`
    margin: ${theme.spacing(1, 0, 0)};
    font-size: ${theme.typography.h5.fontSize};
  `,
  guidePreview: css`
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    padding: ${theme.spacing(1)};
  `,
  preview: css`
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    padding: ${theme.spacing(1)};
    font-size: ${theme.typography.bodySmall.fontSize};
    > div {
      display: flex;
      justify-content: space-between;
      gap: ${theme.spacing(2)};
    }
  `,
  previewTitle: css`
    color: ${theme.colors.text.secondary};
    margin-bottom: ${theme.spacing(0.5)};
  `,
  muted: css`
    color: ${theme.colors.text.secondary};
  `,
  above: css`
    color: ${theme.colors.error.text};
  `,
  value: css`
    font-variant-numeric: tabular-nums;
  `,
});

/** Dashboards the "Related dashboards" selector offers for the typed text. */
async function dashboardOptions(input: string) {
  const found = await searchDashboards(input);
  return found.map((d) => ({ value: d.uid, label: d.title }));
}
