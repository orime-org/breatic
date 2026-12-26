// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Looking around a VR image from its node's menu and saving views of it (inner#1696).
 *
 * The picture is painted one colour per direction, so what the viewer shows ahead, to the right, to the left, above and
 * below is read off the screen: a picture mirrored or turned over shows the wrong colour. The saved pictures are read
 * from where the server stored them.
 *
 * Needs a running dev stack (`pnpm dev`).
 */
import { expect, type Locator, type Page } from 'playwright/test';
import { dataOf } from '../helpers/api';
import { credentialsFor } from '../helpers/credentials';
import { openSmokeProject, smokeProjectId, smokeProjectUrl } from '../helpers/project';
import { cleanMembership, inviteMember } from '../helpers/project-members';
import { stateFile, test } from '../helpers/slot';
import { createSpace, deleteSpace, openSpaceById, visibleSpace, VISIBLE_SPACE } from '../helpers/space';

let page: Page;
let spaceId = '';

type Direction = 'front' | 'right' | 'back' | 'left' | 'up' | 'down';

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
  await openSmokeProject(page);
  spaceId = await createSpace(page, 'canvas', `vr-image-e2e-${Date.now()}`);
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
});

test.afterEach(async () => {
  if (spaceId !== '') await deleteSpace(page, spaceId);
  await page?.close();
  spaceId = '';
});

/** Drop a 2:1 picture with a colour for each direction, its middle straight ahead; one pixel is this run's own. */
async function dropMarkedPanorama(): Promise<void> {
  await page.evaluate(async (space) => {
    const canvas = document.createElement('canvas');
    canvas.width = 2048;
    canvas.height = 1024;
    const pen = canvas.getContext('2d')!;
    const wide = (from: number, to: number, colour: string): void => {
      pen.fillStyle = colour;
      pen.fillRect(from * 2048, 0, (to - from) * 2048, 1024);
    };
    wide(0, 1, '#0000ff'); // behind, both ends
    wide(1 / 8, 3 / 8, '#ffff00'); // left
    wide(3 / 8, 5 / 8, '#ff0000'); // ahead
    wide(5 / 8, 7 / 8, '#00ff00'); // right
    pen.fillStyle = '#ffffff';
    pen.fillRect(0, 0, 2048, 200);
    pen.fillStyle = '#000000';
    pen.fillRect(0, 824, 2048, 200);
    pen.fillStyle = `rgb(${crypto.getRandomValues(new Uint8Array(3)).join(',')})`;
    pen.fillRect(0, 300, 4, 4);
    const blob = await new Promise<Blob>((done) => canvas.toBlob((made) => done(made!), 'image/png'));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'directions.png', { type: 'image/png' }));
    const pane = document.querySelector(`${space} .react-flow__pane`)!;
    const rect = pane.getBoundingClientRect();
    const at = { clientX: rect.left + 300, clientY: rect.top + 300, bubbles: true, cancelable: true };
    pane.dispatchEvent(new DragEvent('dragover', { ...at, dataTransfer: transfer }));
    pane.dispatchEvent(new DragEvent('drop', { ...at, dataTransfer: transfer }));
  }, VISIBLE_SPACE);
}

/**
 * Which direction a picture shows at a point.
 * @param source - The picture's address.
 * @param x - Across, 0 to 1.
 * @param y - Down, 0 to 1.
 */
async function directionIn(source: string, x: number, y: number): Promise<{ at: Direction | string; width: number; height: number }> {
  return page.evaluate(async ([src, fx, fy]) => {
    const bitmap = await createImageBitmap(await (await fetch(src, { cache: 'no-store' })).blob());
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const pen = canvas.getContext('2d')!;
    pen.drawImage(bitmap, 0, 0);
    const [r, g, b] = pen.getImageData(Math.floor(fx * (bitmap.width - 1)), Math.floor(fy * (bitmap.height - 1)), 1, 1).data;
    const key = [r, g, b].map((v) => (v! > 200 ? 1 : v! < 60 ? 0 : '?')).join('');
    const names: Record<string, string> = { '100': 'front', '010': 'right', '001': 'back', '110': 'left', '111': 'up', '000': 'down' };
    return { at: names[key] ?? `rgb ${r},${g},${b}`, width: bitmap.width, height: bitmap.height };
  }, [source, x, y] as const);
}

/** Which direction the viewer shows at a point of its picture. */
async function shown(viewer: Locator, x: number, y: number): Promise<string> {
  const shot = await viewer.screenshot();
  return (await directionIn(`data:image/png;base64,${shot.toString('base64')}`, x, y)).at;
}

/** Drag the viewer's picture by so much of its width and height. */
async function drag(viewer: Locator, dx: number, dy: number): Promise<void> {
  const { mouse } = viewer.page();
  const box = (await viewer.boundingBox())!;
  const from = { x: box.x + box.width * (0.5 - dx / 2), y: box.y + box.height * (0.5 - dy / 2) };
  await mouse.move(from.x, from.y);
  await mouse.down();
  await mouse.move(from.x + box.width * dx, from.y + box.height * dy, { steps: 8 });
  await mouse.up();
}

