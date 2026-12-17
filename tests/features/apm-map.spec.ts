import { expect } from '@grafana/plugin-e2e';
import type { Page } from '@playwright/test';
import { test } from '../fixtures';

// APM service map (feature 10): React Flow canvas on the service graph edges, focus + hops in the
// URL. Needs the APM lab datasource and the shared APM data views (see apm-container.sh).

const APP = '/a/poortuna-clickhouse-observe-app';
test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

const MAP = `${APP}/apm/service-map?ds=shared_apm_traces&from=now-1h&to=now`;

/** The map draws services first and adds the dependencies a moment later (two queries): wait for both. */
async function mapReady(page: Page) {
  await expect(page.locator('.react-flow__node').first()).toBeVisible();
  await expect(page.getByText(/Loading dependencies/)).toHaveCount(0, { timeout: 20000 });
}

test('draws the whole map and its source note', async ({ page }) => {
  await page.goto(MAP);
  await expect(page.getByTestId('apm-map')).toBeVisible();
  await expect(page.getByText(/services and dependencies,/)).toBeVisible();
  await expect(page.getByTestId('apm-map-canvas')).toBeVisible();
  await expect(page.locator('.react-flow__node').first()).toBeVisible();
  await expect(page.getByTestId('apm-map-legend')).toBeVisible();
});

test('focus narrows the map to a service and its neighbours', async ({ page }) => {
  await page.goto(`${MAP}&focus=checkout&hops=1`);
  await expect(page.getByText(/services and dependencies,/)).toBeVisible();
  await expect(page.getByLabel('Hops')).toHaveValue('1');
  await page.getByRole('button', { name: 'Show whole map' }).click();
  await expect(page).not.toHaveURL(/focus=/);
});

test('an unknown focus shows the empty state', async ({ page }) => {
  await page.goto(`${MAP}&focus=no-such-service`);
  await expect(page.getByTestId('apm-map-empty')).toContainText('No service named');
});

test('layout toggle sets the URL and find highlights a match', async ({ page }) => {
  await page.goto(MAP);
  await expect(page.locator('.react-flow__node').first()).toBeVisible();
  await page.getByRole('radio', { name: 'Vertical' }).check({ force: true });
  await expect(page).toHaveURL(/layout=vertical/);
  await page.keyboard.press('Control+k');
  await page.getByLabel('Find in map').fill('checkout');
  await expect(page.getByTestId('apm-map-find-status')).toContainText('Active match');
});

test('clicking a node opens its popover and Escape closes it', async ({ page }) => {
  await page.goto(MAP);
  await mapReady(page);
  await page.locator('.react-flow__node').first().click();
  await expect(page.getByRole('dialog', { name: /Details for/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: /Details for/ })).toBeHidden();
});

test('nodes can be dragged and Reset layout puts them back', async ({ page }) => {
  await page.goto(MAP);
  const node = page.locator('.react-flow__node').nth(3);
  await expect(node).toBeVisible();
  await mapReady(page);
  // Baseline = the fitted layout (the first fit can still be running when the node appears).
  await page.getByTestId('apm-map-reset-layout').click();
  await page.waitForTimeout(500);
  const before = await node.boundingBox();
  const edges = page.locator('.react-flow__edge');
  const edgeCount = await edges.count();
  expect(edgeCount).toBeGreaterThan(0);
  await page.mouse.move(before!.x + before!.width / 2, before!.y + before!.height / 2);
  await page.mouse.down();
  await page.mouse.move(before!.x + 150, before!.y + 120, { steps: 10 });
  await page.mouse.up();
  const moved = await node.boundingBox();
  expect(Math.abs(moved!.x - before!.x)).toBeGreaterThan(50);
  // The edges stay drawn while and after a node moves (they vanished when node sizes were dropped).
  await expect(edges).toHaveCount(edgeCount);
  await expect(edges.first().locator('path').first()).toHaveAttribute('d', /\S/);
  await page.getByTestId('apm-map-reset-layout').click();
  // Back where it was (sub-pixel layout rounding allowed).
  await expect.poll(async () => Math.abs((await node.boundingBox())!.x - before!.x)).toBeLessThan(2);
});

test('a 24 h range uses the probe query: the map draws and sampling stays enabled', async ({ page }) => {
  await page.goto(`${APP}/apm/service-map?ds=shared_apm_traces&from=now-24h&to=now`);
  await expect(page.locator('.react-flow__node').first()).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole('radio', { name: '50%' })).toBeEnabled();
});

test('sampling control sets the URL and popovers mark approximate values', async ({ page }) => {
  await page.goto(MAP);
  await page.getByRole('radio', { name: '50%' }).check({ force: true });
  await expect(page).toHaveURL(/msample=50/);
  await page.locator('.react-flow__node').first().click();
  await expect(page.getByRole('dialog', { name: /Details for/ })).toContainText('Approximate');
});

test('filter panel: hiding databases removes a postgresql node and Reset brings it back', async ({ page }) => {
  await page.goto(MAP);
  await mapReady(page);
  const postgres = page.locator('.react-flow__node').filter({ hasText: /postgresql/i });
  const count = page.getByTestId('apm-map-filter-count');
  await expect(postgres.first()).toBeVisible();
  const before = await count.innerText();
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await page.getByTestId('apm-map-filters').getByText('Databases', { exact: true }).click();
  await expect(page).toHaveURL(/mkinds=/);
  await expect(postgres).toHaveCount(0);
  await expect(count).not.toHaveText(before);
  await page.getByRole('button', { name: 'Reset filters' }).click();
  await expect(page).not.toHaveURL(/mkinds=/);
  await expect(postgres.first()).toBeVisible();
  await expect(count).toHaveText(before);
});

test('popover Hide removes the node, lists it in the URL and Show all restores it', async ({ page }) => {
  await page.goto(MAP);
  await mapReady(page);
  const nodes = page.locator('.react-flow__node');
  const before = await nodes.count();
  await nodes.first().click();
  await page.getByTestId('apm-map-popover-hide').click();
  await expect(page).toHaveURL(/mhide=/);
  await expect(page.getByTestId('apm-map-hidden')).toBeVisible();
  await expect(nodes).toHaveCount(before - 1);
  await page.getByTestId('apm-map-hidden-all').click();
  await expect(page).not.toHaveURL(/mhide=/);
  await expect(nodes).toHaveCount(before);
});

test('Missing connections? opens the diagnostic tool', async ({ page }) => {
  await page.goto(MAP);
  await mapReady(page);
  await page.getByTestId('apm-map-diagnose').click();
  await expect(page.getByTestId('apm-map-diagnostic')).toBeVisible();
  await expect(page.getByTestId('apm-map-diagnostic-findings')).toContainText('Select the service');
});

test('a service popover loads its latency, throughput and failure charts', async ({ page }) => {
  await page.goto(`${MAP}&focus=checkout&hops=1`);
  await mapReady(page);
  await page.locator('.react-flow__node').filter({ hasText: 'checkout' }).first().click();
  await expect(page.getByTestId('apm-map-popover-charts')).toBeVisible();
  await expect(page.getByTestId('apm-map-popover-chart-latency')).toBeVisible();
});

test('Copy link is offered next to the map caption', async ({ page }) => {
  await page.goto(MAP);
  await expect(page.getByTestId('apm-map-copy-link')).toBeVisible();
});
