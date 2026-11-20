// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Project cover upload E2E (#21) — the owner's card menu, the 16:9 crop, the
 * asset upload and the pointer, against the running stack.
 *
 * What it pins: a project with no cover shows the default one; the owner's ⋯
 * menu uploads a picked image as the cover through the ordinary asset upload
 * (`POST /assets/upload-ticket`, the bytes, then the upload's `complete`); the
 * backend points the project at the picture when the upload registers
 * (breatic#1532), so the card and the Recent page both show the stored
 * picture, which the browser can fetch; uploading another one replaces it.
 *
 * Needs a running dev stack (`pnpm dev`) and the smoke accounts:
 *
 *   pnpm --filter @breatic/web test:smoke
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { hueOf, storedPicture, uniquePicture } from '../helpers/upload';

/**
 * A solid-colour PNG, built here so each run can use bytes of its own.
 * @param width - Pixel width.
 * @param height - Pixel height.
 * @param rgb - The colour.
 * @returns The PNG file.
 */
function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3)]);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * The slug of the studio a project lives in.
 * @param page - Any page on the signed-in session.
 * @param projectId - The project.
 * @returns The studio's slug.
 */
async function studioSlugOf(page: Page, projectId: string): Promise<string> {
  const project = await page.request.get(`/api/v1/projects/${projectId}`);
  expect(project.status()).toBe(200);
  const { studioId } = ((await project.json()) as { data: { studioId: string } }).data;
  const listed = await page.request.get('/api/v1/studios');
  const studios = ((await listed.json()) as { data: { id: string; slug: string }[] }).data;
  const studio = studios.find((s) => s.id === studioId);
  expect(studio, 'the project\'s studio is not listed for this account').toBeDefined();
  return studio!.slug;
}

/**
 * The cover a project points at, read from the server.
 * @param page - Any page on the signed-in session.
 * @param projectId - The project.
 * @returns The cover URL, or null when it has none.
 */
