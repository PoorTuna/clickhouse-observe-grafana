import type { Locator, Page } from '@playwright/test';
import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';
import { LogsPage } from '../pages/LogsPage';
import pluginJson from '../../src/plugin.json';

// PIN-UX: the pin control has its own fixed slot, nothing shifts on hover, a pin click keeps the row
// in place until the pointer leaves, pins keep pin order, admin pins are locked (docs/dev/pending/PIN-UX.md).

const PINS = 'clickhouse-observe.fieldPins';
const ADMIN_VIEW = 'pin-admin';

const avail = (page: Page) => page.getByRole('region', { name: 'Available fields' });
const popular = (page: Page) => page.getByRole('region', { name: 'Popular fields' });
const rowOf = (scope: Locator, name: string) =>
  scope.locator('.field-item-row').filter({ has: scope.page().getByRole('button', { name: new RegExp(`^Preview ${name}:`) }) });

async function seed(page: Page, pins: string[] = [], params: Record<string, string> = {}) {
  const logs = new LogsPage(page);
  await logs.open(params);
  await page.evaluate(
    ([k, v]) => {
      localStorage.removeItem('clickhouse-observe.fieldUsage');
      localStorage.setItem(k, v);
    },
    [PINS, JSON.stringify({ 'default.spec_logs': pins })]
  );
  await page.reload();
  await expect(logs.searchInput).toBeVisible();
  // Let the field list settle: a re-render while the pointer is on a row is a real mouse-leave.
  await expect(page.getByText('Loading...')).toHaveCount(0);
  await page.waitForTimeout(1000);
}

type Box = { x: number; y: number; width: number; height: number };
const intersects = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('the pin control never overlaps the hover buttons and the row does not shift on hover', async ({ page }) => {
  await seed(page, ['col:TraceId']);
  for (const [scope, name] of [
    [popular(page), 'TraceId'],
    [avail(page), 'SpanId'],
  ] as const) {
    const row = rowOf(scope, name);
    await row.scrollIntoViewIfNeeded();
    const nameBtn = row.getByRole('button', { name: new RegExp(`^Preview ${name}:`) });
    const pin = row.locator('.field-item-pin');
    const restRow = (await row.boundingBox())!;
    const restName = (await nameBtn.boundingBox())!;
    const restPin = (await pin.boundingBox())!;
    await row.hover();
    await expect(row.getByRole('button', { name: new RegExp(`^Add ${name} as column`) })).toBeVisible();
    expect(await row.boundingBox()).toEqual(restRow);
    expect(await nameBtn.boundingBox()).toEqual(restName);
    const hovPin = (await pin.boundingBox())!;
    expect(hovPin).toEqual(restPin);
    const buttons = row.locator('.field-item-actions button');
    const n = await buttons.count();
    expect(n).toBeGreaterThan(1);
    for (let i = 0; i < n; i++) {
      expect(intersects(hovPin, (await buttons.nth(i).boundingBox())!)).toBe(false);
    }
  }
});

test('pinning keeps the clicked row in place until the pointer leaves, then it moves to Popular', async ({ page }) => {
  await seed(page);
  const row = rowOf(avail(page), 'SeverityText');
  await row.hover();
  const before = (await row.boundingBox())!;
  await row.getByRole('button', { name: 'Add SeverityText to popular fields' }).click();
  // The mark flips at once, the row stays where it was, nothing is in Popular yet.
  await expect(row.getByRole('button', { name: 'Remove SeverityText from popular fields' })).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(300);
  expect(await row.boundingBox()).toEqual(before);
  await expect(popular(page)).toHaveCount(0);
  await page.mouse.move(before.x + before.width + 400, before.y);
  await expect(popular(page).getByRole('button', { name: /^Preview SeverityText:/ })).toBeVisible();
  await expect(avail(page).getByRole('button', { name: /^Preview SeverityText:/ })).toHaveCount(0);
});

test('unpinning from Popular keeps the row until leave, then removes it', async ({ page }) => {
  await seed(page, ['col:ServiceName']);
  const row = rowOf(popular(page), 'ServiceName');
  await row.hover();
  const before = (await row.boundingBox())!;
  await row.getByRole('button', { name: 'Remove ServiceName from popular fields' }).click();
  await page.waitForTimeout(300);
  expect(await row.boundingBox()).toEqual(before);
  await page.mouse.move(before.x + before.width + 400, before.y);
  await expect(popular(page)).toHaveCount(0);
  expect(await page.evaluate((k) => localStorage.getItem(k), PINS)).toContain('[]');
});

test('pinned fields keep pin order, not usage order', async ({ page }) => {
  await seed(page, ['col:TraceId', 'col:ServiceName']);
  await expect(popular(page).locator('.field-item-name')).toHaveText(['TraceId', 'ServiceName']);
});

test('keyboard: toggling the pin moves the row and focus follows it', async ({ page }) => {
  await seed(page);
  await avail(page).getByRole('button', { name: 'Add SeverityText to popular fields' }).focus();
  await page.keyboard.press('Enter');
  await expect(popular(page).getByRole('button', { name: 'Remove SeverityText from popular fields' })).toBeFocused();
  await page.keyboard.press('Space');
  await expect(avail(page).getByRole('button', { name: 'Add SeverityText to popular fields' })).toBeFocused();
});

test('the field popover offers Pin / Unpin', async ({ page }) => {
  await seed(page);
  await rowOf(avail(page), 'SeverityText').getByRole('button', { name: /^Preview SeverityText:/ }).click();
  const dlg = page.getByRole('dialog', { name: 'SeverityText' });
  await dlg.getByRole('button', { name: 'Pin SeverityText to popular fields' }).click();
  await expect(dlg.getByRole('button', { name: 'Unpin SeverityText from popular fields' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popular(page).getByRole('button', { name: /^Preview SeverityText:/ })).toBeVisible();
});

test.describe('admin pins (data view popularFields)', () => {
  const url = `/api/plugins/${pluginJson.id}/settings`;
  let original: any;

  test.beforeEach(async ({ page }) => {
    const res = await page.request.get(url);
    original = (await res.json()).jsonData;
    const base = original.dataViews.find((v: any) => v.id === 'spec-fixture');
    const jsonData = {
      ...original,
      dataViews: [
        ...original.dataViews.filter((v: any) => v.id !== ADMIN_VIEW),
        { ...base, id: ADMIN_VIEW, name: 'Pin admin', popularFields: ['col:TraceId'] },
      ],
    };
    await page.request.post(url, { data: { enabled: true, jsonData } });
  });
  test.afterEach(async ({ page }) => {
    await page.request.post(url, { data: { enabled: true, jsonData: original } });
  });

  test('admin pins come first, are locked, and cannot be unpinned', async ({ page }) => {
    await seed(page, ['col:ServiceName'], { ds: ADMIN_VIEW });
    const names = await popular(page).locator('.field-item-name').allInnerTexts();
    expect(names.slice(0, 2)).toEqual(['TraceId', 'ServiceName']);
    const row = rowOf(popular(page), 'TraceId');
    await expect(row.getByRole('img', { name: 'TraceId is pinned by admin' })).toBeVisible();
    await expect(row.locator('.field-item-pin')).toHaveCount(0);
    await row.hover();
    await expect(row.getByRole('button', { name: /popular fields/ })).toHaveCount(0);
  });
});
