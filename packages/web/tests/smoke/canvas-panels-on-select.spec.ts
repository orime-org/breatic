// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a click on a canvas node opens (inner#2253): the generation panel below
 * it and its tools above it, each behind a switch in the shortcuts dialog,
 * both on by default, the canvas never moving.
 *
 * What the unit suite cannot reach: xyflow's real click, which writes the
 * selection it changed before it reports the click, the panels drawn around a
 * real node, and the switches remembered across a reload.
 *
 * Needs a running dev stack (`pnpm dev`).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { devices, expect, type BrowserContext, type Locator, type Page } from 'playwright/test';
import { stateFile, test } from '../helpers/slot';

import { dataOf } from '../helpers/api';
import { credentialsFor } from '../helpers/credentials';
import { wavBytes } from '../helpers/media-bytes';
import { seedNode, setNodeContent } from '../helpers/mini-tool';
import { cleanMembership, inviteMember } from '../helpers/project-members';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { createSpace, deleteSpace, openSpaceById, visibleSpace } from '../helpers/space';
import { solidPng } from '../helpers/upload';

/** As `canvas-selection-toolbar.spec.ts` sets it, so ControlOrMeta matches the canvas's modifier. */
const USER_AGENT = process.platform === 'darwin'
  ? devices['Desktop Chrome'].userAgent.replace(/\(Windows[^)]*\)/, '(Macintosh; Intel Mac OS X 10_15_7)')
  : devices['Desktop Chrome'].userAgent;

/** A picture this run makes itself, so no outside server is involved. */
const IMAGE = `data:image/png;base64,${solidPng(400, 300, [40, 120, 200]).toString('base64')}`;

/** A short clip from the fixtures, inlined so no outside server is involved. */
const VIDEO = `data:video/mp4;base64,${readFileSync(join(__dirname, '../fixtures/media-history.mp4')).toString('base64')}`;

let page: Page;
let projectId = '';
let spaceId = '';
/** The toast a drag on a locked node shows (`canvas.gate.locked`). */
const LOCKED_TOAST = 'This item is locked';
const spaces: string[] = [];

const nodeOf = (p: Page, id: string): Locator => visibleSpace(p).locator(`.react-flow__node[data-id="${id}"]`);
const generatePanel = (p: Page): Locator => visibleSpace(p).getByTestId('generate-prompt-editor');
const toolsBar = (p: Page): Locator => p.getByTestId('node-tools-bar');

/**
 * Seed an image node, with a picture in it unless asked for an empty one.
 * @param x - Its left.
 * @param filled - Whether it holds a picture.
 * @returns Its id.
 */
async function seedImage(x: number, filled = true): Promise<string> {
  const id = randomUUID();
  await seedNode(page, { projectId, spaceId }, id, 'image', x, filled ? { content: IMAGE, mimeType: 'image/png', size: 4_000 } : {});
  return id;
}

/**
 * Seed a node of any kind.
 * @param type - Its kind.
 * @param x - Its left.
 * @param data - Its data fields.
 * @returns Its id.
 */
async function seed(type: string, x: number, data: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await seedNode(page, { projectId, spaceId }, id, type, x, data);
  return id;
}

/**
 * The canvas viewport's transform.
 * @param p - The page.
 * @returns Its CSS transform.
 */
async function viewport(p: Page): Promise<string> {
  return visibleSpace(p).locator('.react-flow__viewport').evaluate((el) => (el as HTMLElement).style.transform);
}

/**
 * Click the middle of a node's body.
 * @param p - The page.
 * @param id - The node.
 * @param modifiers - Keys held.
 */
async function clickNode(p: Page, id: string, modifiers: Array<'ControlOrMeta'> = []): Promise<void> {
  await nodeOf(p, id).click({ modifiers });
}

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1680, height: 950 }, userAgent: USER_AGENT });
  await openSmokeProject(page);
  projectId = smokeProjectId();
  spaceId = await createSpace(page, 'canvas', `on-select-e2e-${Date.now()}`);
  spaces.push(spaceId);
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
});

test.afterEach(async () => {
  await page.keyboard.press('Escape');
  for (const id of spaces.splice(0)) await deleteSpace(page, id);
  await page.close();
});

test('a click on a picture shows its generation panel below and its tools above, and the canvas stays put', async () => {
  const id = await seedImage(0);
  const before = await viewport(page);
  await clickNode(page, id);
  await expect(generatePanel(page)).toBeVisible({ timeout: 15_000 });
  await expect(toolsBar(page)).toBeVisible();
  const node = (await nodeOf(page, id).boundingBox())!;
  const bar = (await toolsBar(page).boundingBox())!;
  const panel = (await generatePanel(page).boundingBox())!;
  expect(bar.y + bar.height).toBeLessThan(node.y);
  expect(panel.y).toBeGreaterThan(node.y + node.height);
  expect(await viewport(page)).toBe(before);
});

