// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seedance 2.5 drafts (inner#2410): the Draft switch holds a run at 480p, a node showing a draft carries its days
 * left, its generation panel makes the 1080p or 4K final from it in one press, a run of several drafts marks each
 * result, and the Extend tool offers the same switch.
 *
 * The switch shows only where our gateway runs the model, so the catalog is answered here as such a deployment's, as
 * relaxed-moderation.spec.ts does. No model is called: every run request is answered by the case itself.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { openTool, seedNode } from '../helpers/mini-tool';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

// The Generate panel hangs below its node; a taller window keeps it reachable.
test.use({ viewport: { width: 1440, height: 1000 } });

const MODEL = 'seedance-2.5-text-to-video';
const FINAL_MODEL = 'seedance-2.5-draft-final';
const DAY_MS = 86_400_000;
const WARNING_TOAST = '[data-sonner-toast][data-type="warning"]';
const ERROR_TOAST = '[data-sonner-toast][data-type="error"]';
const CLIP = readFileSync(join(__dirname, '../fixtures/mini-tools/driving.mp4'));

/** How the catalog describes a model reached only through our gateway. */
const GATEWAY_AVAILABILITY = { upstreams: [{ upstream: 'orime', weight: 0, configured: true, envVar: 'ORIME_API_KEY' }], exclusive: 'orime' };

/**
 * A price for the final in the shape the gateway publishes one, for a deployment whose gateway published none: the
 * estimate is still the page's own computation, and 4K costs more than 1080p as it does on the gateway.
 */
const FINAL_PRICE = {
  upstream: 'orime',
  fields: {},
  pricing: { kind: 'formula', base_price: 100_000, formula: '{"total_price": 100000 * (resolution = "4k" ? 10 : 5) * duration}', discount_rate: 100 },
  steps: [],
};

type CatalogModel = { name: string; availability: Record<string, unknown>; pricing_rules?: { upstreams?: unknown[] } };

let made: { page: Page; spaceId: string } | null = null;

test.afterEach(async () => {
  if (made !== null) await deleteSpace(made.page, made.spaceId);
  made = null;
});

/**
 * Answer the catalog as a deployment whose video models run on our gateway, where the Draft switch shows and a final
 * can be made.
 * @param page - The page.
 */
async function onOurGateway(page: Page): Promise<void> {
  await page.route('**/api/v1/models', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { data: { video: CatalogModel[] } };
    for (const model of body.data.video) model.availability.exclusive = 'orime';
    const final = body.data.video.find((model) => model.name === FINAL_MODEL);
    if (final !== undefined && (final.pricing_rules?.upstreams ?? []).length === 0) {
      final.availability = GATEWAY_AVAILABILITY;
      final.pricing_rules = { ...final.pricing_rules, upstreams: [FINAL_PRICE] };
    }
    await route.fulfill({ response, json: body });
  });
}

/**
 * Serve the seeded clips from a host the suite owns, so nothing reaches the public internet.
 * @param page - The page.
 */
async function serveClips(page: Page): Promise<void> {
  await page.route('https://smoke-media.test/**', (route) =>
    route.fulfill({ status: 200, body: CLIP, headers: { 'access-control-allow-origin': '*', 'content-type': 'video/mp4' } }),
  );
}

/**
 * Record every POST to a path and answer it with this status and error, so nothing runs.
 * @param page - The page.
 * @param path - The API path, from `/api/v1`.
 * @param status - The status to answer.
 * @param message - The error message to answer.
 * @returns The bodies sent, in order.
 */
async function answerPosts(page: Page, path: string, status: number, message: string): Promise<Record<string, unknown>[]> {
  const sent: Record<string, unknown>[] = [];
  await page.route(`**/api/v1${path}`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ status, json: { error: { code: status === 422 ? 'unprocessable_entity' : 'conflict', message } } });
  });
  return sent;
}

/**
 * Open the slot's Project on a canvas Space of its own, removed after the case.
 * @param page - The page.
 * @returns Where nodes are seeded.
 */
