/** Dependency: a diamond (database, cache, queue) or rounded square (external) with its subtype icon. */
import React from 'react';
import { Handle, NodeProps, Position } from '@xyflow/react';
import { cx } from '@emotion/css';
import { Icon, useStyles2, useTheme2 } from '@grafana/ui';
import { MapFlowNode } from '../model';
import { DEPENDENCY_SIZE, dependencyIcon, handleSides, healthColor, healthOf } from '../style';
import { getNodeStyles } from './nodeStyles';

const ICON_SIZE = 'lg';
const BORDER_WIDTH = 3;
/** A rotated square needs to be 1/sqrt(2) as wide to fit the same box. */
const DIAMOND_RATIO = 0.72;

export function DependencyNode({ data, selected }: NodeProps<MapFlowNode>) {
  const styles = useStyles2(getNodeStyles);
  const theme = useTheme2();
  const { node, direction } = data;
  const diamond = node.kind === 'db' || node.kind === 'messaging';
  const side = diamond ? Math.round(DEPENDENCY_SIZE * DIAMOND_RATIO) : DEPENDENCY_SIZE;
  const border = healthColor(theme, healthOf(node.calls, node.failed));
  const sides = handleSides(direction);
  const outline = selected ? styles.selected : data.matched ? styles.matched : data.focused ? styles.focused : '';
  const icon = <Icon name={dependencyIcon(node)} size={ICON_SIZE} />;
  return (
    <div
      className={styles.wrap}
      data-testid="apm-map-node"
      data-kind={node.kind}
      aria-label={`Dependency ${node.name}`}
    >
      <Handle
        type="target"
        position={sides.target === 'top' ? Position.Top : Position.Left}
        className={styles.handle}
      />
      <div style={{ height: DEPENDENCY_SIZE, display: 'flex', alignItems: 'center' }}>
        <div
          className={cx(styles.shape, diamond ? styles.diamond : styles.square, outline)}
          style={{ width: side, height: side, border: `${BORDER_WIDTH}px solid ${border}` }}
        >
          {diamond ? <span className={styles.upright}>{icon}</span> : icon}
        </div>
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
