/**
 * Service Metrics tab (feature 12; APM-MET-01..13, 17): a runtime dashboard chosen from the metrics
 * the service emitted, request metrics, metrics no dashboard claims, and the metric catalog.
 */
import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, Button, CollapsableSection, Icon, LoadingPlaceholder, MultiCombobox, RadioButtonGroup, Switch, useStyles2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { APM_URL } from '../constants';
import { InstancesTable } from '../components/InstancesTable';
import { MetricCatalog } from '../components/MetricCatalog';
import { MetricPanel } from '../components/MetricPanel';
import { RequestsSection } from '../components/RequestsSection';
import { instanceTableQuery } from '../contracts/metrics';
import { useContract } from '../contracts/useContract';
import { autoPanels, chosenRuntime } from '../metrics/dispatch';
import { instanceChoices, NOT_SEEN_NOTE } from '../metrics/instanceChoices';
import { INSTANCE_COLUMNS } from '../metrics/instanceColumns';
import { SectionDef, visibleSections } from '../metrics/sections';
import { RUNTIME_LABEL, RUNTIME_PANELS, RUNTIME_TILES, resolvePanels } from '../metrics/panels';
import { MetricTiles } from '../components/MetricTiles';
import { MetricsState, useMetricsScope } from '../metrics/useMetricsScope';

export function MetricsTab({ service }: { service: string }) {
  const styles = useStyles2(getStyles);
  const state = useMetricsScope(service);
  const { catalog, dispatch: d } = state;

  if (state.catalogError) {
    return (
      <Alert severity="error" title="Metrics could not be loaded">
        {state.catalogError}
      </Alert>
    );
  }
  if (!catalog || !d) {
    return <LoadingPlaceholder text="Loading metrics…" />;
  }
  if (catalog.length === 0) {
    return <NoMetrics />;
  }
  return (
    <div className={styles.page} data-testid="apm-metrics">
      <Controls state={state} />
      <Runtime state={state} />
      {d.protocols.length > 0 && (
        <CollapsableSection label="Requests" isOpen>
          <RequestsSection protocols={d.protocols} scope={state.scope} handoff={state.handoff} />
        </CollapsableSection>
      )}
      <Sections state={state} />
      <OtherMetrics state={state} />
      <CollapsableSection label={`Metric catalog (${catalog.length})`} isOpen={d.runtimes.length === 0}>
        <MetricCatalog catalog={catalog} handoff={state.handoff} />
      </CollapsableSection>
    </div>
  );
}

export function NoMetrics() {
  return (
    <Alert severity="info" title="No metrics reported by this service in this range" data-testid="apm-metrics-empty">
      Only span-derived metrics exist for it, and those are shown on Overview. To get runtime metrics, enable the SDK&apos;s metric export
      (OTEL_METRICS_EXPORTER=otlp). Host and container metrics come from the collector&apos;s hostmetrics and docker_stats receivers.
    </Alert>
  );
}

function Controls({ state }: { state: MetricsState }) {
  const styles = useStyles2(getStyles);
  // Until the instances are known every selection is assumed seen.
  const { options, unseen } = instanceChoices(state.options ?? [], state.options ? state.selected : []);
  return (
    <div className={styles.controls}>
      <label className={styles.label} htmlFor="apm-metrics-instances">
        Instance
      </label>
      <MultiCombobox
        id="apm-metrics-instances"
        width={40}
        placeholder="All instances"
        options={options}
        value={state.selected.map((v) => options.find((o) => o.value === v) ?? { value: v })}
        onChange={(items) => state.setSelected(items.map((i) => i.value))}
      />
      {unseen.length > 0 && (
        <span className={styles.warning} data-testid="apm-metrics-unseen" title={unseen.join(', ')}>
          <Icon name="exclamation-triangle" size="sm" />
          {`${unseen.length === 1 ? 'Instance' : `${unseen.length} instances`} ${NOT_SEEN_NOTE}`}
        </span>
      )}
      <label className={styles.label} htmlFor="apm-metrics-split">
        Split by instance
      </label>
      <Switch id="apm-metrics-split" value={state.split} onChange={(e) => state.setSplit(e.currentTarget.checked)} />
      {state.dispatch && state.dispatch.runtimeLabel && <span className={styles.badge}>{state.dispatch.runtimeLabel}</span>}
    </div>
  );
}

