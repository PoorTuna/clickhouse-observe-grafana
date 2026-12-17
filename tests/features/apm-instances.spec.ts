import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// APM instances (feature 14) and deployment markers (feature 18) on the service overview.
// Needs the OpenTelemetry lab data (docs/dev/pending/APM-INSTANCES.md); not run by the agent.

const APM = '/a/poortuna-clickhouse-observe-app/apm';
/** Lab data source and a live range (the plugin's default range is the fixture week, no lab data). */
const LAB = 'ds=shared_apm_traces&from=now-1h&to=now';

test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

test.describe('APM instances', () => {
  test('overview lists the instances with a bubble chart and expandable details', async ({ page }) => {
    await page.goto(`${APM}/services/ad/overview?${LAB}`);
    const panel = page.getByTestId('apm-instances');
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'Instances latency distribution' })).toBeVisible();
    await expect(panel.getByRole('heading', { name: /Top \d+ instances?/ })).toBeVisible();
    await expect(panel.getByRole('columnheader', { name: 'CPU usage (avg.)' })).toBeVisible();
    await panel.getByRole('button', { name: /expand/i }).first().click();
    await expect(page.getByTestId('apm-instance-details')).toContainText('service.version');
  });

  test('Filter overview by instance adds a filter pill', async ({ page }) => {
    await page.goto(`${APM}/services/ad/overview?${LAB}`);
    await page.getByTestId('apm-instances-table').getByRole('button', { name: 'Filter overview by instance' }).first().click();
    await expect(page).toHaveURL(/filters=/);
  });
});

test.describe('APM deployment markers', () => {
  test('a single version draws no markers', async ({ page }) => {
    await page.goto(`${APM}/services/ad/overview?${LAB}`);
    await expect(page.getByTestId('apm-chart-latency')).toBeVisible();
    await expect(page.getByTestId('lens-annotation')).toHaveCount(0);
  });
});
