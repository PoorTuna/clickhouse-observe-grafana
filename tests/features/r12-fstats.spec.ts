import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';
import { LogsPage } from '../pages/LogsPage';
import { FIXTURE } from '../fixture';

// R12-FSTATS: the field-stats sample is drawn across the whole time range (not the newest rows),
// date fields are counted exactly, and a near-unique field gets a high-cardinality hint.

test('popover footer says the sample spans the time range', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  await page.getByTitle('SeverityText', { exact: true }).click();
  await expect(page.getByText('Calculated from 5,000 sample records across the time range.')).toBeVisible();
});

test('Field statistics footer says the sample spans the time range', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  await page.getByRole('radio', { name: 'Field statistics' }).click();
  await expect(page.getByText(/Calculated from 5,000 sample records across the time range/)).toBeVisible();
  await expect(page.getByText(/the most recent documents/)).toHaveCount(0);
});

test('date field: exact count over all records, no sampling', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  await page.getByTitle('Timestamp', { exact: true }).click();
  const exact = page.getByTestId('time-field-exact');
  await expect(exact).toBeVisible();
  await expect(exact).toContainText(`Calculated from ${FIXTURE.counts.total.toLocaleString('en-US')} records.`);
  await expect(exact).not.toContainText('sample');
  await expect(exact).toContainText('earliest 2026-01-01');
});

test('high-cardinality field: hint instead of meaningful percentages', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  await page.getByTitle('TraceId', { exact: true }).click();
  await expect(page.getByTestId('high-cardinality-hint')).toContainText('High cardinality');
  // A categorical field has no hint.
  await page.keyboard.press('Escape');
  await page.getByTitle('SeverityText', { exact: true }).click();
  await expect(page.getByTestId('high-cardinality-hint')).toHaveCount(0);
});
