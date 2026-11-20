// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Studio avatar upload E2E (#294) — the avatar is an ordinary asset.
 *
 * The picture goes the way every asset goes: a studio-scoped ticket, the
 * ingest Worker, a ledger row. The ticket carries what the upload is for, and
 * registration points the studio at that row (breatic#1532). Nothing below a
 * real browser proves the bytes really reach the bucket and come back under
 * the public base.
 *
 * What it pins: a picked PNG survives the crop dialog, is uploaded with a
 * ticket that names the studio rather than a project, and comes back as a URL
 * the browser can actually fetch.
 *
 * Needs a running dev stack (`pnpm dev`) and a smoke account:
 *
 *   pnpm --filter @breatic/web test:smoke
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, type Page, type Response } from 'playwright/test';
import { test } from '../helpers/slot';

import { hueOf, storedPicture, uniquePicture } from '../helpers/upload';

/** A 64x64 red PNG — square, so the crop dialog opens on a valid selection. */
const SQUARE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAT0lEQVR42u3QMQEAAAgDoC251a3g' +
    'LwQgOTmzUqlUKpVKpVKpVCqVSqVSqVQqlUqlUqlUKpVKpVKpVCqVSqVSqVQqlUqlUqlUKpVKpVLp' +
    'W1o9WQABEUvpvgAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * The avatar a studio points at, read from the server.
 * @param page - Any page on the signed-in session.
 * @param slug - The studio's slug.
 * @returns The avatar URL, or null when it has none.
 */
