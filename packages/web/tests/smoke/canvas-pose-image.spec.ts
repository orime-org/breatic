// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pose images on the canvas (inner#1827): figures are posed in a panel under a picture node, drawn into that node, are
 * there again when the panel is reopened or the picture is taken back from the history, and are put into words for the
 * node the picture is a reference of. The generation request is read, never sent.
 */
import type { PoseScene } from '@breatic/shared';
import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { changeLanguage } from '../helpers/language';
import { deleteSpace, visibleSpace } from '../helpers/space';
import { documentNodes, openCanvas, type Canvas } from '../helpers/video-canvas';

// The panel hangs below its node, and has to be on screen whole.
test.use({ viewport: { width: 1680, height: 1200 }, actionTimeout: 20_000 });
test.setTimeout(5 * 60_000);

let c: Canvas;

test.beforeEach(async ({ page }) => {
  c = await openCanvas(page, 'pose', '');
});

test.afterEach(async () => {
  await c.page.keyboard.press('Escape');
  await deleteSpace(c.page, c.spaceId);
});

/**
 * Make an empty picture node from the pane's menu.
 * @param x - Where on the pane, across, from 0 to 1.
 * @param y - Where on the pane, down, from 0 to 1.
 * @returns Its id.
 */
async function pictureNode(x: number, y: number): Promise<string> {
  const before = new Set((await documentNodes(c)).map((n) => n.id));
  const box = (await visibleSpace(c.page).locator('.react-flow__pane').boundingBox())!;
  await c.page.mouse.click(box.x + box.width * x, box.y + box.height * y, { button: 'right' });
  await c.page.getByTestId('create-node-image').click();
  let id = '';
  await expect.poll(async () => { id = (await documentNodes(c)).find((n) => !before.has(n.id))?.id ?? ''; return id; }).not.toBe('');
  return id;
}

/**
 * A node on screen.
 * @param id - The node.
 * @returns Its locator.
 */
const nodeEl = (id: string): Locator => visibleSpace(c.page).locator(`.react-flow__node[data-id="${id}"]`);

/**
 * Open the pose panel from the node's menu. An empty canvas frames its first node in the middle, which would leave the
 * end of the panel under the viewport's own buttons, so the node is dragged to the top first.
 * @param id - The node.
 */
async function openPose(id: string): Promise<void> {
  const [node, pane] = [(await nodeEl(id).boundingBox())!, (await visibleSpace(c.page).locator('.react-flow__pane').boundingBox())!];
  if (node.y - pane.y > 150) {
    await c.page.mouse.move(node.x + 60, node.y + 60);
    await c.page.mouse.down();
    await c.page.mouse.move(node.x + 60, pane.y + 120, { steps: 8 });
    await c.page.mouse.up();
    await expect.poll(async () => (await nodeEl(id).boundingBox())!.y - pane.y).toBeLessThan(150);
  }
  await nodeEl(id).click({ button: 'right', position: { x: 60, y: 60 } });
  await c.page.getByTestId('node-menu-pose').click();
  await expect(c.page.getByTestId('pose-panel')).toBeVisible();
}

/**
 * Draw the picture into the node and wait until the document holds it.
 * @param id - The node.
 * @returns The picture's address and the figures kept with it.
 */
async function create(id: string): Promise<{ content: string; pose: PoseScene }> {
  const node = async (): Promise<Awaited<ReturnType<typeof documentNodes>>[number]> => (await documentNodes(c)).find((n) => n.id === id)!;
  const old = (await node()).content;
  await c.page.getByTestId('pose-create').click();
  await expect(c.page.getByTestId('pose-panel')).toHaveCount(0, { timeout: 60_000 });
  await expect.poll(async () => { const { content } = await node(); return content !== old && /^https?:/.test(content); }, { timeout: 3 * 60_000 }).toBe(true);
  const { content, data } = await node();
  return { content, pose: data.pose as PoseScene };
}

/**
 * What a stored picture is made of.
 * @param url - The picture's address.
 * @returns Its size, and how many pixels each colour covers.
 */
