import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// Stored annotations (APM-ANN-02): add one from the overview's Annotations panel, see it on the charts and in the
// list, delete it. Needs an Editor+ user and the APM lab.

const APP = '/a/poortuna-clickhouse-observe-app';
test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

const OVERVIEW = `${APP}/apm/services/checkout/overview?ds=shared_apm_traces&from=now-1h&to=now`;
const TEXT = `e2e-annotation-${Date.now()}`;

test('adds a stored annotation, shows it on the latency chart and deletes it', async ({ page }) => {
  await page.goto(OVERVIEW);
  await page.getByTestId('apm-annotations-toggle').check({ force: true });
  await page.getByTestId('apm-annotation-add').click();
  await page.getByLabel('Annotation text').fill(TEXT);
  await page.getByLabel('Annotation tags').fill('e2e');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/annotations') && r.request().method() === 'POST'),
    page.getByTestId('apm-annotation-save').click(),
  ]);

  const row = page.getByTestId('apm-annotation-row').filter({ hasText: TEXT });
  await expect(row).toBeVisible();
  await expect(page.getByTestId('apm-chart-latency').getByTestId('lens-annotation').first()).toBeVisible();

  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/annotations') && r.request().method() === 'DELETE'),
    row.getByTestId('apm-annotation-delete').click(),
  ]);
  await expect(row).toHaveCount(0);
});