async function openCanvas(page: Page): Promise<{ projectId: string; spaceId: string }> {
  await onOurGateway(page);
  await serveClips(page);
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'canvas', `seedance-draft-${Date.now()}`);
  made = { page, spaceId };
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  return { projectId: smokeProjectId(), spaceId };
}

/**
 * A draft as a finished Seedance 2.5 run writes it on its result.
 * @param resultIndex - Its place among the run's results.
 * @param ageMs - How long ago it finished.
 * @returns The draft.
 */
function draftOf(resultIndex: number, ageMs: number): Record<string, unknown> {
  return { taskId: randomUUID(), resultIndex, createdAt: Date.now() - ageMs, duration: 8, aspectRatio: '16:9', videoSeconds: 0 };
}

/**
 * The draft the node's document holds now.
 * @param page - The page.
 * @param where - The Project and Space.
 * @param where.projectId - The Project.
 * @param where.spaceId - The Space.
 * @param nodeId - The node.
 * @returns Its `data.draft`.
 */
async function documentDraft(page: Page, where: { projectId: string; spaceId: string }, nodeId: string): Promise<unknown> {
  const at = await liveModuleUrl(page, CANVAS_SPACE);
  return page.evaluate(
    async ([pid, sid, id, url]: string[]) => {
      const canvas = (await import(/* @vite-ignore */ url!)) as {
        readCanvasGraph: (p: string, s: string) => { nodes: { id: string; data: { draft?: unknown } }[] };
      };
      return canvas.readCanvasGraph(pid!, sid!).nodes.find((node) => node.id === id)?.data.draft ?? null;
    },
    [where.projectId, where.spaceId, nodeId, at],
  );
}

/**
 * Seed a Seedance 2.5 text-to-video node and open its generation panel with a prompt written.
 * @param page - The page.
 * @param where - The Project and Space.
 * @returns Nothing; resolves once the prompt is written.
 */
async function openSeedancePanel(page: Page, where: { projectId: string; spaceId: string }): Promise<void> {
  const nodeId = randomUUID();
  await seedNode(page, where, nodeId, 'video', 0, { mode: 't2v', model: MODEL, modelByMode: { t2v: MODEL } });
  await visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`).click({ button: 'right', position: { x: 4, y: 4 } });
  await page.getByTestId('node-menu-generate').click();
  const editor = visibleSpace(page).getByTestId('generate-prompt-editor');
  await expect(editor).toBeVisible({ timeout: 15_000 });
  await editor.locator('.ProseMirror').click();
  await page.keyboard.type('a lighthouse at dusk');
}

/**
 * Seed a video node showing a draft and open its panel from the draft's badge.
 * @param page - The page.
 * @param where - The Project and Space.
 * @param draft - The draft it shows.
 * @returns The node's id.
 */
async function openDraftNode(page: Page, where: { projectId: string; spaceId: string }, draft: Record<string, unknown>): Promise<string> {
  const nodeId = randomUUID();
  await seedNode(page, where, nodeId, 'video', 0, {
    mode: 't2v', model: MODEL, modelByMode: { t2v: MODEL }, content: 'https://smoke-media.test/draft.mp4', mimeType: 'video/mp4', draft,
  });
  await visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`).getByTestId('draft-badge').click();
  await expect(visibleSpace(page).getByTestId('draft-final-strip')).toBeVisible({ timeout: 15_000 });
  return nodeId;
}

