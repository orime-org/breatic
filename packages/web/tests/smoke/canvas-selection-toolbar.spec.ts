// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The selection toolbar's arrange, batch download and insert into Document
 * (inner#2226), in a real browser.
 *
 * The unit tests pin the layouts, the file names and where an insert lands in
 * the body; this file walks what a person does: marquee or group nodes, press
 * the toolbar, and read the canvas, the saved zip and the Document back.
 *
 *   pnpm --filter @breatic/web test:smoke tests/smoke/canvas-selection-toolbar.spec.ts
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { devices, expect, type BrowserContext, type Locator, type Page } from 'playwright/test';
import { stateFile, test } from '../helpers/slot';

import { dataOf } from '../helpers/api';
import { credentialsFor } from '../helpers/credentials';
import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { cleanMembership, inviteMember } from '../helpers/project-members';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { createSpace, deleteSpace, openSpaceById, visibleSpace } from '../helpers/space';
import { dropFile, uniquePicture } from '../helpers/upload';

const PHOTO = readFileSync(join(__dirname, '../fixtures/dish.jpg'));

/**
 * The browser's user agent for this file, as `selection-add-node.spec.ts` sets
 * it: the suite's Desktop Chrome agent says Windows, so the canvas takes
 * Control for undo, and on a Mac host Playwright's ControlOrMeta presses Cmd.
 */
const USER_AGENT = process.platform === 'darwin'
  ? devices['Desktop Chrome'].userAgent.replace(/\(Windows[^)]*\)/, '(Macintosh; Intel Mac OS X 10_15_7)')
  : devices['Desktop Chrome'].userAgent;

/** The step across a row: the node, the task counts beside it and the gap (`drop-layout.ts`). */
const ACROSS = 34 + 24;

let page: Page;
let projectId = '';
const spaces: string[] = [];

interface Placed {
  id: string;
  type: string;
  parentId: string | null;
  x: number;
  y: number;
  width: number | null;
  height: number | null;
}

