/** Panel actions of the APM pages: the chart in Visualize, the spans in Discover (same tab, no reload). */
import React from 'react';
import { IconButton } from '@grafana/ui';
import { locationService } from '@grafana/runtime';
import { ApmChartKind, ApmScope, discoverSpansUrl, visualizeChartUrl } from '../handoff';

export function HandoffButtons({ scope, kind }: { scope: ApmScope; kind?: ApmChartKind }) {
  return (
    <>
      {kind && <IconButton name="chart-line" size="sm" tooltip="Edit in Visualize" onClick={() => locationService.push(visualizeChartUrl(scope, kind))} />}
      <IconButton name="compass" size="sm" tooltip="Open traces in Discover" onClick={() => locationService.push(discoverSpansUrl(scope))} />
    </>
  );
}
