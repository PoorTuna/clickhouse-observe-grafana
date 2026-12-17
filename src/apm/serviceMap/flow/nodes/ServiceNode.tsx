/** Service: a circle sized by calls, health ring by failure rate, language badge inside, name under it. */
import React from 'react';
import { Handle, NodeProps, Position } from '@xyflow/react';
import { cx } from '@emotion/css';
import { useStyles2, useTheme2 } from '@grafana/ui';
import { baselineRing } from '../../../baseline/ring';
import { MapFlowNode } from '../model';
import { handleSides, healthColor, healthOf, nodeSize, serviceBadge } from '../style';
import { getNodeStyles } from './nodeStyles';

const RING_WIDTH = 4;
const BASELINE_RING_WIDTH = 3;
const BADGE_FONT_RATIO = 0.36;

export function ServiceNode({ data, selected }: NodeProps<MapFlowNode>) {
  const styles = useStyles2(getNodeStyles);
  const theme = useTheme2();
  const { node, scale, direction } = data;
  const size = nodeSize(node, scale.maxNodeCalls);
  const ring = healthColor(theme, healthOf(node.calls, node.failed));
  const baselineColor = baselineRing(data.baseline);
  const sides = handleSides(direction);
  const outline = selected ? styles.selected : data.matched ? styles.matched : data.focused ? styles.focused : data.alerts ? styles.alerting : '';
  return (
    <div className={styles.wrap} data-testid="apm-map-node" data-kind="service" aria-label={`Service ${node.name}`} data-baseline={data.baseline?.level}>
      <Handle
        type="target"
        position={sides.target === 'top' ? Position.Top : Position.Left}
        className={styles.handle}
      />
      <div
        className={cx(styles.shape, styles.round, outline)}
        style={{
          width: size,
          height: size,
          border: `${RING_WIDTH}px solid ${ring}`,
          boxShadow: baselineColor ? `0 0 0 ${BASELINE_RING_WIDTH}px ${baselineColor}` : undefined,
          fontSize: size * BADGE_FONT_RATIO,
        }}
      >
        {serviceBadge(node)}
        {!!data.alerts && (
          <span className={styles.alertBadge} data-testid="apm-map-node-alerts" title={`${data.alerts} active alerts`}>
            {data.alerts}
          </span>
        )}
      </div>
      <div className={styles.label} title={node.name}>
        {node.name}
      </div>
      <Handle
        type="source"
        position={sides.source === 'bottom' ? Position.Bottom : Position.Right}
        className={styles.handle}
      />
    </div>
  );
}
