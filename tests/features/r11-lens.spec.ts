import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';
import { VisualizePage } from '../pages/VisualizePage';

// R11 item 8: Save in Visualize does not wait for every field to load (docs/spec/20-lens.md).

async function holdSlowDiscovery(page: import('@playwright/test').Page) {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  // Hold the Map key sample and the JSON path list: the slow, non-essential part of discovery.
  await page.route('**/api/ds/query*', async (route) => {
    const body = route.request().postData() ?? '';
    if (/\.keys AS ks|distinctJSONPaths\(/.test(body)) {
      await held;
    }
    await route.continue();
  });
  return release;
}

test('Save is enabled while Map key / JSON path discovery is still running', async ({ page }) => {
  const release = await holdSlowDiscovery(page);
  const viz = new VisualizePage(page);
  await viz.open({ q: 'ServiceName:payments' });
  await viz.addField('Records');
  await expect(viz.chart).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  release();
});

test('a chart on a Map key saves at once, without waiting for the key sample', async ({ page }) => {
  const release = await holdSlowDiscovery(page);
  const lens = JSON.stringify({
    chartType: 'bar',
    buckets: [{ kind: 'terms', id: 'b0', field: "LogAttributes['http.method']", label: 'http.method', size: 5 }],
    metrics: [{ kind: 'metric', id: 'm0', op: 'count' }],
  });
  const viz = new VisualizePage(page);
  await viz.open({ lens });
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await expect(viz.chart).toBeVisible();
  release();
});
