import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// Baseline deviation: the inventory Health column (every service has a badge or a dash with the
// "Not enough history" tooltip), the expected-range toggle on the overview, and the alert rule type.
// Needs the APM lab with at least a day of history.

const APP = '/a/poortuna-clickhouse-observe-app';
test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

const SERVICES = `${APP}/apm/services?ds=shared_apm_traces&from=now-1h&to=now`;
const OVERVIEW = `${APP}/apm/services/cart/overview?ds=shared_apm_traces&from=now-1h&to=now`;

test('inventory has a Health column with a tooltip', async ({ page }) => {
  await page.goto(SERVICES);
  await expect(page.getByRole('columnheader', { name: /Health/ })).toBeVisible();
  const cell = page.locator('[data-testid="apm-health"], [data-testid="apm-health-none"]').first();
  await expect(cell).toHaveAttribute('title', /.+/);
});

test('overview toggles the expected range', async ({ page }) => {
  await page.goto(OVERVIEW);
  await page.getByTestId('apm-band-toggle').check({ force: true });
  await expect(page.getByTestId('apm-chart-throughput')).toContainText('Expected range');
});

test('the Alerts menu offers a baseline deviation rule', async ({ page }) => {
  await page.goto(OVERVIEW);
  await page.getByTestId('apm-alerts-menu').click();
  await page.getByText('Create baseline deviation rule').click();
  await expect(page.getByTestId('apm-rule-flyout')).toContainText('Severity');
});
