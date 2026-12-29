// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the user adds from the page's own buttons shows whole (inner#834): the upload button and the node library name no
 * point on the canvas, so each addition takes the first clear spot from the middle of the view rightwards, and the
 * camera slides to it.
 *
 * The files are text, which the browser reads itself, so nothing is stored.
 */

import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';
import { openSmokeProject } from '../helpers/project';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

/** A box on screen. */
interface Box { x: number; y: number; width: number; height: number }

/** A node just added: its id, its box on screen and its box in canvas coordinates. */
interface Added { id: string; screen: Box; flow: Box }

/**
 * Waits for the node an addition made, which arrives selected, and for the camera to rest.
 *
 * The canvas mounts only the nodes in view, so each one's place on the canvas is read while it is there.
 * @param page - The page.
 * @param before - Ids of the nodes added earlier.
 * @returns The new node.
 */
async function arrived(page: Page, before: readonly string[]): Promise<Added> {
  const selected = visibleSpace(page).locator('.react-flow__node.selected');
  let last = '';
  await expect.poll(async () => {
    if (await selected.count() !== 1) return false;
    const now = JSON.stringify(await selected.evaluate((node: HTMLElement) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      const at = new DOMMatrix(node.style.transform);
      return {
        id: node.dataset['id'],
        screen: { x, y, width, height },
        flow: { x: at.e, y: at.f, width: node.offsetWidth, height: node.offsetHeight },
      };
    }));
    const still = now === last && !before.includes((JSON.parse(now) as Added).id);
    last = now;
    return still;
  }, { intervals: [200] }).toBe(true);
  return JSON.parse(last) as Added;
}

/** Whether a box lies wholly inside another. */
const inside = (box: Box, pane: Box): boolean =>
  box.x >= pane.x && box.y >= pane.y && box.x + box.width <= pane.x + pane.width && box.y + box.height <= pane.y + pane.height;

/** Whether two boxes share any area. */
const overlap = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('files uploaded one at a time and nodes from the library each show whole, beside what is there', async ({ page }) => {
  await openSmokeProject(page);
  const space = await createSpace(page, 'canvas', `placement-${Date.now()}`);
  try {
    await expect(visibleSpace(page).locator('.react-flow__pane')).toBeVisible();
    const upload = (i: number): Promise<void> =>
      page.locator('input[data-testid="canvas-upload-input"][multiple]').setInputFiles({ name: `note-${i}.txt`, mimeType: 'text/plain', buffer: Buffer.from(`note ${i}`) });
    const create = async (): Promise<void> => {
      await page.getByTestId('tool-nodes').click();
      await page.getByTestId('create-node-image').click();
    };
    const added: Added[] = [];
    for (const [i, add] of [upload, upload, upload, create, create].entries()) {
      await add(i);
      const node = await arrived(page, added.map(({ id }) => id));
      const pane = (await visibleSpace(page).locator('.react-flow').boundingBox())!;
      expect(inside(node.screen, pane), `addition ${i + 1} is wholly in view`).toBe(true);
      expect(added.filter(({ flow }) => overlap(flow, node.flow)), `what addition ${i + 1} lies over`).toEqual([]);
      added.push(node);
    }
  } finally {
    await deleteSpace(page, space);
  }
});
