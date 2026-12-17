/** Edge: bezier, 1-6 px by calls, grey -> amber -> red by failure rate, arrows (both ends when two-way). */
import React from 'react';
import { BaseEdge, EdgeLabelRenderer, EdgeProps, getBezierPath } from '@xyflow/react';
import { useTheme2 } from '@grafana/ui';
import { MapFlowEdge } from '../model';
import { edgeColor, edgeLabelText, edgeWidth } from '../style';

const ARROW_SIZE = 5;

export function MapEdge(p: EdgeProps<MapFlowEdge>) {
  const theme = useTheme2();
  const [path, labelX, labelY] = getBezierPath(p);
  if (!p.data) {
    return <BaseEdge id={p.id} path={path} />;
  }
  const { edge, scale, showLabel } = p.data;
  const color = edgeColor(theme, edge);
  const width = edgeWidth(edge.calls, scale.maxEdgeCalls);
  const markerId = `${p.id}-arrow`;
  const stroke = p.selected ? theme.colors.primary.main : color;
  return (
    <>
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerUnits="userSpaceOnUse"
          markerWidth={ARROW_SIZE * 2 + width}
          markerHeight={ARROW_SIZE * 2 + width}
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill={stroke} />
        </marker>
      </defs>
      <BaseEdge
        id={p.id}
        path={path}
        interactionWidth={16}
        markerEnd={`url(#${markerId})`}
        markerStart={edge.bidirectional ? `url(#${markerId})` : undefined}
        style={{ stroke, strokeWidth: width }}
      />
      {showLabel && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              fontSize: 11,
              padding: '1px 4px',
              borderRadius: 3,
              pointerEvents: 'none',
              background: theme.colors.background.secondary,
              color: theme.colors.text.secondary,
            }}
          >
            {edgeLabelText(edge, scale.rangeSeconds)}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
