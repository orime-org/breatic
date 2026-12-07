// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Media node annotations (inner#2222): opened from the node menu, written on a picture with a pin
 * and on a sound over a range, kept across a reload, and following the picture the node shows.
 * The media are data URLs, so nothing leaves the machine.
 */

import { randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';

import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { seedNode, setNodeContent } from '../helpers/mini-tool';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

const RED = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAWklEQVR4nO3PQQ0AIBDAsFPGA/8SEIMIHg3Jkgno5qz9dcMFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjx2AQW+mMTDiIKiAAAAAElFTkSuQmCC';
const BLUE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAWElEQVR4nO3PwQkAIBDAsPu4u+M6gkP4CEKhA6Sz9vm64YIGtKABLWhACxrQgga0oAEtaEALGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga0oAEtaEALHru+beLTZxG/RgAAAABJRU5ErkJggg==';

/**
 * Two seconds of a tone as a 16-bit mono WAV data URL, which Chromium plays.
 * @returns The data URL.
 */
function toneWav(): string {
  const rate = 8000;
  const samples = Buffer.alloc(rate * 2 * 2);
  for (let i = 0; i < rate * 2; i += 1) samples.writeInt16LE(Math.round(8000 * Math.sin(i / 3)), i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.length, 40);
  return `data:audio/wav;base64,${Buffer.concat([header, samples]).toString('base64')}`;
}

/**
 * A grey PNG of a size as a data URL.
 * @param width - Pixels across.
 * @param height - Pixels down.
 * @returns The data URL.
 */
function greyPng(width: number, height: number): string {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(0, 9);
  const rows = Buffer.alloc((width + 1) * height, 128);
  for (let y = 0; y < height; y += 1) rows[y * (width + 1)] = 0;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

let page: Page;
let projectId = '';
let spaceId = '';

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
  await openSmokeProject(page);
  projectId = smokeProjectId();
  spaceId = await createSpace(page, 'canvas', `media-annotations-e2e-${Date.now()}`);
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
});

test.afterEach(async () => {
  if (spaceId !== '') await deleteSpace(page, spaceId);
  await page?.close();
  spaceId = '';
});

/**
 * The listed note that says some words (its card, once open, says them too).
 * @param words - What it says.
 * @returns The list item.
 */
function item(words: string): ReturnType<Page['locator']> {
  // The open note's row keeps only its number and time, its words being in the card under it: match on the two together.
  return page.getByTestId('media-annotation-list').locator('[data-media-annotation-id]').filter({ hasText: words })
    .locator('[data-testid^=media-annotation-item-]');
}

/**
 * Open a node's annotations from its menu.
 * @param nodeId - The node.
 */
async function openAnnotations(nodeId: string): Promise<void> {
  await visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`).click({ button: 'right' });
  await page.getByTestId('node-menu-annotate').click();
  await expect(page.getByTestId('media-annotation-dialog')).toBeVisible();
}

/**
 * Write the annotation being drafted and send it.
 * @param words - What it says.
 */
async function send(words: string): Promise<void> {
  const box = page.getByTestId('doc-comment-media-annotation-input');
  await box.click();
  await box.fill(words);
  await page.getByTestId('doc-comment-media-annotation-save').click();
}

test('pins a note on a picture, keeps it across a reload, and shows it only on that picture', async () => {
  const nodeId = randomUUID();
  await seedNode(page, { projectId, spaceId }, nodeId, 'image', 0, { content: RED, mimeType: 'image/png', mediaWidth: 64, mediaHeight: 40 });
  await openAnnotations(nodeId);

  await page.getByTestId('media-annotation-tool-pin').click();
  const picture = page.getByTestId('media-annotation-picture');
  await picture.click({ position: { x: 30, y: 20 } });
  await expect(page.getByTestId('media-annotation-draft-pin')).toBeVisible();
  await send('warmer sky');

  await expect(item('warmer sky')).toBeVisible();
  await expect(picture.locator('[data-testid^=media-annotation-pin-]')).toHaveCount(1);

  // Kept across a reload.
  await page.reload();
  await expect(visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`)).toBeVisible({ timeout: 20_000 });
  await openAnnotations(nodeId);
  await expect(item('warmer sky')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('media-annotation-dialog')).toBeHidden();

  // Another picture lists its own notes; the first one's come back with it.
  await setNodeContent(page, { projectId, spaceId }, nodeId, BLUE);
  await openAnnotations(nodeId);
  await expect(item('warmer sky')).toBeHidden();
  await page.keyboard.press('Escape');
  await setNodeContent(page, { projectId, spaceId }, nodeId, RED);
  await openAnnotations(nodeId);
  await expect(item('warmer sky')).toBeVisible();
});

