import type { Page } from '@playwright/test';
import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';
import { LogsPage } from '../pages/LogsPage';
import { FIXTURE } from '../fixture';

// R12-FLICK: with slow responses (as on a billion-row table) add field, sort and filter keep the
// grid, histogram and field sidebar mounted and showing the previous content; adding a field does
// not re-run the grid query.

const DELAY_MS = Number(process.env.FLICK_DELAY_MS ?? 3000);

interface Sent { refIds: string[]; sql: string[] }

/** Delays every /api/ds/query response and records what each request asks for. */
async function slowQueries(page: Page): Promise<Sent[]> {
  const sent: Sent[] = [];
  await page.route('**/api/ds/query*', async (route) => {
    try {
      const body = JSON.parse(route.request().postData() ?? '{}');
      const qs = (body.queries ?? []) as Array<{ refId?: string; rawSql?: string }>;
      sent.push({ refIds: qs.map((q) => q.refId ?? ''), sql: qs.map((q) => q.rawSql ?? '') });
    } catch {
      /* not JSON */
    }
    await new Promise((r) => setTimeout(r, DELAY_MS));
    await route.continue();
  });
  return sent;
}

/** Page-side recorder: notes every moment the grid, histogram or sidebar looks unmounted/empty. */
async function installWatch(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    const grid0 = document.querySelector('[role=grid]');
    const hist0 = document.querySelector('[data-testid=histogram-y-axis]');
    const avail0 = document.querySelector('section[aria-label="Available fields"]');
    w.__flick = { events: [] as string[] };
    const t0 = performance.now();
    const note = (s: string) => {
      if (!w.__flick.events.some((e: string) => e.startsWith(s))) {
        w.__flick.events.push(`${s} @${Math.round(performance.now() - t0)}ms`);
      }
    };
    const rows0 = () => document.querySelectorAll('.field-item-row').length;
    const fieldRows0 = rows0();
    const scroller = (() => {
      let n: Element | null = grid0;
      while (n && n !== document.body) {
        const o = getComputedStyle(n).overflowY;
        if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight) { return n; }
        n = n.parentElement;
      }
      return null;
    })();
    if (scroller) { scroller.scrollTop = 200; }
    const scroll0 = scroller ? scroller.scrollTop : 0;
    const widths0 = Array.from(document.querySelectorAll('thead th')).map((t) => Math.round(t.getBoundingClientRect().width));
    w.__flick.scroller = Boolean(scroller);
    const check = () => {
      if (rows0() < fieldRows0 - 3) { note('sidebar field list shrank ' + rows0() + '/' + fieldRows0); }
      if (scroller && Math.abs(scroller.scrollTop - scroll0) > 2) { note('scroll reset ' + scroller.scrollTop); }
      const cap = Array.from(document.querySelectorAll('*')).some((e) => e.children.length === 0 && /[\d,]+ rows \(count\)/.test(e.textContent ?? ''));
      if (!cap) { note('row count caption missing'); }
      const sk = document.querySelector('[class*="skeleton" i], [data-testid*="skeleton" i]');
      if (sk) { note('skeleton ' + (sk.getAttribute('data-testid') ?? sk.className)); }
      const widths = Array.from(document.querySelectorAll('thead th')).map((t) => Math.round(t.getBoundingClientRect().width));
      if (widths.length === widths0.length && widths.some((x, i) => Math.abs(x - widths0[i]) > 3)) { note('column widths changed ' + widths0.join(',') + ' -> ' + widths.join(',')); }
      const grid = document.querySelector('[role=grid]');
      if (!grid) { note('grid missing'); }
      else if (grid !== grid0) { note('grid remounted'); }
      else if (grid.querySelectorAll('tbody tr').length < 1) { note('grid empty ' + JSON.stringify(grid.textContent!.slice(0, 80)) + grid.querySelectorAll('tr').length); }
      const hist = document.querySelector('[data-testid=histogram-y-axis]');
      if (!hist) { note('histogram missing'); } else if (hist !== hist0) { note('histogram remounted'); }
      const avail = document.querySelector('section[aria-label="Available fields"]');
      if (!avail) { note('sidebar missing regions=' + Array.from(document.querySelectorAll('[role=region]')).map((r) => r.getAttribute('aria-label')).join('|') + ' fieldrows=' + document.querySelectorAll('.field-item-row').length); } else if (avail !== avail0) { note('sidebar remounted'); }
      if (document.body.innerText.includes('Running query')) { note('Running query placeholder'); }
      if (document.querySelector('[data-testid=results-pane] [aria-busy=true], .spinner, [data-testid="Spinner"]')) {
        note('spinner');
      }
    };
    new MutationObserver(check).observe(document.body, { childList: true, subtree: true });
  });
}

