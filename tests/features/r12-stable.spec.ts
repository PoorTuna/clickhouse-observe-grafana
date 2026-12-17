import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';
import { LogsPage } from '../pages/LogsPage';

// R12-STABLE: re-running the list query (column add/remove, sort) keeps the grid, histogram and
// sidebar mounted; no full-pane "Running query" spinner replaces them.

test('adding a column and changing sort keep the grid mounted', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  const firstRow = logs.grid.getByRole('row').nth(1);
  await expect(firstRow).toBeVisible();
  const handle = await firstRow.elementHandle();
  const histogram = page.getByTestId('histogram-y-axis');
  await expect(histogram).toBeVisible();
  const histHandle = await histogram.elementHandle();

  // Watch for the blocking placeholder at any moment during the interactions.
  await page.evaluate(() => {
    (window as any).__sawSpinner = false;
    new MutationObserver(() => {
      if (document.body.innerText.includes('Running query')) {
        (window as any).__sawSpinner = true;
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });

  const available = page.getByRole('region', { name: 'Available fields' });
  await available.getByTitle('TraceId', { exact: true }).hover();
  await page.getByRole('button', { name: 'Add TraceId as column' }).click();
  await expect(page.getByRole('region', { name: 'Selected fields' }).getByTitle('TraceId', { exact: true })).toBeVisible();
  await expect(logs.grid.getByRole('columnheader', { name: /TraceId/ })).toBeVisible();

  await logs.grid.getByRole('columnheader', { name: /\bTime$/ }).first().click();
  await expect(page.getByTestId('results-pane')).toHaveAttribute('data-refreshing', 'false');

  expect(await handle!.evaluate((n) => n.isConnected)).toBe(true);
  expect(await histHandle!.evaluate((n) => n.isConnected)).toBe(true);
  expect(await page.evaluate(() => (window as any).__sawSpinner)).toBe(false);
});
