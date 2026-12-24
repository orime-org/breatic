// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Replace a node's content with another node's (inner#2329).
 *
 * Right-click A, Replace, click B: A shows B's content, keeps its edge and the
 * `@A` chip downstream, and its history holds both contents so the old one
 * can be put back. Escape leaves A as it was.
 *
 * Needs a running dev stack (`pnpm dev`).
 */
import { randomBytes, randomUUID } from 'node:crypto';

import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { CANVAS_SPACE, TEXT_BODY, liveModuleUrl } from '../helpers/live-module';
import { seedNode } from '../helpers/mini-tool';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

let page: Page;
let projectId = '';
let spaceId = '';

test.use({ viewport: { width: 1680, height: 950 } });

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage();
  await openSmokeProject(page);
  projectId = smokeProjectId();
  spaceId = await createSpace(page, 'canvas', `replace-content-${Date.now()}`);
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
});

test.afterEach(async () => {
  if (spaceId !== '') await deleteSpace(page, spaceId);
  await page?.close();
  spaceId = '';
});

/**
 * A node element on the visible canvas.
 * @param id - The node id.
 * @returns Its locator.
 */
function nodeEl(id: string): ReturnType<Page['locator']> {
  return visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`);
}

/**
 * Add a node, and write words into it when it is a text node.
 * @param type - The node type.
 * @param position - Where it sits on the canvas.
 * @param position.x - Canvas x.
 * @param position.y - Canvas y.
 * @param words - A text node's words.
 * @returns The node's id.
 */
async function addNode(type: 'text' | 'image', position: { x: number; y: number }, words = ''): Promise<string> {
  const id = randomUUID();
  const canvasAt = await liveModuleUrl(page, CANVAS_SPACE);
  const bodyAt = await liveModuleUrl(page, TEXT_BODY);
  await page.evaluate(
    async ([pid, sid, nodeId, kind, x, y, text, canvasUrl, bodyUrl]) => {
      const canvas = (await import(/* @vite-ignore */ canvasUrl)) as {
        addNode: (p: string, s: string, n: unknown) => void;
        getTextBody: (p: string, s: string, id: string) => unknown;
      };
      const body = (await import(/* @vite-ignore */ bodyUrl)) as {
        writePlainTextIntoBody: (b: unknown, t: string) => void;
      };
      canvas.addNode(pid, sid, {
        id: nodeId, type: kind, position: { x, y },
        data: { name: `replace-${kind}`, createdAt: Date.now(), createdBy: 'replace-e2e', locked: false, attachments: [] },
      });
      if (text !== '') body.writePlainTextIntoBody(canvas.getTextBody(pid, sid, nodeId), text);
    },
    [projectId, spaceId, id, type, position.x, position.y, words, canvasAt, bodyAt] as const,
  );
  await expect(nodeEl(id)).toBeVisible({ timeout: 15_000 });
  if (words !== '') await expect(nodeEl(id)).toContainText(words);
  return id;
}

/**
 * Wire one node into another as a reference.
 * @param from - The upstream node.
 * @param to - The node it feeds.
 */
async function connect(from: string, to: string): Promise<void> {
  const canvasAt = await liveModuleUrl(page, CANVAS_SPACE);
  await page.evaluate(
    async ([pid, sid, source, target, canvasUrl]) => {
      const canvas = (await import(/* @vite-ignore */ canvasUrl)) as { addEdge: (p: string, s: string, e: unknown) => boolean };
      if (!canvas.addEdge(pid, sid, { id: `${source}->${target}`, source, target })) throw new Error('edge refused');
    },
    [projectId, spaceId, from, to, canvasAt] as const,
  );
}

/**
 * Pick one item off a node's context menu.
 * @param id - The node to right-click.
 * @param item - The menu item's test id.
 */
async function pickFromMenu(id: string, item: string): Promise<void> {
  await nodeEl(id).click({ button: 'right' });
  await page.getByTestId(item).click();
}

/**
 * Open the Generate panel on a node and put an `@` chip of its only upstream node in the prompt.
 * @param id - The generating node.
 * @param imageToImage - Whether to switch the panel to image-to-image first.
 * @returns The prompt editor.
 */
async function mentionUpstream(id: string, imageToImage = false): Promise<ReturnType<Page['locator']>> {
  await pickFromMenu(id, 'node-menu-generate');
  // Text-to-image, the default, takes no pictures, so a picture is offered only in image-to-image.
  if (imageToImage) {
    await page.getByTestId('generate-mode-trigger').click();
    await page.getByTestId('generate-mode-i2i').click();
  }
  const prompt = page.getByTestId('generate-prompt-editor');
  await prompt.click();
  await page.keyboard.type('Use @');
  await page.locator('[data-testid^="reference-mention-option-"]').first().click();
  await expect(prompt.locator('.reference-mention')).toHaveCount(1);
  return prompt;
}

/**
 * Replace a node's content by picking another node.
 * @param target - The node whose content is replaced.
 * @param source - The node whose content it takes.
 */
async function replace(target: string, source: string): Promise<void> {
  await pickFromMenu(target, 'node-menu-replace');
  await expect(page.getByTestId('reference-pick-banner')).toContainText('Click a node of the same kind to use its content');
  await expect(nodeEl(source)).toHaveClass(/canvas-pick-selectable/);
  await expect(nodeEl(target)).toHaveClass(/canvas-pick-dimmed/);
  const answered = page.waitForResponse((r) => r.url().includes('/canvas/paste') && r.request().method() === 'POST');
  await nodeEl(source).click();
  expect((await answered).ok()).toBe(true);
  await expect(page.getByTestId('reference-pick-banner')).toHaveCount(0);
}

/**
 * Upload bytes onto a node through its Upload menu item and wait for the picture.
 * @param id - The node.
 * @returns The picture's address.
 */
async function uploadOnto(id: string): Promise<string> {
  const chooser = page.waitForEvent('filechooser');
  await pickFromMenu(id, 'node-menu-upload');
  // Fresh bytes per run, so the upload is a real one rather than a dedup hit.
  await (await chooser).setFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: Buffer.concat([TINY_PNG, randomBytes(16)]) });
  await expect.poll(() => imageSrc(id), { timeout: 30_000 }).toMatch(/^https?:\/\//);
  return imageSrc(id);
}

/**
 * An image node's picture.
 * @param id - The node.
 * @returns Its `src`, or empty while it has none.
 */
async function imageSrc(id: string): Promise<string> {
  return nodeEl(id).locator('img').first().getAttribute('src', { timeout: 1_000 }).catch(() => '').then((src) => src ?? '');
}

test('Replace gives a text node another one\'s words, keeps its edge and @ chip, and History puts the old words back', async () => {
  const a = await addNode('text', { x: 0, y: 0 }, 'Old harbour words.');
  const b = await addNode('text', { x: 0, y: 420 }, 'New harbour words.');
  const g = await addNode('image', { x: 700, y: 0 });
  await connect(a, g);
  const prompt = await mentionUpstream(g);
  // The prompt box takes Escape itself, so the press comes from a button of the panel.
  await page.getByTestId('generate-exit').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('generate-exit')).toBeVisible();

  await replace(a, b);

  await expect(nodeEl(a)).toContainText('New harbour words.');
  await expect(nodeEl(b)).toContainText('New harbour words.');
  await expect(visibleSpace(page).locator(`.react-flow__edge[data-id="${a}->${g}"]`)).toHaveCount(1);
  await pickFromMenu(g, 'node-menu-generate');
  await expect(prompt.locator('.reference-mention')).toHaveCount(1);

  await pickFromMenu(a, 'node-menu-history');
  const rows = page.getByTestId('node-history-row');
  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  const old = rows.filter({ hasText: 'Old harbour words.' });
  await old.getByTestId('node-history-restore').click();
  await expect(nodeEl(a)).toContainText('Old harbour words.');
});

test('a History panel open on the node lists the replacement without being reopened', async () => {
  const a = await addNode('text', { x: 0, y: 0 }, 'Words before.');
  const b = await addNode('text', { x: 0, y: 420 }, 'Words after.');
  await pickFromMenu(a, 'node-menu-history');
  const rows = page.getByTestId('node-history-row');
  await expect(rows).toHaveCount(0, { timeout: 20_000 });

  await replace(a, b);

  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  await expect(rows.filter({ hasText: 'Words before.' })).toHaveCount(1);
});

test('the node says Replacing until its new content lands', async () => {
  const a = await addNode('text', { x: 0, y: 0 }, 'Words before.');
  const b = await addNode('text', { x: 0, y: 420 }, 'Words after.');
  // Held back so the in-flight state is on screen long enough to see.
  await page.route('**/canvas/paste', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.continue();
  });
  await pickFromMenu(a, 'node-menu-replace');
  await nodeEl(b).click();

  await expect(nodeEl(a).getByTestId('node-replacing')).toHaveText('Replacing…');
  await expect(nodeEl(a)).toContainText('Words after.', { timeout: 10_000 });
  await expect(nodeEl(a).getByTestId('node-replacing')).toHaveCount(0);
});

test('Escape ends a Replace pick and leaves the node as it was', async () => {
  const a = await addNode('text', { x: 0, y: 0 }, 'Keep these words.');
  const b = await addNode('text', { x: 0, y: 420 }, 'Other words.');
  await pickFromMenu(a, 'node-menu-replace');
  await expect(page.getByTestId('reference-pick-banner')).toBeVisible();
  // The closing menu takes an Escape pressed while it is still on the page.
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('reference-pick-banner')).toHaveCount(0);
  await nodeEl(b).click();
  await expect(nodeEl(a)).toContainText('Keep these words.');
});

test('Escape closes the history, and a task list opened during a Replace pick', async () => {
  const a = await addNode('image', { x: 0, y: 0 });
  const b = randomUUID();
  await seedNode(page, { projectId, spaceId }, b, 'image', 420, { taskCounts: { running: 0, done: 1, failed: 0 } });
  await pickFromMenu(a, 'node-menu-history');
  await expect(page.getByTestId('node-history-close')).toBeVisible();
  // The closing menu takes an Escape pressed while it is still on the page.
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('node-history-close')).toHaveCount(0);

  await pickFromMenu(a, 'node-menu-replace');
  await expect(page.getByTestId('reference-pick-banner')).toBeVisible();
  await nodeEl(b).getByTestId('task-count-done').click();
  await expect(page.getByTestId('reference-pick-banner')).toHaveCount(0);
  await expect(page.getByTestId('node-task-panel-title')).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('node-task-panel-title')).toHaveCount(0);
});

test('Replace gives an image node another one\'s picture, its @ chip follows, and History puts the old one back @needs-ingest @needs-storage', async () => {
  // The panel opens beside its node, so the generating node sits where its panel stays on screen.
  const a = await addNode('image', { x: -150, y: 0 });
  const b = await addNode('image', { x: -150, y: 420 });
  const g = await addNode('image', { x: -500, y: 0 });
  const oldSrc = await uploadOnto(a);
  const newSrc = await uploadOnto(b);
  await connect(a, g);
  const prompt = await mentionUpstream(g, true);
  await expect(prompt.locator('.reference-mention img')).toHaveAttribute('src', oldSrc);
  await page.keyboard.press('Escape');

  await replace(a, b);

  await expect.poll(() => imageSrc(a), { timeout: 15_000 }).toBe(newSrc);
  await pickFromMenu(g, 'node-menu-generate');
  await expect(prompt.locator('.reference-mention img')).toHaveAttribute('src', newSrc);

  await pickFromMenu(a, 'node-menu-history');
  const rows = page.getByTestId('node-history-row');
  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  await rows.filter({ has: page.getByTestId('node-history-restore') }).getByTestId('node-history-restore').click();
  await expect.poll(() => imageSrc(a), { timeout: 15_000 }).toBe(oldSrc);
});