async function events(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as any).__flick.events);
}

const isGrid = (s: Sent) => s.refIds.includes('logs');

async function settle(page: Page) {
  await page.waitForTimeout(400);
  await expect(page.getByTestId('results-pane')).toHaveAttribute('data-refreshing', 'false', { timeout: 30000 });
  await page.waitForTimeout(500);
}

test.describe('slow queries keep Discover mounted', () => {
  test.setTimeout(120000);

  async function setup(page: Page) {
    const logs = new LogsPage(page);
    await logs.open();
    await expect(logs.grid.getByRole('row').nth(1)).toBeVisible();
    await expect(page.getByTestId('histogram-y-axis')).toBeVisible();
    await logs.expectRowCount(FIXTURE.counts.total);
    await settle(page);
    const sent = await slowQueries(page);
    await installWatch(page);
    return { logs, sent };
  }

  test('add field: no remount, no empty grid, no full grid query', async ({ page }) => {
    const { logs, sent } = await setup(page);
    const before = await logs.grid.getByRole('row').count();
    await page.getByRole('region', { name: 'Available fields' }).getByTitle('TraceId', { exact: true }).hover();
    await page.getByRole('button', { name: 'Add TraceId as column' }).click();
    await expect(logs.grid.getByRole('columnheader', { name: /TraceId/ })).toBeVisible();
    await settle(page);
    expect(await events(page)).toEqual([]);
    expect(await logs.grid.getByRole('row').count()).toBe(before);
    // Only the new column is fetched, by row id; the search itself does not run again.
    expect(sent.filter(isGrid)).toEqual([]);
    expect(sent.map((s) => s.refIds)).toEqual([['cols']]);
    expect(sent[0].sql[0]).toContain('_part_offset IN');
    expect(sent[0].sql[0]).not.toContain('ORDER BY');
    await expect(logs.grid.locator('tbody tr').first().locator('td').last()).not.toHaveText('');
  });

  test('sort: no remount, no empty grid', async ({ page }) => {
    const { logs, sent } = await setup(page);
    await logs.grid.getByRole('button', { name: /^Level/ }).click();
    await page.getByRole('menu', { name: 'Column actions: Level' }).getByRole('menuitem', { name: 'Sort ascending' }).click();
    await expect(logs.grid.getByRole('columnheader', { name: /Level/ })).toHaveAttribute('aria-sort', 'ascending');
    // Previous order stays while the slow query runs, then the new order arrives.
    await expect(logs.grid.locator('td[data-cell="0:1"]')).toHaveText('INFO');
    await expect(logs.grid.locator('td[data-cell="0:1"]')).toHaveText('DEBUG', { timeout: 30000 });
    await settle(page);
    // The sorted header gains an arrow, which can widen that one column a few px: not a flash.
    expect((await events(page)).filter((e) => !e.startsWith('column widths changed'))).toEqual([]);
    expect(sent.map((s) => s.refIds)).toEqual([['logs']]);
  });

  test('filter: no remount, no empty grid', async ({ page }) => {
    const { logs, sent } = await setup(page);
    await page.getByTitle('ServiceName', { exact: true }).click();
    await page.getByRole('button', { name: /^Filter for ServiceName: / }).first().click();
    await expect(logs.filterBar.getByRole('button', { name: /^Filter actions: / })).toHaveCount(1);
    await settle(page);
    expect(await events(page)).toEqual([]);
  });
});