async function colorsOf(url: string): Promise<{ size: [number, number]; counts: Record<string, number> }> {
  return c.page.evaluate(async (address) => {
    const bitmap = await createImageBitmap(await (await fetch(address)).blob());
    const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    pen.drawImage(bitmap, 0, 0);
    const { data } = pen.getImageData(0, 0, bitmap.width, bitmap.height);
    const counts: Record<string, number> = {};
    for (let i = 0; i < data.length; i += 4) {
      const color = `#${((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!).toString(16).padStart(6, '0')}`;
      counts[color] = (counts[color] ?? 0) + 1;
    }
    return { size: [bitmap.width, bitmap.height] as [number, number], counts };
  }, url);
}

/**
 * Drag a handle by some pixels.
 * @param page - The page.
 * @param testId - The handle.
 * @param dx - Across.
 * @param dy - Down.
 */
async function drag(page: Page, testId: string, dx: number, dy: number): Promise<void> {
  const box = (await page.getByTestId(testId).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 6 });
  await page.mouse.up();
}

test('figures posed in the panel become the node\'s picture and are there again afterwards', async ({ page }) => {
  const id = await pictureNode(0.4, 0.1);
  await openPose(id);
  await page.getByTestId('pose-ratio-16:9').click();
  await page.getByTestId('pose-row-1').click();
  await page.getByTestId('pose-preset-sit').click();
  await page.getByTestId('pose-facing-left').click();

  // A dragged hand is one step, which the keys take back and give again.
  const hand = page.getByTestId('pose-handle-rHa');
  const before = (await hand.boundingBox())!;
  await drag(page, 'pose-handle-rHa', -20, -60);
  const raised = (await hand.boundingBox())!;
  expect(raised.y).toBeLessThan(before.y - 20);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => Math.abs((await hand.boundingBox())!.y - before.y)).toBeLessThan(1);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => Math.abs((await hand.boundingBox())!.y - raised.y)).toBeLessThan(1);

  await page.getByTestId('pose-add-animal').click();
  await page.getByTestId('pose-add-dog').click();
  // Delete takes the chosen figure, never the node.
  await page.getByTestId('pose-add-person').click();
  await expect(page.locator('[data-testid^="pose-row-"]')).toHaveCount(3);
  await page.keyboard.press('Delete');
  await expect(page.locator('[data-testid^="pose-row-"]')).toHaveCount(2);

  const first = await create(id);
  expect(first.pose.figures.map((f) => f.kind)).toEqual(['person', 'dog']);
  const drawn = await colorsOf(first.content);
  expect(drawn.size).toEqual([first.pose.w, first.pose.h]);
  expect(drawn.size[0] / drawn.size[1]).toBeCloseTo(16 / 9, 1);
  // Trunk, right arm, right leg and left leg: the words name the parts by these colours.
  for (const color of ['#8d99ae', '#1d6fd1', '#157a4a', '#7b2cbf']) expect(drawn.counts[color] ?? 0, color).toBeGreaterThan(500);
  expect(drawn.counts['#ffffff']).toBeGreaterThan(drawn.size[0] * drawn.size[1] / 2);

  // Opened again it has the same figures, and another picture made from them joins the history.
  await openPose(id);
  await expect(page.locator('[data-testid^="pose-row-"]')).toHaveCount(2);
  await page.getByTestId('pose-row-1').click();
  await expect(page.getByTestId('pose-facing-left')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId(/^pose-delete-(?!1$)/).click();
  const second = await create(id);
  expect(second.pose.figures).toHaveLength(1);

  await nodeEl(id).click({ button: 'right', position: { x: 60, y: 60 } });
  await page.getByTestId('node-menu-history').click();
  await page.getByTestId('node-history-restore').first().click();
  await expect.poll(async () => (await documentNodes(c)).find((n) => n.id === id)!.content).toBe(first.content);
  expect((await documentNodes(c)).find((n) => n.id === id)!.data.pose).toEqual(first.pose);
});

