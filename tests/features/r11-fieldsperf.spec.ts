import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';
import { LogsPage } from '../pages/LogsPage';
import { FIXTURE } from '../fixture';

// R11-FIELDSPERF: the field list is usable before the slow whole-table JSON path list lands (shown
// by a "Loading more fields…" hint), and a JSON path typed into a query works without being listed.

test('fields are usable while the full JSON path list is still loading, then the hint goes', async ({ page }) => {
  await page.route('**/api/ds/query**', async (route) => {
    const body = route.request().postData() ?? '';
    if (body.includes('distinctJSONPaths(') && !body.includes('distinctJSONPathsAndTypes')) {
      await new Promise((r) => setTimeout(r, 6000));
    }
    await route.continue();
  });
  const logs = new LogsPage(page);
  await logs.open();
  await logs.expectRowCount(FIXTURE.counts.total);
  const available = page.getByRole('region', { name: 'Available fields' });
  await page.getByRole('textbox', { name: 'Search field names' }).fill('Payload');
  await expect(available.getByTitle('Payload.user.id', { exact: true })).toBeVisible();
  await expect(page.getByTestId('fields-loading-more')).toBeVisible();
  await expect(page.getByTestId('fields-loading-more')).toBeHidden({ timeout: 20_000 });
  await expect(available.getByTitle('Payload.user.id', { exact: true })).toBeVisible();
});

test('a JSON path that is not listed still works in a query', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open({ q: 'Payload.not.listed : x' });
  await logs.expectRowCount(0);
  await expect(page.getByText(/Unknown|Missing columns|identifier/i)).toHaveCount(0);
});
