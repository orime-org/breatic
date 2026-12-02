// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every part-one batch-six video mini-tool run once for real (inner#1306): each source
 * is uploaded through the canvas, each tool is opened from the node's Tools
 * submenu and configured through its own panel, Run is pressed, and a result
 * counts once every node the run built holds a stored URL. ffprobe then reads
 * what was stored.
 *
 * Every tool runs in the ingest Worker's containers, and the media are drawn
 * by ffmpeg as the run starts; the tags keep each case out of the default run.
 * Everything runs at the lowest settings: short, small clips. The media are
 * ffmpeg's animated test pattern over a tone.
 *
 * Part two (inner#2048, execution design §12.7 smoke row): remove background,
 * erase with tracking and expand each run once for real. They spend money
 * upstream, so each runs at the cheapest settings: a three-second clip, the
 * shortest erase range the eraser takes, one expansion ratio. `driving.mp4`
 * (a person moving, with sound) is a fixture made with our own generators;
 * this run cuts it short.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { deleteSpace, visibleSpace } from '../helpers/space';
import {
  contentOf, duration, ffmpeg, FRAME, nodeOf, openCanvas as openVideoCanvas, openTool, presentationOf, presented, probe, run, seek, stored,
  upload, videoStream, type Canvas, type DocNode,
} from '../helpers/video-canvas';

/** The fixtures with people in them. */
const FIXTURES = resolve(__dirname, '../fixtures/mini-tools');

/** Where this run's media are put together. */
let MEDIA = '';

/**
 * Put the run's media in a directory of their own. Every file carries a mark
 * of this run, so its bytes are ones the studio has not stored before.
 * @returns The directory.
 */
function prepareMedia(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mini-tools-batch-6-'));
  const mark = ['-metadata', `comment=mini-tools-batch-6 ${String(Date.now())}`];
  const mp4 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', ...mark];
  const clip = (name: string, size: string, seconds: number, hz: number): void => ffmpeg(
    '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=25:duration=${String(seconds)}`,
    '-f', 'lavfi', '-i', `sine=frequency=${String(hz)}:duration=${String(seconds)}`,
    ...mp4, join(dir, name),
  );
  clip('clip6.mp4', '640x360', 6, 330);
  // 30 fps, so most frame starts are not whole microseconds, which the browser rounds a seek target to.
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=370:duration=6',
    ...mp4, join(dir, 'clip6at30.mp4'));
  clip('clip3a.mp4', '640x360', 3, 440);
  // Part two: a square pattern to widen, and a person to cut out and erase.
  clip('square3.mp4', '480x480', 3, 660);
  ffmpeg('-i', join(FIXTURES, 'driving.mp4'), '-t', '3', ...mp4, join(dir, 'driving3.mp4'));
  return dir;
}

test.use({ viewport: { width: 1680, height: 950 }, actionTimeout: 20_000 });
// Each case uploads, prepares presentations and waits for a container run to
// finish.
test.setTimeout(30 * 60_000);

test.beforeAll(() => {
  MEDIA = prepareMedia();
});

test.afterAll(() => {
  if (MEDIA !== '') rmSync(MEDIA, { recursive: true, force: true });
});

/**
 * Open a Space of the case's own on the slot's Project.
 * @param page - The case's page.
 * @param label - A name for the Space.
 * @returns The canvas.
 */
function openCanvas(page: Page, label: string): Promise<Canvas> {
  return openVideoCanvas(page, `batch-6-${label}`, MEDIA);
}

