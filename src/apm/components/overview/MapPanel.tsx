/**
 * "Service map" card (service Overview, transaction detail): a compact one-hop canvas focused on the
 * service, drawn from the service-scoped query (DC-MAP-06, no whole-map query), with a link to the full
 * map focused on it. The canvas is ServiceMapGraph in compact mode.
 */
import React from 'react';
import { useLocation } from 'react-router-dom';
import { DEFAULT_SAMPLE_PERCENT, sampleEveryOf } from '../../contracts/serviceMap';
import { focusUrl } from '../../serviceMap/urls';
import { ServiceMapGraph } from '../ServiceMapGraph';
import { OverviewPanel } from './OverviewPanel';

/** The map page's default sample, so the numbers match the page this links to. */
const MAP_SAMPLE_EVERY = sampleEveryOf(DEFAULT_SAMPLE_PERCENT);
const HOPS = 1;
export const OVERVIEW_MAP_TEST_ID = 'apm-overview-map';

export function MapPanel({ service, testId = OVERVIEW_MAP_TEST_ID }: { service: string; testId?: string }) {
  const location = useLocation();
  return (
    <OverviewPanel
      data-testid={testId}
      title="Service map"
      viewAll={{ label: 'Open service map', to: focusUrl(service, location.search) }}
      loading={false}
    >
      <ServiceMapGraph compact focus={service} hops={HOPS} sampleEvery={MAP_SAMPLE_EVERY} />
    </OverviewPanel>
  );
}
