import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';

// APM service header metadata badges. Needs the OpenTelemetry lab data; not run by the agent.

const APM = '/a/poortuna-clickhouse-observe-app/apm';
const LAB = 'ds=shared_apm_traces&from=now-1h&to=now';

test.skip(!process.env.APM_LAB, 'needs the OpenTelemetry lab (APM_LAB=1)');

test.describe('APM service metadata badges', () => {
  test('the language badge opens a popover naming go', async ({ page }) => {
    await page.goto(`${APM}/services/checkout/overview?${LAB}`);
    await expect(page.getByTestId('apm-service-metadata')).toBeVisible();
    await page.getByTestId('apm-service-metadata-language').click();
    await expect(page.getByTestId('apm-service-metadata-language-popover')).toContainText('go');
  });
});
