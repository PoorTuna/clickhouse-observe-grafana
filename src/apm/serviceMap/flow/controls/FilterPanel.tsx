/** Collapsible "Filters" panel of the service map (Kibana's filters): kinds, health, alerts, services, name text, max visible. */
import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, Checkbox, Input, MultiCombobox, Switch, useStyles2 } from '@grafana/ui';
import {
  FILTER_HEALTH,
  FILTER_HEALTH_LABELS,
  FILTER_KIND_LABELS,
  FILTER_KINDS,
  hasFilters,
  MapFilters,
  MAX_VISIBLE_ALL,
} from '../../filters';

export interface FilterPanelProps {
  filters: MapFilters;
  onChange: (filters: MapFilters) => void;
  onReset: () => void;
  /** Names of the services the select offers. */
  serviceNames: string[];
  shown: number;
  total: number;
}

export function FilterPanel({ filters, onChange, onReset, serviceNames, shown, total }: FilterPanelProps) {
  const styles = useStyles2(getStyles);
  const active = hasFilters(filters);
  // Open at once when a shared URL carries filters.
  const [open, setOpen] = useState(active);
  const kinds = filters.kinds.length > 0 ? filters.kinds : [...FILTER_KINDS];
  const health = filters.health.length > 0 ? filters.health : [...FILTER_HEALTH];
  const options = serviceNames.map((name) => ({ value: name, label: name }));
  return (
    <div className={styles.panel} data-testid="apm-map-filters">
      <div className={styles.header}>
        <Button
          variant="secondary"
          fill="text"
          size="sm"
          icon={open ? 'angle-down' : 'angle-right'}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          Filters
        </Button>
        <span className={styles.count} data-testid="apm-map-filter-count">
          Showing {shown} of {total} nodes
        </span>
        <Button variant="secondary" fill="text" size="sm" disabled={!active} onClick={onReset}>
          Reset filters
        </Button>
      </div>
      {open && (
        <div className={styles.body}>
          <div className={styles.group}>
            <span className={styles.label}>Kind</span>
            {FILTER_KINDS.map((k) => (
              <Checkbox
                key={k}
                label={FILTER_KIND_LABELS[k]}
                value={kinds.includes(k)}
                onChange={(e) => onChange({ ...filters, kinds: toggled(kinds, k, e.currentTarget.checked) })}
              />
            ))}
          </div>
          <div className={styles.group}>
            <span className={styles.label}>Health</span>
            {FILTER_HEALTH.map((h) => (
              <Checkbox
                key={h}
                label={FILTER_HEALTH_LABELS[h]}
                value={health.includes(h)}
                onChange={(e) => onChange({ ...filters, health: toggled(health, h, e.currentTarget.checked) })}
              />
            ))}
          </div>
          <div className={styles.group}>
            <label className={styles.label} htmlFor="apm-map-alerts-only">
              Only services with active alerts
            </label>
            <Switch
              id="apm-map-alerts-only"
              value={filters.alertsOnly}
              onChange={(e) => onChange({ ...filters, alertsOnly: e.currentTarget.checked })}
            />
          </div>
          <div className={styles.group}>
            <label className={styles.label} htmlFor="apm-map-filter-services">
              Services
            </label>
            <MultiCombobox
              id="apm-map-filter-services"
              width={32}
              placeholder="All services"
              options={options}
              value={filters.services.map((v) => options.find((o) => o.value === v) ?? { value: v })}
              onChange={(items) => onChange({ ...filters, services: items.map((i) => i.value) })}
            />
          </div>
          <div className={styles.group}>
            <label className={styles.label} htmlFor="apm-map-filter-text">
              Name contains
            </label>
            <Input
              id="apm-map-filter-text"
              width={24}
              value={filters.text}
              placeholder="Filter by name"
              onChange={(e) => onChange({ ...filters, text: e.currentTarget.value })}
            />
          </div>
          <div className={styles.group}>
            <label className={styles.label} htmlFor="apm-map-max-visible">
              Max visible
            </label>
            <Input
              id="apm-map-max-visible"
              type="number"
              width={10}
              min={1}
              placeholder={MAX_VISIBLE_ALL}
              value={filters.maxVisible ?? ''}
              onChange={(e) => {
                const n = Number(e.currentTarget.value);
                onChange({ ...filters, maxVisible: Number.isInteger(n) && n > 0 ? n : null });
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function toggled<T>(list: T[], item: T, on: boolean): T[] {
  return on ? [...list.filter((v) => v !== item), item] : list.filter((v) => v !== item);
}

const getStyles = (theme: GrafanaTheme2) => ({
  panel: css`
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    padding: ${theme.spacing(0.5, 1)};
    margin-bottom: ${theme.spacing(1)};
  `,
  header: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(2)};
  `,
  count: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  body: css`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${theme.spacing(1, 3)};
    padding: ${theme.spacing(1, 0.5)};
  `,
  group: css`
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
