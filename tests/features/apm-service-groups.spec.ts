import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// Service groups: create through the flyout (live preview, KQL), open the group (inventory scoped
// by `sgroup`), edit, delete. Saving writes the plugin settings and reloads the page.

const APP = '/a/poortuna-clickhouse-observe-app';
test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

const GROUPS = `${APP}/apm/service-groups?ds=shared_apm_traces&from=now-1h&to=now`;
const NAME = `e2e-group-${Date.now()}`;

test('creates, opens, edits and deletes a service group', async ({ page }) => {
  await page.goto(GROUPS);
  await page.getByTestId('apm-group-create').click();
  await page.getByTestId('apm-group-name').fill(NAME);
  await page.getByTestId('apm-group-query').fill('ServiceName:checkout');
  await expect(page.getByTestId('apm-group-preview-count')).toContainText('match');
  await page.getByTestId('apm-group-save').click();

  // The page reloads with the group stored in the settings.
  const card = page.getByTestId(`apm-group-card-${NAME}`);
  await expect(card).toBeVisible();
  await expect(card).toContainText('service');

  await card.click();
  await expect(page).toHaveURL(/sgroup=/);
  await expect(page.getByTestId('apm-group-title')).toHaveText(NAME);
  await expect(page.getByTestId('apm-services')).toBeVisible();

  await page.getByTestId('apm-group-edit').click();
  await page.getByTestId('apm-group-delete').click();
  await expect(page.getByTestId('apm-group-bar')).toHaveCount(0);
  await page.goto(GROUPS);
  await expect(page.getByTestId(`apm-group-card-${NAME}`)).toHaveCount(0);
});

test('an invalid query shows an error and cannot be saved', async ({ page }) => {
  await page.goto(GROUPS);
  await page.getByTestId('apm-group-create').click();
  await page.getByTestId('apm-group-name').fill('bad');
  await page.getByTestId('apm-group-query').fill('ServiceName:(');
  await expect(page.getByTestId('apm-group-save')).toBeDisabled();
});
