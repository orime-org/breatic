// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Relaxed moderation (inner#2376): an account with no enterprise agreement sees the switch dimmed, a press opens the
 * application with its email written, and the server refuses a run asking for it; one with an agreement turns it on.
 * The switch shows only where our gateway runs the model, so the catalog is answered here as such a deployment's.
 */

import { randomUUID } from 'node:crypto';

import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { startNewConversation } from '../helpers/conversation';
import { answerRuns } from '../helpers/fake-run';
import { seedNode } from '../helpers/mini-tool';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { pressProposal } from '../helpers/proposal';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

// The Generate panel hangs below its node; a taller window keeps it reachable.
test.use({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });

const MODEL = 'seedream-v5.5-text-to-image';
const VIDEO_MODEL = 'wan-3.0-text-to-video';

let made: { page: Page; spaceId: string } | null = null;

test.afterEach(async () => {
  if (made !== null) await deleteSpace(made.page, made.spaceId);
  made = null;
});

/**
 * Answer the catalog as a deployment whose models run on our gateway, where the switch shows.
 * @param page - The page.
 */
async function onOurGateway(page: Page): Promise<void> {
  await page.route('**/api/v1/models', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { data: Record<'image' | 'video', { availability: Record<string, unknown> }[]> };
    for (const model of [...body.data.image, ...body.data.video]) model.availability.exclusive = 'orime';
    await route.fulfill({ response, json: body });
  });
}

/**
 * Answer the key plan as of an account with an agreement; whether the page is in mainland China stays the server's.
 * @param page - The page.
 */
async function withAgreement(page: Page): Promise<void> {
  await page.route('**/api/v1/projects/*/key-plan', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { data: Record<string, unknown> };
    await route.fulfill({ response, json: { ...body, data: { ...body.data, relaxedModeration: true } } });
  });
}

/**
 * Send every request as Cloudflare marks one from mainland China, before the page loads.
 * @param page - The page.
 */
async function fromMainland(page: Page): Promise<void> {
  await page.setExtraHTTPHeaders({ 'CF-IPCountry': 'CN' });
}

/**
 * Open an image node's settings on a model with the switch.
 * @param page - The signed-in page.
 * @param allowed - Answer the key plan as of an account with an agreement; as the server answers it when absent.
 * @returns The switch.
 */