test('extract frames: first, last and current frame each give one image @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'frames');
  try {
    await upload(c, 'clip3a.mp4');
    await presented(c, 'clip3a.mp4');
    const source = videoStream(await contentOf(c, 'clip3a.mp4'));
    const results: DocNode[] = [];
    for (const mode of ['first', 'last', 'current'] as const) {
      if (mode === 'current') await seek(c, 'clip3a.mp4', 0.5);
      await openTool(c, 'clip3a.mp4', 'video.extract-frames');
      await c.page.getByTestId(`video-frame-mode-${mode}`).click();
      await expect(c.page.getByTestId(`video-frame-mode-${mode}`)).toHaveAttribute('aria-current', 'true');
      const made = await run(c, 1);
      await c.page.keyboard.press('Escape');
      const [node] = await stored(c, made);
      expect(node.type).toBe('image');
      results.push(node);
    }
    for (const node of results) {
      const frame = videoStream(node.content);
      expect([frame.width, frame.height]).toEqual([source.width, source.height]);
    }
    expect(new Set(results.map((n) => n.content)).size).toBe(3);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

test('split: two cut points give three videos that add up to the source @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'split');
  try {
    await upload(c, 'clip6.mp4');
    await presented(c, 'clip6.mp4');
    await openTool(c, 'clip6.mp4', 'video.split');
    const atCursor = c.page.getByRole('button', { name: 'Add at cursor' });
    for (const [index, fraction] of [0.33, 0.66].entries()) {
      await seek(c, 'clip6.mp4', fraction);
      await atCursor.click();
      await expect(c.page.getByTestId(`video-cut-${String(index)}`)).toBeVisible();
    }
    // While the source plays, the panel strip's playhead follows it.
    const media = nodeOf(c, 'clip6.mp4').getByTestId('media-element');
    const head = c.page.getByTestId('video-playback-head');
    const headAt = (): Promise<string> => head.evaluate((el) => (el as HTMLElement).style.left);
    const before = await headAt();
    await media.evaluate((el: HTMLMediaElement) => { el.muted = true; void el.play(); });
    await expect.poll(headAt, { timeout: 5_000 }).not.toBe(before);
    await media.evaluate((el: HTMLMediaElement) => { el.pause(); });
    // A plain click on a cut handle focuses it and leaves the cut where it is.
    const firstCut = c.page.getByTestId('video-cut-0');
    const cutBefore = await firstCut.inputValue();
    const handleBox = (await c.page.getByTestId('video-cut-handle-0').boundingBox())!;
    await c.page.mouse.click(handleBox.x + handleBox.width / 2 + 8, handleBox.y + handleBox.height / 2);
    await expect(c.page.getByTestId('video-cut-handle-0')).toBeFocused();
    expect(await firstCut.inputValue()).toBe(cutBefore);
    // A typed cut keeps exactly what was typed while typing.
    const secondCut = c.page.getByTestId('video-cut-1');
    await secondCut.fill('');
    await secondCut.pressSequentially('4.55');
    await expect(secondCut).toHaveValue('4.55');
    // Pressing a second segment while the first is still starting previews the second one.
    await c.page.evaluate(() => {
      for (const id of ['video-segment-0', 'video-segment-1']) (document.querySelector(`[data-testid="${id}"]`) as HTMLElement).click();
    });
    await expect(c.page.getByTestId('video-segment-preview')).toBeVisible();
    await expect(c.page.getByText('Media unavailable')).toHaveCount(0);
    await c.page.getByRole('button', { name: 'Stop preview' }).click();
    // A seek past the end of the segment being previewed ends the preview where the user put the playhead.
    await c.page.getByTestId('video-segment-0').click();
    await expect(c.page.getByTestId('video-segment-preview')).toBeVisible();
    const track = (await c.page.getByTestId('video-playback-track').boundingBox())!;
    await c.page.mouse.click(track.x + track.width * 0.9, track.y + track.height / 2);
    await expect(c.page.getByTestId('video-segment-preview')).toHaveCount(0);
    await c.page.waitForTimeout(1_000);
    expect(await media.evaluate((el: HTMLMediaElement) => el.currentTime)).toBeGreaterThan(5);
    await media.evaluate((el: HTMLMediaElement) => { el.pause(); });
    // Typing a smaller cut into the second row edits that row in place; the rows sort when the field is left.
    const firstBefore = await firstCut.inputValue();
    await secondCut.fill('');
    for (const key of '1.5') {
      await secondCut.press(key);
      expect(await firstCut.inputValue()).toBe(firstBefore);
      await expect(secondCut).toBeFocused();
    }
    await expect(secondCut).toHaveValue('1.5');
    await secondCut.press('Tab');
    // A row shows the millisecond start of the grid frame its time lands in: 1.5 s is inside frame 37 at 25 fps.
    await expect(firstCut).toHaveValue('1.48');
    await expect(secondCut).toHaveValue(firstBefore);
    // The first ArrowLeft on a handle moves it one frame back.
    const handle0 = c.page.getByTestId('video-cut-handle-0');
    const leftOf = (): Promise<string> => handle0.evaluate((el) => (el as HTMLElement).style.left);
    const handleBefore = await leftOf();
    await handle0.focus();
    await c.page.keyboard.press('ArrowLeft');
    await expect.poll(leftOf).not.toBe(handleBefore);
    const made = await run(c, 3);
    await c.page.keyboard.press('Escape');
    const parts = await stored(c, made);
    expect(parts.every((n) => n.type === 'video')).toBe(true);
    const total = parts.reduce((sum, n) => sum + duration(n.content), 0);
    const whole = duration(await contentOf(c, 'clip6.mp4'));
    expect(Math.abs(total - whole)).toBeLessThanOrEqual(2 * FRAME);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

test('split: a 30 fps video previews a segment between frames and keeps typed rows while others change @needs-ingest @needs-storage', async ({ page }) => {
  const c = await openCanvas(page, 'split-30fps');
  try {
    await upload(c, 'clip6at30.mp4');
    await presented(c, 'clip6at30.mp4');
    await openTool(c, 'clip6at30.mp4', 'video.split');
    const editor = c.page.getByTestId('video-cut-editor');
    for (const fraction of [0.5, 0.8]) {
      await seek(c, 'clip6at30.mp4', fraction);
      await c.page.getByTestId('video-add-cut').click();
    }
    await expect(c.page.getByTestId('video-cut-1')).toBeVisible();
    // 1.04 s falls inside frame 31, whose start 31/30 s is not a whole microsecond.
    const first = c.page.getByTestId('video-cut-0');
    await first.fill('1.04');
    await first.press('Tab');
    const secondEnd = Number(await c.page.getByTestId('video-cut-1').inputValue());
    const media = nodeOf(c, 'clip6at30.mp4').getByTestId('media-element');
    await media.evaluate((el: HTMLMediaElement) => { el.muted = true; });
    await c.page.getByTestId('video-segment-1').click();
    await expect(c.page.getByTestId('video-segment-preview')).toBeVisible();
    await expect.poll(() => media.evaluate((el: HTMLMediaElement) => el.paused), { timeout: 10_000 }).toBe(true);
    expect(Math.abs(await media.evaluate((el: HTMLMediaElement) => el.currentTime) - secondEnd)).toBeLessThan(0.1);
    // A third cut, then type into the middle row and remove the first: the typed row keeps the focus and its text.
    await seek(c, 'clip6at30.mp4', 0.95);
    await c.page.getByTestId('video-add-cut').click();
    await expect(c.page.getByTestId('video-cut-2')).toBeVisible();
    const middle = c.page.getByTestId('video-cut-1');
    await middle.fill('');
    await middle.pressSequentially('3.3');
    await editor.getByRole('button', { name: 'Remove', exact: true }).first().click();
    const focused = c.page.locator('input:focus');
    await expect(focused).toHaveValue('3.3');
    await focused.press('Tab');
    await expect(c.page.getByTestId('video-cut-0')).toHaveValue('3.3');
    // Typing a value that reorders the rows, then dragging a handle, moves that handle.
    const last = c.page.getByTestId('video-cut-1');
    await last.fill('');
    await last.pressSequentially('2');
    const handle = c.page.getByTestId('video-cut-handle-0');
    const box = (await handle.boundingBox())!;
    const track = (await c.page.getByTestId('video-playback-track').boundingBox())!;
    const before = await handle.evaluate((el) => (el as HTMLElement).style.left);
    await c.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await c.page.mouse.down();
    await c.page.mouse.move(track.x + track.width * 0.1, box.y + box.height / 2, { steps: 8 });
    await c.page.mouse.up();
    await expect.poll(() => handle.evaluate((el) => (el as HTMLElement).style.left)).not.toBe(before);
    // A handle dropped past the right end stays on the last frame (179/30 s) and its row shows that frame start.
    const dragged = (await handle.boundingBox())!;
    await c.page.mouse.move(dragged.x + dragged.width / 2, dragged.y + dragged.height / 2);
    await c.page.mouse.down();
    await c.page.mouse.move(track.x + track.width + 40, dragged.y + dragged.height / 2, { steps: 8 });
    await c.page.mouse.up();
    await expect(c.page.getByTestId('video-cut-1')).toHaveValue('5.967');
    // A row left showing text that is no number keeps Run blocked after another row is removed.
    const runButton = c.page.getByTestId('mini-tool-run');
    await expect(runButton).toBeEnabled();
    await c.page.getByTestId('video-cut-1').fill('abc');
    await expect(runButton).toBeDisabled();
    await editor.getByRole('button', { name: 'Remove', exact: true }).first().click();
    await expect(c.page.getByTestId('video-cut-0')).toHaveValue('abc');
    await expect(c.page.getByText('Enter a valid number.')).toBeVisible();
    await expect(runButton).toBeDisabled();
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

/**
 * A node a run built, on the canvas on screen.
 * @param c - The canvas.
 * @param id - The node's id.
 * @returns Its locator.
 */
function builtNode(c: Canvas, id: string): Locator {
  return visibleSpace(c.page).locator(`.react-flow__node[data-id="${id}"]`);
}

/**
 * The alpha of every pixel of a VP9 WebM's first frame, decoded with libvpx so its side-channel alpha is read.
 * @param file - A path or URL ffmpeg opens.
 * @param width - The frame's width.
 * @param height - The frame's height.
 * @returns The lowest and highest alpha in the frame.
 */
function alphaRange(file: string, width: number, height: number): { min: number; max: number } {
  const rgba = execFileSync('ffmpeg', ['-v', 'error', '-c:v', 'libvpx-vp9', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 64 * 1024 * 1024 });
  expect(rgba.length).toBe(width * height * 4);
  let min = 255;
  let max = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    min = Math.min(min, rgba[i]!);
    max = Math.max(max, rgba[i]!);
  }
  return { min, max };
}

// Execution design §12.4, §12.7: the remover's result is staged, registered at the commit point as video/webm, prepared
// as an alpha-packed presentation, shown over the canvas checkerboard, and downloads as a VP9 WebM that keeps its alpha.
test('remove background: the result node shows a checkerboard and the downloaded file keeps its alpha @needs-model @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'remove-bg');
  try {
    await upload(c, 'driving3.mp4');
    await presented(c, 'driving3.mp4');
    await openTool(c, 'driving3.mp4', 'video.remove-bg');
    const made = await run(c, 1);
    await c.page.keyboard.press('Escape');
    const [matte] = await stored(c, made);
    expect(matte.type).toBe('video');
    expect(Math.abs(duration(matte.content) - duration(await contentOf(c, 'driving3.mp4')))).toBeLessThanOrEqual(2 * FRAME);
    // The stored result presents through its alpha.
    await expect.poll(async () => (await presentationOf(page, c.projectId, matte.content)).presentation?.playback.kind ?? 'none',
      { timeout: 10 * 60_000, intervals: [3_000] }).toBe('alpha-packed');
    // An alpha-packed node rests on its cover until the pointer reaches it; once woken it draws on a canvas over the
    // checkerboard.
    const node = builtNode(c, matte.id);
    await expect.poll(async () => {
      await node.hover();
      const media = node.getByTestId('media-element');
      return await media.count() === 0 ? 'resting' : media.evaluate((el) => el.tagName);
    }, { timeout: 2 * 60_000 }).toBe('CANVAS');
    const surface = node.locator('[data-video-presentation]');
    await expect(surface).toHaveCount(1);
    expect(await surface.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('conic-gradient');
    // The file the node menu downloads is a VP9 WebM with alpha: the person stays opaque, the background is cut out.
    await node.click({ button: 'right' });
    const [download] = await Promise.all([c.page.waitForEvent('download'), c.page.getByTestId('node-menu-download').click()]);
    const file = join(MEDIA, `downloaded-${download.suggestedFilename()}`);
    await download.saveAs(file);
    expect(download.suggestedFilename()).toMatch(/\.webm$/);
    const read = probe(file);
    const video = read.streams.find((s) => s.codec_type === 'video')!;
    expect(read.format.format_name).toContain('webm');
    expect(video.codec_name).toBe('vp9');
    expect(Object.entries(video.tags ?? {}).find(([key]) => key.toLowerCase() === 'alpha_mode')?.[1]).toBe('1');
    expect(alphaRange(file, video.width!, video.height!)).toEqual({ min: 0, max: 255 });
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

// Execution design §10.2-§10.4, §12.6: a box drawn on the first frame of a short range is tracked (the box then follows
// the object and the chip reads Tracked), and the run erases that range into one video as long as the source, with sound.
test('erase: a tracked box over a short range gives one video as long as the source that keeps its sound @needs-model @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'erase');
  try {
    await upload(c, 'driving3.mp4');
    await presented(c, 'driving3.mp4');
    await openTool(c, 'driving3.mp4', 'video.erase');
    // The shortest range the eraser takes keeps the model call at its lowest price; the playhead stays on frame 0, inside it.
    const start = c.page.getByTestId('video-range-start');
    const end = c.page.getByTestId('video-range-end');
    await start.fill('0');
    await start.press('Tab');
    await end.fill('2');
    await end.press('Tab');
    await expect(end).toHaveValue('2');
    const area = nodeOf(c, 'driving3.mp4').getByTestId('video-tool-region-gesture');
    await expect(area).toBeVisible({ timeout: 60_000 });
    const box = await area.boundingBox();
    if (box === null) throw new Error('the region area has no box');
    await c.page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.2);
    await c.page.mouse.down();
    await c.page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.8, { steps: 8 });
    await c.page.mouse.up();
    const track = c.page.getByRole('button', { name: 'Track selection' });
    await expect(track).toBeEnabled();
    await track.click();
    // Tracking runs as an analysis; once it is done the chip on the video reads Tracked and the panel line asks for review.
    await expect(nodeOf(c, 'driving3.mp4').getByTestId('video-tool-selection-status')).toHaveText('Tracked', { timeout: 15 * 60_000 });
    await expect(c.page.getByTestId('video-tracking-status')).toHaveText('Review tracking');
    const made = await run(c, 1);
    await c.page.keyboard.press('Escape');
    const [erased] = await stored(c, made);
    expect(erased.type).toBe('video');
    expect(probe(erased.content).streams.map((s) => s.codec_type)).toEqual(expect.arrayContaining(['video', 'audio']));
    const source = await contentOf(c, 'driving3.mp4');
    expect(Math.abs(duration(erased.content) - duration(source))).toBeLessThanOrEqual(2 * FRAME);
    const [before, after] = [videoStream(source), videoStream(erased.content)];
    expect([after.width, after.height]).toEqual([before.width, before.height]);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

// Execution design §10.5, §12.7: a square source widened to 16:9 gives one video around the fixed source, as long as it.
test('expand: a square video widened to 16:9 gives one larger video as long as the source @needs-model @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'expand');
  try {
    await upload(c, 'square3.mp4');
    await presented(c, 'square3.mp4');
    await openTool(c, 'square3.mp4', 'video.expand');
    await c.page.getByTestId('video-expand-ratios').getByRole('button', { name: '16:9' }).click();
    const made = await run(c, 1);
    await c.page.keyboard.press('Escape');
    const [expanded] = await stored(c, made);
    expect(expanded.type).toBe('video');
    const source = await contentOf(c, 'square3.mp4');
    const before = videoStream(source);
    const after = videoStream(expanded.content);
    expect(after.width! * after.height!).toBeGreaterThan(before.width! * before.height!);
    expect(after.width! / after.height!).toBeCloseTo(16 / 9, 1);
    expect(Math.abs(duration(expanded.content) - duration(source))).toBeLessThanOrEqual(2 * FRAME);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});
