import { expect } from '@grafana/plugin-e2e';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { test } from '../fixtures';
import { VisualizePage } from '../pages/VisualizePage';

// Save permissions come from Grafana's dashboard/folder permissions, not the org role: a Viewer
// with Editor permission on a folder or a dashboard can save there; a disabled save button says why
// on hover.

const LOGIN = 'e2e-perm-viewer';
const PASSWORD = 'e2e-perm-viewer-pw';
const FOLDER = { uid: 'e2epermfold', title: 'E2E perm folder' };
const RO_FOLDER = { uid: 'e2epermro', title: 'E2E perm readonly' };
const EDITABLE = { uid: 'e2epermedit', title: 'E2E perm editable' };
const VIEW_ONLY = { uid: 'e2epermview', title: 'E2E perm view only' };

const ok = async (res: { ok(): boolean; status(): number; text(): Promise<string> }, allow: number[] = []) => {
  if (!res.ok() && !allow.includes(res.status())) {
    throw new Error(`${res.status()} ${await res.text()}`);
  }
};

/** The viewer user, with Edit on FOLDER and on EDITABLE (in a folder they can only view). */
async function setup(api: APIRequestContext): Promise<void> {
  await ok(await api.post('/api/admin/users', { data: { name: LOGIN, login: LOGIN, password: PASSWORD } }), [412]);
  const user = await (await api.get(`/api/users/lookup?loginOrEmail=${LOGIN}`)).json();
  await ok(await api.patch(`/api/org/users/${user.id}`, { data: { role: 'Viewer' } }));
  for (const f of [FOLDER, RO_FOLDER]) {
    await ok(await api.post('/api/folders', { data: f }), [409, 412]);
  }
  for (const [d, folderUid] of [[EDITABLE, RO_FOLDER.uid], [VIEW_ONLY, RO_FOLDER.uid]] as const) {
    await ok(
      await api.post('/api/dashboards/db', {
        data: {
          dashboard: { ...d, panels: [{ id: 1, type: 'text', title: 'Note', gridPos: { x: 0, y: 0, w: 12, h: 8 } }] },
          folderUid,
          overwrite: true,
        },
      })
    );
  }
  const items = [
    { role: 'Viewer', permission: 1 },
    { role: 'Editor', permission: 2 },
    { userId: user.id, permission: 2 },
  ];
  await ok(await api.post(`/api/folders/${FOLDER.uid}/permissions`, { data: { items } }));
  await ok(await api.post(`/api/dashboards/uid/${EDITABLE.uid}/permissions`, { data: { items } }));
}

async function viewerPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  await ok(await context.request.post('/login', { data: { user: LOGIN, password: PASSWORD } }));
  const page = await context.newPage();
  // A new user gets Grafana's "What's new" dialog over the page (at any moment): close it whenever it shows.
  const news = page.getByRole('dialog', { name: "What's new in Grafana" });
  await page.addLocatorHandler(news, async () => {
    await news.getByRole('button', { name: 'Close' }).click();
  });
  return page;
}

test.describe('save permissions (Viewer role, Editor on a folder and a dashboard)', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page.request);
  });

  test('Visualize saves a new dashboard into the editable folder', async ({ browser }) => {
    const page = await viewerPage(browser);
    const viz = new VisualizePage(page);
    await viz.open();
    await viz.addField('ServiceName');
    const save = page.getByRole('button', { name: 'Save', exact: true });
    await expect(save).not.toHaveAttribute('aria-disabled', 'true');
    await save.click();
    const dialog = page.getByRole('dialog', { name: 'Save Lens visualization' });
    await expect(dialog.getByRole('radio', { name: 'New' })).toBeEnabled();
    await expect(dialog.getByRole('radio', { name: 'Existing' })).toBeEnabled();
    // Only the folder they can edit; not the top level (Viewers can't create there).
    await expect(dialog.getByLabel('Folder')).toHaveValue(FOLDER.title);
    const title = `Perm e2e ${Date.now().toString(36)}`;
    await dialog.getByLabel(/^Title/).fill(title);
    await dialog.getByRole('button', { name: 'Save and go to dashboard' }).click();
    await expect(page).toHaveURL(/\/d\//);
    const uid = new URL(page.url()).pathname.split('/')[2];
    const saved = await (await page.request.get(`/api/dashboards/uid/${uid}`)).json();
    expect(saved.meta.folderUid).toBe(FOLDER.uid);
    await page.request.delete(`/api/dashboards/uid/${uid}`);
    await page.context().close();
  });

  test('Existing lists only dashboards the user can edit', async ({ browser }) => {
    const page = await viewerPage(browser);
    const viz = new VisualizePage(page);
    await viz.open();
    await viz.addField('ServiceName');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Save Lens visualization' });
    await dialog.getByRole('radio', { name: 'Existing' }).check({ force: true });
    await dialog.getByLabel('Select dashboard').click();
    await dialog.getByLabel('Select dashboard').fill('E2E perm');
    await expect(page.getByRole('option', { name: new RegExp(EDITABLE.title) })).toBeVisible();
    await expect(page.getByRole('option', { name: new RegExp(VIEW_ONLY.title) })).toHaveCount(0);
    await page.context().close();
  });

  test('Save and return on a view-only dashboard is disabled and says why on hover', async ({ browser }) => {
    const page = await viewerPage(browser);
    const viz = new VisualizePage(page);
    await viz.open({ dash: VIEW_ONLY.uid, panel: '1' });
    await viz.addField('ServiceName');
    const back = page.getByRole('button', { name: 'Save and return' });
    await expect(back).toHaveAttribute('aria-disabled', 'true');
    await back.hover();
    await expect(page.getByRole('tooltip')).toContainText(`can view the dashboard "${VIEW_ONLY.title}" but not edit it`);
    await page.context().close();
  });

  test('a blank chart: Save is disabled and says why on hover', async ({ browser }) => {
    const page = await viewerPage(browser);
    await new VisualizePage(page).open();
    const save = page.getByRole('button', { name: 'Save', exact: true });
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    await save.hover();
    await expect(page.getByRole('tooltip')).toContainText('Add a field to build a chart first');
    await page.context().close();
  });
});
