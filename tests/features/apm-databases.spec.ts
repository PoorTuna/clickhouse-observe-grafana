import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// APM Databases tab: the queries list and a query's detail page.
// Needs the OpenTelemetry lab data (docs/dev/pending/APM-DATABASES.md); not run by the agent.

const APM = '/a/poortuna-clickhouse-observe-app/apm';
/** Lab data source and a live range (the plugin's default range is the fixture week, no lab data). */
const LAB = 'ds=shared_apm_traces&from=now-1h&to=now';

test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

test.describe('APM databases', () => {
  test('the tab lists queries by total time and opens one', async ({ page }) => {
    await page.goto(`${APM}/databases?${LAB}`);
    await expect(page.getByTestId('apm-databases')).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Total time' })).toBeVisible();
    await page.getByTestId('apm-databases').getByRole('link').first().click();
    await expect(page).toHaveURL(/databases\/query\?.*dbq=\d+.*dbsys=/);
    await expect(page.getByTestId('apm-database-query')).toBeVisible();
    await expect(page.getByTestId('apm-db-chart-latency')).toBeVisible();
    await expect(page.getByTestId('apm-db-services')).toBeVisible();
    await expect(page.getByTestId('apm-db-transactions')).toBeVisible();
  });

  test('sort and system filter are URL state', async ({ page }) => {
    await page.goto(`${APM}/databases?${LAB}`);
    await page.getByLabel('Most frequent').check({ force: true });
    await expect(page).toHaveURL(/dbsort=calls/);
  });

  test('a query without an id goes back to the list', async ({ page }) => {
    await page.goto(`${APM}/databases/query?${LAB}`);
    await expect(page.getByTestId('apm-databases')).toBeVisible();
  });

  test('a slow run links to its trace on the span', async ({ page }) => {
    await page.goto(`${APM}/databases?${LAB}`);
    await page.getByTestId('apm-databases').getByRole('link').first().click();
    await page.getByTestId('apm-db-samples').getByRole('link').first().click();
    await expect(page).toHaveURL(/traces\/[0-9a-f]+\?.*span=/);
  });
});
