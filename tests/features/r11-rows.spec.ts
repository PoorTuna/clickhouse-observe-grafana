import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';
import { LogsPage, NO_DOCUMENT_COLS } from '../pages/LogsPage';
import { FIXTURE } from '../fixture';

// R11 items 1 and 11 (Discover): the Expand-row control stays reachable at a narrow width, and the
// document panel shows the grid's values at once while the rest of the row loads.

test('the expand-row button stays visible and clickable at a narrow width, even scrolled sideways', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 800 });
  const logs = new LogsPage(page);
  await logs.open();
  await logs.expectRowCount(FIXTURE.counts.total);
  // Scroll the grid as far right as it goes: the leading expand column must stay pinned.
  await logs.grid.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  const btn = logs.grid.getByRole('button', { name: 'Open detail' }).first();
  await expect(btn).toBeVisible();
  const box = (await btn.boundingBox())!;
  const gridBox = (await logs.grid.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(gridBox.x);
  // Nothing (sidebar, flyout, scrolled cell) paints over the button.
  const topIsButton = await btn.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return el === hit || el.contains(hit);
  });
  expect(topIsButton).toBe(true);
  await btn.click();
  await expect(page.getByTestId('doc-field-row').first()).toBeVisible();
});

test('the document panel never shows the old blocking spinner for a slow row fetch', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open({ cols: NO_DOCUMENT_COLS });
  await logs.expectRowCount(FIXTURE.counts.total);
  // Hold back the single-row query so the pending state is observable.
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  await page.route('**/api/ds/query**', async (route) => {
    if ((route.request().postData() ?? '').includes('detail-row')) {
      await gate;
    }
    await route.continue();
  });
  await logs.grid.getByRole('button', { name: 'Open detail' }).first().click();
  await expect(page.getByTestId('doc-fields-pending')).toBeVisible();
  await expect(page.getByTestId('doc-field-row').first()).toBeVisible();
  await expect(page.getByText('Loading all fields…')).toHaveCount(0);
  release();
  await expect(page.getByTestId('doc-fields-pending')).toBeHidden();
});