async function openSettings(page: Page, allowed?: true): Promise<Locator> {
  await onOurGateway(page);
  if (allowed) await withAgreement(page);
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'canvas', `relaxed-${Date.now()}`);
  made = { page, spaceId };
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  const nodeId = randomUUID();
  await seedNode(page, { projectId: smokeProjectId(), spaceId }, nodeId, 'image', 0, { mode: 't2i', model: MODEL });
  await visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`).click({ button: 'right', position: { x: 4, y: 4 } });
  await page.getByTestId('node-menu-generate').click();
  const editor = visibleSpace(page).getByTestId('generate-prompt-editor');
  await expect(editor).toBeVisible({ timeout: 15_000 });
  await editor.locator('.ProseMirror').click();
  await page.keyboard.type('a lighthouse at dusk');
  await visibleSpace(page).getByTestId('generate-ratio-trigger').click();
  const toggle = page.getByTestId('generate-param-relaxed_moderation-toggle');
  await expect(toggle).toBeVisible();
  return toggle;
}

test('without an enterprise agreement, the switch is dimmed and a press opens an application already written', async ({ page }) => {
  const toggle = await openSettings(page);
  await expect(toggle).toHaveAttribute('aria-disabled', 'true');
  await expect(toggle).not.toBeChecked();
  // Playwright waits on an aria-disabled control; a user's press goes through.
  await toggle.click({ force: true });

  const dialog = page.getByRole('dialog', { name: 'Apply for Relaxed Moderation' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('contact@breatic.ai');
  await dialog.getByRole('button', { name: 'Copy email' }).click();
  await expect(page.getByText('Email copied')).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const account = (await (await page.request.get('/api/v1/auth/me')).json()) as { data: { user?: { email: string }; email?: string } };
  const email = account.data.user?.email ?? account.data.email ?? '';
  expect(email).toContain('@');
  expect(copied).toContain(`Breatic account: ${email}`);
  expect(await dialog.getByRole('link', { name: 'Write email' }).getAttribute('href')).toMatch(/^mailto:contact@breatic\.ai\?subject=.+&body=.+/);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(visibleSpace(page).getByTestId('generate-ratio-trigger')).not.toContainText('Relaxed Moderation');
});

test('without an enterprise agreement, the server refuses a run asking for it', async ({ page }) => {
  await openSmokeProject(page);
  const response = await page.request.post('/api/v1/canvas/tasks', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { project_id: smokeProjectId(), space_id: randomUUID(), task_type: 'image', model: MODEL, mode: 'append', params: { prompt: 'a red fox', relaxed_moderation: true } },
  });
  expect(response.status(), await response.text()).toBe(403);
  expect(await response.text()).toContain('Relaxed Moderation is only for enterprise accounts');
});

test('with an enterprise agreement, the switch turns on, shows in the summary and rides with the run', async ({ page }) => {
  const sent: Record<string, unknown>[] = [];
  await page.route('**/api/v1/canvas/tasks', async (route) => {
    sent.push((route.request().postDataJSON() as { params: Record<string, unknown> }).params);
    await route.fulfill({ status: 409, json: { error: { code: 'conflict', message: 'stopped by the test' } } });
  });
  const toggle = await openSettings(page, true);
  await expect(toggle).not.toHaveAttribute('aria-disabled');
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(visibleSpace(page).getByTestId('generate-ratio-trigger')).toContainText('Relaxed Moderation');
  await visibleSpace(page).getByTestId('generate-execute').click();
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  expect(sent[0]?.relaxed_moderation).toBe(true);
});

test('without an enterprise agreement, a video node that still holds the switch on runs with it off, as it shows', async ({ page }) => {
  const sent: Record<string, unknown>[] = [];
  await page.route('**/api/v1/canvas/tasks', async (route) => {
    sent.push((route.request().postDataJSON() as { params: Record<string, unknown> }).params);
    await route.fulfill({ status: 409, json: { error: { code: 'conflict', message: 'stopped by the test' } } });
  });
  await onOurGateway(page);
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'canvas', `relaxed-video-${Date.now()}`);
  made = { page, spaceId };
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  const nodeId = randomUUID();
  await seedNode(page, { projectId: smokeProjectId(), spaceId }, nodeId, 'video', 0, {
    mode: 't2v', model: VIDEO_MODEL, modelByMode: { t2v: VIDEO_MODEL }, paramsByModel: { [VIDEO_MODEL]: { relaxed_moderation: true } },
  });
  await visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`).click({ button: 'right', position: { x: 4, y: 4 } });
  await page.getByTestId('node-menu-generate').click();
  const editor = visibleSpace(page).getByTestId('generate-prompt-editor');
  await expect(editor).toBeVisible({ timeout: 15_000 });
  await editor.locator('.ProseMirror').click();
  await page.keyboard.type('a lighthouse at dusk');
  await expect(visibleSpace(page).getByTestId('generate-video-params-trigger')).not.toContainText('Relaxed Moderation');
  const execute = page.getByTestId('generate-video-execute');
  await expect(execute).toBeEnabled({ timeout: 20_000 });
  await execute.click();
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  expect(sent[0]?.relaxed_moderation).toBe(false);
});

test('when the server refuses the switch the page let on, the user reads why', async ({ page }) => {
  const toggle = await openSettings(page, true);
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press('Escape');
  await visibleSpace(page).getByTestId('generate-execute').click();
  await expect(page.getByText('Relaxed Moderation is only for enterprise accounts', { exact: false })).toBeVisible({ timeout: 15_000 });
});

