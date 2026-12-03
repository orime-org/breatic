// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * BYOK settings (inner#1953): the avatar menu opens the dialog, the keys tab lists the upstreams side by side, one key
 * each, each saying what its key runs (inner#2160), a key that does not connect or is malformed is refused inline and
 * never saved, the models tab with no key points back to the keys tab and offers an OpenRouter key for a model
 * OpenRouter runs, and the generation panel still prices a run in credits for an account without a key.
 */

import { randomUUID } from 'node:crypto';

import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { seedNode } from '../helpers/mini-tool';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

// The Generate panel hangs below its node; a taller window keeps it reachable.
test.use({ viewport: { width: 1440, height: 1000 } });

let made: { page: Page; spaceId: string } | null = null;

test.afterEach(async () => {
  if (made !== null) await deleteSpace(made.page, made.spaceId);
  made = null;
});

/**
 * Open BYOK settings from the personal Studio's account menu.
 * @param page - The signed-in page.
 * @returns The dialog.
 */
async function openByok(page: Page): Promise<Locator> {
  const listed = (await (await page.request.get('/api/v1/studios')).json()) as { data: { slug: string; type: string }[] };
  const personal = listed.data.find((studio) => studio.type === 'personal')!;
  await page.goto(`/studio/${personal.slug}/projects`);
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByTestId('account-menu-byok').click();
  const dialog = page.getByTestId('byok-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'BYOK settings' })).toBeVisible();
  return dialog;
}

/**
 * How many keys the account holds, read from the server.
 * @param page - The signed-in page.
 * @returns The count.
 */
async function savedKeys(page: Page): Promise<number> {
  const view = (await (await page.request.get('/api/v1/account/byok')).json()) as { data: { keys: unknown[] } };
  return view.data.keys.length;
}

/**
 * Paste a key for OpenRouter and press Save, waiting for the server's answer.
 * @param page - The page.
 * @param dialog - The BYOK dialog.
 * @param key - The key to paste.
 * @returns The status the save answered and the reason it gave.
 */
async function saveOpenRouterKey(page: Page, dialog: Locator, key: string): Promise<{ status: number; reason: unknown }> {
  await dialog.getByTestId('byok-upstream-openrouter').click();
  const detail = dialog.getByTestId('byok-detail-openrouter');
  await detail.getByPlaceholder('Paste a key').fill(key);
  const answered = page.waitForResponse(
    (res) => res.request().method() === 'PUT' && new URL(res.url()).pathname === '/api/v1/account/byok/keys/openrouter',
    { timeout: 30_000 },
  );
  await detail.getByRole('button', { name: 'Save', exact: true }).click();
  const res = await answered;
  const body = (await res.json().catch(() => ({}))) as { error?: { reason?: unknown } };
  return { status: res.status(), reason: body.error?.reason };
}

/**
 * The top edge of an element.
 * @param target - The element.
 * @returns Its y.
 */
async function topOf(target: Locator): Promise<number> {
  return (await target.boundingBox())!.y;
}

test('the account menu opens BYOK settings on the keys tab, the upstreams side by side, each saying what its key runs', async ({ page }) => {
  expect(await savedKeys(page)).toBe(0);
  const dialog = await openByok(page);
  await expect(dialog.getByRole('tab', { name: 'Upstream keys' })).toHaveAttribute('aria-selected', 'true');

  // Three rows in the deployment's order, no groups and no search.
  const rows = ['openrouter', 'wavespeed', 'sandbase'].map((id) => dialog.getByTestId(`byok-upstream-${id}`));
  for (const row of rows) await expect(row).toBeVisible();
  const tops = await Promise.all(rows.map(topOf));
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  await expect(dialog.getByPlaceholder('Search upstreams')).toHaveCount(0);
  await expect(dialog.getByText(/^Not added/)).toHaveCount(0);

  // Each row says what its key runs: OpenRouter's the language models besides its media models.
  await expect(rows[0].getByTestId('byok-runs-summary')).toHaveText(/^Language models and \d+ media models?$/);
  for (const row of rows.slice(1)) await expect(row.getByTestId('byok-runs-summary')).toHaveText(/^\d+ media models?$/);

  // The first upstream is open, with where to get its key and every model its key runs.
  const detail = dialog.getByTestId('byok-detail-openrouter');
  await expect(detail).toBeVisible();
  await expect(detail.getByRole('link', { name: 'Get a key from OpenRouter' })).toHaveAttribute('href', /openrouter\.ai/);
  await expect(detail.getByTestId('byok-tag')).toHaveText(/^Language model · /);
  await expect(detail.getByTestId('byok-runs-llm')).toBeVisible();
  await expect(detail.getByTestId('byok-runs-image')).toBeVisible();

  await rows[2].click();
  await expect(dialog.getByTestId('byok-detail-sandbase')).toBeVisible();
  await expect(dialog.getByTestId('byok-detail-openrouter')).toHaveCount(0);
});

test('an OpenRouter key OpenRouter turns down is refused inline and nothing is saved @needs-model', async ({ page }) => {
  const dialog = await openByok(page);
  // Well formed, so it reaches OpenRouter's key endpoint, whose answer that it is not a key comes back as the reason.
  expect(await saveOpenRouterKey(page, dialog, `sk-or-v1-${'0'.repeat(64)}`)).toEqual({ status: 422, reason: 'invalid' });

  const detail = dialog.getByTestId('byok-detail-openrouter');
  await expect(detail.getByText('The key is invalid or has been revoked.', { exact: true })).toBeVisible();
  await expect(detail.getByText('Connected', { exact: true })).toHaveCount(0);
  await expect(dialog.getByTestId('byok-status-dot')).toHaveCount(0);
  expect(await savedKeys(page)).toBe(0);
});

test('a key with a space inside is refused without repeating it, and nothing is saved', async ({ page }) => {
  const dialog = await openByok(page);
  const pasted = 'sk-or-v1-abcd efgh-1234567890';
  // Refused by the server's own check, before any upstream is asked.
  expect(await saveOpenRouterKey(page, dialog, pasted)).toEqual({ status: 422, reason: 'key_malformed' });

  const detail = dialog.getByTestId('byok-detail-openrouter');
  await expect(
    detail.getByText('This key is not valid. Check it for extra characters and paste it again.', { exact: true }),
  ).toBeVisible();
  // The key stays in its field and nowhere else on the page.
  expect(await page.locator('body').innerText()).not.toContain('abcd');
  await expect(detail.getByPlaceholder('Paste a key')).toHaveValue(pasted);
  expect(await savedKeys(page)).toBe(0);
});

test('the models tab with no key points back to the keys tab', async ({ page }) => {
  const dialog = await openByok(page);
  await dialog.getByRole('tab', { name: 'Models' }).click();
  await expect(dialog.getByText(/^Add an upstream key, then choose here which upstream each model uses\./)).toBeVisible();
  await dialog.getByRole('button', { name: 'Add a key', exact: true }).click();
  await expect(dialog.getByRole('tab', { name: 'Upstream keys' })).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByTestId('byok-upstream-openrouter')).toBeVisible();
});

test('the generation panel prices a run in credits when the account holds no key', async ({ page }) => {
  const plans: { status: number; body: { data?: { models?: Record<string, unknown> } } }[] = [];
  page.on('response', async (res) => {
    if (/\/api\/v1\/projects\/[^/]+\/key-plan$/.test(new URL(res.url()).pathname)) {
      plans.push({ status: res.status(), body: await res.json().catch(() => ({})) });
    }
  });
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'canvas', `byok-estimate-${Date.now()}`);
  made = { page, spaceId };
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  const nodeId = randomUUID();
  await seedNode(page, { projectId: smokeProjectId(), spaceId }, nodeId, 'image', 0);

  await visibleSpace(page)
    .locator(`.react-flow__node[data-id="${nodeId}"]`)
    .click({ button: 'right', position: { x: 4, y: 4 } });
  await page.getByTestId('node-menu-generate').click();
  const editor = visibleSpace(page).getByTestId('generate-prompt-editor');
  await expect(editor).toBeVisible({ timeout: 15_000 });
  await editor.locator('.ProseMirror').click();
  await page.keyboard.type('a lighthouse at dusk');

  // The estimate waits for the Project's key plan, which names no model on an account key.
  const credit = visibleSpace(page).getByTestId('generate-credit');
  await expect(credit).toHaveText(/\d/, { timeout: 15_000 });
  await expect(credit).not.toContainText('no credits');
  expect(plans.length).toBeGreaterThan(0);
  expect(plans.every((plan) => plan.status === 200 && Object.keys(plan.body.data?.models ?? {}).length === 0)).toBe(true);
});

