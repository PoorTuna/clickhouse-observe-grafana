import { expect } from '@grafana/plugin-e2e';
import type { Page } from '@playwright/test';
import { test } from '../fixtures';
import { LogsPage, NO_DOCUMENT_COLS } from '../pages/LogsPage';
import { FIXTURE } from '../fixture';

// R12-DOCFIELD: Kibana's Document column — every field of the row as `field: value` pairs
// (docs/dev/pending/R12-DOCFIELD.md).

const header = (logs: LogsPage, name: string) => logs.grid.getByRole('button', { name: new RegExp(`^${name}`) });

async function openHeaderMenu(page: Page, logs: LogsPage, name: string) {
  await header(logs, name).click();
  return page.getByRole('menu', { name: `Column actions: ${name}` });
}

test('Document column: add from the header menu, shows every field, remove it again', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open({ cols: NO_DOCUMENT_COLS });
  await logs.expectRowCount(FIXTURE.counts.total);
  await expect(header(logs, 'Document')).toHaveCount(0);

  let menu = await openHeaderMenu(page, logs, 'Message');
  await menu.getByRole('menuitem', { name: 'Add Document column' }).click();
  await expect(header(logs, 'Document')).toBeVisible();
  const first = logs.grid.getByTestId('doc-field');
  await expect(first.first()).toBeVisible();
  // Fields beyond the core columns (Map attributes, scope, ids) are in the cell.
  const names = (await first.allTextContents()).map((t) => t.replace(/:$/, ''));
  expect(names).toEqual(expect.arrayContaining(['Body', 'ServiceName', 'ResourceAttributes']));
  // Internal aliases never show.
  expect(names.some((n) => n.startsWith('__'))).toBe(false);

  // Once present the menu no longer offers it again; it can be removed like any column.
  menu = await openHeaderMenu(page, logs, 'Document');
  await expect(menu.getByRole('menuitem', { name: 'Add Document column' })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'Remove column' }).click();
  await expect(header(logs, 'Document')).toHaveCount(0);
  await expect(logs.grid.getByTestId('doc-field')).toHaveCount(0);
});

test('Document column keeps the expand-row detail', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open({ cols: NO_DOCUMENT_COLS });
  await logs.expectRowCount(FIXTURE.counts.total);
  const menu = await openHeaderMenu(page, logs, 'Message');
  await menu.getByRole('menuitem', { name: 'Add Document column' }).click();
  await expect(header(logs, 'Document')).toBeVisible();
  await logs.grid.getByRole('button', { name: 'Open detail' }).first().click();
  await expect(page.getByRole('region', { name: 'Document detail' })).toBeVisible();
});