test('on our gateway, the Draft switch holds a Seedance 2.5 run at 480p and the run asks for a draft', async ({ page }) => {
  const sent = await answerPosts(page, '/canvas/tasks', 409, 'stopped by the test');
  await openSeedancePanel(page, await openCanvas(page));

  await visibleSpace(page).getByTestId('generate-video-params-trigger').click();
  const toggle = page.getByTestId('generate-param-draft-toggle');
  await expect(toggle).toBeVisible();
  await expect(page.getByTestId('generate-param-draft-toggle-hint')).toContainText('480p');
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();

  await expect(page.getByTestId('generate-video-resolution-option-480p'), 'the draft holds 480p').toHaveAttribute('aria-current', 'true');
  for (const other of ['720p', '1080p', '4k']) {
    await expect(page.getByTestId(`generate-video-resolution-option-${other}`), `${other} is held`).toHaveAttribute('aria-disabled', 'true');
  }
  await expect(page.getByTestId('generate-video-resolution-option-note')).toContainText('Draft fixes it at 480p');
  // Playwright waits on an aria-disabled control; a user's press goes through and is answered with why.
  await page.getByTestId('generate-video-resolution-option-1080p').click({ force: true });
  await expect(page.locator(WARNING_TOAST).filter({ hasText: 'Draft fixes it at 480p' })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('generate-video-resolution-option-480p'), 'a held press picks nothing').toHaveAttribute('aria-current', 'true');

  await page.keyboard.press('Escape');
  const pill = visibleSpace(page).getByTestId('generate-video-params-trigger');
  await expect(pill).toContainText('Draft');
  await expect(pill).toContainText('480p');

  const execute = page.getByTestId('generate-video-execute');
  await expect(execute).toBeEnabled({ timeout: 20_000 });
  await execute.click();
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  expect(sent[0]?.model).toBe(MODEL);
  expect(sent[0]?.params, 'the run asks for a 480p draft').toMatchObject({ draft: true, resolution: '480p' });
});

test('a node showing a draft carries its days left, and its badge opens the panel whose strip prices 1080p and 4K', async ({ page }) => {
  const where = await openCanvas(page);
  const catalog = (await (await page.request.get('/api/v1/models')).json()) as { data: { draft_valid_days: number } };
  const validDays = catalog.data.draft_valid_days;
  expect(validDays, 'the catalog says how long a draft lasts').toBeGreaterThan(3);
  // Finished three days and an hour ago: the day under way counts, so three whole days are gone.
  await openDraftNode(page, where, draftOf(0, 3 * DAY_MS + 3_600_000));

  await expect(visibleSpace(page).getByTestId('draft-badge')).toHaveText(`Draft · ${validDays - 3} days left`);
  const strip = visibleSpace(page).getByTestId('draft-final-strip');
  await expect(strip.getByTestId('draft-final-resolution-option-1080p')).toHaveAttribute('aria-current', 'true');
  await expect(strip.getByTestId('draft-final-resolution-option-4k')).toBeVisible();
  await expect(strip.getByTestId('draft-final-execute')).toBeEnabled();
  const credit = strip.getByTestId('draft-final-credit');
  await expect(credit).toBeVisible({ timeout: 15_000 });
  const at1080 = await credit.innerText();

  await strip.getByTestId('draft-final-resolution-option-4k').click();
  await expect(strip.getByTestId('draft-final-resolution-option-4k')).toHaveAttribute('aria-current', 'true');
  await expect.poll(() => credit.innerText(), { message: 'the estimate follows 4K', timeout: 15_000 }).not.toBe(at1080);
});

test('the final press sends one request naming the draft, and a refusal reads as a toast with the press open again', async ({ page }) => {
  const refusal = 'This draft can no longer be made final.';
  const sent = await answerPosts(page, '/canvas/tasks', 422, refusal);
  const where = await openCanvas(page);
  const draft = draftOf(0, DAY_MS);
  await openDraftNode(page, where, draft);

  const execute = visibleSpace(page).getByTestId('draft-final-execute');
  await execute.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]?.model).toBe(FINAL_MODEL);
  expect(sent[0]?.task_type).toBe('video');
  expect(sent[0]?.params, 'only the draft and the resolution are sent').toEqual({
    draft_of: { taskId: draft.taskId, resultIndex: 0 },
    resolution: '1080p',
  });

  await expect(page.locator(ERROR_TOAST).filter({ hasText: refusal })).toBeVisible({ timeout: 10_000 });
  await expect(execute).not.toHaveAttribute('aria-busy', 'true');
  await expect(execute).toBeEnabled();
  // Nothing was resent behind the refusal.
  expect(sent).toHaveLength(1);
  await execute.click();
  await expect.poll(() => sent.length, { message: 'the press can be made again' }).toBe(2);
});

