/**
 * "Missing connections?" (DEPMAP-09): pick the service (and optionally the service it should reach)
 * and read why the map draws no edge. Findings come from the map's own data (serviceMap/diagnose.ts).
 */
import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, Combobox, Field, Icon, useStyles2 } from '@grafana/ui';
import { DiagnoseInput, diagnosePair, diagnoseService, Finding } from '../../diagnose';

export interface DiagnosticPanelProps {
  input: DiagnoseInput;
  /** Services to choose from (the map's, plus the browser ones it leaves out). */
  serviceNames: string[];
  /** Service the panel opens on (from a popover or the focus). */
  initialSource?: string;
  onClose: () => void;
}

export function DiagnosticPanel({ input, serviceNames, initialSource, onClose }: DiagnosticPanelProps) {
  const styles = useStyles2(getStyles);
  const [source, setSource] = useState(initialSource ?? '');
  const [destination, setDestination] = useState('');
  const options = serviceNames.map((name) => ({ value: name, label: name }));
  const findings = findingsOf(source, destination, input);
  return (
    <div className={styles.panel} role="region" aria-label="Diagnostic tool" data-testid="apm-map-diagnostic">
      <div className={styles.header}>
        <strong>Diagnose a missing connection</strong>
        <Button size="sm" variant="secondary" fill="text" onClick={onClose} data-testid="apm-map-diagnostic-close">
          Close
        </Button>
      </div>
      <div className={styles.fields}>
        <Field label="Source service">
          <Combobox
            options={options}
            value={source || null}
            onChange={(o) => setSource(o?.value ?? '')}
            placeholder="Select a service"
            isClearable
          />
        </Field>
        <Field label="Destination service (optional)">
          <Combobox
            options={options}
            value={destination || null}
            onChange={(o) => setDestination(o?.value ?? '')}
            placeholder="Any"
            isClearable
          />
        </Field>
      </div>
      <ul className={styles.list} data-testid="apm-map-diagnostic-findings">
        {findings.map((f) => (
          <li key={f.text} className={f.level === 'problem' ? styles.problem : undefined}>
            <Icon name={f.level === 'problem' ? 'exclamation-triangle' : 'info-circle'} size="sm" /> {f.text}
          </li>
        ))}
      </ul>
    </div>
  );
}

function findingsOf(source: string, destination: string, input: DiagnoseInput): Finding[] {
  if (!source) {
    return [{ level: 'info', text: 'Select the service that should have connections.' }];
  }
  return destination ? diagnosePair(source, destination, input) : diagnoseService(source, input);
}

const getStyles = (theme: GrafanaTheme2) => ({
  panel: css({
    padding: theme.spacing(1.5),
    marginBottom: theme.spacing(1),
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.primary,
  }),
  header: css({ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }),
  fields: css({ display: 'flex', flexWrap: 'wrap', gap: theme.spacing(2), marginTop: theme.spacing(1) }),
  list: css({ margin: 0, paddingLeft: 0, listStyle: 'none', display: 'grid', gap: theme.spacing(0.5) }),
  problem: css({ color: theme.colors.warning.text }),
});
