/** Click popover of a map edge: from -> to, the three stats and Discover for those calls. */
import React from 'react';
import { IconButton, LinkButton, useStyles2 } from '@grafana/ui';
import { EdgePopoverProps } from '../model';
import { StatList, useEscape } from './NodePopover';
import { MiniCharts } from './MiniCharts';
import { popoverStyles } from './Popover.styles';
import { edgeSparkScope } from './sparkScope';
import { approximateNote, callStats, edgeAriaLabel, NOTE_TWO_WAY, POPOVER_LABEL } from './stats';

const ARROW_ONE_WAY = '→';
const ARROW_TWO_WAY = '↔';

export function EdgePopover({ edge, source, target, scale, discover, onClose }: EdgePopoverProps) {
  const styles = useStyles2(popoverStyles);
  useEscape(onClose);
  const arrow = edge.bidirectional ? ARROW_TWO_WAY : ARROW_ONE_WAY;
  return (
    <div
      className={styles.card}
      role="dialog"
      aria-label={edgeAriaLabel(source.name, target.name)}
      data-testid="apm-map-edge-popover"
    >
      <div className={styles.header}>
        <h4 className={styles.title}>{`${source.name} ${arrow} ${target.name}`}</h4>
        <IconButton
          name="times"
          aria-label={POPOVER_LABEL.close}
          onClick={onClose}
          data-testid="apm-map-popover-close"
        />
      </div>
      <StatList stats={callStats(edge.calls, edge.failed, edge.latencyMs, scale, edge.quantiles)} />
      <MiniCharts scope={edgeSparkScope(source, target)} />
      {approximateNote(scale) && <p className={styles.note}>{approximateNote(scale)}</p>}
      {edge.bidirectional && <p className={styles.note}>{NOTE_TWO_WAY}</p>}
      <div className={styles.actions}>
        <LinkButton size="sm" variant="secondary" href={discover} data-testid="apm-map-popover-discover">
          {POPOVER_LABEL.discover}
        </LinkButton>
      </div>
    </div>
  );
}
