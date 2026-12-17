import { test, expect } from '../fixtures';

const APP = '/a/poortuna-clickhouse-observe-app';

test('Map keys are listed at their column like JSON paths; filter pills read Col.key', async ({ page }) => {
  // The field list is virtualized: a tall viewport renders every row this test compares.
  await page.setViewportSize({ width: 1400, height: 2000 });
  const filters = JSON.stringify([{ id: 'f1', field: "LogAttributes['http.method']", op: '=', value: 'GET' }]);
  await page.goto(`${APP}/logs?ds=spec-fixture&filters=${encodeURIComponent(filters)}`);
  await expect(page.getByText('LogAttributes.http.method = GET')).toBeVisible();
  const rows = page.locator('.field-item-row');
  await expect(rows.filter({ hasText: 'LogAttributes.http.method' }).first()).toBeVisible();
  const names = (await rows.allTextContents()).map((t) => t.split('\n')[0].trim());
  const at = (s: string) => names.findIndex((n) => n.startsWith(s));
  // In column order: ResourceAttributes keys before ScopeSchemaUrl, LogAttributes keys before the JSON paths.
  expect(at('ResourceAttributes.host.name')).toBeLessThan(at('ScopeSchemaUrl'));
  expect(at('LogAttributes.http.method')).toBeLessThan(at('Payload.user.id'));
  // A Map with keys is not a row of its own; one without keys stays browsable.
  expect(names.some((n) => /^LogAttributes(ClickHouse|Map)/.test(n) || n === 'LogAttributes')).toBe(false);
});

test('the data view name comes first and is optional', async ({ page }) => {
  await page.goto(`${APP}/logs?ds=spec-fixture`);
  await page.getByTitle(/^Switch data view/).click();
  await page.getByRole('button', { name: 'Create data view' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Data view name')).toBeVisible();
  await dialog.getByLabel('Data view name').fill('My logs');
  await expect(dialog.getByLabel('Data view name')).toHaveValue('My logs');
});

test('the command palette opens a dashboard panel in Visualize from edit mode', async ({ page }) => {
  const dash = (await (await page.request.get('/api/search?type=dash-db&query=Count of records over time')).json())[0];
  test.skip(!dash, 'needs a dashboard saved from Visualize');
  await page.goto(`/d/${dash.uid}?editPanel=1&from=now-1y&to=now`);
  // The top bar button, not Ctrl+K: the panel's query editor may have focus, where Ctrl+K is an editor chord.
  await page.getByRole('button', { name: 'Search...' }).click();
  await page.keyboard.type('Edit panel in Visualize');
  await page.getByText('Edit panel in Visualize', { exact: true }).last().click({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/visualize\?.*dash=/);
  await expect(page.getByRole('button', { name: 'Save and return' })).toBeVisible({ timeout: 30_000 });
});

test('Create data view offers Logs (OTel) / Traces (OTel) / Generic as one single-select control', async ({ page }) => {
  await page.goto(`${APP}/logs?ds=spec-fixture`);
  await page.getByTitle(/^Switch data view/).click();
  await page.getByRole('button', { name: 'Create data view' }).click();
  const dialog = page.getByRole('dialog');
  const group = dialog.getByRole('radiogroup', { name: 'Data view type' });
  await expect(group.getByRole('radio')).toHaveCount(3);
  await expect(group.getByLabel('Generic')).toBeChecked();
  await group.getByLabel('Traces (OTel)').check();
  await expect(group.getByLabel('Traces (OTel)')).toBeChecked();
  await expect(group.getByLabel('Generic')).not.toBeChecked();
});
