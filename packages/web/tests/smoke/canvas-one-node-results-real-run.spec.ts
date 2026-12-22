// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The two mini-tools whose one node takes every result, run once for real (inner#2467): layer decomposition and
 * group edit. Each is opened from its source node's Tools submenu and run at its cheapest settings; every picture
 * the upstream returned is on the one node, the strip under it picks which one shows, and splitting gives each a
 * node of its own.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, type Locator } from 'playwright/test';
import { test } from '../helpers/slot';

import { deleteSpace, visibleSpace } from '../helpers/space';
import { contentOf, documentNodes, ffmpeg, moveNode, nodeOf, openCanvas, openTool, probe, run, stored, upload, type Canvas } from '../helpers/video-canvas';

/** The fixture with a person in it. */
const PORTRAIT = resolve(__dirname, '../fixtures/mini-tools/portrait.jpg');

/** Where this run's pictures are put together. */
let MEDIA = '';

test.use({ viewport: { width: 1680, height: 950 }, actionTimeout: 20_000 });
test.setTimeout(30 * 60_000);

test.beforeAll(() => {
  MEDIA = mkdtempSync(join(tmpdir(), 'one-node-results-'));
  // A person before a plain band, so there is something to take apart; the band's colour makes the bytes new.
  const colour = (Date.now() % 0xffffff).toString(16).padStart(6, '0');
  for (const [name, y] of [['poster.jpg', 'ih*0.8'], ['reference.jpg', '0']] as const) {
    ffmpeg('-i', PORTRAIT, '-vf', `drawbox=x=0:y=${y}:w=iw:h=ih*0.2:color=0x${colour}:thickness=fill`, '-q:v', '3', join(MEDIA, name));
  }
});

test.afterAll(() => {
  if (MEDIA !== '') rmSync(MEDIA, { recursive: true, force: true });
});

/** One cell of a node's results, as the document holds it. */
interface Cell { status: string; result?: { content: string } }

/**
 * Set the panel's count, counted up from its lowest value.
 * @param c - The canvas.
 * @param steps - How many steps above the lowest.
 * @param shown - The value it then reads.
 */
async function setCount(c: Canvas, steps: number, shown: string): Promise<void> {
  const thumb = c.page.getByTestId('generate-param-max_images-slider').getByRole('slider');
  await thumb.press('Home');
  for (let i = 0; i < steps; i++) await thumb.press('ArrowRight');
  await expect(c.page.getByTestId('generate-param-max_images-value')).toHaveText(shown);
}

/**
 * Check a finished node: every result in its strip, a picked one shown, and a split that gives each its own node.
 * @param c - The canvas.
 * @param id - The run's node.
 * @returns The results' addresses in the order they came.
 */
async function checkResults(c: Canvas, id: string): Promise<string[]> {
  const node = (await documentNodes(c)).find((n) => n.id === id)!;
  const cells = (node.data.results ?? []) as Cell[];
  const contents = cells.map((cell) => cell.result?.content ?? '');
  expect(cells.length, 'several results on one node').toBeGreaterThan(1);
  expect(cells.map((cell) => cell.status)).toEqual(cells.map(() => 'done'));
  expect(node.content, 'the first one shows').toBe(contents[0]);

  const el: Locator = visibleSpace(c.page).locator(`.react-flow__node[data-id="${id}"]`);
  const last = cells.length - 1;
  await el.getByTestId(`node-result-${String(last)}`).click();
  await expect.poll(async () => (await documentNodes(c)).find((n) => n.id === id)!.content).toBe(contents[last]);

  const before = new Set((await documentNodes(c)).map((n) => n.id));
  await el.getByTestId('node-result-split').click();
  await expect.poll(async () => (await documentNodes(c)).filter((n) => !before.has(n.id) && n.type === 'image').map((n) => n.content).sort())
    .toEqual([...contents].sort());
  return contents;
}

/**
 * Undo the split, blank the node, then take the run back from the node's history: one row holds every result.
 * @param c - The canvas.
 * @param id - The run's node.
 * @param contents - The results' addresses in the order they came.
 */
async function checkRestore(c: Canvas, id: string, contents: readonly string[]): Promise<void> {
  const { page } = c;
  const onNode = async (): Promise<string> => (await documentNodes(c)).find((n) => n.id === id)!.content;
  await page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await documentNodes(c)).filter((n) => n.type === 'group').length).toBe(0);

  const el = visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`);
  await el.click({ button: 'right', position: { x: 40, y: 40 } });
  await page.getByTestId('node-menu-reset-image').click();
  await page.getByTestId('empty-image-execute').click();
  await expect.poll(async () => contents.includes(await onNode()), { timeout: 3 * 60_000 }).toBe(false);
  await expect(el.getByTestId('node-result-strip')).toHaveCount(0);

  await el.click({ button: 'right', position: { x: 40, y: 40 } });
  await page.getByTestId('node-menu-history').click();
  // The blank picture is the current row, so the one Restore button is the run's.
  await expect(page.getByTestId('node-history-restore')).toHaveCount(1, { timeout: 20_000 });
  await page.getByTestId('node-history-restore').click();
  await expect.poll(onNode).toBe(contents[0]);
  await page.getByTestId('node-history-close').click();
  await expect(el.locator('[data-testid^="node-result-"][aria-pressed]')).toHaveCount(contents.length);
}

/**
 * Replace the node's content with another node's: the set stays one row of the history, beside the blank picture's and
 * the new content's.
 * @param c - The canvas.
 * @param id - The run's node, showing its set.
 * @param from - The name of the node whose content it takes.
 */
async function checkReplace(c: Canvas, id: string, from: string): Promise<void> {
  const { page } = c;
  const el = visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`);
  // The split moved the view to its group; both nodes have to be on screen to be drawn.
  await page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Fit to viewport', exact: true }).click();
  await el.click({ button: 'right', position: { x: 40, y: 40 } });
  await page.getByTestId('node-menu-replace').click();
  await nodeOf(c, from).click();
  const content = await contentOf(c, from);
  await expect.poll(async () => (await documentNodes(c)).find((n) => n.id === id)!.content, { timeout: 30_000 }).toBe(content);
  await expect(el.getByTestId('node-result-strip')).toHaveCount(0);

  await el.click({ button: 'right', position: { x: 40, y: 40 } });
  await page.getByTestId('node-menu-history').click();
  await expect(page.getByTestId('node-history-row')).toHaveCount(3, { timeout: 20_000 });
  await page.getByTestId('node-history-close').click();
}

