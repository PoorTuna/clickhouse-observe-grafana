import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// APM inventories: services name search (URL key `sq`) and help popover; dependencies sort in the URL.
// Needs the OpenTelemetry lab data; not run by the agent.

const APM = '/a/poortuna-clickhouse-observe-app/apm';
const LAB = 'ds=shared_apm_traces&from=now-1h&to=now';

test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

test.describe('APM inventory UI', () => {
  test('services name search filters rows and lives in the URL', async ({ page }) => {
    await page.goto(`${APM}/services?${LAB}`);
    await expect(page.getByTestId('apm-services')).toBeVisible();
    await page.getByTestId('apm-services-search').fill('zzz-no-such-service');
    await expect(page.getByTestId('apm-services-no-match')).toBeVisible();
    await expect(page).toHaveURL(/sq=zzz-no-such-service/);
  });

  test('services help popover opens', async ({ page }) => {
    await page.goto(`${APM}/services?${LAB}`);
    await page.getByTestId('apm-services-help-link').click();
    await expect(page.getByTestId('apm-services-help')).toContainText('Failed transaction rate');
  });
  test('dependencies sort lives in the URL', async ({ page }) => {
    await page.goto(`${APM}/dependencies?${LAB}`);
    await expect(page.getByTestId('apm-dependencies')).toBeVisible();
    await page.getByTestId('apm-dependencies').getByRole('button', { name: 'Latency (avg.)' }).click();
    await expect(page).toHaveURL(/sortField=latencyMs/);
  });
});
