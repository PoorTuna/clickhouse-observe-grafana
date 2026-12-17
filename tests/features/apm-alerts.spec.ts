import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// APM alert rules (APM-SIG-09 / 10): header Alerts menu, rule flyout prefilled from the service,
// creation as a Grafana alert rule, per-service Alerts tab. Needs the OTel lab datasource, the APM
// data views and a service with traffic (payment).

const APP = '/a/poortuna-clickhouse-observe-app';
const OVERVIEW = `${APP}/apm/services/payment/overview?ds=shared_apm_traces&from=now-30m&to=now`;
const ALERTS = `${APP}/apm/services/payment/alerts?ds=shared_apm_traces&from=now-30m&to=now`;
const RULE_NAME = 'e2e latency payment';
const FIRING_RULE_NAME = 'e2e firing payment';
const INVENTORY = `${APP}/apm/services?ds=shared_apm_traces&from=now-30m&to=now`;
// A rule evaluates once a minute (the default interval) and the first result shows a minute later.
const FIRING_WAIT_MS = 180_000;

test.describe('APM alerts', () => {
  // A failed run stops before its own clean-up: delete rules left behind by earlier runs.
  test.beforeEach(async ({ page }) => {
    const rules: Array<{ uid: string; title: string }> = await (await page.request.get('/api/v1/provisioning/alert-rules')).json();
    for (const r of rules.filter((x) => x.title === RULE_NAME || x.title === FIRING_RULE_NAME)) {
      await page.request.delete(`/api/v1/provisioning/alert-rules/${r.uid}`);
    }
  });
  test('the header Alerts menu on the services list opens a rule flyout with a service picker', async ({ page }) => {
    await page.goto(INVENTORY);
    await expect(page.getByTestId('apm-header-menu')).toBeVisible();
    await page.getByTestId('apm-alerts-menu').click();
    await page.getByRole('menuitem', { name: 'Create error count rule' }).click();
    const flyout = page.getByTestId('apm-rule-flyout');
    await expect(flyout.getByRole('textbox', { name: 'Rule name' })).toHaveValue('Error count threshold');
    await expect(page.getByTestId('apm-rule-save')).toBeDisabled();
    // The picker lists every service in a scrolling list: type to filter it to one.
    await flyout.locator('#apm-rule-service-select').fill('payment');
    await page.getByRole('option', { name: 'payment' }).click();
    await expect(flyout.getByRole('textbox', { name: 'Rule name' })).toHaveValue('Error count threshold | payment');
    await expect(page.getByTestId('apm-rule-save')).toBeEnabled();
  });
  test('creates a latency rule from the Alerts menu and lists it on the Alerts tab', async ({ page }) => {
    await page.goto(OVERVIEW);
    await page.getByTestId('apm-alerts-menu').click();
    await expect(page.getByRole('menuitem', { name: 'Create error count rule' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Manage rules' })).toBeVisible();
    await page.getByText('Create threshold rule').hover();
    await page.getByRole('menuitem', { name: 'Latency' }).click();

    const flyout = page.getByTestId('apm-rule-flyout');
    await expect(flyout.getByRole('textbox', { name: 'Rule name' })).toHaveValue('Latency threshold | payment');
    await expect(flyout.getByRole('spinbutton', { name: 'Threshold' })).toHaveValue('1500');
    await expect(flyout.getByRole('spinbutton', { name: 'Window size' })).toHaveValue('5');
    await expect(page.getByTestId('apm-rule-preview')).toBeVisible();
    await expect(page.getByTestId('apm-rule-chart')).toBeVisible();
    await expect(flyout.getByRole('textbox', { name: 'KQL filter' })).toHaveValue('');
    await expect(flyout.getByText('service.name:payment')).toBeVisible();
    // Group-by: a multi-select (its chips collapse to +N when all four fields are chosen).
    await expect(flyout.locator('#apm-rule-groupby')).toBeVisible();
    // An unparsable KQL filter blocks saving; clearing it re-enables it.
    await flyout.getByRole('textbox', { name: 'KQL filter' }).fill('SpanName:(');
    await expect(page.getByTestId('apm-rule-save')).toBeDisabled();
    await flyout.getByRole('textbox', { name: 'KQL filter' }).fill('');

    await flyout.getByRole('textbox', { name: 'Rule name' }).fill(RULE_NAME);
    await page.getByTestId('apm-rule-save').click();
    await expect(flyout).toBeHidden();

    await page.goto(ALERTS);
    await expect(page.getByTestId('apm-rules-table')).toContainText(RULE_NAME);

    // clean up: delete the rule again
    await page.getByRole('button', { name: 'Delete rule' }).first().click();
    await expect(page.getByText('No alert rules for this service yet', { exact: false })).toBeVisible();
  });

  test('a firing rule shows an Alerts column badge in the inventory that links to the Alerts tab', async ({ page }) => {
    test.setTimeout(FIRING_WAIT_MS + 60_000);
    await page.goto(OVERVIEW);
    await page.getByTestId('apm-alerts-menu').click();
    await page.getByText('Create threshold rule').hover();
    await page.getByRole('menuitem', { name: 'Latency' }).click();
    const flyout = page.getByTestId('apm-rule-flyout');
    await flyout.getByRole('textbox', { name: 'Rule name' }).fill(FIRING_RULE_NAME);
    // Any latency exceeds 0 ms: the rule fires on its first evaluation.
    await flyout.getByRole('spinbutton', { name: 'Threshold' }).fill('0');
    await page.getByTestId('apm-rule-save').click();
    await expect(flyout).toBeHidden();

    // The inventory shows the Alerts column with a badge once the alert fires (the page reloads for each poll).
    await expect(async () => {
      await page.goto(INVENTORY);
      await expect(page.getByTestId('apm-alert-badge').first()).toBeVisible({ timeout: 5000 });
    }).toPass({ timeout: FIRING_WAIT_MS, intervals: [15_000] });
    await expect(page.getByRole('columnheader', { name: 'Alerts' })).toBeVisible();
    await page.getByTestId('apm-alert-badge').first().click();
    await expect(page.getByTestId('apm-alerts-tab')).toBeVisible();

    await page.getByRole('button', { name: 'Delete rule' }).first().click();
  });

  test('the Alerts tab has status and rule type filters, with Recovered selectable', async ({ page }) => {
    await page.goto(ALERTS);
    await page.getByRole('combobox', { name: 'Status' }).click();
    await page.getByRole('option', { name: 'Recovered' }).click();
    await expect(page.getByTestId('apm-alerts-tab')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Rule' })).toBeVisible();
  });

  test('shows the empty state when no alert is active', async ({ page }) => {
    await page.goto(ALERTS);
    await expect(page.getByTestId('apm-alerts-tab')).toBeVisible();
    await expect(page.getByTestId('apm-alerts-empty')).toBeVisible();
  });
});
