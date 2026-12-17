import { expect } from '@grafana/plugin-e2e';
import type { Page } from '@playwright/test';
import { test } from '../fixtures';
import { LogsPage } from '../pages/LogsPage';
import { FIXTURE } from '../fixture';

// R11-LOADING: no stale data after a data view switch; the Documents / Field statistics view is
// remembered per Discover session tab (docs/spec/10-discover.md).

const EVAL_VIEW = {
  id: 'eval-otel',
  name: 'Eval OTel',
  origin: 'personal',
  createdAt: '2026-01-01T00:00:00Z',
  datasourceUid: 'clickhouse-dev',
  database: 'default',
  logsTable: 'eval_otel',
  isOtel: true,
  sequentialConsistency: false,
  columns: {
    timestamp: 'Timestamp',
    body: 'Body',
    severity: 'SeverityText',
    traceId: 'TraceId',
    serviceName: 'ServiceName',
    spanAttributes: '',
    partitionTimestamp: '-',
  },
};
const seedPersonalView = (v: object) => {
  if (!window.localStorage.getItem('poortuna-clickhouse-observe:data-views')) {
    window.localStorage.setItem('poortuna-clickhouse-observe:data-views', JSON.stringify([v]));
  }
};

const stats = (page: Page) => page.getByRole('radio', { name: 'Field statistics' });
const docs = (page: Page) => page.getByRole('radio', { name: 'Documents' });
const tab = (page: Page, name: string) =>
  page.getByRole('tablist', { name: 'Discover tabs' }).getByRole('tab', { name, exact: true });

test('Field statistics stays selected per session tab and survives a reload', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  await logs.expectRowCount(FIXTURE.counts.total);
  await stats(page).click();
  await expect(page.getByTestId('field-stats-tab')).toBeVisible();

  await page.getByRole('button', { name: 'New tab' }).click();
  await expect(tab(page, 'Untitled 2')).toHaveAttribute('aria-selected', 'true');
  await expect(docs(page)).toBeChecked();

  await tab(page, 'Untitled').click();
  await expect(stats(page)).toBeChecked();
  await expect(page.getByTestId('field-stats-tab')).toBeVisible();

  await page.reload();
  await expect(stats(page)).toBeChecked();
});

test('switching data view shows loading, not the previous view fields or rows', async ({ page }) => {
  await page.addInitScript(seedPersonalView, EVAL_VIEW);
  const logs = new LogsPage(page);
  await logs.open();
  await logs.expectRowCount(FIXTURE.counts.total);

  // Hold back the new view's queries so the loading state is observable.
  await page.route('**/api/ds/query*', async (route) => {
    if ((route.request().postData() ?? '').includes('eval_otel')) {
      await new Promise((r) => setTimeout(r, 4000));
    }
    await route.continue();
  });
  await page.getByRole('button', { name: /^Data view/ }).click();
  await page.getByRole('button', { name: /^Eval OTel/ }).click();

  await expect(page.getByText('Loading fields…')).toBeVisible();
  await expect(page.locator('.field-item-name', { hasText: 'SeverityNumber' })).toHaveCount(0);
  await expect(page.getByText(/payments/).first()).toBeHidden();
  await expect(page.getByText('Loading fields…')).toBeHidden({ timeout: 30_000 });
});
