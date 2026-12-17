import { expect } from '@grafana/plugin-e2e';
import type { Locator, Page } from '@playwright/test';
import { test } from '../fixtures';

// A table without any date/time column defaults its time field to "No time field" (Save enabled);
// a table that has one keeps the explicit choice (Save disabled until a time field is picked).

const APP = '/a/poortuna-clickhouse-observe-app';
const VIEWS_KEY = 'poortuna-clickhouse-observe:data-views';

const VIEW = {
  id: 'no-time-seed',
  name: 'No time seed',
  origin: 'personal',
  createdAt: '2026-01-01T00:00:00Z',
  datasourceUid: 'clickhouse-dev',
  database: 'default',
  logsTable: 'spec_logs',
  isOtel: false,
  sequentialConsistency: false,
  columns: { timestamp: 'Timestamp', body: 'Body', severity: '', traceId: '', serviceName: '', spanAttributes: '', partitionTimestamp: '' },
};

async function openEditDialog(page: Page): Promise<Locator> {
  await page.addInitScript(
    ([key, view]) => {
      if (!sessionStorage.getItem('no-time-seeded')) {
        localStorage.setItem(key as string, JSON.stringify([view]));
        sessionStorage.setItem('no-time-seeded', '1');
      }
    },
    [VIEWS_KEY, VIEW] as const
  );
  await page.goto(`${APP}/logs?ds=${VIEW.id}`);
  await page.getByTitle(/^Switch data view/).click();
  await page.getByTitle('Edit data view').first().click();
  return page.getByRole('dialog');
}

async function switchTable(page: Page, dialog: Locator, table: string) {
  await dialog.getByRole('button', { name: /Back/ }).click();
  // The location step's last select is "Table or view name".
  const input = dialog.getByRole('combobox').last();
  await input.click();
  await input.fill(table);
  // Click the exact option: Enter would take the first match (spec_logs_epoch for "spec_logs").
  await page.getByRole('option', { name: table, exact: true }).click();
  await dialog.getByRole('button', { name: /Next/ }).click();
}

test('a table without date/time columns defaults to "No time field"; one with them keeps the explicit choice', async ({
  page,
}) => {
  const dialog = await openEditDialog(page);
  const save = dialog.getByRole('button', { name: 'Save changes' });

  // spec_logs_epoch only has number / text time columns.
  await switchTable(page, dialog, 'spec_logs_epoch');
  await expect(dialog.getByTestId('no-time-note')).toBeVisible();
  await expect(save).toBeEnabled();

  // spec_logs has a DateTime column: nothing is chosen for the user.
  await switchTable(page, dialog, 'spec_logs');
  await expect(dialog.getByText('Select timestamp column…')).toBeVisible();
  await expect(dialog.getByTestId('no-time-note')).toHaveCount(0);
  await expect(save).toBeDisabled();
});
