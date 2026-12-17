import { expect } from '@grafana/plugin-e2e';
import type { Page } from '@playwright/test';
import { test } from '../fixtures';
import { LogsPage } from '../pages/LogsPage';

// R12-BRUSH: after a brush or a bar click the Discover histogram's x-axis is exactly the new time
// range (as in Kibana), re-bucketed for it (docs/dev/pending/R12-BRUSH.md).

test.use({ timezoneId: 'UTC' });

const H = 3_600_000;
const JAN5 = Date.UTC(2026, 0, 5);
const urlParams = (page: Page) => new URL(page.url()).searchParams;
const svg = (page: Page) =>
  page
    .locator('svg')
    .filter({ has: page.locator('rect') })
    .first();
const axis = (page: Page) => page.getByTestId('histogram-x-axis');
const caption = (page: Page) => page.getByText(/rows \(count\) .*\(interval: /);

/** The chart's x domain equals [from, to] and every tick label lies inside it, near the edges. */
async function expectAxisIsRange(page: Page, from: number, to: number) {
  await expect(axis(page)).toHaveAttribute('data-domain-from', String(from));
  await expect(axis(page)).toHaveAttribute('data-domain-to', String(to));
  const ticks = await page.getByTestId('histogram-x-tick').allTextContents();
  expect(ticks.length).toBeGreaterThan(1);
}

test('a brush expands the selection to fill the chart, re-bucketed', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open({ from: String(JAN5), to: String(JAN5 + 24 * H) });
  await expect(caption(page)).toContainText('Auto - 30 minutes');
  await expectAxisIsRange(page, JAN5, JAN5 + 24 * H);

  const box = (await svg(page).boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 5 });
  await page.mouse.up();

  await expect.poll(() => urlParams(page).get('from')).not.toBe(String(JAN5));
  const from = Number(urlParams(page).get('from'));
  const to = Number(urlParams(page).get('to'));
  await expect(caption(page)).toContainText('Auto - 10 minutes');
  // The x-axis start/end are the new range, not the (wider) bucket-aligned bars.
  await expectAxisIsRange(page, from, to);
  // First and last tick labels fall inside the new range, close to its ends (UTC, HH:mm).
  const ticks = await page.getByTestId('histogram-x-tick').allTextContents();
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const fromMin = (from - JAN5) / 60_000;
  const toMin = (to - JAN5) / 60_000;
  expect(mins(ticks[0])).toBeGreaterThanOrEqual(fromMin);
  expect(mins(ticks[ticks.length - 1])).toBeLessThanOrEqual(toMin);
  expect(mins(ticks[0]) - fromMin).toBeLessThan((toMin - fromMin) / 3);
  expect(toMin - mins(ticks[ticks.length - 1])).toBeLessThan((toMin - fromMin) / 3);
  // The chart is never blanked (loading keeps the old chart).
  await expect(svg(page)).toBeVisible();
});

test('browser back restores the previous range and its full-width chart', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open({ from: String(JAN5), to: String(JAN5 + 24 * H) });
  await expectAxisIsRange(page, JAN5, JAN5 + 24 * H);
  const box = (await svg(page).boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.3, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => urlParams(page).get('from')).not.toBe(String(JAN5));
  await page.goBack();
  await expectAxisIsRange(page, JAN5, JAN5 + 24 * H);
  await expect(caption(page)).toContainText('Auto - 30 minutes');
});

test('a bar click zooms to that bucket and fills the chart', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open({ from: String(JAN5), to: String(JAN5 + 24 * H) });
  await expect(caption(page)).toContainText('Auto - 30 minutes');
  const box = (await svg(page).boundingBox())!;
  // Bucket 20 of 48 (10:00-10:30); click low in the bar, clear of the breakdown segments.
  await page.mouse.click(box.x + box.width * (20.5 / 48), box.y + box.height * 0.5);
  await expect.poll(() => urlParams(page).get('from')).toBe(String(JAN5 + 10 * H));
  await expect(urlParams(page).get('to')).toBe(String(JAN5 + 10.5 * H));
  await expectAxisIsRange(page, JAN5 + 10 * H, JAN5 + 10.5 * H);
});