const nodeOf = (id: string): Locator => visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`);

/**
 * The canvas Space on screen.
 * @returns Its id.
 */
async function canvasId(): Promise<string> {
  return (await visibleSpace(page).getAttribute('data-space-outlet')) ?? '';
}

/**
 * Adds an empty node of a type at a place.
 * @param id - Its id.
 * @param type - Its type.
 * @param x - Its left.
 * @param y - Its top.
 */
async function seed(id: string, type: string, x: number, y: number): Promise<void> {
  const at = await liveModuleUrl(page, CANVAS_SPACE);
  const sid = await canvasId();
  await page.evaluate(
    async ([url, pid, space, nodeId, nodeType, left, top]: [string, string, string, string, string, number, number]) => {
      const canvas = (await import(/* @vite-ignore */ url)) as { addNode: (p: string, s: string, n: unknown) => void };
      canvas.addNode(pid, space, {
        id: nodeId,
        type: nodeType,
        position: { x: left, y: top },
        data: { name: nodeId.slice(0, 6), createdAt: Date.now(), createdBy: 'toolbar-e2e', locked: false, attachments: [] },
      });
    },
    [at, projectId, sid, id, type, x, y] as [string, string, string, string, string, number, number],
  );
}

/**
 * Frames everything and waits for these nodes to be drawn: the canvas draws
 * only the nodes in view.
 * @param ids - The nodes.
 */
async function fitAround(ids: readonly string[]): Promise<void> {
  await fit();
  // Zoomed out from the fit, so the toolbar above the selection clears the tab bar.
  await page.getByTestId('zoom-readout-trigger').click();
  await page.getByTestId('zoom-preset-50').click();
  await page.waitForTimeout(400);
  for (const id of ids) await expect(nodeOf(id)).toBeVisible({ timeout: 15_000 });
}

/**
 * Every node the document holds, as stored.
 * @returns The nodes.
 */
async function stored(): Promise<Placed[]> {
  const at = await liveModuleUrl(page, CANVAS_SPACE);
  const sid = await canvasId();
  return page.evaluate(
    async ([url, pid, space]: [string, string, string]) => {
      const canvas = (await import(/* @vite-ignore */ url)) as {
        readCanvasGraph: (p: string, s: string) => { nodes: Array<{ id: string; type: string; parentId?: string; position: { x: number; y: number }; data?: { width?: number; height?: number } }> };
      };
      return canvas.readCanvasGraph(pid, space).nodes.map((n) => ({
        id: n.id,
        type: n.type,
        parentId: n.parentId ?? null,
        x: n.position.x,
        y: n.position.y,
        width: typeof n.data?.width === 'number' ? n.data.width : null,
        height: typeof n.data?.height === 'number' ? n.data.height : null,
      }));
    },
    [at, projectId, sid] as [string, string, string],
  );
}

/**
 * Draws a marquee around these nodes.
 * @param ids - The nodes.
 */
async function marquee(ids: readonly string[]): Promise<void> {
  const boxes = await Promise.all(ids.map(async (id) => (await nodeOf(id).boundingBox())!));
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  await page.mouse.move(left - 30, top - 30);
  await page.mouse.down();
  await page.mouse.move(right + 30, bottom + 30, { steps: 10 });
  await page.mouse.up();
  await expect(page.getByTestId('group-selection-toolbar')).toBeVisible();
}

/**
 * Frames everything on the canvas and zooms out so the nodes fit.
 */
async function fit(): Promise<void> {
  await page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Fit to viewport', exact: true }).click();
  await page.waitForTimeout(600);
}

/**
 * Arranges the selection in a layout from the toolbar.
 * @param layout - grid, row or column.
 */
async function arrange(layout: 'grid' | 'row' | 'column'): Promise<void> {
  await page.getByTestId('group-toolbar-arrange').click();
  await page.getByTestId(`group-toolbar-arrange-${layout}`).click();
  // The menu hands the keyboard back to the toolbar once it has closed.
  await expect(page.getByTestId(`group-toolbar-arrange-${layout}`)).toHaveCount(0);
  await expect(page.getByTestId('group-toolbar-arrange')).toBeFocused();
}

/**
 * Drops a picture of this run's own and waits for its node to show it.
 * @returns The node's id.
 */
async function dropPhoto(): Promise<string> {
  const before = await visibleSpace(page).locator('.react-flow__node').evaluateAll((els) => els.map((el) => el.getAttribute('data-id')));
  await dropFile(page, 'dish.jpg', 'image/jpeg', uniquePicture(PHOTO));
  const made = visibleSpace(page).locator(`.react-flow__node${before.map((id) => `:not([data-id="${id}"])`).join('')}`);
  await expect(made).toHaveCount(1, { timeout: 30_000 });
  await expect(made.getByTestId('image-node-img')).toHaveAttribute('src', /^https?:\/\//, { timeout: 120_000 });
  return (await made.getAttribute('data-id'))!;
}

/**
 * The file names a zip's central directory lists.
 * @param bytes - The zip.
 * @returns Each entry's name, in order.
 */
function zipEntryNames(bytes: Buffer): string[] {
  const names: string[] = [];
  for (let at = 0; at + 46 <= bytes.length; at += 1) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) continue;
    const length = bytes.readUInt16LE(at + 28);
    names.push(bytes.subarray(at + 46, at + 46 + length).toString('utf8'));
    at += 45 + length;
  }
  return names;
}

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1680, height: 950 }, userAgent: USER_AGENT });
  await openSmokeProject(page);
  projectId = smokeProjectId();
  spaces.push(await createSpace(page, 'canvas', `toolbar-e2e-${Date.now()}`));
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
});

test.afterEach(async () => {
  for (const id of spaces.splice(0)) await deleteSpace(page, id);
  await page.close();
});

test('a marquee arranged in a row lines up from its top-left corner, and one undo puts it back', async () => {
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  await seed(ids[0]!, 'image', 0, 0);
  await seed(ids[1]!, 'image', 700, 260);
  await seed(ids[2]!, 'image', 300, 600);
  await fitAround(ids);
  const before = await stored();
  await marquee(ids);

  await arrange('row');

  await expect.poll(async () => {
    const after = await stored();
    return ids.map((id) => after.find((n) => n.id === id)!.y);
  }).toEqual([0, 0, 0]);
  const after = await stored();
  const xs = ids.map((id) => after.find((n) => n.id === id)!.x);
  const width = (await nodeOf(ids[0]!).boundingBox())!.width / (await visibleSpace(page).locator('.react-flow__viewport').evaluate(
    (el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a,
  ));
  expect(xs[0]).toBe(0);
  // Reading order: the node at 260 is in the second row, the one at 600 in the third.
  expect(xs[1]! - xs[0]!).toBeCloseTo(width + ACROSS, 0);
  expect(xs[2]! - xs[1]!).toBeCloseTo(width + ACROSS, 0);

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await stored()).map((n) => [n.id, n.x, n.y])).toEqual(before.map((n) => [n.id, n.x, n.y]));
});

test('a group arranged in a column stacks its members inside and fits around them', async () => {
  const ids = [randomUUID(), randomUUID()];
  await seed(ids[0]!, 'image', 0, 0);
  await seed(ids[1]!, 'image', 900, 500);
  await fitAround(ids);
  await marquee(ids);
  await page.getByTestId('group-toolbar-group').click();
  await expect(page.getByTestId('group-toolbar-ungroup')).toBeVisible();

  await arrange('column');

  await expect.poll(async () => {
    const nodes = await stored();
    return ids.map((id) => nodes.find((n) => n.id === id)!.x);
  }).toEqual([24, 24]);
  const nodes = await stored();
  const group = nodes.find((n) => n.type === 'group')!;
  const [first, second] = ids.map((id) => nodes.find((n) => n.id === id)!);
  expect(first!.y).toBe(24);
  const memberHeight = second!.y - 24 - first!.y;
  expect(memberHeight).toBeGreaterThan(0);
  expect(group.height).toBeCloseTo(second!.y + memberHeight + 24, 0);
});

test('a marquee around an existing group arranges inside it, as clicking the group does', async () => {
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  await seed(ids[0]!, 'image', 0, 0);
  await seed(ids[1]!, 'image', 600, 300);
  await seed(ids[2]!, 'image', 200, 700);
  await fitAround(ids);
  await marquee(ids);
  await page.getByTestId('group-toolbar-group').click();
  await expect(page.getByTestId('group-toolbar-ungroup')).toBeVisible();
  const pane = (await visibleSpace(page).locator('.react-flow__pane').boundingBox())!;
  await page.mouse.click(pane.x + 20, pane.y + pane.height - 20);
  await expect(page.getByTestId('group-selection-toolbar')).toHaveCount(0);

  // A box around the whole group selects its members too; it is still the group.
  const box = (await visibleSpace(page).locator('.react-flow__node-group').first().boundingBox())!;
  await page.mouse.move(box.x - 30, box.y - 30);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 30, box.y + box.height + 30, { steps: 10 });
  await page.mouse.up();
  await expect(page.getByTestId('group-toolbar-ungroup')).toBeVisible();
  await arrange('row');

  await expect.poll(async () => {
    const nodes = await stored();
    return ids.map((id) => nodes.find((n) => n.id === id)!.y);
  }).toEqual([24, 24, 24]);
});

test('downloading two pictures saves one zip holding both under their names', async () => {
  const first = await dropPhoto();
  const second = await dropPhoto();
  await fitAround([first, second]);
  await marquee([first, second]);

  const saved = page.waitForEvent('download');
  await page.getByTestId('group-toolbar-download').click();
  const download = await saved;

  expect(download.suggestedFilename()).toMatch(/^toolbar-e2e-\d+\.zip$/);
  const bytes = readFileSync(await download.path());
  const names = zipEntryNames(bytes);
  expect(names).toHaveLength(2);
  expect(new Set(names).size).toBe(2);
  for (const name of names) expect(name).toMatch(/\.jpg$/);
});

test('inserting a picture and an empty node into a Document opens it and adds the picture at the end, registered for the Project', async () => {
  const canvas = spaces[0]!;
  const doc = await createSpace(page, 'document', `toolbar-doc-${Date.now()}`);
  spaces.push(doc);
  await openSpaceById(page, canvas);
  const picture = await dropPhoto();
  const other = randomUUID();
  await seed(other, 'image', 600, 0);
  await fitAround([picture, other]);
  await marquee([picture, other]);

  const registered = page.waitForRequest((r) => r.url().includes('/canvas/paste') && r.method() === 'POST');
  await page.getByTestId('group-toolbar-insert').click();
  await page.getByRole('menuitem', { name: /toolbar-doc-/ }).click();

  await expect(visibleSpace(page)).toHaveAttribute('data-space-outlet', doc, { timeout: 15_000 });
  await registered;
  const blocks = visibleSpace(page).locator('[data-testid="document-space"] .bn-block-content[data-content-type="image"]');
  await expect(blocks).toHaveCount(1, { timeout: 30_000 });
  await expect(blocks.locator('img')).toHaveAttribute('src', /^https?:\/\//, { timeout: 60_000 });
});

test('someone who can only view sees no toolbar over the same selection', async ({ browser, baseURL }) => {
  const ids = [randomUUID(), randomUUID()];
  await seed(ids[0]!, 'image', 0, 0);
  await seed(ids[1]!, 'image', 500, 0);
  await fitAround(ids);
  // The same marquee shows the toolbar to the editor, so an empty viewer
  // screen is about the role, not the selection.
  await marquee(ids);
  const spaceId = await canvasId();

  let viewer: BrowserContext | undefined;
  let viewerId: string | undefined;
  try {
    viewer = await browser.newContext({ baseURL, storageState: stateFile('B'), userAgent: USER_AGENT, viewport: { width: 1680, height: 950 } });
    viewerId = (await dataOf<{ id: string }>(await viewer.request.get('/api/v1/auth/me'), 'read the viewer identity')).id;
    const seen = await inviteMember(page, viewer, projectId, credentialsFor('B').email, 'viewer');
    await seen.goto(page.url());
    await openSpaceById(seen, spaceId);
    const viewerNode = (id: string): Locator => visibleSpace(seen).locator(`.react-flow__node[data-id="${id}"]`);
    await expect(viewerNode(ids[1]!)).toBeVisible({ timeout: 30_000 });
    const boxes = await Promise.all(ids.map(async (id) => (await viewerNode(id).boundingBox())!));
    await seen.mouse.move(Math.min(...boxes.map((b) => b.x)) - 30, Math.min(...boxes.map((b) => b.y)) - 30);
    await seen.mouse.down();
    await seen.mouse.move(Math.max(...boxes.map((b) => b.x + b.width)) + 30, Math.max(...boxes.map((b) => b.y + b.height)) + 30, { steps: 10 });
    await seen.mouse.up();
    await expect.poll(() => visibleSpace(seen).locator('.react-flow__node.selected').count()).toBe(2);
    await seen.waitForTimeout(500);
    await expect(seen.getByTestId('group-selection-toolbar')).toHaveCount(0);
  } finally {
    await viewer?.close();
    if (viewerId !== undefined) await cleanMembership(page, projectId, viewerId);
  }
});