/** The account's team Studio this spec opens BYOK from, made the first time; a Studio is never deleted. */
const TEAM_STUDIO_NAME = 'BYOK smoke team';

test('a team Studio\'s account menu opens the same BYOK settings', async ({ page }) => {
  const studios = async (): Promise<{ name: string; slug: string; type: string }[]> =>
    ((await (await page.request.get('/api/v1/studios')).json()) as { data: { name: string; slug: string; type: string }[] }).data;
  let team = (await studios()).find((studio) => studio.type === 'team' && studio.name === TEAM_STUDIO_NAME);
  if (team === undefined) {
    const made = await page.request.post('/api/v1/studios', { data: { name: TEAM_STUDIO_NAME, slug: `byok-smoke-${Date.now().toString(36)}` } });
    expect(made.ok(), await made.text()).toBe(true);
    team = (await studios()).find((studio) => studio.type === 'team' && studio.name === TEAM_STUDIO_NAME)!;
  }
  await page.goto(`/studio/${team.slug}/projects`);
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByTestId('account-menu-byok').click();
  const dialog = page.getByTestId('byok-dialog');
  await expect(dialog.getByRole('heading', { name: 'BYOK settings' })).toBeVisible();
  await expect(dialog.getByRole('tab', { name: 'Upstream keys' })).toHaveAttribute('aria-selected', 'true');
});