async function avatarOf(page: Page, slug: string): Promise<string | null> {
  const res = await page.request.get(`/api/v1/studio/${slug}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: { avatarUrl: string | null } }).data.avatarUrl;
}

/**
 * Wait for the upload's `complete`, then for the backend to point the studio
 * at a new avatar, which registration does after `complete` answers.
 * @param page - The page.
 * @param slug - The studio's slug.
 * @param before - The avatar before the upload.
 * @param completed - The pending `complete` response.
 * @returns The avatar URL the studio points at afterwards.
 */
async function landedAvatar(
  page: Page,
  slug: string,
  before: string | null,
  completed: Promise<Response>,
): Promise<string> {
  const answer = await completed;
  expect(answer.ok(), await answer.text()).toBe(true);
  await expect.poll(() => avatarOf(page, slug), { timeout: 60_000 }).not.toBe(before);
  const avatarUrl = await avatarOf(page, slug);
  expect(avatarUrl).toMatch(/^https?:\/\//);
  return avatarUrl!;
}

/**
 * The upload's `complete` request, which hands the bytes to our server to finish.
 * @param page - The page.
 * @returns Its response, once it comes.
 */
function completeOf(page: Page): Promise<Response> {
  return page.waitForResponse(
    (r) => /\/assets\/uploads\/[^/]+\/complete$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST',
    { timeout: 60_000 },
  );
}

test('an avatar reaches storage and comes back as a fetchable URL @needs-storage', async ({
  page,
}) => {

  // `/studio` is a cross-studio landing page, so the slug comes from the
  // switcher's own endpoint. The account's personal studio is the one it
  // administers, which is what makes the controls live.
  const listed = await page.request.get('/api/v1/studios');
  expect(listed.status()).toBe(200);
  const studios = (
    (await listed.json()) as { data: { slug: string; type: string }[] }
  ).data;
  const personal = studios.find((s) => s.type === 'personal') ?? studios[0];
  expect(personal, 'the smoke account administers no studio').toBeDefined();

  await page.goto(`/studio/${personal!.slug}/settings`);

  const openUpload = page.getByTestId('avatar-upload-open');
  await expect(openUpload).toBeVisible({ timeout: 15_000 });

  // Bytes of this run's own, so the upload is never a dedup of an earlier
  // run's and the studio's avatar really changes.
  await page.getByTestId('avatar-file-input').setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: uniquePicture(SQUARE_PNG),
  });

  await expect(page.getByTestId('image-crop-dialog')).toBeVisible({
    timeout: 10_000,
  });

  // The studio is pointed at the URL copied off the ledger row the upload
  // landed on, once that upload registers.
  const before = await avatarOf(page, personal!.slug);
  const completed = completeOf(page);
  const [ticket] = await Promise.all([
    page.waitForRequest(
      (r) => r.url().includes('/assets/upload-ticket') && r.method() === 'POST',
    ),
    page.getByTestId('image-crop-confirm').click(),
  ]);

  const sent = ticket.postDataJSON() as Record<string, unknown>;
  expect(sent.studio_id).toBeDefined();
  expect(sent.project_id).toBeUndefined();
  expect(sent.purpose).toBe('studio_avatar');

  const avatarUrl = await landedAvatar(page, personal!.slug, before, completed);

  // The dialog closes on a finished upload, which is the app's own signal that
  // the round trip succeeded rather than left an error on screen.
  await expect(page.getByTestId('image-crop-dialog')).toBeHidden({
    timeout: 15_000,
  });

  // Reading it back is the half that proves the bytes are really in the bucket
  // and served under the public base, not merely that a row was written.
  const fetched = await page.request.get(avatarUrl);
  expect(fetched.status(), `GET ${avatarUrl}`).toBe(200);
  expect((await fetched.body()).byteLength).toBeGreaterThan(0);
});

/**
 * Pick a picture as the personal studio's avatar and confirm the crop.
 * @param page - The page.
 * @param file - The picked file.
 * @returns The avatar URL the studio now points at.
 */
async function uploadAvatar(page: Page, file: { name: string; mimeType: string; buffer: Buffer }): Promise<string> {
  const listed = await page.request.get('/api/v1/studios');
  const studios = ((await listed.json()) as { data: { slug: string; type: string }[] }).data;
  const personal = studios.find((s) => s.type === 'personal') ?? studios[0];
  await page.goto(`/studio/${personal!.slug}/settings`);
  await expect(page.getByTestId('avatar-upload-open')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('avatar-file-input').setInputFiles(file);
  await expect(page.getByTestId('image-crop-dialog')).toBeVisible({ timeout: 10_000 });
  const before = await avatarOf(page, personal!.slug);
  const completed = completeOf(page);
  await page.getByTestId('image-crop-confirm').click();
  return landedAvatar(page, personal!.slug, before, completed);
}

// A4 (inner#1367): a phone photo picked as an avatar is stored upright. Shown
// at its EXIF orientation the sample is red above blue; the square crop keeps
// both.
test('an avatar cut from a phone photo is stored upright @needs-storage', async ({ page }) => {
  const photo = uniquePicture(readFileSync(join(__dirname, '../fixtures/exif6-red-top.jpg')));
  const url = await uploadAvatar(page, { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: photo });
  const stored = await storedPicture(page, url);
  expect(stored.orientation).toBe(1);
  expect([hueOf(stored.top), hueOf(stored.bottom)]).toEqual(['red', 'blue']);
});

// inner#1367 §4.8b: an avatar is taken as a PNG or a JPEG only, judged by the
// bytes; a WebP is turned away before the crop dialog opens.
test('a WebP picked as an avatar is turned away before the crop @needs-storage', async ({ page }) => {
  const listed = await page.request.get('/api/v1/studios');
  const studios = ((await listed.json()) as { data: { slug: string; type: string }[] }).data;
  const personal = studios.find((s) => s.type === 'personal') ?? studios[0];
  await page.goto(`/studio/${personal!.slug}/settings`);
  await expect(page.getByTestId('avatar-upload-open')).toBeVisible({ timeout: 15_000 });
  const webp = readFileSync(join(__dirname, '../fixtures/exif6-red-top.webp'));
  // The picker offers only the two formats an avatar takes; the bytes are checked as well.
  await expect(page.getByTestId('avatar-file-input')).toHaveAttribute('accept', 'image/png,image/jpeg');
  await page.getByTestId('avatar-file-input').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: webp });
  await expect(page.getByText('Not a supported format. Use PNG or JPEG.')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('image-crop-dialog')).toHaveCount(0);
});
