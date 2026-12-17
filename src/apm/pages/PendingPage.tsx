/** Placeholder for an APM page whose phase has not landed yet (APM build plan, Build order). */
import React from 'react';
import { Alert } from '@grafana/ui';

export function PendingPage({ feature }: { feature: string }) {
  return (
    <Alert severity="info" title={`${feature} is not built yet`}>
      This APM page arrives in a later phase of the APM build plan.
    </Alert>
  );
}
