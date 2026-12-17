import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// Overview bottom row (D4): errors, dependencies and service map panels.
// Needs the OpenTelemetry lab data; not run by the agent.

const APM = '/a/poortuna-clickhouse-observe-app/apm';
/** Lab data source and a live range (the plugin's default range is the fixture week, no lab data). */
const LAB = 'ds=shared_apm_traces&from=now-1h&to=now';

test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

test.describe('APM overview panels', () => {
  test('the three panels render under the charts', async ({ page }) => {
    await page.goto(`${APM}/services/ad/overview?${LAB}`);
    await expect(page.getByTestId('apm-overview-errors')).toBeVisible();
    await expect(page.getByTestId('apm-overview-dependencies')).toBeVisible();
    await expect(page.getByTestId('apm-overview-map')).toBeVisible();
    // The map card is a real one-hop canvas (compact: no find box or minimap).
    const map = page.getByTestId('apm-overview-map');
    await expect(map.locator('.react-flow__node').first()).toBeVisible();
    await expect(map.getByTestId('apm-map-find')).toHaveCount(0);
    await expect(map.locator('.react-flow__minimap')).toHaveCount(0);
  });

  test('View errors opens the Errors tab', async ({ page }) => {
    await page.goto(`${APM}/services/ad/overview?${LAB}`);
    await page.getByTestId('apm-overview-errors').getByRole('link', { name: 'View errors' }).click();
    await expect(page).toHaveURL(/\/services\/ad\/errors/);
    await expect(page.getByTestId('apm-errors')).toBeVisible();
  });

  test('View dependencies opens the Dependencies tab', async ({ page }) => {
    await page.goto(`${APM}/services/ad/overview?${LAB}`);
    await page.getByTestId('apm-overview-dependencies').getByRole('link', { name: 'View dependencies' }).click();
    await expect(page).toHaveURL(/\/services\/ad\/dependencies/);
    await expect(page.getByTestId('apm-service-dependencies')).toBeVisible();
  });

  test('Open service map focuses the map on the service', async ({ page }) => {
    await page.goto(`${APM}/services/ad/overview?${LAB}`);
    await page.getByTestId('apm-overview-map').getByRole('link', { name: 'Open service map' }).click();
    await expect(page).toHaveURL(/service-map.*focus=ad/);
    await expect(page.getByTestId('apm-service-map')).toBeVisible();
  });

  test('the errors table sorts and pages by five', async ({ page }) => {
    await page.goto(`${APM}/services/checkout/overview?${LAB}`);
    const errors = page.getByTestId('apm-overview-errors');
    await expect(errors.getByTestId('apm-overview-error-row').first()).toBeVisible();
    expect(await errors.getByTestId('apm-overview-error-row').count()).toBeLessThanOrEqual(5);
    const sort = errors.getByTestId('apm-overview-errors-sort-lastSeen');
    await sort.click();
    await expect(sort).toHaveAttribute('aria-sort', 'descending');
    await sort.click();
    await expect(sort).toHaveAttribute('aria-sort', 'ascending');
    await errors.getByTestId('apm-overview-errors-search').fill('zzz-no-such-error');
    await expect(errors.getByTestId('apm-overview-error-row')).toHaveCount(0);
  });

  test('the dependencies table sorts and pages by five', async ({ page }) => {
    await page.goto(`${APM}/services/frontend/overview?${LAB}`);
    const deps = page.getByTestId('apm-overview-dependencies');
    await expect(deps.getByTestId('apm-overview-dependency-row').first()).toBeVisible();
    expect(await deps.getByTestId('apm-overview-dependency-row').count()).toBeLessThanOrEqual(5);
    const sort = deps.getByTestId('apm-overview-dependencies-sort-latencyMs');
    await sort.click();
    await expect(sort).toHaveAttribute('aria-sort', 'descending');
    await sort.click();
    await expect(sort).toHaveAttribute('aria-sort', 'ascending');
    // The pager shows only when there are more than five dependencies.
    const pager = deps.getByTestId('apm-overview-pager');
    if (
      await pager
        .getByRole('button', { name: /next|2/i })
        .first()
        .isVisible()
    ) {
      await pager.getByRole('button', { name: '2' }).click();
      await expect(deps.getByTestId('apm-overview-dependency-row').first()).toBeVisible();
    }
  });
});
