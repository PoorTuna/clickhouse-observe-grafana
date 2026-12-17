/**
 * Service map (feature 10; behaviour-dependencies-map.md DEPMAP-07..09, behaviour-licensed.md LIC-01..05):
 * a React Flow canvas on the service graph edges. Click a node or edge for its popover: details (service
 * overview / dependency), Discover, focus. `focus` + `hops` in the URL give the service-scoped map.
 */
import React, { useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, Combobox, Input, RadioButtonGroup, useStyles2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { DEFAULT_HOPS, ServiceMapGraph } from '../components/ServiceMapGraph';
import { APM_URL } from '../constants';
import { DEFAULT_SAMPLE_PERCENT, isProbeRange, MAP_SAMPLE_PERCENTS, sampleEveryOf } from '../contracts/serviceMap';
import { rangeSecondsOf } from '../sql/buckets';
import { directionOf, LAYOUT_VERTICAL, LayoutToggle } from '../serviceMap/flow/controls/LayoutToggle';
import { ServiceGraph } from '../serviceMap/graph';

const MAX_HOPS = 10;
const SAMPLE_OPTIONS = MAP_SAMPLE_PERCENTS.map((v) => ({ label: `${v}%`, value: v }));
/** Probe ranges (over 3 h) read key columns only: hashing TraceId costs more than sampling saves (24 h: 2.8 s at 10 %, 2.0 s at 100 %). */
const PROBE_DEFAULT_PERCENT = 100;

export function ServiceMapPage() {
  const styles = useStyles2(getStyles);
  const { search } = useApm();
  const focus = search.get(APM_URL.mapFocus);
  const hops = hopsOf(search.get(APM_URL.mapHops));
  const direction = directionOf(search.get(APM_URL.mapLayout));
  const defaultPercent = isProbeRange(rangeSecondsOf(search.timeRange)) ? PROBE_DEFAULT_PERCENT : DEFAULT_SAMPLE_PERCENT;
  const percent = samplePercentOf(search.get(APM_URL.mapSample), defaultPercent);
  // The field may be empty while typing; a valid number applies at once, the rest on blur.
  const [typedHops, setTypedHops] = useState<string | undefined>();
  const applyHops = (text: string) => search.setApm({ [APM_URL.mapHops]: String(hopsOf(text)) });
  const [graph, setGraph] = useState<ServiceGraph>({ nodes: [], edges: [] });
  const options = useMemo(
    () =>
      graph.nodes
        .map((n) => ({ value: n.name, label: n.name, description: n.kind }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [graph]
  );

  return (
    <div className={styles.page} data-testid="apm-service-map">
      <div className={styles.controls}>
        <label className={styles.label} htmlFor="apm-map-focus">
          Focus on
        </label>
        <Combobox
          id="apm-map-focus"
          width={30}
          isClearable
          placeholder="Whole map"
          value={focus ?? null}
          options={options}
          onChange={(o) => search.setApm({ [APM_URL.mapFocus]: o?.value })}
        />
        {focus && (
          <>
            <label className={styles.label} htmlFor="apm-map-hops">
              Hops
            </label>
            <Input
              id="apm-map-hops"
              type="number"
              width={8}
              min={0}
              max={MAX_HOPS}
              value={typedHops ?? String(hops)}
              onChange={(e) => {
                const text = e.currentTarget.value;
                setTypedHops(text);
                if (isHopsText(text)) {
                  applyHops(text);
                }
              }}
              onBlur={() => {
                applyHops(typedHops ?? String(hops));
                setTypedHops(undefined);
              }}
            />
            <Button
              variant="secondary"
              fill="outline"
              onClick={() => search.setApm({ [APM_URL.mapFocus]: undefined, [APM_URL.mapHops]: undefined })}
            >
              Show whole map
            </Button>
          </>
        )}
        <label className={styles.label} htmlFor="apm-map-sample">
          Sampling
        </label>
        <RadioButtonGroup
          id="apm-map-sample"
          aria-label="Share of traces counted"
          options={SAMPLE_OPTIONS}
          value={percent}
          onChange={(v) => search.setApm({ [APM_URL.mapSample]: v === defaultPercent ? undefined : String(v) })}
        />
        <LayoutToggle
          value={direction}
          onChange={(d) => search.setApm({ [APM_URL.mapLayout]: d === 'TB' ? LAYOUT_VERTICAL : undefined })}
        />
      </div>
      <ServiceMapGraph
        focus={focus}
        hops={hops}
        direction={direction}
        sampleEvery={sampleEveryOf(percent)}
        onGraph={setGraph}
      />
    </div>
  );
}

function samplePercentOf(value: string | undefined | null, fallback: number): number {
  const n = Number(value);
  return MAP_SAMPLE_PERCENTS.includes(n) ? n : fallback;
}

function isHopsText(value: string): boolean {
  return value !== '' && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= MAX_HOPS;
}

function hopsOf(value: string | undefined | null): number {
  const n = Number(value);
  return value !== undefined && value !== null && value !== '' && Number.isInteger(n)
    ? Math.min(Math.max(n, 0), MAX_HOPS)
    : DEFAULT_HOPS;
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
  `,
  controls: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  label: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin: 0;
  `,
});
