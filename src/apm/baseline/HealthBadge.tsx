/** The inventory's Health cell: a coloured badge with the severity, a tooltip with the worst metric. */
import React from 'react';
import { formatDuration, formatRate, formatThroughput } from '../format';
import { BaselineMetric, healthTooltip, levelInfo, NOT_ENOUGH_HISTORY, ServiceHealth } from './model';

const FORMATTERS: Record<BaselineMetric, (v: number) => string> = {
  latency: formatDuration,
  throughput: formatThroughput,
  failureRate: formatRate,
};

const BADGE_STYLE = (background: string): React.CSSProperties => ({
  background,
  color: '#111',
  borderRadius: 4,
  padding: '1px 8px',
  fontSize: 12,
});

export function formatBaselineValue(metric: BaselineMetric, value: number): string {
  return FORMATTERS[metric](value);
}

export function HealthBadge({ health }: { health: ServiceHealth | undefined }) {
  if (!health || health.insufficient || !health.level) {
    return (
      <span data-testid="apm-health-none" title={NOT_ENOUGH_HISTORY}>
        -
      </span>
    );
  }
  const info = levelInfo(health.level);
  return (
    <span data-testid="apm-health" data-level={health.level} title={healthTooltip(health, formatBaselineValue)}>
      <span style={BADGE_STYLE(info.color)}>{info.label}</span>
    </span>
  );
}
