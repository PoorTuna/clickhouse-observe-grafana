import { expect, test } from '../fixtures';

/**
 * APM Investigate menu (backlog 14, APM-TXN-09) on the transaction trace sample. Needs the
 * OpenTelemetry lab (data views shared_apm_traces / shared_apm_logs), so it runs only with APM_LAB.
 */
const APP = '/a/poortuna-clickhouse-observe-app/apm';
const QS = 'ds=shared_apm_traces&from=now-15m&to=now';
const SERVICE = 'frontend';

test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

test.describe('APM Investigate menu', () => {
  test('lists the trace items and Trace logs opens Discover', async ({ page }) => {
    await page.goto(`${APP}/services/${SERVICE}/transactions?${QS}`);
    await page.getByRole('link', { name: 'GET', exact: true }).first().click();
    await expect(page.getByTestId('apm-trace-sample')).toBeVisible();
    await page.getByTestId('apm-investigate-menu').click();
    await expect(page.getByTestId('apm-investigate-trace-logs')).toBeVisible();
    await expect(page.getByTestId('apm-investigate-trace-discover')).toBeVisible();
    await expect(page.getByTestId('apm-investigate-service-map')).toBeVisible();
    await page.getByTestId('apm-investigate-trace-logs').click();
    await expect(page).toHaveURL(/\/logs/);
  });
});
