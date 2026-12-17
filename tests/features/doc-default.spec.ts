import { expect } from '@grafana/plugin-e2e';
import type { Page } from '@playwright/test';
import { test } from '../fixtures';
import { LogsPage, NO_DOCUMENT_COLS } from '../pages/LogsPage';
import { FIXTURE } from '../fixture';

// DOC-DEFAULT: the Document column is on by default (view columns + Document last), is a field
// list entry, and Expand row reuses the loaded `*` row (no detail query).
// docs/dev/pending/DOC-DEFAULT.md

const header = (logs: LogsPage, name: string) => logs.grid.getByRole('button', { name: new RegExp(`^${name}`) });

function countQueries(page: Page): Record<string, number> {
  const counts: Record<string, number> = {};
  page.on('request', (req) => {
    if (!req.url().includes('/api/ds/query')) {
      return;
    }
    for (const q of JSON.parse(req.postData() ?? '{}').queries ?? []) {
      counts[q.refId] = (counts[q.refId] ?? 0) + 1;
    }
  });
  return counts;
}

test('default columns end with Document, which the field list offers to remove', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  await logs.expectRowCount(FIXTURE.counts.total);
  const names = await logs.grid.getByRole('columnheader').allTextContents();
  const last = names.filter((n) => n.trim() !== '').pop() ?? '';
  expect(last).toMatch(/Document/);
  await expect(page.getByRole('region', { name: 'Selected fields' }).getByTestId('field-item-document')).toBeVisible();
  // Default link stays short: no cols param.
  expect(new URL(page.url()).searchParams.has('cols')).toBe(false);
});

test('removing Document from the field list persists in the URL and across reload; adding keeps it last', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  await logs.expectRowCount(FIXTURE.counts.total);
  await page.getByRole('button', { name: 'Remove Document column' }).click({ force: true });
  await expect(header(logs, 'Document')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Available fields' }).getByTestId('field-item-document')).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.has('cols')).toBe(true);
  await page.reload();
  await logs.expectRowCount(FIXTURE.counts.total);
  await expect(header(logs, 'Document')).toHaveCount(0);

  await page.getByRole('button', { name: 'Add Document as column' }).click({ force: true });
  await expect(header(logs, 'Document')).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.has('cols')).toBe(false);
});

test('a link whose cols omit Document shows no Document', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open({ cols: NO_DOCUMENT_COLS });
  await logs.expectRowCount(FIXTURE.counts.total);
  await expect(header(logs, 'Document')).toHaveCount(0);
});

test('Expand row issues no detail query while Document is shown, and still looks the row up without it', async ({ page }) => {
  const counts = countQueries(page);
  const logs = new LogsPage(page);
  await logs.open();
  await logs.expectRowCount(FIXTURE.counts.total);
  await logs.grid.getByRole('button', { name: 'Open detail' }).first().click();
  await expect(page.getByRole('region', { name: 'Document detail' })).toBeVisible();
  await expect(page.getByTestId('doc-field-row').first()).toBeVisible();
  await expect(page.getByTestId('doc-fields-pending')).toBeHidden();
  // No internal aliases leak into the field list.
  await expect(page.getByTestId('doc-field-row').filter({ hasText: /^__/ })).toHaveCount(0);
  expect(counts['detail-row'] ?? 0).toBe(0);
  expect(counts['detail'] ?? 0).toBe(0);

  const before = { ...counts };
  await logs.open({ cols: NO_DOCUMENT_COLS });
  await logs.expectRowCount(FIXTURE.counts.total);
  await logs.grid.getByRole('button', { name: 'Open detail' }).first().click();
  await expect(page.getByTestId('doc-field-row').first()).toBeVisible();
  expect((counts['detail-row'] ?? 0) - (before['detail-row'] ?? 0)).toBeGreaterThan(0);
});
