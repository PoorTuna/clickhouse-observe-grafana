import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';
import { LogsPage } from '../pages/LogsPage';

// Admin-defined "Popular fields" per data view (SourceConfig.popularFields): set in the data view
// editor, saved with the view, restored on reopen. Sidebar rendering is covered elsewhere.

const VIEWS_KEY = 'poortuna-clickhouse-observe:data-views';

test('Popular fields setting round-trips through save and reopen of a personal view', async ({ page }) => {
  await page.addInitScript(
    ([key]) => {
      if (!sessionStorage.getItem('pin-config-seeded')) {
        localStorage.setItem(
          key as string,
          JSON.stringify([
            {
              id: 'pc',
              name: 'Pin config',
              origin: 'personal',
              createdAt: '2026-01-01T00:00:00Z',
              datasourceUid: 'clickhouse-dev',
              database: 'default',
              logsTable: 'spec_logs',
              isOtel: false,
              sequentialConsistency: false,
              columns: {
                timestamp: 'Timestamp',
                body: 'Body',
                severity: 'SeverityText',
                traceId: 'TraceId',
                serviceName: 'ServiceName',
                spanAttributes: '',
                partitionTimestamp: '',
              },
            },
          ])
        );
        sessionStorage.setItem('pin-config-seeded', '1');
      }
    },
    [VIEWS_KEY] as const
  );
  const logs = new LogsPage(page);
  await logs.open({ ds: 'pc' });

  const openEditor = async () => {
    await page.getByTitle(/^Switch data view/).click();
    await page.getByTitle('Edit data view').first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /Advanced/ }).click();
    await dialog.getByRole('button', { name: /Popular fields/ }).click();
    return dialog;
  };

  let dialog = await openEditor();
  await expect(dialog.getByText('Always shown first in Popular fields for everyone using this data view')).toBeVisible();
  const picker = dialog.getByLabel('Popular fields', { exact: true });
  await picker.click();
  await picker.pressSequentially('ServiceName');
  await page.getByRole('option', { name: /ServiceName/ }).first().click();
  await picker.pressSequentially('SeverityText');
  await page.getByRole('option', { name: /SeverityText/ }).first().click();
  await picker.blur();
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog).toBeHidden();

  const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]'), VIEWS_KEY);
  const saved = stored.find((s: { id: string }) => s.id === 'pc');
  expect(saved.popularFields).toHaveLength(2);

  dialog = await openEditor();
  await expect(dialog.getByRole('button', { name: /Popular fields \(2 selected\)/ })).toBeVisible();
  await expect(dialog.getByText('ServiceName').first()).toBeVisible();
});