test('writes a note on a sound over a range dragged along its strip', async () => {
  const nodeId = randomUUID();
  await seedNode(page, { projectId, spaceId }, nodeId, 'audio', 0, { content: toneWav(), mimeType: 'audio/wav', duration: 2 });
  // One player sounds at a time: a node playing when its annotations open stops.
  const node = visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`);
  const nodeAudio = node.locator('audio');
  await node.getByTestId('play-toggle').click();
  await expect.poll(() => nodeAudio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(false);
  await openAnnotations(nodeId);
  // Stopped by the dialog, not by reaching its end (the tone lasts 2 seconds).
  await expect.poll(() => nodeAudio.evaluate((el: HTMLAudioElement) => el.paused && !el.ended)).toBe(true);

  const track = page.getByTestId('video-playback-track');
  const box = await track.boundingBox();
  if (box === null) throw new Error('no strip');
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId('media-annotation-time-chip')).toHaveText(/0:00\.\d\d – 0:01\.\d\d/);
  await send('too fast here');

  await expect(item('too fast here')).toBeVisible();
  await expect(page.getByTestId('video-playback-marks').locator('[data-testid^=media-annotation-mark-]')).toHaveCount(1);
});

test('hides resolved notes from the picture, keeps the dialog on Escape in a drawn text, and lets the author rewrite', async () => {
  const nodeId = randomUUID();
  await seedNode(page, { projectId, spaceId }, nodeId, 'image', 0, { content: RED, mimeType: 'image/png', mediaWidth: 64, mediaHeight: 40 });
  await openAnnotations(nodeId);
  const picture = page.getByTestId('media-annotation-picture');
  for (const [words, x, y] of [['first', 10, 10], ['second', 40, 25]] as const) {
    await page.getByTestId('media-annotation-tool-pin').click();
    await picture.click({ position: { x, y } });
    await send(words);
    await expect(item(words)).toBeVisible();
  }
  const pins = picture.locator('[data-testid^=media-annotation-pin-]');

  // The selected note is the second; resolved and hidden, it leaves the picture too.
  await page.getByTestId('media-annotation-card').getByTestId('doc-comment-resolve').click();
  await page.getByTestId('media-annotation-filter-open').click();
  await expect(item('second')).toBeHidden();
  await expect(pins).toHaveCount(1);

  // The author rewrites the first.
  await item('first').click();
  await page.getByTestId('media-annotation-card').getByTestId('doc-comment-edit').click();
  await page.getByTestId('doc-comment-edit-input').fill('first, warmer');
  await page.getByTestId('doc-comment-edit-save').click();
  await expect(item('first, warmer')).toBeVisible();

  // Escape leaves a text being drawn before it closes anything.
  await page.getByTestId('media-annotation-tool-draw').click();
  await page.getByTestId('mini-tool-mark-text').click();
  await picture.click({ position: { x: 30, y: 30 } });
  await page.keyboard.type('label');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('media-annotation-dialog')).toBeVisible();
});

test('follows a sound as it plays and takes a range from the I and O keys', async () => {
  const nodeId = randomUUID();
  await seedNode(page, { projectId, spaceId }, nodeId, 'audio', 0, { content: toneWav(), mimeType: 'audio/wav', duration: 2 });
  await openAnnotations(nodeId);
  const dialog = page.getByTestId('media-annotation-dialog');
  await page.getByTestId('media-annotation-play').click();
  await expect(dialog.getByText(/^0:00\.[1-9]\d$|^0:01\.\d\d$/)).toBeVisible();
  await page.getByTestId('media-annotation-play').click();

  const track = page.getByTestId('video-playback-track');
  const box = (await track.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height / 2);
  await dialog.locator('header').click();
  await page.keyboard.press('i');
  await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
  await dialog.locator('header').click();
  await page.keyboard.press('o');
  await expect(page.getByTestId('media-annotation-time-chip')).toHaveText(/0:00\.\d\d – 0:01\.\d\d/);
});

test('lays pins over the picture itself, takes typing right after a send, and keeps the dialog on Escape in an edit box', async () => {
  const nodeId = randomUUID();
  await seedNode(page, { projectId, spaceId }, nodeId, 'image', 0, { content: RED, mimeType: 'image/png', mediaWidth: 64, mediaHeight: 40 });
  await openAnnotations(nodeId);
  // What is laid over the picture has the picture's shape, so a pin's share is a share of the picture.
  const overlay = (await page.getByTestId('media-annotation-picture').boundingBox())!;
  expect(Math.abs(overlay.width / overlay.height - 64 / 40)).toBeLessThan(0.01);

  const box = page.getByTestId('doc-comment-media-annotation-input');
  await box.click();
  await page.keyboard.type('one');
  await page.keyboard.press('Enter');
  await expect(item('one')).toBeVisible();
  await page.keyboard.type('two');
  await page.keyboard.press('Enter');
  await expect(item('two')).toBeVisible();

  // The note just sent is selected; Escape in its edit box closes only the box.
  await page.getByTestId('media-annotation-card').getByTestId('doc-comment-edit').click();
  await page.getByTestId('doc-comment-edit-input').fill('two, later');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('doc-comment-edit-input')).toBeHidden();
  await expect(page.getByTestId('media-annotation-dialog')).toBeVisible();
  await expect(item('two')).toBeVisible();
});

test('plays a sound whose node has no duration, and steps it on while it plays', async () => {
  const nodeId = randomUUID();
  await seedNode(page, { projectId, spaceId }, nodeId, 'audio', 0, { content: toneWav(), mimeType: 'audio/wav' });
  await openAnnotations(nodeId);
  const dialog = page.getByTestId('media-annotation-dialog');
  const audio = dialog.locator('audio');
  await page.getByTestId('media-annotation-play').click();
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0.6);
  await dialog.locator('header').click();
  const before = await audio.evaluate((el: HTMLAudioElement) => el.currentTime);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(true);
  expect(await audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThanOrEqual(before);

  // The dialog's own transport carries the volume.
  await page.getByTestId('media-annotation-play').locator('xpath=..').getByTestId('volume-button').click();
  await page.getByTestId('volume').getByRole('slider').focus();
  await page.keyboard.press('Home');
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.volume)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('volume')).toBeHidden();
});

test('fits a tall picture whose node has no stored size, and lays pins over the picture itself', async () => {
  const nodeId = randomUUID();
  await seedNode(page, { projectId, spaceId }, nodeId, 'image', 0, { content: greyPng(200, 1200), mimeType: 'image/png' });
  await openAnnotations(nodeId);
  const picture = page.getByTestId('media-annotation-picture');
  await expect(picture).toBeVisible();
  const img = (await picture.locator('xpath=../img').boundingBox())!;
  const overlay = (await picture.boundingBox())!;
  expect(Math.abs(img.width / img.height - 200 / 1200)).toBeLessThan(0.01);
  expect(img.y + img.height).toBeLessThanOrEqual(950);
  expect(Math.abs(overlay.height - img.height)).toBeLessThan(1);
  expect(Math.abs(overlay.width - img.width)).toBeLessThan(1);
});

test('holds a place for a picture while it loads, and says so when it cannot load', async () => {
  const origin = new URL(page.url()).origin;
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/media-annotation-slow.png*', async (route) => {
    await held;
    await route.fulfill({ body: Buffer.from(greyPng(300, 200).split(',')[1]!, 'base64'), contentType: 'image/png' });
  });
  await page.route('**/media-annotation-missing.png', (route) => route.fulfill({ status: 404, body: '' }));
  // Nothing is laid over the placeholder, so no pin lands on a picture not yet seen, with or without a stored size.
  const slowId = randomUUID();
  await seedNode(page, { projectId, spaceId }, slowId, 'image', 0, { content: `${origin}/media-annotation-slow.png`, mimeType: 'image/png' });
  const sizedId = randomUUID();
  await seedNode(page, { projectId, spaceId }, sizedId, 'image', 600, { content: `${origin}/media-annotation-slow.png?sized`, mimeType: 'image/png', mediaWidth: 300, mediaHeight: 200 });
  const skeleton = page.getByTestId('media-annotation-skeleton');
  await openAnnotations(sizedId);
  await expect(skeleton).toBeVisible();
  await expect(page.getByTestId('media-annotation-picture')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('media-annotation-dialog')).toBeHidden();
  await openAnnotations(slowId);
  await expect(skeleton).toBeVisible();
  expect((await skeleton.boundingBox())!.width).toBeGreaterThan(100);
  await expect(page.getByTestId('media-annotation-picture')).toBeHidden();
  release();
  await expect(skeleton).toBeHidden();
  await expect(page.getByTestId('media-annotation-picture')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('media-annotation-dialog')).toBeHidden();

  const missingId = randomUUID();
  await seedNode(page, { projectId, spaceId }, missingId, 'image', -600, { content: `${origin}/media-annotation-missing.png`, mimeType: 'image/png' });
  await openAnnotations(missingId);
  await expect(page.getByTestId('media-annotation-load-failed')).toBeVisible();
  await expect(page.getByTestId('media-annotation-skeleton')).toBeHidden();
});

test('brings a note picked on the picture into the list, and keeps it while the box\'s own buttons are pressed', async () => {
  await page.setViewportSize({ width: 1680, height: 520 });
  const nodeId = randomUUID();
  await seedNode(page, { projectId, spaceId }, nodeId, 'image', 0, { content: RED, mimeType: 'image/png', mediaWidth: 64, mediaHeight: 40 });
  await openAnnotations(nodeId);
  for (let i = 1; i <= 7; i += 1) await send(`note ${String(i)}`);
  await page.getByTestId('media-annotation-tool-pin').click();
  await page.getByTestId('media-annotation-picture').click({ position: { x: 10, y: 10 } });
  await send('note 8');
  await expect(item('note 8')).toBeVisible();

  // With the list back at its top and another note selected, pressing note 8's pin brings it and its card into view.
  await page.getByTestId('media-annotation-list').locator('[data-radix-scroll-area-viewport]').first().evaluate((el) => { el.scrollTop = 0; });
  await item('note 1').click();
  await expect(item('note 8')).not.toBeInViewport();
  const pinId = (await item('note 8').getAttribute('data-testid'))!.replace('media-annotation-item-', '');
  await page.getByTestId(`media-annotation-pin-${pinId}`).click();
  await expect(item('note 8')).toBeInViewport();
  await expect(page.getByTestId('media-annotation-card')).toBeInViewport();

  // Cancel in the write box asks about the words and leaves the selected note as it is.
  const box = page.getByTestId('doc-comment-media-annotation-input');
  await box.click();
  await page.keyboard.type('draft words');
  await item('note 1').click();
  await expect(page.getByTestId('media-annotation-card')).toBeVisible();
  await page.getByTestId('doc-comment-media-annotation-cancel').click();
  await page.getByRole('button', { name: 'Keep writing' }).click();
  await expect(page.getByTestId('media-annotation-card')).toBeVisible();
  await expect(item('note 1')).toHaveAttribute('aria-current', 'true');
  await page.getByTestId('doc-comment-media-annotation-cancel').click();
  await page.getByTestId('media-annotation-discard').click();
  await expect(box).toHaveValue('');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('marks a node with its open notes, opens them from the mark, and keeps a bare mark once they are resolved', async () => {
  const nodeId = randomUUID();
  await seedNode(page, { projectId, spaceId }, nodeId, 'image', 0, { content: RED, mimeType: 'image/png', mediaWidth: 64, mediaHeight: 40 });
  const node = visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`);
  const badge = node.getByTestId('media-annotation-badge');
  // With nothing open the mark is a bare icon, shown while the pointer is on the node.
  await expect(badge).toHaveText('');
  await expect(badge).toHaveCSS('opacity', '0');
  await node.hover();
  await expect(badge).toHaveCSS('opacity', '1');
  await openAnnotations(nodeId);
  await send('one open note');
  await expect(item('one open note')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('media-annotation-dialog')).toBeHidden();
  await expect(badge).toHaveText('1');

  await badge.click();
  await expect(page.getByTestId('media-annotation-dialog')).toBeVisible();
  await item('one open note').click();
  await page.getByTestId('media-annotation-card').getByTestId('doc-comment-resolve').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('media-annotation-dialog')).toBeHidden();
  await expect(badge).toHaveText('');
});
