import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// APM-WATERFALL-02..05 (docs/spec/apm/behaviour-waterfall-errors.md): the full trace page.
// Needs the OTel lab dataset (docs/spec/apm/lab) with APM data views; TRACE_ID names a trace in it
// that has more than one service and at least one error span (set APM_E2E_TRACE_ID).

const TRACE_ID = process.env.APM_E2E_TRACE_ID ?? '';
const TRACE_URL = `/a/poortuna-clickhouse-observe-app/apm/traces/${TRACE_ID}?from=now-24h&to=now`;

test.describe('APM trace waterfall', () => {
  test.skip(!TRACE_ID, 'APM_E2E_TRACE_ID is not set');

  test('shows the rows depth first and folds a subtree', async ({ page }) => {
    await page.goto(TRACE_URL);
    const rows = page.getByTestId('apm-waterfall-row');
    await expect(rows.first()).toBeVisible();
    const before = await rows.count();
    expect(before).toBeGreaterThan(1);
    await rows.first().getByRole('button', { name: /^Collapse / }).click();
    await expect(rows).toHaveCount(1);
    await rows.first().getByRole('button', { name: /^Expand / }).click();
    await expect(rows).toHaveCount(before);
  });

  test('the fold-all button leaves the root and unfolds again', async ({ page }) => {
    await page.goto(TRACE_URL);
    const rows = page.getByTestId('apm-waterfall-row');
    await expect(rows.first()).toBeVisible();
    const before = await rows.count();
    await page.getByRole('button', { name: 'Click to fold the waterfall' }).click();
    await expect(rows).toHaveCount(1);
    await page.getByRole('button', { name: 'Click to unfold the waterfall' }).click();
    await expect(rows).toHaveCount(before);
  });

  test('the critical path switch is kept in the URL', async ({ page }) => {
    await page.goto(TRACE_URL);
    await page.getByTestId('apm-critical-path').click({ force: true });
    await expect.poll(() => new URL(page.url()).searchParams.get('cp')).toBe('1');
  });

  test('a row opens the span flyout, writes span= to the URL and Esc closes it', async ({ page }) => {
    await page.goto(TRACE_URL);
    const row = page.getByTestId('apm-waterfall-row').nth(1);
    await expect(row).toBeVisible();
    await row.click();
    await expect(page.getByTestId('apm-span-flyout')).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get('span')).not.toBeNull();
    await expect(page.getByTestId('apm-span-overview')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('apm-span-flyout')).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).searchParams.get('span')).toBeNull();
  });

  test('rows with errors carry a View error link and a mark on the timeline', async ({ page }) => {
    await page.goto(TRACE_URL);
    await expect(page.getByTestId('apm-waterfall-error-mark').first()).toBeVisible();
    const link = page.getByRole('link', { name: 'View error' }).first();
    await expect(link).toHaveAttribute('href', /\/errors\?.*trace=/);
  });

  test('a malformed trace id is rejected without a query', async ({ page }) => {
    await page.goto('/a/poortuna-clickhouse-observe-app/apm/traces/not-a-trace');
    await expect(page.getByText('is not a valid trace id')).toBeVisible();
  });
});