/**
 * The first image model the catalog binds on SandBase, with its availability.
 * @param page - The signed-in page.
 * @returns Its name and availability.
 */
async function sandBaseImageModel(page: Page): Promise<{ name: string; availability: { upstreams: { upstream: string }[] } }> {
  const catalog = (await (await page.request.get('/api/v1/models')).json()) as { data: { image: { name: string; availability: { upstreams: { upstream: string }[] } }[] } };
  const model = catalog.data.image.find((entry) => entry.availability.upstreams.some((u) => u.upstream === 'sandbase'));
  if (model === undefined) throw new Error('the catalog binds no image model on SandBase');
  return model;
}

test('the models tab points a model at an upstream the account holds a key for', async ({ page }) => {
  // A key that connects needs a real upstream, so the account's settings are answered here with a SandBase key held.
  const model = await sandBaseImageModel(page);
  const real = ((await (await page.request.get('/api/v1/account/byok')).json()) as { data: Record<string, unknown> }).data;
  let chosen: { model: string; upstream: string }[] = [];
  const settings = (): Record<string, unknown> => ({
    ...real,
    keys: [{ upstream: 'sandbase', displayHint: '…beef', lastConnected: true, lastCheckedAt: new Date().toISOString(), lastBalanceState: null, lastBalanceAmount: null, lastBalanceCurrency: null, lastFailure: null, lastUsageTotal: null, lastUsageMonth: null }],
    models: chosen,
    choices: { [model.name]: ['sandbase'] },
  });
  const put: string[] = [];
  await page.route('**/api/v1/account/byok', (route) => route.fulfill({ json: { data: settings() } }));
  await page.route(`**/api/v1/account/byok/models/${model.name}`, async (route) => {
    put.push(route.request().postData() ?? '');
    chosen = [{ model: model.name, upstream: 'sandbase' }];
    await route.fulfill({ json: { data: null } });
  });

  const dialog = await openByok(page);
  await dialog.getByRole('tab', { name: 'Models' }).click();
  const row = dialog.getByTestId(`byok-model-${model.name}`);
  await expect(row.getByRole('combobox')).toHaveText('Platform key (uses credits)');
  await row.getByRole('combobox').click();
  await page.getByRole('option', { name: 'SandBase', exact: true }).click();

  await expect.poll(() => put).toEqual([JSON.stringify({ upstream: 'sandbase' })]);
  await expect(row.getByRole('combobox')).toHaveText('SandBase');
});