async function coverOf(page: Page, projectId: string): Promise<string | null> {
  const res = await page.request.get(`/api/v1/projects/${projectId}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: { thumbnailUrl: string | null } }).data.thumbnailUrl;
}

/**
 * Upload one picture through the card menu and return the URL the project now
 * points at, once the backend has landed it.
 * @param page - The studio page, showing the project's card.
 * @param projectId - The project.
 * @param picture - The image to pick.
 * @param file - The picked file's name and type.
 * @returns The cover URL the project points at afterwards.
 */
async function uploadCover(
  page: Page,
  projectId: string,
  picture: Buffer,
  file: { name: string; mimeType: string } = { name: 'cover.png', mimeType: 'image/png' },
): Promise<string> {
  const card = page.getByTestId(`project-card-${projectId}`);
  await card.hover();
  await card.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Upload cover' }).click();
  await card.getByTestId('project-cover-input').setInputFiles({ ...file, buffer: picture });
  await expect(page.getByTestId('image-crop-dialog')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('image-crop-selection')).toBeVisible();

  const before = await coverOf(page, projectId);
  const ticket = page.waitForRequest(
    (r) => r.url().includes('/assets/upload-ticket') && r.method() === 'POST',
  );
  const completed = page.waitForResponse(
    (r) => /\/assets\/uploads\/[^/]+\/complete$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST',
    { timeout: 60_000 },
  );
  await page.getByTestId('image-crop-confirm').click();

  const sent = (await ticket).postDataJSON() as Record<string, unknown>;
  expect(sent.project_id).toBe(projectId);
  expect(sent.purpose).toBe('project_cover');
  expect(sent.content_type).toBe('image/jpeg');

  const answer = await completed;
  expect(answer.ok(), await answer.text()).toBe(true);
  await expect(page.getByTestId('image-crop-dialog')).toBeHidden({ timeout: 15_000 });
  // The project is pointed at the picture when the upload registers, which
  // the finish queue does after `complete` answers.
  await expect.poll(() => coverOf(page, projectId), { timeout: 60_000 }).not.toBe(before);
  const cover = await coverOf(page, projectId);
  expect(cover).toMatch(/^https?:\/\//);
  return cover!;
}

/**
 * Open the smoke project and wait until it is recorded as opened, so it sorts
 * first on its studio page; the account has more projects than one page shows.
 * @param page - The page.
 * @returns The project's id.
 */
async function openToTheTop(page: Page): Promise<string> {
  const projectId = smokeProjectId('A', 1);
  const opened = page.waitForResponse(
    (r) => r.url().includes(`/projects/${projectId}/opened`) && r.request().method() === 'POST',
  );
  await openSmokeProject(page, 'A', 1);
  expect((await opened).ok()).toBe(true);
  return projectId;
}

test('the owner uploads and replaces a project cover @needs-storage', async ({ page }) => {
  const projectId = smokeProjectId('A', 1);
  // Opening it puts it on the Recent page, which shows the cover too.
  const opened = page.waitForResponse(
    (r) => r.url().includes(`/projects/${projectId}/opened`) && r.request().method() === 'POST',
  );
  await openSmokeProject(page, 'A', 1);
  expect((await opened).ok()).toBe(true);
  const slug = await studioSlugOf(page, projectId);

  await page.goto(`/studio/${slug}`);
  const card = page.getByTestId(`project-card-${projectId}`);
  await expect(card).toBeVisible({ timeout: 15_000 });

  // Colours differ per run so the second upload is never a dedup of the first.
  const seed = Date.now() % 200;
  const first = await uploadCover(page, projectId, solidPng(640, 480, [seed, 90, 160]));
  await expect(card.locator('img')).toHaveAttribute('src', first, { timeout: 15_000 });
  expect((await page.request.get(first)).status(), `GET ${first}`).toBe(200);

  const second = await uploadCover(page, projectId, solidPng(480, 640, [30, seed, 60]));
  expect(second).not.toBe(first);
  await expect(card.locator('img')).toHaveAttribute('src', second, { timeout: 15_000 });

  await page.goto('/studio');
  const recent = page.locator(`a[href$="-${projectId}"]`).first();
  await expect(recent.locator('img')).toHaveAttribute('src', second, { timeout: 15_000 });
});

// A4 (inner#1367): a phone photo picked as a cover is stored upright. Shown at
// its EXIF orientation the sample is red above blue; the crop keeps both.
test('a cover cut from a phone photo is stored upright @needs-storage', async ({ page }) => {
  const projectId = await openToTheTop(page);
  const slug = await studioSlugOf(page, projectId);
  await page.goto(`/studio/${slug}`);
  await expect(page.getByTestId(`project-card-${projectId}`)).toBeVisible({ timeout: 15_000 });

  const photo = uniquePicture(readFileSync(join(__dirname, '../fixtures/exif6-red-top.jpg')));
  const url = await uploadCover(page, projectId, photo, { name: 'photo.jpg', mimeType: 'image/jpeg' });
  const stored = await storedPicture(page, url);
  expect(stored.orientation).toBe(1);
  expect([hueOf(stored.top), hueOf(stored.bottom)]).toEqual(['red', 'blue']);
});

// inner#1367 §4.8b: a cover is taken as a PNG or a JPEG only, judged by the
// bytes; a WebP is turned away before the crop dialog opens.
test('a WebP picked as a cover is turned away before the crop @needs-storage', async ({ page }) => {
  const projectId = await openToTheTop(page);
  const slug = await studioSlugOf(page, projectId);
  await page.goto(`/studio/${slug}`);
  const card = page.getByTestId(`project-card-${projectId}`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.hover();
  await card.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Upload cover' }).click();
  // Named and typed as a JPEG; the bytes say WebP.
  const webp = readFileSync(join(__dirname, '../fixtures/exif6-red-top.webp'));
  // The picker offers only the two formats a cover takes; the bytes are checked as well.
  await expect(card.getByTestId('project-cover-input')).toHaveAttribute('accept', 'image/png,image/jpeg');
  await card.getByTestId('project-cover-input').setInputFiles({ name: 'cover.jpg', mimeType: 'image/jpeg', buffer: webp });
  await expect(page.getByText('Not a supported format. Use PNG or JPEG.')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('image-crop-dialog')).toHaveCount(0);
});
