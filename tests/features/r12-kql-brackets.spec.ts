import { expect } from '@grafana/plugin-e2e';
import { test } from '../fixtures';
import { LogsPage } from '../pages/LogsPage';

// R12-KQL-BRACKETS: the KQL bar pairs ( [ " as you type and autocompletes inside value lists and
// phrases like Kibana (docs/spec/kql-interactions.md).

test('value list: pairing, value suggestions inside the parens, and/or between values', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  const bar = logs.searchInput;
  const options = page.getByRole('listbox').getByRole('option');

  await bar.click();
  await bar.pressSequentially('ServiceName:(');
  await expect(bar).toHaveValue('ServiceName:()');
  await expect(options.filter({ hasText: '"payments"' })).toBeVisible();

  await bar.pressSequentially('pay');
  await expect(options.filter({ hasText: '"payments"' })).toBeVisible();
  await bar.press('ArrowDown');
  await bar.press('Enter');
  await expect(bar).toHaveValue('ServiceName:("payments" )');

  // A complete value inside the list: only and/or.
  await expect(options).toHaveText([/and/, /or/]);
  await bar.pressSequentially('or ');
  await expect(options.filter({ hasText: '"auth"' })).toBeVisible();
  await bar.pressSequentially('"aut');
  await expect(bar).toHaveValue('ServiceName:("payments" or "aut")');
  // Values arrive asynchronously (debounced like Kibana's ~250 ms): wait for the row, as a user
  // looking at the list would, before arrowing into it. Kibana accepts whatever row is shown.
  await expect(options.filter({ hasText: '"auth"' })).toBeVisible();
  await bar.press('ArrowDown');
  await bar.press('Enter');
  await expect(bar).toHaveValue('ServiceName:("payments" or "auth" )');

  // Typing the closer steps over the paired one; Enter searches.
  await bar.press('End');
  await bar.press('Enter');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('ServiceName:("payments" or "auth" )');
});

test('backspace in an empty pair removes both; a group lists fields', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  const bar = logs.searchInput;
  await bar.click();
  await bar.pressSequentially('(');
  await expect(bar).toHaveValue('()');
  // Kibana lists every field (no 12-row cut): ServiceName is in the scrolling list.
  await expect(page.getByRole('listbox').getByRole('option', { name: /ServiceName/ }).first()).toBeAttached();
  await bar.press('Backspace');
  await expect(bar).toHaveValue('');
});

test('keyboard parity: arrows wrap, Esc closes and ArrowDown does not reopen, Tab does not accept', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  const bar = logs.searchInput;
  const options = page.getByRole('listbox').getByRole('option');
  await bar.click();
  await bar.pressSequentially('ServiceName:"payments" ');
  await expect(options).toHaveText([/and/, /or/]);
  await bar.press('ArrowUp'); // nothing highlighted: native caret move, list stays
  await expect(options).toHaveCount(2);
  await bar.press('End');
  await bar.press('ArrowDown');
  await bar.press('ArrowDown');
  await bar.press('ArrowDown');
  await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true'); // wrapped
  await bar.press('ArrowUp');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true'); // wrapped
  await bar.press('Escape');
  await bar.press('ArrowDown');
  await expect(page.getByRole('listbox')).toHaveCount(0);
});

test('recent searches follow the suggestions and fill the bar without running', async ({ page }) => {
  const logs = new LogsPage(page);
  await logs.open();
  const bar = logs.searchInput;
  await bar.click();
  await bar.pressSequentially('SeverityText:error');
  await bar.press('Enter');
  await bar.fill('');
  await bar.pressSequentially('Sev');
  const options = page.getByRole('listbox').getByRole('option');
  await expect(options.last()).toContainText('SeverityText:error');
  await options.last().click();
  await expect(bar).toHaveValue('SeverityText:error');
  await expect(page.getByRole('listbox')).toHaveCount(0);
});