/**
 * Take the set back from the history, split it, put one of its pictures alone on the node, and take the set back again:
 * the set's row stays restorable while the node shows a picture of its own set by itself.
 * @param c - The canvas.
 * @param id - The run's node.
 * @param contents - The results' addresses in the order they came.
 */
async function checkPieceReplace(c: Canvas, id: string, contents: readonly string[]): Promise<void> {
  const { page } = c;
  const el = visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`);
  const fit = (): Promise<void> => page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Fit to viewport', exact: true }).click();
  const takeSetBack = async (): Promise<void> => {
    await el.click({ button: 'right', position: { x: 40, y: 40 } });
    await page.getByTestId('node-menu-history').click();
    // The run came first, so its row is the last one.
    await page.getByTestId('node-history-row').last().getByTestId('node-history-restore').click();
    await expect.poll(async () => (await documentNodes(c)).find((n) => n.id === id)!.content).toBe(contents[0]);
    await page.getByTestId('node-history-close').click();
    await expect(el.locator('[data-testid^="node-result-"][aria-pressed]')).toHaveCount(contents.length);
  };
  await takeSetBack();
  await el.getByTestId('node-result-split').click();
  const piece = async (): Promise<string | undefined> => (await documentNodes(c)).find((n) => n.id !== id && n.content === contents[1])?.id;
  await expect.poll(piece).toBeDefined();
  await fit();
  await el.click({ button: 'right', position: { x: 40, y: 40 } });
  await page.getByTestId('node-menu-replace').click();
  await visibleSpace(page).locator(`.react-flow__node[data-id="${(await piece())!}"]`).click();
  await expect.poll(async () => (await documentNodes(c)).find((n) => n.id === id)!.content, { timeout: 30_000 }).toBe(contents[1]);
  await expect(el.getByTestId('node-result-strip')).toHaveCount(0);
  await takeSetBack();
}

/**
 * Wait for a run's node, bring it near its sources and fill the view with them, so the strip is big enough to press.
 * @param c - The canvas.
 * @param id - The run's node.
 */
async function finished(c: Canvas, id: string): Promise<void> {
  await c.page.keyboard.press('Escape');
  await moveNode(c, id, { x: 350, y: 450 });
  await stored(c, [id]);
  await c.page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Fit to viewport', exact: true }).click();
}

test('layer decomposition lands its base and transparent layers on one node @needs-model @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'layers', MEDIA);
  try {
    await upload(c, 'poster.jpg');
    await openTool(c, 'poster.jpg', 'image.layers');
    await page.getByTestId('generate-param-resolution-option-1k').click();
    await setCount(c, 1, '3');
    const [id] = await run(c, 1);
    await finished(c, id);

    const contents = await checkResults(c, id);
    await checkRestore(c, id, contents);
    await checkReplace(c, id, 'poster.jpg');
    await checkPieceReplace(c, id, contents);
    const taken = contents.map((url) => probe(url).streams[0]);
    expect(taken.length).toBeLessThanOrEqual(3);
    const source = probe(await contentOf(c, 'poster.jpg')).streams[0];
    // The base comes first, at the picture's own shape; each layer after it keeps its transparency.
    expect(taken[0].width! / taken[0].height!).toBeCloseTo(source.width! / source.height!, 1);
    for (const layer of taken.slice(1)) expect(layer.pix_fmt).toMatch(/a/);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

test('a group edit lands every picture on one node at the size picked @needs-model @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'series', MEDIA);
  try {
    await upload(c, 'poster.jpg', 'reference.jpg');
    await openTool(c, 'poster.jpg', 'image.series');
    await page.getByTestId('mini-tool-slot-image.series-references').click();
    await nodeOf(c, 'reference.jpg').click();
    await expect(page.getByTestId('mini-tool-slot-image.series-references-thumb').first()).toBeVisible();
    // The source and one reference leave room for thirteen of the fifteen pictures.
    await page.getByTestId('generate-param-max_images-slider').getByRole('slider').press('End');
    await expect(page.getByTestId('generate-param-max_images-value')).toHaveText('13');
    await setCount(c, 1, '2');
    await page.getByTestId('mini-tool-prompt').fill('Two pictures of this same person: one in spring among blossoms, one in winter in the snow.');
    const [id] = await run(c, 1);
    await finished(c, id);

    const made = (await checkResults(c, id)).map((url) => probe(url).streams[0]);
    // The source is square, so following it at 2K asks for 2048 by 2048.
    expect(made.map((picture) => [picture.width, picture.height])).toEqual([[2048, 2048], [2048, 2048]]);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});