test('an expired draft says so on the node and in the strip, and its final cannot be pressed', async ({ page }) => {
  const sent = await answerPosts(page, '/canvas/tasks', 409, 'stopped by the test');
  const where = await openCanvas(page);
  const catalog = (await (await page.request.get('/api/v1/models')).json()) as { data: { draft_valid_days: number } };
  await openDraftNode(page, where, draftOf(0, (catalog.data.draft_valid_days + 1) * DAY_MS));

  await expect(visibleSpace(page).getByTestId('draft-badge')).toHaveText('Draft · expired');
  const strip = visibleSpace(page).getByTestId('draft-final-strip');
  await expect(strip.getByTestId('draft-final-expired')).toBeVisible();
  await expect(strip.getByTestId('draft-final-execute')).toBeDisabled();
  expect(sent).toHaveLength(0);
});

test('every draft result is marked, and picking the second puts its draft on the node', async ({ page }) => {
  const where = await openCanvas(page);
  const first = draftOf(0, DAY_MS);
  const second = { ...draftOf(1, DAY_MS), taskId: first.taskId };
  const nodeId = randomUUID();
  await seedNode(page, where, nodeId, 'video', 0, {
    mode: 't2v',
    model: MODEL,
    modelByMode: { t2v: MODEL },
    content: 'https://smoke-media.test/first.mp4',
    mimeType: 'video/mp4',
    results: [
      { status: 'done', result: { content: 'https://smoke-media.test/first.mp4', mimeType: 'video/mp4', draft: first } },
      { status: 'done', result: { content: 'https://smoke-media.test/second.mp4', mimeType: 'video/mp4', draft: second } },
    ],
    selectedResult: 0,
    draft: first,
  });
  const node = visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`);
  await expect(node.getByTestId('node-result-0').getByTestId('result-cell-draft')).toBeVisible({ timeout: 15_000 });
  await expect(node.getByTestId('node-result-1').getByTestId('result-cell-draft')).toBeVisible();
  expect(await documentDraft(page, where, nodeId)).toEqual(first);

  await node.getByTestId('node-result-1').click();
  await expect.poll(() => documentDraft(page, where, nodeId), { message: 'the node shows the second draft' }).toEqual(second);
  await expect(node.getByTestId('draft-badge')).toBeVisible();
});

test('the Extend tool offers the Draft switch, holds 480p and sends a draft run', async ({ page }) => {
  const sent = await answerPosts(page, '/mini-tools', 409, 'stopped by the test');
  const where = await openCanvas(page);
  const source = randomUUID();
  await seedNode(page, where, source, 'video', 0, {
    content: 'https://smoke-media.test/source.mp4', mimeType: 'video/mp4', mediaWidth: 1280, mediaHeight: 720, duration: 5,
  });
  await openTool(page, source, 'video.extend');

  const toggle = page.getByTestId('generate-param-draft-toggle');
  await expect(toggle).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('generate-param-draft-toggle-hint')).toContainText('480p');
  await expect(page.getByTestId('mini-tool-draft-note')).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(page.getByTestId('generate-param-resolution-option-480p'), 'the draft holds 480p').toHaveAttribute('aria-current', 'true');
  for (const other of ['720p', '1080p', '4k']) {
    await expect(page.getByTestId(`generate-param-resolution-option-${other}`), `${other} is held`).toHaveAttribute('aria-disabled', 'true');
  }
  await expect(page.getByTestId('mini-tool-draft-note')).toBeVisible();

  await page.getByTestId('mini-tool-prompt').fill('the boat sails on');
  const run = page.getByTestId('mini-tool-run');
  await expect(run).toBeEnabled({ timeout: 15_000 });
  await run.click();
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  expect(sent[0]?.tool).toBe('video.extend');
  expect(sent[0]?.params, 'the run asks for a 480p draft').toMatchObject({ draft: true, resolution: '480p' });
});
