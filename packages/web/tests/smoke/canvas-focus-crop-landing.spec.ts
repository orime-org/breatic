// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A focus crop lands in its node's reference pool through the backend
 * (breatic#1532 design 4.6a): the page asks for an upload ticket naming the
 * pool, hands the bytes over, and collab appends the crop once the upload
 * registers. The page writes nothing into the Space document itself.
 *
 * What the unit suite cannot reach: the real ticket, the local ingest Worker,
 * the registration and collab's write all in one path, and a page that is
 * gone before the crop lands.
 *
 * The source picture is served by this spec, so the browser can draw it onto
 * a canvas without reaching the internet. Each case paints it a colour of its
 * own, so no earlier run's crop dedups the upload.
 *
 * Needs a running dev stack with its local ingest Worker (`pnpm dev`):
 *
 *   pnpm --filter @breatic/web test:smoke:all
 */
import { randomInt, randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';

import { expect, type BrowserContext, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { CANVAS_SPACE, YJS_MANAGER, liveModuleUrl } from '../helpers/live-module';
import { seedNode } from '../helpers/mini-tool';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';
import { roomForUploads } from '../helpers/upload-budget';

/** Where the source picture is served from, by this spec. */
const SERVED = 'https://smoke-focus.test/image/focus-source.png';

/** The registration runs through the Worker and a queued finish, so it gets room. */
const LANDING_TIMEOUT = 60_000;

let context: BrowserContext;
/** The page the case is on now; case 2 replaces it. */
let page: Page;
let projectId = '';
let spaceId = '';
/** The node whose generate panel the crop is made from, and whose pool it lands in. */
let host = '';
/** The image node the crop is cut out of. */
let source = '';

/**
 * A 400×300 PNG of one colour.
 * @param rgb - The colour.
 * @returns Its bytes.
 */
function solidPng(rgb: [number, number, number]): Buffer {
  const width = 400;
  const height = 300;
  /**
   * One PNG chunk.
   * @param type - Its four-letter type.
   * @param data - Its body.
   * @returns The chunk with its length and CRC.
   */
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) row.set(rgb, 1 + x * 3);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * The crops the Space document holds in the host's pool.
 * @param target - A page with the Space open.
 * @returns Each crop's id and address.
 */
async function poolInDocument(target: Page): Promise<Array<{ id: string; url: string }>> {
  const managerAt = await liveModuleUrl(target, YJS_MANAGER);
  const canvasAt = await liveModuleUrl(target, CANVAS_SPACE);
  return target.evaluate(
    async ([pid, sid, id, managerUrl, canvasUrl]: string[]) => {
      const manager = (await import(/* @vite-ignore */ managerUrl!)) as {
        getDoc: (name: string) => unknown;
        docName: { canvasSpace: (p: string, s: string) => string };
      };
      const canvas = (await import(/* @vite-ignore */ canvasUrl!)) as {
        nodeDataMap: (doc: unknown, id: string) => { get: (k: string) => unknown } | null;
      };
      const raw = canvas.nodeDataMap(manager.getDoc(manager.docName.canvasSpace(pid!, sid!)), id!)?.get('focusImages');
      const list = (raw !== null && typeof raw === 'object' && 'toJSON' in raw
        ? (raw as { toJSON: () => unknown }).toJSON()
        : raw ?? []) as Array<{ id: string; url: string }>;
      return list.map((f) => ({ id: f.id, url: f.url }));
    },
    [projectId, spaceId, host, managerAt, canvasAt],
  );
}

/**
 * Open the host's generate panel, the way a user does from its menu.
 * @param target - The page.
 */
async function openHostPanel(target: Page): Promise<void> {
  await visibleSpace(target).locator(`.react-flow__node[data-id="${host}"]`).click({ button: 'right' });
  await target.getByTestId('node-menu-generate').click();
}

/**
 * Start a focus pick from the host's panel.
 * @param target - The page.
 */
async function startFocusPick(target: Page): Promise<void> {
  await openHostPanel(target);
  await target.getByTestId('generate-tool-focus').click();
}

/**
 * Pick the source and confirm a crop of the whole picture. The `Original`
 * preset on an empty marquee covers the picture exactly, so two crops made
 * this way carry the same bytes.
 * @param target - The page, with a focus pick running.
 */
async function cropWholeSource(target: Page): Promise<void> {
  await roomForUploads(1);
  const node = visibleSpace(target).locator(`.react-flow__node[data-id="${source}"]`);
  await node.click();
  await expect(node.getByTestId('focus-crop-layer')).toBeVisible({ timeout: 15_000 });
  await target.getByTestId('focus-ratio-original').click();
  await target.getByTestId('focus-crop-confirm').click();
  // An accepted crop ends the marquee and goes back to picking.
  await expect(target.getByTestId('focus-crop-controls')).toHaveCount(0, { timeout: 5_000 });
}

/**
 * The focus crops the host's panel shows in its reference rail.
 * @param target - The page, with the host's panel open.
 * @returns Their badges.
 */
function railCrops(target: Page): Locator {
  return target.getByTestId(/^generate-ref-focus-badge-/);
}

/**
 * Bring this case's Space to the front of a freshly loaded Project page. The
 * strip is kept in the browser's storage, so it comes back holding the Space;
 * until it has been read back it falls back to the first tab, which would
 * undo a click sent before that.
 * @param target - The page, just loaded.
 */
async function showSpaceAgain(target: Page): Promise<void> {
  const tab = target.getByTestId(`space-tab-name-${spaceId}`);
  await expect(tab).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => target.locator('[role="tab"][aria-selected="true"]').count(), { timeout: 30_000 })
    .toBe(1);
  await tab.click();
  await expect(visibleSpace(target).locator(`.react-flow__node[data-id="${host}"]`)).toBeVisible({ timeout: 20_000 });
}

test.beforeEach(async ({ browser }) => {
  context = await browser.newContext({ viewport: { width: 1680, height: 950 } });
  const picture = solidPng([randomInt(256), randomInt(256), randomInt(256)]);
  // On the context, so a page opened again later is served it too.
  await context.route('https://smoke-focus.test/**', (route) =>
    route.fulfill({
      status: 200,
      body: picture,
      headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' },
    }),
  );
  page = await context.newPage();
  await openSmokeProject(page);
  projectId = smokeProjectId();
  spaceId = await createSpace(page, 'canvas', `focus-landing-${Date.now()}`);
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  source = randomUUID();
  host = randomUUID();
  await seedNode(page, { projectId, spaceId }, source, 'image', 0, {
    name: 'focus-source',
    content: SERVED,
    mimeType: 'image/png',
    size: picture.length,
  });
  await seedNode(page, { projectId, spaceId }, host, 'image', 600);
  // The confirm reads the picture's own size, so it must have decoded.
  await expect
    .poll(
      async () =>
        visibleSpace(page)
          .locator(`.react-flow__node[data-id="${source}"] [data-testid=image-node-img]`)
          .evaluate((img) => (img as HTMLImageElement).naturalWidth),
      { timeout: 20_000 },
    )
    .toBe(400);
});

test.afterEach(async () => {
  // Case 2 closes its page; a red between the close and the reopen leaves none to delete from.
  if (page.isClosed()) {
    page = await context.newPage();
    await openSmokeProject(page);
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  if (spaceId !== '') await deleteSpace(page, spaceId);
  await context.close();
  spaceId = '';
});

test('a focus crop lands in the pool and is still there after a reload @needs-ingest @needs-storage', async () => {
  await startFocusPick(page);
  await cropWholeSource(page);

  // The placeholder gives way to the crop once the document shows it.
  await expect(railCrops(page)).toHaveCount(1, { timeout: LANDING_TIMEOUT });
  await expect(page.getByTestId(/^generate-focus-pending-/)).toHaveCount(0);

  // A reload reads the pool back out of the Space document.
  await page.reload();
  await showSpaceAgain(page);
  await openHostPanel(page);
  await expect(railCrops(page)).toHaveCount(1, { timeout: 15_000 });
  expect(await poolInDocument(page)).toHaveLength(1);
});

// The reason the backend writes it: once the bytes are handed over, the crop
// no longer needs this page.
test('a focus crop whose page closed once its bytes were handed over still lands @needs-ingest @needs-storage', async () => {
  await startFocusPick(page);
  const handedOver = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      /\/assets\/uploads\/[^/]+\/complete$/.test(new URL(r.url()).pathname) &&
      r.ok(),
    { timeout: LANDING_TIMEOUT },
  );
  await cropWholeSource(page);
  await handedOver;
  await page.close();

  page = await context.newPage();
  await openSmokeProject(page);
  await showSpaceAgain(page);

  await expect.poll(async () => (await poolInDocument(page)).length, { timeout: LANDING_TIMEOUT }).toBe(1);
  await openHostPanel(page);
  await expect(railCrops(page)).toHaveCount(1, { timeout: 15_000 });
});

// The second crop's bytes are already stored, so its ticket answers with the
// stored asset and no bytes move; the backend still lands it.
test('the same crop made twice lands twice on one stored picture @needs-ingest @needs-storage', async () => {
  await startFocusPick(page);
  await cropWholeSource(page);
  await expect(railCrops(page)).toHaveCount(1, { timeout: LANDING_TIMEOUT });

  await cropWholeSource(page);
  await expect(railCrops(page)).toHaveCount(2, { timeout: LANDING_TIMEOUT });
  await expect(page.getByTestId(/^generate-focus-pending-/)).toHaveCount(0);

  const pool = await poolInDocument(page);
  expect(pool).toHaveLength(2);
  expect(pool[0]!.id).not.toBe(pool[1]!.id);
  expect(pool[1]!.url).toBe(pool[0]!.url);
});