test('a 2:1 picture is looked around in from its menu, and its views are saved as pictures @needs-ingest @needs-storage', async () => {
  test.setTimeout(150_000);
  await dropMarkedPanorama();
  const nodes = visibleSpace(page).locator('.react-flow__node');
  const pictures = visibleSpace(page).getByTestId('image-node-img');
  await expect(pictures).toHaveCount(1, { timeout: 60_000 });
  await pictures.first().click({ button: 'right' });
  await page.getByTestId('node-menu-view-panorama').click();

  const viewer = page.getByTestId('panorama-canvas');
  const save = page.getByTestId('panorama-save-view');
  await expect(save).toBeEnabled({ timeout: 30_000 });
  await expect.poll(() => shown(viewer, 0.5, 0.5)).toBe('front');

  // 90 degrees across the picture: pulling it by its whole width to the left turns a quarter to the right.
  await drag(viewer, -0.9, 0);
  await expect.poll(() => shown(viewer, 0.5, 0.5)).toBe('right');
  await drag(viewer, 0.9, 0);
  await drag(viewer, 0.9, 0);
  await expect.poll(() => shown(viewer, 0.5, 0.5)).toBe('left');
  await drag(viewer, -0.9, 0);
  await expect.poll(() => shown(viewer, 0.5, 0.5)).toBe('front');
  await drag(viewer, 0, 0.9);
  await drag(viewer, 0, 0.9);
  await expect.poll(() => shown(viewer, 0.5, 0.5)).toBe('up');
  await drag(viewer, 0, -0.9);
  await drag(viewer, 0, -0.9);

  await save.click();
  await expect(pictures).toHaveCount(2, { timeout: 60_000 });
  await page.getByTestId('panorama-save-around').click();
  await expect(save).toBeEnabled({ timeout: 30_000 });
  await page.getByTestId('media-fullscreen-close').click();
  await expect(viewer).toHaveCount(0);

  // Only nodes in view are drawn. Four in one group beside the single one, each wired from the picture they were seen in.
  await page.getByRole('button', { name: 'Fit to viewport' }).click();
  await expect(nodes).toHaveCount(7);
  await expect(visibleSpace(page).locator('.react-flow__edge')).toHaveCount(5);
  for (const [name, direction] of [['VIEW-Image', 'front'], ['VIEW-1-Image', 'front'], ['VIEW-2-Image', 'right'], ['VIEW-3-Image', 'back'], ['VIEW-4-Image', 'left']] as const) {
    const picture = nodes.filter({ hasText: name }).getByTestId('image-node-img');
    await expect(picture).toHaveAttribute('src', /^https?:/, { timeout: 60_000 });
    expect((await directionIn(await picture.evaluate((img) => (img as HTMLImageElement).src), 0.5, 0.5)).at, name).toBe(direction);
  }

  // One undo takes the four and their group back.
  await visibleSpace(page).locator('.react-flow__pane').click({ position: { x: 640, y: 60 } });
  await page.keyboard.press('ControlOrMeta+z');
  await expect(nodes).toHaveCount(2);
});

test('a member who may only read is told when the picture cannot load, and looks around without the save buttons @needs-ingest @needs-storage', async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  await dropMarkedPanorama();
  await expect(visibleSpace(page).getByTestId('image-node-img')).toHaveAttribute('src', /^https?:/, { timeout: 60_000 });
  const member = await browser.newContext({ baseURL, storageState: stateFile('B'), viewport: { width: 1680, height: 950 } });
  const memberId = (await dataOf<{ id: string }>(await member.request.get('/api/v1/auth/me'), 'member identity')).id;
  try {
    const theirs = await inviteMember(page, member, smokeProjectId(), credentialsFor('B').email, 'viewer');
    await theirs.goto(smokeProjectUrl());
    await openSpaceById(theirs, spaceId);
    const picture = visibleSpace(theirs).getByTestId('image-node-img');
    await expect(picture).toBeVisible({ timeout: 30_000 });
    const look = async (): Promise<void> => {
      await picture.click({ button: 'right' });
      await theirs.getByTestId('node-menu-view-panorama').click();
    };
    // The viewer reads the stored picture itself; the node on the canvas shows its small preview.
    const preview = new URL(await picture.evaluate((img) => (img as HTMLImageElement).src)).pathname;
    const stored = preview.replace(/\.preview\.webp$/, '');
    const refuse = (url: URL): boolean => url.pathname === stored;
    await theirs.route(refuse, (route) => route.abort());
    await look();
    await expect(theirs.getByTestId('panorama-error')).toBeVisible({ timeout: 30_000 });
    await theirs.getByTestId('media-fullscreen-close').click();
    await theirs.unroute(refuse);

    await look();
    const viewer = theirs.getByTestId('panorama-canvas');
    await expect.poll(() => shown(viewer, 0.5, 0.5), { timeout: 30_000 }).toBe('front');
    await drag(viewer, -0.9, 0);
    await expect.poll(() => shown(viewer, 0.5, 0.5)).toBe('right');
    await expect(theirs.locator('[data-testid^="panorama-save-"]')).toHaveCount(0);
  } finally {
    await cleanMembership(page, smokeProjectId(), memberId);
    await member.close();
  }
});
