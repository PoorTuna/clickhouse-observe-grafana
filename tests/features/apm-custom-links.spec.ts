import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// Custom links: add one in the plugin settings (preview resolves the template), then use it from the
// transaction sample's Investigate menu, then delete it. Needs an admin and the APM lab.

const APP = '/a/poortuna-clickhouse-observe-app';
test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

const CONFIG = '/plugins/poortuna-clickhouse-observe-app';
const LABEL = `e2e-link-${Date.now()}`;
const TXN = `${APP}/apm/services/checkout/transactions?ds=shared_apm_traces&from=now-1h&to=now`;

test('creates a custom link, uses it in the Investigate menu and deletes it', async ({ page }) => {
  await page.goto(CONFIG);
  await page.getByTestId('apm-custom-link-add').click();
  const row = page.getByTestId('apm-custom-link-row').last();
  await row.getByLabel('Custom link label').fill(LABEL);
  await row.getByLabel('Custom link URL').fill('https://example.test/t?trace={{trace.id}}&svc={{service.name}}');
  await expect(row.getByTestId('apm-custom-link-preview')).toContainText('svc=checkout');
  // Wait for the settings write itself, or the next navigation can beat it.
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/settings') && r.request().method() === 'POST'),
    page.getByRole('button', { name: /^Save/ }).click(),
  ]);

  await page.goto(TXN);
  await page.getByRole('link', { name: /^GET|^POST|\// }).first().click();
  await page.getByTestId('apm-investigate-menu').first().click();
  const link = page.getByTestId(`apm-custom-link-${LABEL}`);
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', /^https:\/\/example\.test\/t\?trace=[0-9a-f]+&svc=checkout/);
  await expect(link).toHaveAttribute('target', '_blank');

  await page.goto(CONFIG);
  const mine = page.getByTestId('apm-custom-link-row').filter({ has: page.getByLabel('Custom link label') }).last();
  await mine.getByLabel('Delete custom link').click();
  // Wait for the settings write itself, or the next navigation can beat it.
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/settings') && r.request().method() === 'POST'),
    page.getByRole('button', { name: /^Save/ }).click(),
  ]);
  await page.goto(CONFIG);
  await expect(page.locator(`input[value="${LABEL}"]`)).toHaveCount(0);
});
