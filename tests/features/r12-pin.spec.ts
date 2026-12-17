import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';
import { LogsPage } from '../pages/LogsPage';

// R12-PIN: fields can be pinned into "Popular fields" by hand (docs/dev/pending/R12-PIN.md).

test('pin a field into Popular fields and unpin it, remembered across reloads', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  await page.evaluate(() => {
    localStorage.removeItem('clickhouse-observe.fieldUsage');
    localStorage.removeItem('clickhouse-observe.fieldPins');
  });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Popular fields' })).toHaveCount(0);

  await page.getByRole('region', { name: 'Available fields' }).getByTitle('ServiceName', { exact: true }).hover();
  await page.getByRole('button', { name: 'Add ServiceName to popular fields' }).click();
  await page.mouse.move(900, 400); // the row stays put until the pointer leaves it
  const popular = page.getByRole('region', { name: 'Popular fields' });
  await expect(popular.getByTitle('ServiceName', { exact: true })).toBeVisible();
  await expect(popular.getByRole('button', { name: 'Remove ServiceName from popular fields' })).toHaveAttribute('aria-pressed', 'true');

  await page.reload();
  await expect(page.getByRole('region', { name: 'Popular fields' }).getByTitle('ServiceName', { exact: true })).toBeVisible();

  await page.getByRole('region', { name: 'Popular fields' }).getByTitle('ServiceName', { exact: true }).hover();
  await page.getByRole('button', { name: 'Remove ServiceName from popular fields' }).click();
  await page.mouse.move(900, 400);
  await expect(page.getByRole('region', { name: 'Popular fields' })).toHaveCount(0);
});

test('a pinned field that does not exist is ignored; corrupt storage is tolerated', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  await page.evaluate(() => localStorage.setItem('clickhouse-observe.fieldPins', '{"default.spec_logs":["col:NoSuchField",42,"col:TraceId"]}'));
  await page.reload();
  const popular = page.getByRole('region', { name: 'Popular fields' });
  await expect(popular.getByTitle('TraceId', { exact: true })).toBeVisible();
  await expect(popular.getByTitle('NoSuchField', { exact: true })).toHaveCount(0);
  await expect(popular.getByLabel('1 fields')).toBeVisible();

  await page.evaluate(() => localStorage.setItem('clickhouse-observe.fieldPins', 'not json'));
  await page.reload();
  await expect(page.getByRole('region', { name: 'Popular fields' })).toHaveCount(0);
});
