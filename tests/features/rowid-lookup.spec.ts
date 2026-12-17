import { expect } from '@grafana/plugin-e2e';
import type { Page } from '@playwright/test';
import { test } from '../fixtures';
import { LogsPage, NO_DOCUMENT_COLS } from '../pages/LogsPage';
import { FIXTURE } from '../fixture';

// Expand row fetches the document by its ClickHouse row id (`_part` + `_part_offset`, see
// src/sql/rowId.ts) instead of a timestamp-window scan; a stale id (part merged away) falls back
// to the timestamp lookup.

function detailSqls(page: Page): string[] {
  const sqls: string[] = [];
  page.on('request', (req) => {
    const body = req.postData() ?? '';
    if (req.url().includes('/api/ds/query') && body.includes('detail-row')) {
      const q = JSON.parse(body).queries?.[0];
      sqls.push(String(q?.rawSql ?? ''));
    }
  });
  return sqls;
}

test('the grid selects the row id and Expand fetches the row by it', async ({ page }) => {
  const listSqls: string[] = [];
  page.on('request', (req) => {
    const body = req.postData() ?? '';
    if (req.url().includes('/api/ds/query') && body.includes('"refId":"logs"')) {
      listSqls.push(body);
    }
  });
  const detail = detailSqls(page);
  const logs = new LogsPage(page);
  await logs.open({ cols: NO_DOCUMENT_COLS });
  await logs.expectRowCount(FIXTURE.counts.total);
  expect(listSqls.some((b) => b.includes('_part_offset AS __part_offset'))).toBe(true);

  await logs.grid.getByRole('button', { name: 'Open detail' }).first().click();
  await expect(page.getByTestId('doc-fields-pending')).toBeHidden();
  await expect(page.getByTestId('doc-field-row').first()).toBeVisible();
  // One lookup, by id; the id aliases are not shown as document fields.
  expect(detail).toHaveLength(1);
  expect(detail[0]).toMatch(/_part = '[^']+' AND _part_offset = \d+/);
  await expect(page.getByTestId('doc-field-row').filter({ hasText: '__part' })).toHaveCount(0);
});

test('a stale row id (part merged away) falls back to the timestamp lookup', async ({ page }) => {
  const detail = detailSqls(page);
  await page.route('**/api/ds/query**', async (route) => {
    const body = route.request().postData() ?? '';
    if (body.includes('detail-row') && body.includes('_part_offset =')) {
      await route.continue({ postData: body.replace(/_part = '[^']+'/, "_part = 'merged_away_0_0_0'") });
      return;
    }
    await route.continue();
  });
  const logs = new LogsPage(page);
  await logs.open({ cols: NO_DOCUMENT_COLS });
  await logs.expectRowCount(FIXTURE.counts.total);
  await logs.grid.getByRole('button', { name: 'Open detail' }).first().click();
  await expect(page.getByTestId('doc-fields-pending')).toBeHidden();
  await expect(page.getByTestId('doc-field-row').first()).toBeVisible();
  expect(detail).toHaveLength(2);
  expect(detail[1]).not.toContain('_part');
  expect(detail[1]).toContain('fromUnixTimestamp64Milli');
  await expect(page.getByText(/Couldn't load this row|wasn't found on the replica/)).toHaveCount(0);
});
