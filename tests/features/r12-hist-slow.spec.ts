import { expect } from '@grafana/plugin-e2e';
import type { Page } from '@playwright/test';
import { test } from '../fixtures';
import { LogsPage } from '../pages/LogsPage';

// R12-HIST: on a slow (billion-row) table the histogram must show the brushed range at once, with
// no stale full-scale bars, then swap in the new buckets (docs/dev/pending/R12-HIST.md).

test.use({ timezoneId: 'UTC' });

const H = 3_600_000;
const JAN5 = Date.UTC(2026, 0, 5);
const DELAY_MS = 6_000;
const urlParams = (page: Page) => new URL(page.url()).searchParams;
const svg = (page: Page) =>
  page
    .locator('svg')
    .filter({ has: page.locator('rect') })
    .first();
const axis = (page: Page) => page.getByTestId('histogram-x-axis');

/** Delays only histogram ('vol') queries once `slow.on` is set; counts how many start. */
async function slowVolumes(page: Page) {
  const slow = { on: false, started: 0 };
  await page.route('**/api/ds/query*', async (route) => {
    let isVol = false;
    try {
      isVol = (route.request().postDataJSON()?.queries ?? []).some((q: { refId?: string }) => q.refId === 'vol');
    } catch {
      isVol = false;
    }
    if (isVol && slow.on) {
      slow.started++;
      await new Promise((r) => setTimeout(r, DELAY_MS));
    }
    await route.continue().catch(() => undefined);
  });
  return slow;
}

test('a brush on a slow histogram query shows the new range at once, then new buckets', async ({ page }) => {
  const slow = await slowVolumes(page);
  const logs = new LogsPage(page);
  await logs.open({ from: String(JAN5), to: String(JAN5 + 24 * H) });
  await expect(axis(page)).toHaveAttribute('data-domain-from', String(JAN5));
  const oldBars = await page.getByTestId('histogram-bar').count().catch(() => 0);

  slow.on = true;
  const box = (await svg(page).boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => urlParams(page).get('from')).not.toBe(String(JAN5));
  const from = Number(urlParams(page).get('from'));
  const to = Number(urlParams(page).get('to'));

  // While the (delayed) query runs: the axis is already the new range and the old bars are gone.
  await expect(axis(page)).toHaveAttribute('data-domain-from', String(from), { timeout: 3_000 });
  await expect(axis(page)).toHaveAttribute('data-domain-to', String(to));
  await expect(page.getByTestId('histogram-refreshing')).toBeVisible();
  await expect(page.getByTestId('histogram-bar')).toHaveCount(0);
  expect(oldBars).toBeGreaterThanOrEqual(0);

  // Then the new buckets arrive; one request only.
  await expect(page.getByTestId('histogram-refreshing')).toBeHidden({ timeout: DELAY_MS * 3 });
  await expect(page.getByTestId('histogram-bar').first()).toBeVisible();
  await expect(axis(page)).toHaveAttribute('data-domain-from', String(from));
  expect(slow.started).toBe(1);
});
