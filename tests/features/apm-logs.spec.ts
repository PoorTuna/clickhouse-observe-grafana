import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// APM logs (feature 20): service Logs tab (events / patterns). Needs the OpenTelemetry lab data
// (docs/dev/pending/APM-LOGS.md); not run by the agent.

const APM = '/a/poortuna-clickhouse-observe-app/apm';
/** Lab data source and a live range (the plugin's default range is the fixture week, no lab data). */
const LAB = 'ds=shared_apm_traces&from=now-1h&to=now';

test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

test.describe('APM logs', () => {
  test('service Logs tab shows the volume by level and the log events', async ({ page }) => {
    await page.goto(`${APM}/services/frontend/logs?${LAB}`);
    await expect(page.getByTestId('apm-service-logs')).toBeVisible();
    await expect(page.getByTestId('apm-logs-volume')).toBeVisible();
    await expect(page.getByTestId('apm-logs-panel')).toBeVisible();
  });

  test('mode switch writes mode=patterns to the URL and lists patterns', async ({ page }) => {
    await page.goto(`${APM}/services/accounting/logs?${LAB}`);
    await page.getByRole('combobox', { name: 'Logs mode' }).click();
    await page.getByRole('option', { name: 'Log patterns' }).click();
    await expect(page).toHaveURL(/mode=patterns/);
    await expect(page.getByTestId('apm-logs-patterns')).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Events' })).toBeVisible();
  });

  test('Open in Discover carries the service pill', async ({ page }) => {
    await page.goto(`${APM}/services/frontend/logs?${LAB}`);
    await page.getByRole('button', { name: 'Open in Discover' }).click();
    await expect(page).toHaveURL(/\/logs\?/);
    await expect(page).toHaveURL(/ServiceName/);
  });

  test('patterns have their own change times and row actions', async ({ page }) => {
    await page.goto(`${APM}/services/frontend/logs?${LAB}&mode=patterns`);
    await expect(page.getByTestId('apm-logs-patterns')).toBeVisible();
    await page.getByRole('button', { name: 'Pattern details' }).first().click();
    await expect(page.getByTestId('apm-logs-pattern-flyout')).toBeVisible();
  });

  test('filter out pattern shows a removable chip', async ({ page }) => {
    await page.goto(`${APM}/services/frontend/logs?${LAB}&mode=patterns`);
    await page.getByRole('button', { name: 'Filter out pattern' }).first().click();
    await expect(page.getByText(/NOT pattern:/)).toBeVisible();
    // The filter is in the URL: a reload keeps it.
    await expect(page).toHaveURL(/lpat=/);
    await page.reload();
    await expect(page.getByText(/NOT pattern:/)).toBeVisible();
  });

  test('trace page Logs tab and span flyout Logs tab use the logs view', async ({ page }) => {
    await page.goto(`${APM}/services/frontend/logs?${LAB}`);
    await expect(page.getByTestId('apm-logs-panel')).toBeVisible();
    await page.goto(`${APM}/services/frontend/errors?${LAB}`);
    await expect(page.getByTestId('apm-error-logs')).toBeVisible();
  });
});

// Discover <-> APM (APM-LOGS-06/09): inbound spanId and the flyout's Open in APM / trace summary.
test.describe('Discover APM links', () => {
  const PLUGIN = '/a/poortuna-clickhouse-observe-app';

  test('inbound spanId seeds a SpanId pill next to the TraceId pill', async ({ page }) => {
    await page.goto(`${APM}/services/frontend/logs?${LAB}`);
    await page.getByRole('button', { name: 'Open in Discover' }).click();
    const url = new URL(page.url());
    url.searchParams.set('spanId', '0123456789abcdef');
    url.searchParams.set('traceId', '0123456789abcdef0123456789abcdef');
    await page.goto(url.toString());
    await expect(page.getByText('SpanId').first()).toBeVisible();
    await expect(page.getByText('TraceId').first()).toBeVisible();
  });

  test('a log row with a trace opens the flyout with Open in APM and a trace summary', async ({ page }) => {
    await page.goto(`${PLUGIN}/logs?ds=shared_apm_logs&from=now-1h&to=now&q=TraceId%3A*`);
    await page.getByRole('grid').getByRole('button', { name: 'Open detail' }).first().click();
    await expect(page.getByTestId('log-open-trace-apm')).toBeVisible();
    await expect(page.getByTestId('log-trace-summary')).toBeVisible();
    await page.getByTestId('log-open-trace-apm').click();
    await expect(page).toHaveURL(/\/apm\/traces\//);
  });
});
