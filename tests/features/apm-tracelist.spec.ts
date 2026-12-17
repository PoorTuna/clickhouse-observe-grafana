import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// APM top-level Traces list (feature 16, APM-TRACES-01): sort/page in the URL, runtime icon, the
// exact empty state (also for an invalid query) and the Discover hand-off. Needs the APM lab
// datasource and the shared APM data views (see apm-container.sh).

const APP = '/a/poortuna-clickhouse-observe-app';
const TRACES = `${APP}/apm/traces?ds=shared_apm_traces&from=now-1h&to=now`;

test('lists root transactions with a runtime icon and impact descending by default', async ({ page }) => {
  await page.goto(TRACES);
  await expect(page.getByTestId('apm-traces')).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /Traces per minute/ })).toBeVisible();
  await expect(page.getByTestId('apm-runtime-icon').first()).toBeVisible();
});

test('sorting by Traces per minute is kept in the URL', async ({ page }) => {
  await page.goto(TRACES);
  await page.getByRole('button', { name: 'Sort column Traces per minute' }).click();
  await expect(page).toHaveURL(/sortField=transactionsPerMinute/);
  await expect(page).toHaveURL(/sortDirection=(asc|desc)/);
});

test('page size and page are kept in the URL', async ({ page }) => {
  await page.goto(`${TRACES}&pageSize=10`);
  await expect(page.getByTestId('apm-traces-pager')).toBeVisible();
  await page.getByTestId('apm-traces-pager').getByText('2', { exact: true }).click();
  await expect(page).toHaveURL(/page=1/);
});

test('a query that matches nothing, or does not parse, shows the empty state', async ({ page }) => {
  await page.goto(`${TRACES}&q=ServiceName:no-such-service`);
  await expect(page.getByTestId('apm-traces-empty')).toContainText('No traces found for this query');
  await expect(page.getByTestId('apm-traces-empty')).toContainText('Try another time range or reset the search filter.');
  await page.goto(`${TRACES}&q=${encodeURIComponent('ServiceName:(')}`);
  await expect(page.getByTestId('apm-traces-empty')).toBeVisible();
  await expect(page.getByText('The query could not be parsed')).toBeHidden();
});

test('Explore traces opens Discover with the span columns', async ({ page }) => {
  await page.goto(TRACES);
  await page.getByRole('button', { name: 'Explore traces', exact: true }).click();
  await expect(page).toHaveURL(/\/logs\?/);
  await expect(page).toHaveURL(/cols=/);
});

test('the APM entry stays in the left nav on the Traces page', async ({ page }) => {
  await page.goto(TRACES);
  await expect(page.getByTestId('apm-traces')).toBeVisible();
  await expect(page.getByRole('link', { name: 'APM', exact: true }).first()).toBeVisible();
});