function Runtime({ state }: { state: MetricsState }) {
  const styles = useStyles2(getStyles);
  const { config, search, refreshNonce } = useApm();
  const d = state.dispatch!;
  const runtime = chosenRuntime(d, search.get(APM_URL.dashboard));
  const columns = INSTANCE_COLUMNS[runtime];
  const values = useContract(
    runtime === 'generic' ? null : instanceTableQuery(state.allInstances, columns),
    config.datasourceUid,
    search.timeRange,
    refreshNonce
  );
  const { drawn, missing } = useMemo(() => resolvePanels(RUNTIME_PANELS[runtime], d.emitted), [runtime, d.emitted]);
  const tiles = useMemo(() => resolvePanels(RUNTIME_TILES[runtime] ?? [], d.emitted).drawn, [runtime, d.emitted]);
  if (runtime === 'generic') {
    return (
      <Alert severity="info" title={d.runtimes.length > 0 ? 'Generic view' : 'No runtime metrics for this service'} data-testid="apm-metrics-generic">
        {d.runtimes.length > 0 ? (
          <>
            {`Showing the generic view as requested; this service also reports ${d.runtimes.map((r) => RUNTIME_LABEL[r]).join(', ')} runtime metrics. `}
            <Button size="sm" variant="secondary" onClick={() => search.setApm({ [APM_URL.dashboard]: undefined })}>
              Show the runtime dashboard
            </Button>
          </>
        ) : (
          `${d.sdkLanguage ? `${d.sdkLanguage} SDKs do not publish runtime metrics by default. ` : ''}Showing the metrics it does report.`
        )}
      </Alert>
    );
  }
  const toggle = (i: string) => state.setSelected(state.selected.includes(i) ? state.selected.filter((s) => s !== i) : [...state.selected, i]);
  return (
    <CollapsableSection label={`Runtime: ${RUNTIME_LABEL[runtime]}`} isOpen>
      {d.runtimes.length > 1 && (
        <RadioButtonGroup
          size="sm"
          value={runtime}
          options={d.runtimes.map((r) => ({ value: r, label: RUNTIME_LABEL[r] }))}
          onChange={(v) => search.setApm({ [APM_URL.dashboard]: v })}
        />
      )}
      <InstancesTable options={state.options ?? []} columns={columns} values={values.data} selected={state.selected} onToggle={toggle} />
      {tiles.length > 0 && <MetricTiles tiles={tiles} scope={state.scope} />}
      <div className={styles.grid}>
        {drawn.map((def) => (
          <MetricPanel key={def.id} def={def} scope={state.scope} handoff={state.handoff} />
        ))}
      </div>
      {missing.length > 0 && (
        <details className={styles.missing} data-testid="apm-metrics-missing">
          <summary>{`Not emitted by this service (${missing.length})`}</summary>
          {missing.join(', ')}
        </details>
      )}
    </CollapsableSection>
  );
}

function Sections({ state }: { state: MetricsState }) {
  const emitted = state.dispatch!.emitted;
  const sections = useMemo(() => visibleSections(emitted), [emitted]);
  return (
    <>
      {sections.map((s) => (
        <PanelSection key={s.id} section={s} state={state} />
      ))}
    </>
  );
}

function PanelSection({ section, state }: { section: SectionDef; state: MetricsState }) {
  const styles = useStyles2(getStyles);
  const emitted = state.dispatch!.emitted;
  const { drawn } = useMemo(() => resolvePanels(section.panels, emitted), [section, emitted]);
  if (drawn.length === 0) {
    return null;
  }
  return (
    <CollapsableSection label={section.label} isOpen={!section.collapsed}>
      <div className={styles.grid} data-testid={`apm-metrics-section-${section.id}`}>
        {drawn.map((def) => (
          <MetricPanel key={def.id} def={def} scope={state.scope} handoff={state.handoff} />
        ))}
      </div>
    </CollapsableSection>
  );
}

function OtherMetrics({ state }: { state: MetricsState }) {
  const styles = useStyles2(getStyles);
  const d = state.dispatch!;
  const panels = useMemo(() => autoPanels(state.catalog!, d.runtimes.length > 0), [state.catalog, d.runtimes.length]);
  if (panels.length === 0) {
    return null;
  }
  return (
    <CollapsableSection label="Other metrics" isOpen>
      <div className={styles.grid}>
        {panels.map((def) => (
          <MetricPanel key={def.id} def={def} scope={state.scope} handoff={state.handoff} />
        ))}
      </div>
    </CollapsableSection>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
  `,
  controls: css`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: ${theme.spacing(1)};
  `,
  label: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin: 0;
  `,
  warning: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    color: ${theme.colors.warning.text};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  badge: css`
    margin-left: auto;
    padding: ${theme.spacing(0.25, 1)};
    border-radius: ${theme.shape.radius.pill};
    background: ${theme.colors.background.secondary};
    color: ${theme.colors.text.secondary};
  `,
  grid: css`
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(420px, 1fr));
    gap: ${theme.spacing(2)};
    margin-top: ${theme.spacing(2)};
  `,
  missing: css`
    margin-top: ${theme.spacing(1)};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
});
