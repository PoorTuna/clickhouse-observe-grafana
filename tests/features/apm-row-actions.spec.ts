import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// APM row Actions menu (backlog 13): the kebab at the end of the inventory rows. Needs the
// OpenTelemetry lab data; not run by the agent.

const APM = '/a/poortuna-clickhouse-observe-app/apm';
/** Lab data source and a live range (the plugin's default range is the fixture week, no lab data). */
const LAB = 'ds=shared_apm_traces&from=now-1h&to=now';

test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

test.describe('APM row actions', () => {
  test('create rule from a service row opens the flyout prefilled', async ({ page }) => {
    await page.goto(`${APM}/services?${LAB}`);
    await page.getByRole('button', { name: 'Actions for checkout' }).click();
    await expect(page.getByTestId('apm-row-action-open')).toBeVisible();
    await expect(page.getByTestId('apm-row-action-discover')).toBeVisible();
    await expect(page.getByTestId('apm-row-action-map')).toBeVisible();
    await expect(page.getByTestId('apm-row-action-copy')).toBeVisible();
    await page.getByTestId('apm-row-action-rule-latency').click();

    const flyout = page.getByTestId('apm-rule-flyout');
    await expect(flyout.getByRole('textbox', { name: 'Rule name' })).toHaveValue('Latency threshold | checkout');
    await expect(flyout.getByText('service.name:checkout')).toBeVisible();
    // The menu click did not follow the row's link or change the sort.
    await expect(page).toHaveURL(/\/apm\/services\?/);
  });

  test('a dependency row offers View in Discover', async ({ page }) => {
    await page.goto(`${APM}/dependencies?${LAB}`);
    await page.getByRole('button', { name: 'Actions for postgresql' }).click();
    await expect(page.getByTestId('apm-row-action-rule-latency')).toHaveCount(0);
    await page.getByTestId('apm-row-action-discover').click();
    await expect(page).toHaveURL(/\/logs\?/);
    await expect(page).toHaveURL(/postgresql/);
  });
});
