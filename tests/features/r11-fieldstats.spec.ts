import { expect } from '@grafana/plugin-e2e';
import type { Page } from '@playwright/test';
import { test } from '../fixtures';
import { LogsPage } from '../pages/LogsPage';
import { FIXTURE } from '../fixture';

// R11 item 9: Field statistics numeric distribution (nice integer bars, axes, average) and the
// per-field "Accurate distribution" (all documents, other fields stay sampled).

async function openExpanded(page: Page, field: string) {
  const logs = new LogsPage(page);
  await logs.open();
  await page.getByRole('radio', { name: 'Field statistics' }).click();
  await expect(page.getByTestId('field-stats-tab')).toBeVisible();
  await page.getByRole('button', { name: `Expand ${field}` }).click();
  return page.getByTestId(`field-stats-expanded-${field}`);
}

test('numeric field: integer bars with axes, and an Average next to min / median / max', async ({ page }) => {
  const panel = await openExpanded(page, 'SeverityNumber');
  await expect(panel).toContainText('average');
  await expect(panel).toContainText('median');
  const chart = panel.getByTestId('field-stats-histogram');
  await expect(chart).toBeVisible();
  // One bar per integer (5..17), labelled by value; the sampled values sit on 5, 9, 13 and 17.
  await expect(chart.getByLabel('9: 3496 records')).toBeVisible();
  await expect(chart.getByLabel('5: 509 records')).toBeVisible();
  await expect(chart.getByLabel('17: 229 records')).toBeVisible();
  await expect(chart.getByText('0', { exact: true })).toBeVisible(); // count axis
});

test('Accurate distribution: this field on all documents, others stay sampled; back to sample', async ({ page }) => {
  const panel = await openExpanded(page, 'SeverityNumber');
  const mode = page.getByTestId('field-stats-mode-SeverityNumber');
  await expect(mode).toContainText('Sampled: 5,000 documents');
  await page.getByRole('button', { name: 'Compute SeverityNumber on all documents' }).click();
  await expect(mode).toContainText(`Accurate: Scanned ${FIXTURE.counts.total.toLocaleString()} records`);
  await expect(page.getByTestId('field-stats-row-SeverityNumber')).toContainText(
    `${FIXTURE.counts.total.toLocaleString()} (100%)`
  );
  await expect(page.getByTestId('field-stats-row-SeverityNumber')).toContainText('all docs');
  await expect(page.getByTestId('field-stats-row-SeverityText')).toContainText('5,000 (100%)');
  await expect(panel.getByTestId('field-stats-histogram')).toBeVisible();
  await page.getByRole('button', { name: 'Back to sample for SeverityNumber' }).click();
  await expect(mode).toContainText('Sampled: 5,000 documents');
  await expect(page.getByTestId('field-stats-row-SeverityNumber')).not.toContainText('all docs');
});