test('a tool picked from the bar opens its panel in place of the generation panel, and a click on the node keeps it', async () => {
  const id = await seedImage(0);
  await clickNode(page, id);
  await expect(toolsBar(page)).toBeVisible({ timeout: 15_000 });
  const first = toolsBar(page).locator('[data-testid^="node-tools-bar-tool-"]').first();
  const toolId = ((await first.getAttribute('data-testid')) ?? '').replace('node-tools-bar-tool-', '');
  await first.click();
  await expect(page.getByTestId('mini-tool-panel')).toBeVisible({ timeout: 15_000 });
  await expect(generatePanel(page)).toHaveCount(0);
  expect(toolId).not.toBe('');
  await clickNode(page, id);
  await page.waitForTimeout(400);
  await expect(page.getByTestId('mini-tool-panel')).toBeVisible();
  await expect(generatePanel(page)).toHaveCount(0);
});

test('an empty picture node gets the generation panel and no tools', async () => {
  const id = await seedImage(0, false);
  await clickNode(page, id);
  await expect(generatePanel(page)).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(400);
  await expect(toolsBar(page)).toHaveCount(0);
});

test('a plain click inside a multi-selection keeps it and opens nothing', async () => {
  const a = await seedImage(0);
  const b = await seedImage(400);
  await clickNode(page, a);
  await expect(generatePanel(page)).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Escape');
  await visibleSpace(page).locator('.react-flow__pane').click({ position: { x: 20, y: 20 } });
  await expect(generatePanel(page)).toHaveCount(0);
  await clickNode(page, a, ['ControlOrMeta']);
  await clickNode(page, b, ['ControlOrMeta']);
  await expect.poll(() => visibleSpace(page).locator('.react-flow__node.selected').count()).toBe(2);
  await page.waitForTimeout(400);
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
  await clickNode(page, a);
  await page.waitForTimeout(400);
  expect(await visibleSpace(page).locator('.react-flow__node.selected').count()).toBe(2);
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
});

test('a click straight from one picture to another moves the tools bar to the second', async () => {
  const a = await seedImage(0);
  const b = await seedImage(600);
  await clickNode(page, a);
  await expect(toolsBar(page)).toBeVisible({ timeout: 15_000 });
  await clickNode(page, b);
  await expect(toolsBar(page)).toBeVisible();
  const bar = (await toolsBar(page).boundingBox())!;
  const node = (await nodeOf(page, b).boundingBox())!;
  expect(Math.abs(bar.x + bar.width / 2 - (node.x + node.width / 2))).toBeLessThan(2);
  await expect(generatePanel(page)).toBeVisible();
});

test('a picture selected together with its sticky note counts as alone, as the plus and right-click Generate count it', async () => {
  const a = await seedImage(0);
  const note = await seed('annotation', 500, { content: 'note' });
  const boxes = [(await nodeOf(page, a).boundingBox())!, (await nodeOf(page, note).boundingBox())!];
  await page.mouse.move(Math.min(...boxes.map((b) => b.x)) - 30, Math.min(...boxes.map((b) => b.y)) - 30);
  await page.mouse.down();
  await page.mouse.move(Math.max(...boxes.map((b) => b.x + b.width)) + 30, Math.max(...boxes.map((b) => b.y + b.height)) + 30, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => visibleSpace(page).locator('.react-flow__node.selected').count()).toBe(2);
  await clickNode(page, a);
  await expect(generatePanel(page)).toBeVisible({ timeout: 15_000 });
  await expect(toolsBar(page)).toBeVisible();
  await expect.poll(() => visibleSpace(page).locator('.react-flow__node.selected').count()).toBe(1);
  await expect(nodeOf(page, a)).toHaveClass(/selected/);
});

test('a click on the strip above the player buttons of a video counts as a click on the picture', async () => {
  const id = await seed('video', 0, { content: VIDEO, mimeType: 'video/mp4' });
  await page.waitForTimeout(1500);
  const box = (await nodeOf(page, id).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 45);
  await expect(generatePanel(page)).toBeVisible({ timeout: 15_000 });
  await expect(toolsBar(page)).toBeVisible();
});