test('the generation panel says a model on the payer\'s own key uses no credits', async ({ page }) => {
  // The Project's key plan is answered here with every image model on the payer's own key.
  const catalog = (await (await page.request.get('/api/v1/models')).json()) as { data: { image: { name: string; availability: { upstreams: { upstream: string }[] } }[] } };
  const models = Object.fromEntries(catalog.data.image.map((entry) => [entry.name, { upstream: entry.availability.upstreams[0]?.upstream ?? 'wavespeed', availability: entry.availability }]));
  await page.route(/\/api\/v1\/projects\/[^/]+\/key-plan$/, (route) =>
    route.fulfill({ json: { data: { payer: 'self', llm: { usesAccountKey: false }, models, upstreamNames: {} } } }));
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'canvas', `byok-own-key-${Date.now()}`);
  made = { page, spaceId };
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  const nodeId = randomUUID();
  await seedNode(page, { projectId: smokeProjectId(), spaceId }, nodeId, 'image', 0);

  await visibleSpace(page)
    .locator(`.react-flow__node[data-id="${nodeId}"]`)
    .click({ button: 'right', position: { x: 4, y: 4 } });
  await page.getByTestId('node-menu-generate').click();
  await expect(visibleSpace(page).getByTestId('generate-prompt-editor')).toBeVisible({ timeout: 15_000 });

  const credit = visibleSpace(page).getByTestId('generate-credit');
  await expect(credit).toHaveText('Your key', { timeout: 15_000 });
  // The key mark stands in for the credits star.
  await expect(credit.locator('[data-icon="key"]')).toHaveCount(1);
  await expect(credit.locator('[data-icon="credits"]')).toHaveCount(0);
});

test('an OpenRouter key shows what it has spent, and is offered for a media model OpenRouter runs', async ({ page }) => {
  // A key that connects needs a real upstream, so the account's settings are answered here with an OpenRouter key held.
  const catalog = (await (await page.request.get('/api/v1/models')).json()) as { data: { image: { name: string; availability: { upstreams: { upstream: string }[] } }[] } };
  const model = catalog.data.image.find((entry) => entry.availability.upstreams.some((u) => u.upstream === 'openrouter'));
  if (model === undefined) throw new Error('the catalog binds no image model on OpenRouter');
  const real = ((await (await page.request.get('/api/v1/account/byok')).json()) as { data: Record<string, unknown> }).data;
  await page.route('**/api/v1/account/byok', (route) => route.fulfill({
    json: {
      data: {
        ...real,
        keys: [{ upstream: 'openrouter', displayHint: '…a1B2', lastConnected: true, lastCheckedAt: new Date().toISOString(), lastBalanceState: 'no_cap', lastBalanceAmount: null, lastBalanceCurrency: null, lastFailure: null, costsReadable: null, lastUsageTotal: '31.6', lastUsageMonth: '6.2' }],
        models: [],
        choices: { [model.name]: ['openrouter'] },
      },
    },
  }));

  const dialog = await openByok(page);
  const detail = dialog.getByTestId('byok-detail-openrouter');
  await expect(detail.getByText('This key has no spending limit.', { exact: true })).toBeVisible();
  await expect(detail.getByText('Used on this key: $31.60, $6.20 this month', { exact: true })).toBeVisible();

  await detail.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toContainText('language model calls and models set to it go back to the platform key');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();

  await dialog.getByRole('tab', { name: 'Models' }).click();
  const row = dialog.getByTestId(`byok-model-${model.name}`);
  await row.getByRole('combobox').click();
  await expect(page.getByRole('option', { name: 'OpenRouter', exact: true })).toBeVisible();
});
