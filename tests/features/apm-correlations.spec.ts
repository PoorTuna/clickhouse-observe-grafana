import { expect, test } from '../fixtures';

/**
 * APM correlation tabs of the transaction detail (feature 19, APM-CORR-01 / APM-LIC-06/07). They
 * need the OpenTelemetry lab (payment failures flag on), so they run only when APM_LAB is set.
 */
const APP = '/a/poortuna-clickhouse-observe-app/apm';
const QS = 'ds=shared_apm_traces&from=now-1h&to=now&type=request';
const PAYMENT = `${APP}/services/payment/transactions/view?${QS}&txn=${encodeURIComponent('grpc.oteldemo.PaymentService/Charge')}`;

test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

test.describe('APM correlations', () => {
  test('latency correlations show the chart, the progress and a results table or the empty state', async ({ page }) => {
    await page.goto(`${PAYMENT}&dtab=latency`);
    await expect(page.getByTestId('apm-correlations-latency')).toBeVisible();
    await expect(page.getByTestId('apm-correlations-progress')).toContainText('Progress: 100%', { timeout: 30_000 });
    await expect(page.getByTestId('apm-correlations-latency').getByRole('button', { name: 'Refresh' })).toBeVisible();
    await expect(page.getByTestId('apm-correlation-chart')).toBeVisible();
  });

  test('failed transaction correlations surface the payment failure fields and overlay a row', async ({ page }) => {
    await page.goto(`${PAYMENT}&dtab=failed`);
    await expect(page.getByTestId('apm-correlations-progress')).toContainText('Progress: 100%', { timeout: 30_000 });
    await expect(page.getByRole('cell', { name: 'error.type' })).toBeVisible();
    await page.getByRole('cell', { name: 'error.type' }).hover();
    await expect(page.getByTestId('apm-correlation-overlay-label')).toContainText('error.type');
    await page.getByLabel('Advanced statistics').check({ force: true });
    await expect(page.getByRole('columnheader', { name: 'Failure %' })).toBeVisible();
  });

  test('Filter adds the value to the search and returns to the trace samples', async ({ page }) => {
    await page.goto(`${PAYMENT}&dtab=failed`);
    await expect(page.getByTestId('apm-correlations-progress')).toContainText('Progress: 100%', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Filter', exact: true }).first().click();
    await expect(page).toHaveURL(/filters=/);
    await expect(page).not.toHaveURL(/dtab=/);
  });

  test('a group without failures shows No significant correlations', async ({ page }) => {
    await page.goto(`${APP}/services/payment/transactions/view?${QS}&txn=${encodeURIComponent('grpc.health.v1.Health/Check')}&dtab=failed`);
    await expect(page.getByTestId('apm-correlations-empty')).toBeVisible({ timeout: 30_000 });
  });

  test('the field values popover lists the top values', async ({ page }) => {
    await page.goto(`${PAYMENT}&dtab=failed`);
    await expect(page.getByTestId('apm-correlations-progress')).toContainText('Progress: 100%', { timeout: 30_000 });
    await page.getByTestId('apm-correlation-field-values').first().click();
    await expect(page.getByText('Top values')).toBeVisible();
  });
});