test('the tools bar steps aside while a tool panel is open on its node and comes back when it closes', async () => {
  const id = await seedImage(0);
  await clickNode(page, id);
  await expect(toolsBar(page)).toBeVisible({ timeout: 15_000 });
  await toolsBar(page).locator('[data-testid^="node-tools-bar-tool-"]').first().click();
  await expect(page.getByTestId('mini-tool-panel')).toBeVisible({ timeout: 15_000 });
  await expect(toolsBar(page)).toHaveCount(0);
  await page.getByTestId('mini-tool-panel-close').click();
  await expect(page.getByTestId('mini-tool-panel')).toHaveCount(0);
  await expect(nodeOf(page, id)).toHaveClass(/selected/);
  await expect(toolsBar(page)).toBeVisible();
});

test('pressing play on a node whose panel was closed leaves the panel closed', async () => {
  const id = await seed('audio', 0, { content: `data:audio/wav;base64,${wavBytes().toString('base64')}`, mimeType: 'audio/wav' });
  await nodeOf(page, id).click({ position: { x: 20, y: 20 } });
  await expect(generatePanel(page)).toBeVisible({ timeout: 15_000 });
  await page.locator('[data-canvas-panel]').first().getByRole('button', { name: 'Exit', exact: true }).click();
  await expect(generatePanel(page)).toHaveCount(0);
  await nodeOf(page, id).getByTestId('play-toggle').click();
  await page.waitForTimeout(500);
  await expect(nodeOf(page, id)).toHaveClass(/selected/);
  await expect(generatePanel(page)).toHaveCount(0);
});

test('a click inside the volume popover of a node whose panel was closed leaves the panel closed', async () => {
  const id = await seed('audio', 0, { content: `data:audio/wav;base64,${wavBytes().toString('base64')}`, mimeType: 'audio/wav' });
  await nodeOf(page, id).click({ position: { x: 20, y: 20 } });
  await expect(generatePanel(page)).toBeVisible({ timeout: 15_000 });
  await page.locator('[data-canvas-panel]').first().getByRole('button', { name: 'Exit', exact: true }).click();
  await expect(generatePanel(page)).toHaveCount(0);
  await nodeOf(page, id).getByTestId('volume-button').click();
  await page.getByTestId('volume-pct').click();
  await page.waitForTimeout(500);
  await expect(generatePanel(page)).toHaveCount(0);
});

test('tapping a handle on one picture and then on another connects them and opens no panels', async () => {
  const from = await seedImage(0);
  const to = await seedImage(500);
  await nodeOf(page, from).locator('.react-flow__handle.source').first().click();
  await page.waitForTimeout(300);
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
  await nodeOf(page, to).locator('.react-flow__handle.target').first().click();
  await expect(visibleSpace(page).locator('.react-flow__edge')).toHaveCount(1, { timeout: 10_000 });
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
});

test('a picture that gets its content while selected gets its tools bar', async () => {
  const id = await seedImage(0, false);
  await clickNode(page, id);
  await expect(generatePanel(page)).toBeVisible({ timeout: 15_000 });
  await expect(toolsBar(page)).toHaveCount(0);
  await setNodeContent(page, { projectId, spaceId }, id, IMAGE);
  await expect(toolsBar(page)).toBeVisible({ timeout: 10_000 });
});

test('a box drawn around one picture selects it and opens nothing', async () => {
  const id = await seedImage(0);
  const box = (await nodeOf(page, id).boundingBox())!;
  await page.mouse.move(box.x - 40, box.y - 40);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 40, box.y + box.height + 40, { steps: 10 });
  await page.mouse.up();
  await expect(nodeOf(page, id)).toHaveClass(/selected/);
  await page.waitForTimeout(400);
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
});

test('a click on a group opens nothing', async () => {
  const ids = [await seedImage(0), await seedImage(500)];
  const boxes = await Promise.all(ids.map(async (id) => (await nodeOf(page, id).boundingBox())!));
  await page.mouse.move(Math.min(...boxes.map((b) => b.x)) - 40, Math.min(...boxes.map((b) => b.y)) - 40);
  await page.mouse.down();
  await page.mouse.move(Math.max(...boxes.map((b) => b.x + b.width)) + 40, Math.max(...boxes.map((b) => b.y + b.height)) + 40, { steps: 10 });
  await page.mouse.up();
  await page.getByTestId('group-toolbar-group').click();
  const group = visibleSpace(page).locator('.react-flow__node-group').first();
  await expect(group).toBeVisible();
  const frame = (await group.boundingBox())!;
  await page.mouse.click(frame.x + frame.width / 2, frame.y + frame.height + 120);
  await expect(group).not.toHaveClass(/selected/);
  // The frame's own padding, outside every member.
  await page.mouse.click(frame.x + 8, frame.y + frame.height - 8);
  await expect(group).toHaveClass(/selected/);
  await page.waitForTimeout(400);
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
});

