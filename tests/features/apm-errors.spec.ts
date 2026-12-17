import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// APM Errors tab and error group page (feature 9). Needs the OTel lab datasource with the APM
// data views (shared_apm_traces) and a service that records exception span events (checkout).

const APP = '/a/poortuna-clickhouse-observe-app';
const ERRORS = `${APP}/apm/services/checkout/errors?ds=shared_apm_traces&from=now-6h&to=now`;

test.describe('APM errors', () => {
  test('lists error groups with charts and opens a group', async ({ page }) => {
    await page.goto(ERRORS);
    await expect(page.getByTestId('apm-chart-failed-rate')).toBeVisible();
    await expect(page.getByTestId('apm-chart-error-occurrences')).toBeVisible();
    await expect(page.getByTestId('apm-error-group-link').first()).toBeVisible();

    await page.getByTestId('apm-errors-search').fill('zzzz-no-such-error');
    await expect(page.getByText('No errors found')).toBeVisible();
    await page.getByTestId('apm-errors-search').fill('');

    await page.getByTestId('apm-error-group-link').first().click();
    await expect(page.getByTestId('apm-error-group')).toBeVisible();
    await expect(page.getByRole('heading', { name: /Error group/ })).toBeVisible();
    await expect(page.getByTestId('apm-error-sample')).toContainText('Exception message');
  });

  test('pages through samples with the sample URL key and links to the trace', async ({ page }) => {
    await page.goto(ERRORS);
    await page.getByTestId('apm-error-group-link').first().click();
    await expect(page.getByTestId('apm-error-pager')).toContainText('1 of');
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(page).toHaveURL(/sample=1/);
    await expect(page.getByTestId('apm-error-pager')).toContainText('2 of');
    await expect(page.getByTestId('apm-error-trace-link')).toHaveAttribute(
      'href',
      /apm\/traces\/[0-9a-f]{32}\?.*span=/
    );
    await page.getByRole('tab', { name: 'Metadata' }).click();
    await expect(page.getByTestId('apm-error-metadata')).toContainText('Resource attributes');
  });
});