test('the panel keeps its size whoever is chosen, and its buttons share their rows evenly', async ({ page }) => {
  const id = await pictureNode(0.4, 0.1);
  await openPose(id);
  const box = async (testId: string): Promise<{ x: number; y: number; width: number; height: number }> => (await page.getByTestId(testId).boundingBox())!;
  const panel = await box('pose-panel');
  const create = await box('pose-create');
  for (const [one, other] of [['pose-add-person', 'pose-add-animal'], ['pose-gender-female', 'pose-gender-male'], ['pose-age-child', 'pose-age-elder']]) {
    expect((await box(one!)).width, other).toBeCloseTo((await box(other!)).width, 0);
  }

  await page.getByTestId('pose-add-animal').click();
  const picture = page.getByTestId('pose-add-dog').locator('svg');
  await expect(picture).toHaveCSS('width', '28px');
  await expect(picture).toHaveCSS('height', '22px');
  await page.getByTestId('pose-add-dog').click();
  await expect(page.getByTestId('pose-age-child')).toHaveCount(0);
  const now = await box('pose-panel');
  expect([Math.round(now.width), Math.round(now.height)]).toEqual([Math.round(panel.width), Math.round(panel.height)]);
  expect((await box('pose-create')).y).toBeCloseTo(create.y, 0);
  // A setting's name is right above its buttons; the height left over is below them all.
  const facing = await box('pose-facing-front');
  const name = (await page.getByTestId('pose-panel').getByText('Facing', { exact: true }).filter({ visible: true }).boundingBox())!;
  expect(facing.y - name.y - name.height).toBeLessThan(10);

  // Also in a language whose longer names take a person's settings past the height of the picture.
  await changeLanguage(page, 'ru');
  const size = async (): Promise<number[]> => { const [whole, button] = [await box('pose-panel'), await box('pose-create')]; return [whole.width, whole.height, button.y - whole.y].map(Math.round); };
  const animal = await size();
  expect(animal[1]).toBeGreaterThan(Math.round(panel.height));
  await page.getByTestId('pose-row-1').click();
  await expect(page.getByTestId('pose-age-child')).toBeVisible();
  expect(await size()).toEqual(animal);
  for (const row of ['pose-delete-1', 'pose-delete-2']) await page.getByTestId(row).click();
  expect(await size()).toEqual(animal);
});

test('a prompt that mentions a pose image says what its figures are doing', async ({ page }) => {
  const source = await pictureNode(0.15, 0.1);
  await openPose(source);
  await page.getByTestId('pose-row-1').click();
  await page.getByTestId('pose-preset-kneel').click();
  await page.getByTestId('pose-facing-back').click();
  const { content } = await create(source);

  const target = await pictureNode(0.75, 0.1);
  const [out, into] = [(await nodeEl(source).locator('.react-flow__handle.source').first().boundingBox())!, (await nodeEl(target).locator('.react-flow__handle.target').first().boundingBox())!];
  await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
  await page.mouse.down();
  await page.mouse.move(into.x + into.width / 2, into.y + into.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(visibleSpace(page).locator('.react-flow__edge')).toHaveCount(1);

  await nodeEl(target).click({ button: 'right', position: { x: 60, y: 60 } });
  await page.getByTestId('node-menu-generate').click();
  // A new node makes a picture from words alone, which takes no reference.
  await page.getByTestId('generate-mode-trigger').click();
  await page.getByTestId('generate-mode-i2i').click();
  const editor = page.getByTestId('generate-prompt-editor');
  await editor.click();
  await page.keyboard.type('a knight at dawn as ');
  await page.keyboard.type('@');
  await page.getByTestId(`reference-mention-option-${source}`).click();

  // The words show under the picture, on the chip in the prompt.
  await editor.locator('[data-reference-mention]').hover();
  const note = page.getByTestId('hover-preview-note');
  await expect(note).toContainText('kneeling');
  // Whole lines of 16 pixels: none is cut in half where it scrolls.
  const words = await note.locator('[data-radix-scroll-area-viewport]').evaluate((el) => el.clientHeight);
  expect(words).toBeGreaterThan(120);
  expect(words % 16).toBe(0);
  await expect(note).toContainText('back');
  await page.mouse.move(5, 5);

  let sent: { params: { prompt: string; images: string[] } } | undefined;
  await page.route('**/canvas/tasks', async (route) => {
    sent = route.request().postDataJSON() as typeof sent;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { id: crypto.randomUUID(), status: 'queued' } }) });
  });
  await page.getByTestId('generate-execute').click();
  await expect.poll(() => sent, { timeout: 20_000 }).toBeDefined();
  expect(sent!.params.images).toEqual([content]);
  const [said, typed] = sent!.params.prompt.split('\n\n');
  expect(said).toContain('{{ref:images:1}}');
  expect(said).toContain('kneeling');
  expect(typed.trim()).toBe('a knight at dawn as {{ref:images:1}}');
});
