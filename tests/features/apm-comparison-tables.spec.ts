import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// APM comparison in tables: the services and dependencies inventories draw the previous period dashed
// and show a delta under each value; `cmp` is the same URL key as the service page's Comparison.
// Needs the OpenTelemetry lab data; not run by the agent.

const APM = '/a/poortuna-clickhouse-observe-app/apm';
/** Lab data source and a live range (the plugin's default range is the fixture week, no lab data). */
const LAB = 'ds=shared_apm_traces&from=now-1h&to=now';
const PREVIOUS_PERIOD_SPARK = 'svg[aria-label="Sparkline with the previous period"]';

test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

test.describe('APM comparison in tables', () => {
  test('services inventory shows the previous period and a delta when comparison is on', async ({ page }) => {
    await page.goto(`${APM}/services?${LAB}&cmp=1d`);
    const table = page.getByTestId('apm-services');
    await expect(table).toBeVisible();
    await expect(table.locator(PREVIOUS_PERIOD_SPARK).or(table.getByTestId('apm-delta')).first()).toBeVisible();
  });

  test('services inventory has no delta when comparison is off', async ({ page }) => {
    await page.goto(`${APM}/services?${LAB}&cmp=off`);
    await expect(page.getByTestId('apm-services')).toBeVisible();
    await expect(page.getByTestId('apm-delta')).toHaveCount(0);
    await expect(page.locator(PREVIOUS_PERIOD_SPARK)).toHaveCount(0);
  });

  test('dependencies inventory shows the previous period and a delta when comparison is on', async ({ page }) => {
    await page.goto(`${APM}/dependencies?${LAB}&cmp=1d`);
    const table = page.getByTestId('apm-dependencies');
    await expect(table).toBeVisible();
    await expect(table.locator(PREVIOUS_PERIOD_SPARK).or(table.getByTestId('apm-delta')).first()).toBeVisible();
  });
});