const REGION_REFUSED = 'Relaxed Moderation isn\'t available in mainland China.';

test('from mainland China, the switch still turns on, and Generate with it on says it is not available there and sends nothing (inner#2429)', async ({ page }) => {
  const sent: unknown[] = [];
  await page.route('**/api/v1/canvas/tasks', async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 409, json: { error: { code: 'conflict', message: 'stopped by the test' } } });
  });
  await fromMainland(page);
  const toggle = await openSettings(page, true);
  await expect(toggle).not.toHaveAttribute('aria-disabled');
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press('Escape');
  await visibleSpace(page).getByTestId('generate-execute').click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: REGION_REFUSED })).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(sent).toHaveLength(0);
});

/** A card generating one picture with relaxed moderation on. */
const RELAXED_CARD = {
  placed: true,
  nodes: [{
    role: 'generate', type: 'image', name: 'Fox', mode: 't2i', model: MODEL,
    params: { aspect_ratio: '1:1', resolution: '1k', relaxed_moderation: true }, takesPrompt: true, prompt: [{ text: 'A red fox in snow.' }],
  }],
  edges: [], modelNote: '', rationale: '', groupName: 'Fox',
};

/**
 * Open a canvas as an account with an agreement, ask in chat and wait for the relaxed card the served turn proposes.
 * @param page - The page.
 * @param mainland - Press from mainland China.
 * @returns The card, and the bodies of every run request the page sent, each answered with a refusal.
 */
async function relaxedCard(page: Page, mainland: boolean): Promise<{ card: Locator; runs: unknown[] }> {
  if (mainland) await fromMainland(page);
  await onOurGateway(page);
  await withAgreement(page);
  const runs: unknown[] = [];
  await page.route('**/api/v1/canvas/runs', async (route) => {
    runs.push(route.request().postDataJSON());
    await route.fulfill({ status: 409, json: { error: { code: 'conflict', message: 'stopped by the test' } } });
  });
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'canvas', `relaxed-card-${Date.now()}`);
  made = { page, spaceId };
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  await answerRuns(page, () => [
    { type: 'data-conversation-titled', data: { title: 'relaxed card' } },
    { type: 'start', messageId: 'm-reply' },
    { type: 'start-step' },
    { type: 'tool-input-available', toolCallId: 'call-1', toolName: 'propose_canvas_action', input: { action: 'add_nodes' } },
    { type: 'tool-output-available', toolCallId: 'call-1', output: RELAXED_CARD },
    { type: 'finish-step' },
    { type: 'finish' },
  ]);
  await startNewConversation(page);
  const composer = page.getByTestId('chat-composer-box');
  await composer.fill('Set this up for me.');
  await composer.press('Enter');
  const card = page.getByTestId('proposal-card').last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  return { card, runs };
}

test('from mainland China, Run on a card asking relaxed moderation says it is not available there and places nothing (inner#2429)', async ({ page }) => {
  const { card, runs } = await relaxedCard(page, true);
  await pressProposal(page, card, { kind: 'run' });
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: REGION_REFUSED })).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(runs).toHaveLength(0);
  await expect(visibleSpace(page).locator('.react-flow__node')).toHaveCount(0);
});

test('from mainland China, Place on the same card still places it (inner#2429)', async ({ page }) => {
  const { card, runs } = await relaxedCard(page, true);
  await pressProposal(page, card, { kind: 'place' });
  await expect(visibleSpace(page).locator('.react-flow__node')).not.toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: REGION_REFUSED })).toHaveCount(0);
  expect(runs).toHaveLength(0);
});

test('outside mainland China, Run on the same card places it and asks the server to run it (inner#2429)', async ({ page }) => {
  const { card, runs } = await relaxedCard(page, false);
  await pressProposal(page, card, { kind: 'run' });
  await expect.poll(() => runs.length, { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(visibleSpace(page).locator('.react-flow__node')).not.toHaveCount(0);
});
