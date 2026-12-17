/** Group: Kibana's "N resources", drawn as a stack of rounded squares. */
import React from 'react';
import { Handle, NodeProps, Position } from '@xyflow/react';
import { cx } from '@emotion/css';
import { Icon, useStyles2 } from '@grafana/ui';
import { MapFlowNode } from '../model';
import { GROUP_SIZE, dependencyIcon, handleSides } from '../style';
import { getNodeStyles } from './nodeStyles';

const STACK_OFFSET = 4;

export function GroupNode({ data, selected }: NodeProps<MapFlowNode>) {
  const styles = useStyles2(getNodeStyles);
  const { node, direction } = data;
  const sides = handleSides(direction);
  const outline = selected ? styles.selected : data.matched ? styles.matched : data.focused ? styles.focused : '';
  const inner = GROUP_SIZE - STACK_OFFSET * 2;
  return (
    <div className={styles.wrap} data-testid="apm-map-node" data-kind="group" aria-label={`Group ${node.name}`}>
      <Handle
        type="target"
        position={sides.target === 'top' ? Position.Top : Position.Left}
        className={styles.handle}
      />
      <div style={{ position: 'relative', width: GROUP_SIZE, height: GROUP_SIZE }}>
        <div className={styles.stack} style={{ transform: `translate(${STACK_OFFSET}px, ${STACK_OFFSET}px)` }} />
        <div
          className={styles.stack}
          style={{ transform: `translate(${STACK_OFFSET / 2}px, ${STACK_OFFSET / 2}px)` }}
        />
        <div
          className={cx(styles.shape, styles.square, outline)}
          style={{ width: inner, height: inner, border: '2px solid currentColor' }}
        >
          <Icon name={dependencyIcon(node)} size="lg" />
        </div>
      </div>
      <div className={styles.label} title={(node.members ?? []).join(', ')}>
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
