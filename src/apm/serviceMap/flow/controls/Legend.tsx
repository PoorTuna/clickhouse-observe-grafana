/** Legend (DEPMAP-09): node shapes, connection kinds, health colours and the edge label toggle. */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Checkbox, Icon, useStyles2, useTheme2 } from '@grafana/ui';
import { BASELINE_LEVELS, BASELINE_RING_FROM_SCORE } from '../../../baseline/model';
import { HEALTH_LABELS, HEALTH_LEVELS, healthColor } from '../style';

export interface LegendProps {
  open: boolean;
  onToggle: () => void;
  showLabels: boolean;
  onShowLabels: (value: boolean) => void;
}

export function Legend({ open, onToggle, showLabels, onShowLabels }: LegendProps) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  return (
    <div className={styles.box} data-testid="apm-map-legend">
      <button type="button" className={styles.head} onClick={onToggle} aria-expanded={open}>
        <Icon name={open ? 'angle-down' : 'angle-right'} /> Legend
      </button>
      {open && (
        <div className={styles.body}>
          <div className={styles.title}>Node shapes</div>
          <div className={styles.row}>
            <span className={styles.circle} /> Circle: instrumented services
          </div>
          <div className={styles.row}>
            <span className={styles.diamond} /> Diamond: databases, external and messaging
          </div>
          <div className={styles.row}>
            <span className={styles.stack} /> Grouped resources
          </div>
          <div className={styles.title}>Connections</div>
          <div className={styles.row}>
            <Icon name="arrow-right" /> One-way request
          </div>
          <div className={styles.row}>
            <Icon name="arrows-h" /> Two-way request
          </div>
          <div className={styles.title}>Failed rate</div>
          {HEALTH_LEVELS.map((level) => (
            <div key={level} className={styles.row}>
              <span className={styles.dot} style={{ background: healthColor(theme, level) }} /> {HEALTH_LABELS[level]}
            </div>
          ))}
          <div className={styles.title}>Baseline deviation</div>
          {BASELINE_LEVELS.filter((l) => l.minScore >= BASELINE_RING_FROM_SCORE).map((level) => (
            <div key={level.id} className={styles.row} data-testid="apm-map-legend-baseline">
              <span className={styles.dot} style={{ background: level.color }} /> {level.label}
            </div>
          ))}
          <div className={styles.row}>No ring: low, or not enough history</div>
          <Checkbox
            label="Calls and latency on connections"
            value={showLabels}
            onChange={(e) => onShowLabels(e.currentTarget.checked)}
          />
        </div>
      )}
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => {
  const shape = css`
    display: inline-block;
    width: 12px;
    height: 12px;
    border: 2px solid ${theme.colors.text.secondary};
  `;
  return {
    box: css`
      background: ${theme.colors.background.primary};
      border: 1px solid ${theme.colors.border.weak};
      border-radius: ${theme.shape.radius.default};
      box-shadow: ${theme.shadows.z1};
      font-size: ${theme.typography.bodySmall.fontSize};
      max-width: 300px;
    `,
    head: css`
      background: none;
      border: 0;
      color: ${theme.colors.text.primary};
      cursor: pointer;
      padding: ${theme.spacing(0.5, 1)};
      width: 100%;
      text-align: left;
    `,
    body: css`
      padding: ${theme.spacing(0, 1, 1)};
      display: flex;
      flex-direction: column;
      gap: ${theme.spacing(0.5)};
    `,
    title: css`
      color: ${theme.colors.text.secondary};
      font-weight: ${theme.typography.fontWeightMedium};
      margin-top: ${theme.spacing(0.5)};
    `,
    row: css`
      display: flex;
      align-items: center;
      gap: ${theme.spacing(1)};
    `,
    circle: css`
      ${shape};
      border-radius: 50%;
    `,
    diamond: css`
      ${shape};
      transform: rotate(45deg) scale(0.8);
    `,
    stack: css`
      ${shape};
      border-radius: 3px;
      box-shadow:
        3px 3px 0 -1px ${theme.colors.background.primary},
        3px 3px 0 ${theme.colors.text.secondary};
    `,
    dot: css`
      display: inline-block;
      width: 12px;
      height: 12px;
      border-radius: 50%;
    `,
  };
};