test('a click on a text node opens nothing', async () => {
  const id = await seed('text', 0);
  await clickNode(page, id);
  await expect(nodeOf(page, id)).toHaveClass(/selected/);
  await page.waitForTimeout(400);
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
});

test('dragging a node opens nothing', async () => {
  const id = await seedImage(0);
  const box = (await nodeOf(page, id).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
});

test('a drag on a locked node, which cannot move, opens nothing', async () => {
  const id = await seed('audio', 0, { content: `data:audio/wav;base64,${wavBytes().toString('base64')}`, mimeType: 'audio/wav', locked: true });
  const box = (await nodeOf(page, id).boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
});

test('a slip past the drag distance on a locked node tells the user it is locked and opens nothing', async () => {
  const id = await seed('audio', 0, { content: `data:audio/wav;base64,${wavBytes().toString('base64')}`, mimeType: 'audio/wav', locked: true });
  const box = (await nodeOf(page, id).boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 23.5, box.y + 20, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: LOCKED_TOAST })).toHaveCount(1);
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
});

test('a drag that starts on the strip above the player buttons of a video opens nothing', async () => {
  const id = await seed('video', 0, { content: VIDEO, mimeType: 'video/mp4' });
  await page.waitForTimeout(1500);
  const box = (await nodeOf(page, id).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 45);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height - 25, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
});

test('both switches turned off in the shortcuts dialog leave a click with the selection only, after a reload too', async () => {
  const id = await seedImage(0);
  await page.getByTestId('tool-shortcuts').click();
  const row = page.getByTestId('canvas-on-select-switches');
  await expect(row).toBeVisible();
  const generate = row.getByRole('switch', { name: 'Show the generation panel below it' });
  const tools = row.getByRole('switch', { name: 'Show its tools above it' });
  await expect(generate).toBeChecked();
  await expect(tools).toBeChecked();
  // One line when the dialog has room for it; read again until the opening animation has settled.
  await expect(async () => {
    const generateBox = (await generate.boundingBox())!;
    const toolsBox = (await tools.boundingBox())!;
    expect(Math.abs(generateBox.y - toolsBox.y)).toBeLessThan(2);
    expect((await row.boundingBox())!.height).toBeLessThan(40);
  }).toPass({ timeout: 5_000 });
  await generate.click();
  await tools.click();
  await page.keyboard.press('Escape');
  await clickNode(page, id);
  await page.waitForTimeout(500);
  await expect(nodeOf(page, id)).toHaveClass(/selected/);
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
  await page.reload();
  await openSpaceById(page, spaceId);
  await expect(nodeOf(page, id)).toBeVisible({ timeout: 20_000 });
  await clickNode(page, id);
  await page.waitForTimeout(500);
  await expect(generatePanel(page)).toHaveCount(0);
  await expect(toolsBar(page)).toHaveCount(0);
});

test('someone who can only view gets no switches and no panels from a click', async ({ browser, baseURL }) => {
  const id = await seedImage(0);
  // The editor's same click opens both, so an empty viewer screen is about the role.
  await clickNode(page, id);
  await expect(generatePanel(page)).toBeVisible({ timeout: 15_000 });
  await expect(toolsBar(page)).toBeVisible();

  let viewer: BrowserContext | undefined;
  let viewerId: string | undefined;
  try {
    viewer = await browser.newContext({ baseURL, storageState: stateFile('B'), userAgent: USER_AGENT, viewport: { width: 1680, height: 950 } });
    viewerId = (await dataOf<{ id: string }>(await viewer.request.get('/api/v1/auth/me'), 'read the viewer identity')).id;
    const seen = await inviteMember(page, viewer, projectId, credentialsFor('B').email, 'viewer');
    await seen.goto(page.url());
    await openSpaceById(seen, spaceId);
    await expect(nodeOf(seen, id)).toBeVisible({ timeout: 30_000 });
    await clickNode(seen, id);
    await seen.waitForTimeout(500);
    await expect(generatePanel(seen)).toHaveCount(0);
    await expect(toolsBar(seen)).toHaveCount(0);
    await seen.getByTestId('tool-shortcuts').click();
    await expect(seen.getByTestId('canvas-shortcuts-dialog')).toBeVisible();
    await expect(seen.getByTestId('canvas-on-select-switches')).toHaveCount(0);
  } finally {
    await viewer?.close();
    if (viewerId !== undefined) await cleanMembership(page, projectId, viewerId);
  }
});
