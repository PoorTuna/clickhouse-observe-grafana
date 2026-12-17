import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// Service Dashboards tab (APM-OVR-02): linked dashboards by tag, search for any dashboard.
// Needs the OTel lab datasource, the APM data views and a service with traffic (payment).

const APP = '/a/poortuna-clickhouse-observe-app';
const DASHBOARDS = `${APP}/apm/services/payment/dashboards?ds=shared_apm_traces&from=now-30m&to=now`;

test.describe('APM service dashboards tab', () => {
  test('the tab is in the bar and says how to link a dashboard', async ({ page }) => {
    await page.goto(DASHBOARDS);
    await expect(page.getByRole('tab', { name: 'Dashboards' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('apm-dashboards-tab')).toBeVisible();
    // The lab has no dashboard tagged service.name:payment.
    await expect(page.getByTestId('apm-dashboards-empty')).toContainText('service.name:payment');
    await expect(page.getByRole('textbox', { name: 'Search dashboards' })).toBeVisible();
  });
});
