import { expect, test } from '../fixtures';

/**
 * APM Transactions tab and transaction detail (feature 3 and 8). They need the OpenTelemetry lab
 * (data views shared_apm_traces / shared_apm_logs), so they run only when APM_LAB is set.
 */
const APP = '/a/poortuna-clickhouse-observe-app/apm';
const QS = 'ds=shared_apm_traces&from=now-15m&to=now';
const SERVICE = 'frontend';

test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

test.describe('APM transactions', () => {
  test('the Transactions tab lists the groups and a name opens the detail page', async ({ page }) => {
    await page.goto(`${APP}/services/${SERVICE}/transactions?${QS}`);
    await expect(page.getByTestId('apm-transactions-tab')).toBeVisible();
    await expect(page.getByTestId('apm-chart-latency')).toBeVisible();
    await expect(page.getByTestId('apm-chart-throughput')).toBeVisible();
    await expect(page.getByTestId('apm-chart-failureRate')).toBeVisible();
    await page.getByTestId('apm-transactions-search').fill('GET');
    await page.getByRole('link', { name: 'GET', exact: true }).first().click();
    await expect(page.getByTestId('apm-transaction')).toBeVisible();
    await expect(page).toHaveURL(/txn=GET/);
  });

  test('the table sort is kept in the URL and survives a reload', async ({ page }) => {
    await page.goto(`${APP}/services/${SERVICE}/transactions?${QS}`);
    await page.getByTestId('apm-transactions').getByRole('columnheader', { name: 'Name' }).click();
    await expect(page).toHaveURL(/sortField=name/);
    await page.reload();
    await expect(page).toHaveURL(/sortField=name/);
    await expect(page.getByTestId('apm-transactions')).toBeVisible();
  });

  test('a name search with no match shows the empty state', async ({ page }) => {
    await page.goto(`${APP}/services/${SERVICE}/transactions?${QS}`);
    await page.getByTestId('apm-transactions-search').fill('zzzz-no-such-transaction');
    await expect(page.getByText('No transactions found')).toBeVisible();
  });

  test('the detail page shows a compact service map of the service', async ({ page }) => {
    await page.goto(`${APP}/services/${SERVICE}/transactions/view?${QS}&type=request&txn=GET`);
    const map = page.getByTestId('apm-transaction-map');
    await expect(map).toBeVisible();
    await expect(map.locator('.react-flow__node').first()).toBeVisible();
    await expect(map.locator('.react-flow__minimap')).toHaveCount(0);
  });

  test('the sample pager walks the samples and keeps the index in the URL', async ({ page }) => {
    await page.goto(`${APP}/services/${SERVICE}/transactions/view?${QS}&type=request&txn=GET`);
    await expect(page.getByTestId('apm-sample-counter')).toContainText('1 of');
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(page).toHaveURL(/sample=1/);
    await expect(page.getByTestId('apm-sample-counter')).toContainText('2 of');
    await page.getByRole('button', { name: 'First page' }).click();
    await expect(page).not.toHaveURL(/sample=/);
  });

  test('dragging on the latency distribution selects a range and clearing it removes it', async ({ page }) => {
    await page.goto(`${APP}/services/${SERVICE}/transactions/view?${QS}&type=request&txn=GET`);
    const chart = page.getByRole('img', { name: 'Latency distribution histogram' });
    await expect(chart).toBeVisible();
    await chart.scrollIntoViewIfNeeded();
    const box = (await chart.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.3, box.y + 60);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + 60, { steps: 5 });
    await page.mouse.up();
    await expect(page).toHaveURL(/sfrom=\d+&sto=\d+|sto=\d+&sfrom=\d+/);
    await expect(page.getByTestId('apm-distribution-selection')).toBeVisible();
    await page.getByTestId('apm-distribution-selection').click();
    await expect(page).not.toHaveURL(/sfrom=/);
  });

  test('the sample card switches between Timeline, Metadata and Logs', async ({ page }) => {
    await page.goto(`${APP}/services/${SERVICE}/transactions/view?${QS}&type=request&txn=GET`);
    await page.getByTestId('apm-trace-sample').getByRole('tab', { name: 'Metadata' }).click();
    await expect(page.getByTestId('apm-sample-metadata')).toBeVisible();
    await expect(page).toHaveURL(/stab=metadata/);
    await page.getByTestId('apm-trace-sample').getByRole('tab', { name: 'Logs' }).click();
    await expect(page).toHaveURL(/stab=logs/);
  });
  test('View full trace opens the Full trace flyout', async ({ page }) => {
    await page.goto(`${APP}/services/${SERVICE}/transactions/view?${QS}&type=request&txn=GET`);
    await page.getByTestId('apm-view-full-trace').click();
    await expect(page.getByTestId('apm-full-trace-flyout')).toBeVisible();
  });
});
