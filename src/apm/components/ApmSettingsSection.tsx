/**
 * Configuration page section for APM (feature 7): the data views APM reads. Shared views only:
 * every user must see the same APM, and personal views live in one browser.
 */
import React from 'react';
import { Combobox, Field, FieldSet, Input, Switch } from '@grafana/ui';
import { DataView } from '../../types';
import { LOGS_TABLE, TRACES_TABLE } from '../constants';
import { DEFAULT_LOG_ROLES } from '../contracts/logs';
import { ApmSettings, DEFAULT_MAX_SERVICES, logRolesOf, MAX_MAX_SERVICES, MIN_MAX_SERVICES, resolveApmSettings } from '../settings';
import { CustomLinksEditor } from './CustomLinksEditor';
import { LogCorrelationHealth } from './LogCorrelationHealth';

interface Props {
  views: DataView[];
  value: ApmSettings;
  onChange: (next: ApmSettings) => void;
}

const AUTO = '';

export function ApmSettingsSection({ views, value, onChange }: Props) {
  const resolved = resolveApmSettings(value, views);
  const options = [
    { value: AUTO, label: 'Automatic' },
    ...views.map((v) => ({ value: v.id, label: v.name, description: `${v.database}.${v.logsTable}` })),
  ];
  return (
    <FieldSet label="APM">
      <Field
        label="Traces data view"
        description={`Raw spans for the APM pages. Automatic = the first shared view on ${TRACES_TABLE}${
          resolved.tracesView ? ` (now: ${resolved.tracesView.name})` : ' (none found)'
        }. The spanmetrics and service graph tables are read from the same database.`}
      >
        <Combobox
          aria-label="APM traces data view"
          width={40}
          options={options}
          value={value.tracesViewId ?? AUTO}
          onChange={(o) => onChange({ ...value, tracesViewId: o?.value || undefined })}
        />
      </Field>
      <Field
        label="Logs data view"
        description={`Service logs and trace logs. Automatic = the first shared view on ${LOGS_TABLE}${
          resolved.logsView ? ` (now: ${resolved.logsView.name})` : ' (none found)'
        }.`}
      >
        <Combobox
          aria-label="APM logs data view"
          width={40}
          options={options}
          value={value.logsViewId ?? AUTO}
          onChange={(o) => onChange({ ...value, logsViewId: o?.value || undefined })}
        />
      </Field>
      <Field label="Logs span id column" description="Column holding the span id of a log, for the span's logs in the waterfall.">
        <Input
          aria-label="APM logs span id column"
          width={40}
          placeholder={DEFAULT_LOG_ROLES.spanId}
          value={value.logsSpanIdColumn ?? ''}
          onChange={(e) => onChange({ ...value, logsSpanIdColumn: e.currentTarget.value || undefined })}
        />
      </Field>
      <Field label="Logs severity number column" description="OTel severity number (1-24); the log level and error logs come from it.">
        <Input
          aria-label="APM logs severity number column"
          width={40}
          placeholder={DEFAULT_LOG_ROLES.severityNumber}
          value={value.logsSeverityNumberColumn ?? ''}
          onChange={(e) => onChange({ ...value, logsSeverityNumberColumn: e.currentTarget.value || undefined })}
        />
      </Field>
      <Field label="Log charts on the service overview" description="Adds the log rate and error log charts to the service overview when the service has logs.">
        <Switch
          aria-label="APM log charts on overview"
          value={value.logsOverviewCharts ?? false}
          onChange={(e) => onChange({ ...value, logsOverviewCharts: e.currentTarget.checked || undefined })}
        />
      </Field>
      <Field label="Default service environment" description="The environment the APM pages open on when the URL has none. Empty = all environments.">
        <Input
          aria-label="APM default environment"
          width={40}
          placeholder="All"
          value={value.defaultEnvironment ?? ''}
          onChange={(e) => onChange({ ...value, defaultEnvironment: e.currentTarget.value.trim() || undefined })}
        />
      </Field>
      <Field
        label="Maximum services in the inventory"
        description={`The most services the Services inventory lists (by throughput). ${MIN_MAX_SERVICES} to ${MAX_MAX_SERVICES}.`}
      >
        <Input
          aria-label="APM maximum services"
          type="number"
          width={20}
          min={MIN_MAX_SERVICES}
          max={MAX_MAX_SERVICES}
          placeholder={String(DEFAULT_MAX_SERVICES)}
          value={value.maxServices ?? ''}
          onChange={(e) => onChange({ ...value, maxServices: e.currentTarget.value ? Number(e.currentTarget.value) : undefined })}
        />
      </Field>
      <CustomLinksEditor links={value.customLinks ?? []} onChange={(links) => onChange({ ...value, customLinks: links.length ? links : undefined })} />
      {resolved.logsView && resolved.tracesView && (
        <Field label="Correlation health" description="Share of each service's logs (last hour) that carry a trace id and reach their trace and span.">
          <LogCorrelationHealth logsView={resolved.logsView} tracesView={resolved.tracesView} roles={logRolesOf(value)} />
        </Field>
      )}
    </FieldSet>
  );
}
