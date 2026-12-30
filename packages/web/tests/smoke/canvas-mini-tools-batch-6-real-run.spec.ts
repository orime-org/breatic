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
 *
 * Lip-sync and transitions (inner#2047): transitions join two videos in the
 * timeline Dialog and export in the ingest Worker's containers; lip-sync
 * dubs one person of `driving.mp4` with a short cut of `speech.mp3`, also a
 * fixture of our own, on the only lip-sync model offered.
 *
 * Segment retake (inner#2262): a 4 s span in the middle and one that closes the video are made again by the
 * first-and-last-frame model at 480p, its cheapest step, from an 8 s cut of `driving.mp4`.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { deleteSpace, visibleSpace } from '../helpers/space';
import {
  contentOf, duration, ffmpeg, FRAME, nodeOf, openCanvas as openVideoCanvas, openTool, presentationOf, presented, probe, run, runBuilding, seek,
  stored, upload, videoStream, type Canvas, type DocNode,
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
  // 30000/1001 fps: frame starts fall between whole microseconds, so frame times must stay exact through the export.
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30000/1001:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=390:duration=6',
    ...mp4, join(dir, 'clip6at2997.mp4'));
  clip('clip3a.mp4', '640x360', 3, 440);
  clip('clip3b.mp4', '640x360', 3, 550);
  clip('tall3.mp4', '360x640', 3, 590);
  // Part two: a square pattern to widen, and a person to cut out and erase.
  clip('square3.mp4', '480x480', 3, 660);
  ffmpeg('-i', join(FIXTURES, 'driving.mp4'), '-t', '3', ...mp4, join(dir, 'driving3.mp4'));
  // Lip-sync: the same person at an odd size, and with an alpha channel (VP9 WebM carries both, H.264 neither), and a
  // two-second line of dialogue.
  const webm = ['-c:v', 'libvpx-vp9', '-c:a', 'libopus', '-shortest', ...mark];
  ffmpeg('-i', join(FIXTURES, 'driving.mp4'), '-t', '3', '-vf', 'scale=853:481', '-pix_fmt', 'yuv420p', ...webm, join(dir, 'driving3odd.webm'));
  ffmpeg('-i', join(FIXTURES, 'driving.mp4'), '-t', '3', '-vf', 'format=yuva420p,geq=lum=\'lum(X,Y)\':cb=\'cb(X,Y)\':cr=\'cr(X,Y)\':a=\'if(lt(X,16),0,255)\'',
    '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', ...webm, join(dir, 'driving3alpha.webm'));
  // Transitions: a video whose right half is transparent black, and a plain green one.
  ffmpeg('-f', 'lavfi', '-i', 'color=c=0xD81A1A:s=640x360:r=25:d=3,format=rgba', '-vf', 'geq=r=\'if(lt(X,320),216,0)\':g=\'if(lt(X,320),26,0)\':b=\'if(lt(X,320),26,0)\':a=\'if(lt(X,320),255,0)\',scale=out_color_matrix=bt709:out_range=tv',
    '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', '-colorspace', 'bt709', '-an', ...webm, join(dir, 'half3.webm'));
  ffmpeg('-f', 'lavfi', '-i', 'color=c=0x28C828:s=640x360:r=25:d=3', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-an', ...mp4, join(dir, 'green3.mp4'));
  ffmpeg('-i', join(FIXTURES, 'speech.mp3'), '-t', '2', ...mark, join(dir, 'speech2.mp3'));
  // Segment retake: 480p, so the model runs at its lowest resolution.
  ffmpeg('-i', join(FIXTURES, 'driving.mp4'), '-t', '8', '-vf', 'scale=854:480', ...mp4, join(dir, 'driving8.mp4'));
  return dir;
}

test.use({ viewport: { width: 1680, height: 950 }, actionTimeout: 20_000 });
// Each case uploads, prepares presentations and waits for a container or model run to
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
 * Every frame of a stored video, small and grey, so frames of two encodes compare by their mean difference.
 * @param url - The URL.
 * @param before - Input options, such as where to start reading.
 * @returns Each frame's 64 x 36 grey pixels, in order.
 */
function greyFrames(url: string, before: string[] = []): Buffer[] {
  const size = 64 * 36;
  const all = execFileSync('ffmpeg', ['-v', 'error', ...before, '-i', url, '-vf', 'scale=64:36,format=gray', '-f', 'rawvideo', 'pipe:'], { maxBuffer: 1 << 28 });
  return Array.from({ length: Math.floor(all.length / size) }, (_, index) => all.subarray(index * size, (index + 1) * size));
}

/**
 * The frames of a stored video's last half second, small and grey.
 * @param url - The URL.
 * @returns Each frame's 64 x 36 grey pixels, in order.
 */
function lastFrames(url: string): Buffer[] {
  return greyFrames(url, ['-sseof', '-0.5']);
}

/**
 * How far two grey frames differ, as the mean of their pixel differences.
 * @param a - One frame.
 * @param b - The other, of the same size.
 * @returns The mean difference, 0 to 255.
 */
function pictureDifference(a: Buffer, b: Buffer): number {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += Math.abs(a[index]! - b[index]!);
  return sum / a.length;
}

/**
 * Which of a source's frames a picture is nearest to, among those around the one expected.
 * @param picture - The picture.
 * @param source - The source's frames.
 * @param expected - The frame it should be.
 * @returns The nearest frame's index.
 */
function nearestFrame(picture: Buffer, source: readonly Buffer[], expected: number): number {
  const near = [expected - 2, expected - 1, expected, expected + 1, expected + 2].filter((index) => index >= 0 && index < source.length);
  return near.reduce((best, index) => (pictureDifference(picture, source[index]!) < pictureDifference(picture, source[best]!) ? index : best));
}

/**
 * Pick a second video into the transitions slot; the pick opens the timeline Dialog.
 * @param c - The canvas.
 * @param file - The video picked.
 * @returns The Dialog.
 */
async function pickTransitionVideo(c: Canvas, file: string): Promise<Locator> {
  await c.page.getByTestId('video-timeline-input').click();
  await nodeOf(c, file).click();
  const dialog = c.page.getByTestId('video-timeline-dialog');
  // `presented` only proves the source plays; the Dialog opens once the picked video's presentation is selected, which
  // for a video no tool has opened yet means waiting out its preparation.
  await expect(dialog).toBeVisible({ timeout: 5 * 60_000 });
  return dialog;
}

/**
 * Switch the Dialog's one transition to a crossfade.
 * @param c - The canvas.
 * @param dialog - The timeline Dialog.
 * @returns Its length field.
 */
async function crossfade(c: Canvas, dialog: Locator): Promise<Locator> {
  // The first combobox picks the selected clip, the second the transition's type.
  await dialog.getByRole('combobox').nth(1).click();
  await c.page.getByRole('option', { name: 'Crossfade' }).click();
  // The Dialog takes no pointer until the closing list has finished its exit animation and unmounted.
  await expect(c.page.getByRole('listbox')).toHaveCount(0);
  const overlap = dialog.getByTestId('video-clip-overlap');
  await expect(overlap).toBeVisible();
  return overlap;
}

/**
 * The selected clip's in and out points as the Dialog's clip settings show them.
 * @param dialog - The timeline Dialog.
 * @returns Seconds on the clip's own source.
 */
async function clipRange(dialog: Locator): Promise<{ in: number; out: number }> {
  const text = (await dialog.getByTestId('video-clip-lengths').textContent()) ?? '';
  const match = /([\d.]+) s → ([\d.]+) s/.exec(text);
  if (match === null) throw new Error(`no clip range in "${text}"`);
  return { in: Number(match[1]), out: Number(match[2]) };
}

/**
 * Drag a track handle sideways.
 * @param page - The page.
 * @param handle - The handle.
 * @param toX - Where the pointer is released.
 */
async function dragTo(page: Page, handle: Locator, toX: number): Promise<void> {
  const box = await handle.boundingBox();
  if (box === null) throw new Error('the handle has no box');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(toX, y, { steps: 20 });
  await page.mouse.up();
  // dnd-kit swallows every click for 50 ms after a drag ends, sooner than a hand can press again.
  await page.waitForTimeout(100);
}

/**
 * The source files whose nodes are linked to a node, in the canvas document.
 * @param c - The canvas.
 * @param id - The node.
 * @returns The files' names, sorted.
 */
async function linkedFrom(c: Canvas, id: string): Promise<string[]> {
  const at = await liveModuleUrl(c.page, CANVAS_SPACE);
  const sources = await c.page.evaluate(async ([pid, sid, target, url]: [string, string, string, string]) => {
    const canvas = (await import(/* @vite-ignore */ url)) as { readCanvasGraph: (p: string, s: string) => { edges: { source: string; target: string }[] } };
    return canvas.readCanvasGraph(pid, sid).edges.filter((edge) => edge.target === target).map((edge) => edge.source);
  }, [c.projectId, c.spaceId, id, at] as [string, string, string, string]);
  const names = new Map([...c.sources].map(([file, node]) => [node, file]));
  return sources.map((source) => names.get(source) ?? source).sort();
}

/**
 * Rename a source's node.
 * @param c - The canvas.
 * @param file - The source.
 * @param name - Its new name.
 */
async function rename(c: Canvas, file: string, name: string): Promise<void> {
  const at = await liveModuleUrl(c.page, CANVAS_SPACE);
  await c.page.evaluate(async ([pid, sid, id, to, url]: [string, string, string, string, string]) => {
    const canvas = (await import(/* @vite-ignore */ url)) as { setNodeName: (p: string, s: string, n: string, name: string) => unknown };
    canvas.setNodeName(pid, sid, id, to);
  }, [c.projectId, c.spaceId, c.sources.get(file)!, name, at] as [string, string, string, string, string]);
}

test('transitions: two videos and a crossfade give one video as long as both less the overlap @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'transitions');
  try {
    await upload(c, 'clip3a.mp4', 'clip3b.mp4');
    await presented(c, 'clip3a.mp4');
    await presented(c, 'clip3b.mp4');
    await openTool(c, 'clip3a.mp4', 'video.transitions');
    // One input slot; the current video is never a slot (canvas design invariant 11.2).
    const slot = c.page.getByTestId('video-timeline-input');
    await expect(slot).toHaveCount(1);
    await expect(c.page.getByTestId('video-timeline-clear')).toHaveCount(0);
    // Picking the video opens the timeline (canvas design §4 transitions row).
    const dialog = await pickTransitionVideo(c, 'clip3b.mp4');
    await expect(c.page.getByTestId('video-timeline-thumbnail')).toHaveCount(1);
    // Both clips are drawn on the tracks, the current video first.
    const trackClips = dialog.locator('[data-testid^="timeline-clip-"]');
    await expect(trackClips).toHaveCount(2);
    for (const clip of await trackClips.all()) expect((await clip.boundingBox())?.height ?? 0).toBeGreaterThan(0);
    const firstClip = dialog.locator('[data-track-id="transition-clip-1"]');
    const secondClip = dialog.locator('[data-track-id="transition-clip-2"]');
    const firstId = (await firstClip.getAttribute('data-clip-id'))!;
    const secondId = (await secondClip.getAttribute('data-clip-id'))!;
    const overlap = await crossfade(c, dialog);
    await overlap.fill('1');
    await expect(overlap).toHaveValue('1');
    await expect(overlap).toHaveAttribute('aria-invalid', 'false');
    // The tracks redraw with the two clips overlapping by the transition.
    const overlapPixels = async (): Promise<number> => {
      const [a, b] = [await firstClip.boundingBox(), await secondClip.boundingBox()];
      return (a?.x ?? 0) + (a?.width ?? 0) - (b?.x ?? 0);
    };
    await expect.poll(overlapPixels).toBeGreaterThan(50);
    // Only the selected clip (the first, selected on open) is pressed and carries trim handles; pressing the other moves both.
    const endOf = (id: string): Locator => dialog.getByTestId(`timeline-trim-end-${id}`);
    await expect(firstClip).toHaveAttribute('aria-pressed', 'true');
    await expect(secondClip).toHaveAttribute('aria-pressed', 'false');
    await expect(endOf(firstId)).toHaveCount(1);
    await expect(endOf(secondId)).toHaveCount(0);
    await secondClip.click();
    await expect(secondClip).toHaveAttribute('aria-pressed', 'true');
    await expect(endOf(secondId)).toHaveCount(1);
    await expect(endOf(firstId)).toHaveCount(0);
    await firstClip.click();
    await expect(firstClip).toHaveAttribute('aria-pressed', 'true');
    // Dragging the first clip's end past its start stops at a clip that still has length, with no page error; the clips are
    // then too short for a transition, which becomes a Cut.
    const pageErrors: string[] = [];
    c.page.on('pageerror', (error) => pageErrors.push(error.message));
    const before = await clipRange(dialog);
    await dragTo(c.page, endOf(firstId), (await firstClip.boundingBox())!.x - 40);
    await expect.poll(async () => (await clipRange(dialog)).out).toBeLessThan(before.out);
    const shortened = await clipRange(dialog);
    expect(shortened.out).toBeGreaterThan(shortened.in);
    expect(pageErrors).toEqual([]);
    await expect(dialog.getByRole('combobox').nth(1)).toHaveText('Cut');
    await expect(overlap).toHaveCount(0);
    // Dragging the end past the track's right end gives the clip back its whole source; the crossfade goes back on.
    const lane = (await dialog.getByTestId('timeline-lane-transition-clip-1').boundingBox())!;
    await dragTo(c.page, endOf(firstId), lane.x + lane.width + 40);
    await expect.poll(async () => (await clipRange(dialog)).out).toBe(before.out);
    await crossfade(c, dialog);
    await overlap.fill('1');
    await expect(overlap).toHaveAttribute('aria-invalid', 'false');
    await expect.poll(overlapPixels).toBeGreaterThan(50);
    // A shorter trim of the first clip's end; the export follows what the Dialog now holds.
    const handle = (await endOf(firstId).boundingBox())!;
    await dragTo(c.page, endOf(firstId), handle.x + handle.width / 2 - 100);
    await expect.poll(async () => (await clipRange(dialog)).out).toBeLessThan(before.out);
    const trimmed = await clipRange(dialog);
    const firstLength = trimmed.out - trimmed.in;
    const finalOverlap = Number(await overlap.inputValue());
    const made = await runBuilding(c, () => dialog.getByRole('button', { name: 'Export' }).click(), 1);
    await expect(dialog).toBeHidden({ timeout: 60_000 });
    expect(await linkedFrom(c, made[0]!)).toEqual(['clip3a.mp4', 'clip3b.mp4']);
    const [joined] = await stored(c, made);
    const b = duration(await contentOf(c, 'clip3b.mp4'));
    expect(Math.abs(duration(joined.content) - (firstLength + b - finalOverlap))).toBeLessThanOrEqual(2 * FRAME);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

test('transitions: a second video at a lower rate keeps every frame, so the picture lasts as long as the composition @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'transitions-rates');
  try {
    // 30 fps first sets the output grid; the 25 fps second clip covers more output frames than it has frames of its own.
    await upload(c, 'clip6at30.mp4', 'clip3a.mp4');
    await presented(c, 'clip6at30.mp4');
    await presented(c, 'clip3a.mp4');
    await openTool(c, 'clip6at30.mp4', 'video.transitions');
    const dialog = await pickTransitionVideo(c, 'clip3a.mp4');
    await expect(dialog.getByText(/30 fps · 9\.0\d s/)).toBeVisible();
    const made = await runBuilding(c, () => dialog.getByRole('button', { name: 'Export' }).click(), 1);
    await expect(dialog).toBeHidden({ timeout: 60_000 });
    const [joined] = await stored(c, made);
    const whole = duration(await contentOf(c, 'clip6at30.mp4')) + duration(await contentOf(c, 'clip3a.mp4'));
    expect(Math.abs(Number(videoStream(joined.content).duration) - whole)).toBeLessThanOrEqual(2 * FRAME);
    // The picture ends on the second video's last frame: the export's last frame is nearer to it than to the frame before.
    // The export's encode shifts every frame by about the same amount, so the frames are compared with each other.
    const ending = lastFrames(joined.content).at(-1)!;
    const [beforeLast, last] = lastFrames(await contentOf(c, 'clip3a.mp4')).slice(-2);
    expect(pictureDifference(ending, last!)).toBeLessThan(pictureDifference(ending, beforeLast!));
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

test('transitions: after a crossfade from 30 fps into 25 fps, each output frame shows the second video\'s frame at that moment @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'transitions-crossfade-rates');
  try {
    await upload(c, 'clip6at30.mp4', 'clip3a.mp4');
    await presented(c, 'clip6at30.mp4');
    await presented(c, 'clip3a.mp4');
    await openTool(c, 'clip6at30.mp4', 'video.transitions');
    const dialog = await pickTransitionVideo(c, 'clip3a.mp4');
    // 0.5 s ends inside the second video's frame 12 (0.48 to 0.52 s), so the chunks after it start inside a source frame.
    const overlap = await crossfade(c, dialog);
    await overlap.fill('0.5');
    await expect(overlap).toHaveAttribute('aria-invalid', 'false');
    const made = await runBuilding(c, () => dialog.getByRole('button', { name: 'Export' }).click(), 1);
    await expect(dialog).toBeHidden({ timeout: 60_000 });
    const [joined] = await stored(c, made);
    const output = greyFrames(joined.content);
    const source = greyFrames(await contentOf(c, 'clip3a.mp4'));
    // 180 frames of the first video less the 15-frame window, then 75 frames of the second at 30 fps: 255.
    expect(output).toHaveLength(255);
    // Output frame k after the window shows the second video's frame covering (k − 165) / 30 s.
    const wrong = output.slice(180).map((_, at) => ({ k: 180 + at, expected: Math.floor(((15 + at) * 25) / 30) }))
      .filter(({ k, expected }) => nearestFrame(output[k]!, source, expected) !== expected);
    expect(wrong).toEqual([]);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

test('transitions: a crossfade from a 29.97 fps video shows every one of its frames once before the window @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'transitions-crossfade-ntsc');
  try {
    await upload(c, 'clip6at2997.mp4', 'clip6at30.mp4');
    await presented(c, 'clip6at2997.mp4');
    await presented(c, 'clip6at30.mp4');
    await openTool(c, 'clip6at2997.mp4', 'video.transitions');
    const dialog = await pickTransitionVideo(c, 'clip6at30.mp4');
    const overlap = await crossfade(c, dialog);
    await overlap.fill('0.5');
    await expect(overlap).toHaveAttribute('aria-invalid', 'false');
    const made = await runBuilding(c, () => dialog.getByRole('button', { name: 'Export' }).click(), 1);
    await expect(dialog).toBeHidden({ timeout: 60_000 });
    const [joined] = await stored(c, made);
    const output = greyFrames(joined.content);
    const source = greyFrames(await contentOf(c, 'clip6at2997.mp4'));
    // The output runs on the first video's 29.97 fps grid, so before the window output frame k is its frame k.
    const wrong = output.slice(0, 150).map((picture, k) => ({ k, shown: nearestFrame(picture, source, k) })).filter(({ k, shown }) => shown !== k);
    expect(wrong).toEqual([]);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

test('transitions: a crossfade one output frame long exports @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'transitions-one-frame');
  try {
    await upload(c, 'clip3a.mp4', 'clip3b.mp4');
    await presented(c, 'clip3a.mp4');
    await presented(c, 'clip3b.mp4');
    await openTool(c, 'clip3a.mp4', 'video.transitions');
    const dialog = await pickTransitionVideo(c, 'clip3b.mp4');
    const overlap = await crossfade(c, dialog);
    // The shortest length the field takes is one output frame; anything shorter is refused.
    await overlap.fill('0');
    await expect(overlap).toHaveAttribute('aria-invalid', 'true');
    await overlap.fill('0.04');
    await expect(overlap).toHaveAttribute('aria-invalid', 'false');
    const made = await runBuilding(c, () => dialog.getByRole('button', { name: 'Export' }).click(), 1);
    await expect(dialog).toBeHidden({ timeout: 60_000 });
    const [joined] = await stored(c, made);
    // 75 + 75 frames, one of them shared by the crossfade.
    expect(greyFrames(joined.content)).toHaveLength(149);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

test('transitions: the preview draws the crossfade while the two clips overlap @needs-ingest @needs-storage', async ({ page }) => {
  const c = await openCanvas(page, 'transitions-overlap-picture');
  try {
    await upload(c, 'driving3.mp4', 'clip3b.mp4');
    await presented(c, 'driving3.mp4');
    await presented(c, 'clip3b.mp4');
    await openTool(c, 'driving3.mp4', 'video.transitions');
    const dialog = await pickTransitionVideo(c, 'clip3b.mp4');
    const overlap = await crossfade(c, dialog);
    await overlap.fill('1');
    await expect(overlap).toHaveAttribute('aria-invalid', 'false');
    // Two 3 s clips overlapping by 1 s: the composite is drawn from 2 s to 3 s.
    const readout = dialog.getByText(/^\d+\.\d{2} \/ \d+\.\d{2} s$/);
    const played = async (): Promise<number> => Number((await readout.textContent())!.split(' / ')[0]);
    await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect.poll(played, { timeout: 15_000, intervals: [50] }).toBeGreaterThan(2.2);
    // The composite is opaque wherever an opaque clip shows, so the frame's centre is drawn.
    const centreAlpha = (): Promise<number> => dialog.getByTestId('video-timeline-gl').evaluate((gl: HTMLCanvasElement) => {
      const probe = document.createElement('canvas');
      probe.width = gl.width; probe.height = gl.height;
      const context = probe.getContext('2d')!;
      context.drawImage(gl, 0, 0);
      return context.getImageData(Math.floor(gl.width / 2), Math.floor(gl.height / 2), 1, 1).data[3];
    });
    await expect.poll(centreAlpha, { timeout: 5_000 }).toBeGreaterThan(0);
    await dialog.getByRole('button', { name: 'Pause' }).click();
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

test('transitions: a long name stays inside the panel and the Dialog, whose preview keeps the output\'s shape @needs-ingest @needs-storage', async ({ page }) => {
  const c = await openCanvas(page, 'transitions-layout');
  try {
    await upload(c, 'tall3.mp4', 'clip3b.mp4');
    const name = `A very long node name ${'that keeps going '.repeat(6)}`.trim();
    await rename(c, 'clip3b.mp4', name);
    await presented(c, 'tall3.mp4');
    await presented(c, 'clip3b.mp4');
    await openTool(c, 'tall3.mp4', 'video.transitions');
    const dialog = await pickTransitionVideo(c, 'clip3b.mp4');
    const overlap = await crossfade(c, dialog);
    await overlap.fill('1');
    await dialog.locator('[data-track-id="transition-clip-2"]').click();
    // The picked clip goes by its node's name, cut short inside its box, which is as wide as the type below it.
    const [chosen, type] = [dialog.getByRole('combobox').nth(0), dialog.getByRole('combobox').nth(1)];
    await expect(chosen).toContainText('2 · A very long node name');
    const [chosenBox, typeBox] = [(await chosen.boundingBox())!, (await type.boundingBox())!];
    expect(Math.abs(chosenBox.width - typeBox.width)).toBeLessThanOrEqual(1);
    // The clips fill the lane, and one row above the tracks holds the transport and Swap order.
    const lane = (await dialog.getByTestId('timeline-lane-transition-clip-2').boundingBox())!;
    const last = (await dialog.locator('[data-track-id="transition-clip-2"]').boundingBox())!;
    expect(last.x + last.width).toBeGreaterThan(lane.x + lane.width * 0.95);
    expect(last.x + last.width).toBeLessThanOrEqual(lane.x + lane.width + 1);
    const [preview, swap, firstTrack] = [(await dialog.getByRole('button', { name: 'Preview', exact: true }).boundingBox())!,
      (await dialog.getByRole('button', { name: 'Swap order' }).boundingBox())!, (await dialog.getByTestId('timeline-lane-transition-clip-1').boundingBox())!];
    expect(Math.abs(preview.y + preview.height / 2 - swap.y - swap.height / 2)).toBeLessThanOrEqual(3);
    expect(swap.y + swap.height).toBeLessThanOrEqual(firstTrack.y);
    // The last clip's end trimmed far in comes back in one drag: the lane keeps the room it left.
    const secondEnd = dialog.getByTestId(`timeline-trim-end-${(await dialog.locator('[data-track-id="transition-clip-2"]').getAttribute('data-clip-id'))!}`);
    const whole = await clipRange(dialog);
    await dragTo(c.page, secondEnd, lane.x + lane.width * 0.7);
    await expect.poll(async () => (await clipRange(dialog)).out).toBeLessThan(whole.out - 1);
    await dragTo(c.page, secondEnd, lane.x + lane.width + 10);
    await expect.poll(async () => (await clipRange(dialog)).out).toBe(whole.out);
    // The first clip's start trimmed in stays under the pointer once released, and comes back in one drag.
    const first = dialog.locator('[data-track-id="transition-clip-1"]');
    await first.click();
    const firstStart = dialog.getByTestId(`timeline-trim-start-${(await first.getAttribute('data-clip-id'))!}`);
    const firstWhole = await clipRange(dialog);
    const inTo = lane.x + lane.width * 0.3;
    await dragTo(c.page, firstStart, inTo);
    await expect.poll(async () => (await clipRange(dialog)).in).toBeGreaterThan(firstWhole.in + 1);
    expect(Math.abs((await first.boundingBox())!.x - inTo)).toBeLessThan(20);
    await dragTo(c.page, firstStart, lane.x);
    await expect.poll(async () => (await clipRange(dialog)).in).toBe(firstWhole.in);
    // A portrait first clip makes a portrait output, whose shape the composite keeps before, during and after the overlap.
    const picture = dialog.getByTestId('video-timeline-gl');
    const readout = dialog.getByText(/^\d+\.\d{2} \/ \d+\.\d{2} s$/);
    for (const at of [0, 2.3, 3.4]) {
      if (at > 0) {
        await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
        await expect.poll(async () => Number((await readout.textContent())!.split(' / ')[0]), { timeout: 15_000, intervals: [30] }).toBeGreaterThan(at);
        await dialog.getByRole('button', { name: 'Pause' }).click();
      }
      const box = (await picture.boundingBox())!;
      expect(Math.abs(box.width / box.height - 360 / 640), `at ${String(at)} s`).toBeLessThan(0.01);
      expect(box.height).toBeGreaterThan(200);
    }
    await c.page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    const panel = (await c.page.getByTestId('mini-tool-panel').boundingBox())!;
    const inside = [c.page.getByTestId('video-timeline-input'), c.page.getByTestId('video-timeline-clear'), ...await c.page.getByTestId('video-timeline-clip-summary').all()];
    for (const part of inside) {
      const box = (await part.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width);
    }
    await expect(c.page.getByTestId('video-timeline-clip-summary').nth(1)).toContainText('A very long node name');
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

// A transparent pixel holds black nobody sees, and a fade must not mix it into the other clip (inner#1615).
test('transitions: a crossfade out of a transparent video keeps the next one\'s colour, previewed and exported @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'transitions-alpha-colour');
  try {
    await upload(c, 'half3.webm', 'green3.mp4');
    await presented(c, 'half3.webm');
    await presented(c, 'green3.mp4');
    await openTool(c, 'half3.webm', 'video.transitions');
    const dialog = await pickTransitionVideo(c, 'green3.mp4');
    const overlap = await crossfade(c, dialog);
    await overlap.fill('1');
    await expect(overlap).toHaveAttribute('aria-invalid', 'false');
    // Two 3 s clips overlapping by 1 s: the composite is drawn from 2 s to 3 s. The right half of the first is transparent.
    const readout = dialog.getByText(/^\d+\.\d{2} \/ \d+\.\d{2} s$/);
    await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect.poll(async () => Number((await readout.textContent())!.split(' / ')[0]), { timeout: 15_000, intervals: [30] }).toBeGreaterThan(2.3);
    await dialog.getByRole('button', { name: 'Pause' }).click();
    const previewed = await dialog.getByTestId('video-timeline-gl').evaluate((gl: HTMLCanvasElement) => {
      const probe = document.createElement('canvas');
      probe.width = gl.width; probe.height = gl.height;
      const context = probe.getContext('2d')!;
      context.drawImage(gl, 0, 0);
      return Array.from(context.getImageData(Math.floor(gl.width * 0.75), Math.floor(gl.height / 2), 1, 1).data);
    });
    const made = await runBuilding(c, () => dialog.getByRole('button', { name: 'Export' }).click(), 1);
    const [joined] = await stored(c, made);
    const exported = [...execFileSync('ffmpeg', ['-v', 'error', '-c:v', 'libvpx-vp9', '-i', joined.content, '-vf', 'select=eq(n\\,62),scale=in_color_matrix=bt709:in_range=tv,format=rgba,crop=2:2:480:180', '-frames:v', '1', '-f', 'rawvideo', '-'])].slice(0, 4);
    for (const [where, [red, green, blue, alpha]] of Object.entries({ previewed, exported })) {
      const seen = `${where} ${[red, green, blue, alpha].join()}`;
      expect(alpha, seen).toBeGreaterThan(40);
      expect(alpha, seen).toBeLessThan(250);
      expect(Math.max(Math.abs(red! - 40), Math.abs(green! - 200), Math.abs(blue! - 40)), seen).toBeLessThanOrEqual(16);
    }
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

// Frames-split §7.17 transition output profile row: a transparent clip on either side makes a VP9 WebM that keeps its alpha.
for (const [which, host, picked] of [['first', 'driving3alpha.webm', 'clip3b.mp4'], ['second', 'clip3b.mp4', 'driving3alpha.webm']] as const) {
  test(`transitions: a transparent ${which} video gives a result that keeps its alpha @needs-ingest @needs-storage @needs-ffmpeg`, async ({ page }) => {
    const c = await openCanvas(page, `transitions-alpha-${which}`);
    try {
      await upload(c, host, picked);
      await presented(c, host);
      await presented(c, picked);
      await openTool(c, host, 'video.transitions');
      const dialog = await pickTransitionVideo(c, picked);
      await crossfade(c, dialog);
      const made = await runBuilding(c, () => dialog.getByRole('button', { name: 'Export' }).click(), 1);
      const [joined] = await stored(c, made);
      const stream = videoStream(joined.content);
      const tags = Object.fromEntries(Object.entries(stream.tags ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
      expect([stream.codec_name, tags.alpha_mode], JSON.stringify(stream)).toEqual(['vp9', '1']);
      // Both clips last three seconds and the crossfade four tenths.
      expect(Math.abs(duration(joined.content) - 5.6)).toBeLessThanOrEqual(2 * FRAME);
    } finally {
      await deleteSpace(page, c.spaceId);
    }
  });
}

test('transitions: the preview plays two videos of different sizes, before and after Swap order @needs-ingest @needs-storage', async ({ page }) => {
  const c = await openCanvas(page, 'transitions-preview');
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    await upload(c, 'driving3.mp4', 'clip3b.mp4');
    await presented(c, 'driving3.mp4');
    await presented(c, 'clip3b.mp4');
    await openTool(c, 'driving3.mp4', 'video.transitions');
    const dialog = await pickTransitionVideo(c, 'clip3b.mp4');
    const readout = dialog.getByText(/^\d+\.\d{2} \/ \d+\.\d{2} s$/);
    const played = async (): Promise<number> => Number((await readout.textContent())!.split(' / ')[0]);
    // The 1280 x 720 clip first: each frame costs the most here, where the preview once failed within a second.
    for (const step of ['before swap', 'after swap'] as const) {
      if (step === 'after swap') {
        await dialog.getByRole('button', { name: 'Swap order' }).click();
        await dialog.getByRole('button', { name: 'Back to start' }).click();
        await expect.poll(played).toBe(0);
      }
      await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
      await expect.poll(played, { message: step, timeout: 15_000 }).toBeGreaterThan(1.5);
      await expect(dialog.getByText('Preview unavailable. Try again.'), step).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Pause' }).click();
    }
    await dialog.getByRole('button', { name: 'Swap order' }).click();
    await expect(dialog.getByText('Preview unavailable. Try again.')).toHaveCount(0);
    // A crossfade length typed key by key keeps every key.
    const type = dialog.getByRole('combobox').filter({ hasNotText: /^\d+ · / });
    await type.click();
    await c.page.getByRole('option', { name: 'Crossfade' }).click();
    const overlap = dialog.getByTestId('video-clip-overlap');
    await overlap.click({ clickCount: 3 });
    await c.page.keyboard.type('0.5');
    await expect(overlap).toHaveValue('0.5');
    await expect(overlap).toHaveAttribute('aria-invalid', 'false');
    // A length past the limit is refused with the lengths it can be, and Tab from it still goes on to a control inside the dialog.
    await overlap.click({ clickCount: 3 });
    await c.page.keyboard.type('9');
    await expect(overlap).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByText('Enter 0.05 to 1.50 s.')).toBeVisible();
    await c.page.keyboard.press('Tab');
    expect(await dialog.evaluate((root, field) => document.activeElement !== field && document.activeElement !== root && root.contains(document.activeElement) && document.activeElement instanceof HTMLElement && document.activeElement.tabIndex >= 0, await overlap.elementHandle())).toBe(true);
    expect(pageErrors).toEqual([]);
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
 * Wait until a stored result presents with its alpha and its node draws it over the canvas checkerboard: an alpha-packed
 * node rests on its cover until the pointer reaches it, and once woken it draws on a canvas over the checkerboard.
 * @param c - The canvas.
 * @param id - The result node.
 * @returns The node.
 */
async function showsCheckerboard(c: Canvas, id: string): Promise<Locator> {
  const content = (await stored(c, [id]))[0]!.content;
  await expect.poll(async () => (await presentationOf(c.page, c.projectId, content)).presentation?.playback.kind ?? 'none',
    { timeout: 10 * 60_000, intervals: [3_000] }).toBe('alpha-packed');
  const node = builtNode(c, id);
  await expect.poll(async () => {
    await node.hover();
    const media = node.getByTestId('media-element');
    return await media.count() === 0 ? 'resting' : media.evaluate((el) => el.tagName);
  }, { timeout: 2 * 60_000 }).toBe('CANVAS');
  const surface = node.locator('[data-video-presentation]');
  await expect(surface).toHaveCount(1);
  expect(await surface.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('conic-gradient');
  return node;
}

/**
 * Pan the canvas with the wheel, as a user does, until a node sits in the upper part of the canvas, so the panel opened
 * under it fits above the minimap.
 * @param c - The canvas.
 * @param id - The node.
 */
async function panTo(c: Canvas, id: string): Promise<void> {
  const pane = (await visibleSpace(c.page).locator('.react-flow__pane').boundingBox())!;
  const node = builtNode(c, id);
  await c.page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
  await expect.poll(async () => {
    const box = (await node.boundingBox())!;
    if (box.y - pane.y < pane.height * 0.4 && box.x > pane.x) return 'upper';
    await c.page.mouse.wheel(box.x - (pane.x + 120), box.y - (pane.y + 60));
    return 'panning';
  }, { timeout: 20_000 }).toBe('upper');
}

/**
 * The alpha at the top-left pixel of a video at a moment, decoded with libvpx so a VP9 WebM's side-channel alpha is read.
 * @param file - A path or URL ffmpeg opens.
 * @param at - The moment in seconds.
 * @returns The alpha.
 */
function cornerAlpha(file: string, at: number): number {
  return execFileSync('ffmpeg', ['-v', 'error', '-c:v', 'libvpx-vp9', '-ss', String(at), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
    { maxBuffer: 64 * 1024 * 1024 })[3]!;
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
    // The stored result presents through its alpha and its node shows it over the checkerboard.
    const node = await showsCheckerboard(c, matte.id);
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

// inner#2261 acceptance 8: a background-removal result goes through cut, then join with an opaque clip, and every new node
// shows its transparency.
test('remove background, cut, then join: each result keeps the transparency and shows it on the canvas @needs-model @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'alpha-chain');
  try {
    await upload(c, 'driving3.mp4');
    await presented(c, 'driving3.mp4');
    await openTool(c, 'driving3.mp4', 'video.remove-bg');
    const [matte] = await run(c, 1);
    await c.page.keyboard.press('Escape');
    await showsCheckerboard(c, matte!);
    c.sources.set('matte', matte!);
    await panTo(c, matte!);
    await openTool(c, 'matte', 'video.cut');
    const [cut] = await run(c, 1);
    await c.page.keyboard.press('Escape');
    await showsCheckerboard(c, cut!);
    const cutContent = (await stored(c, [cut!]))[0]!.content;
    const cutVideo = videoStream(cutContent);
    expect(cutVideo.codec_name).toBe('vp9');
    expect(alphaRange(cutContent, cutVideo.width!, cutVideo.height!)).toEqual({ min: 0, max: 255 });
    c.sources.set('cut', cut!);
    await panTo(c, cut!);
    await openTool(c, 'cut', 'video.join');
    await c.page.getByTestId('join-add').click();
    await panTo(c, c.sources.get('driving3.mp4')!);
    await nodeOf(c, 'driving3.mp4').click();
    const exit = c.page.getByTestId('reference-pick-exit');
    await exit.click();
    await expect(exit).toBeHidden();
    await panTo(c, cut!);
    const [joined] = await run(c, 1);
    await c.page.keyboard.press('Escape');
    await showsCheckerboard(c, joined!);
    const joinedContent = (await stored(c, [joined!]))[0]!.content;
    const joinedVideo = videoStream(joinedContent);
    expect(joinedVideo.codec_name).toBe('vp9');
    // The cut part keeps its cut-out background; the opaque clip after it stays opaque, its corner included.
    expect(alphaRange(joinedContent, joinedVideo.width!, joinedVideo.height!).min).toBe(0);
    expect(cornerAlpha(joinedContent, duration(cutContent) + 0.5)).toBe(255);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

/**
 * Lip-sync one person of a video to one line of dialogue and check the result lasts until the shorter of the two ends.
 * @param c - The canvas.
 * @param video - The source video's file name.
 * @returns The stored result node.
 */
async function lipSync(c: Canvas, video: string): Promise<DocNode> {
  await upload(c, video, 'speech2.mp3');
  await presented(c, video);
  await openTool(c, video, 'video.lip-sync');
  // The panel identifies the people itself once the source is presented.
  const row = c.page.locator('[data-testid^="video-dialogue-"]');
  await expect(row).toHaveCount(1);
  const dialogue = (await row.getAttribute('data-testid'))!.slice('video-dialogue-'.length);
  const person = c.page.getByTestId(`video-person-${dialogue}`);
  await expect(person).toBeEnabled({ timeout: 10 * 60_000 });
  // Every person's label lies on the frame, clear of the player's controls under it.
  const frame = (await nodeOf(c, video).getByTestId('media-element').boundingBox())!;
  const controls = (await nodeOf(c, video).getByTestId('seek').boundingBox())!;
  const label = (await c.page.getByTestId('video-tool-node-overlay').getByText('Person 1').boundingBox())!;
  expect(label.y).toBeGreaterThanOrEqual(frame.y - 1);
  expect(label.y + label.height).toBeLessThanOrEqual(controls.y);
  await person.click();
  await c.page.getByRole('option', { name: 'Person 1' }).click();
  // The audio slot starts a pick on the canvas; the picked node fills the row by its name, which ends the pick.
  await rename(c, 'speech2.mp3', 'Hello line');
  const audio = c.page.getByTestId(`video-audio-${dialogue}`);
  await audio.click();
  await nodeOf(c, 'speech2.mp3').click();
  await expect(c.page.getByTestId(`video-audio-clear-${dialogue}`)).toBeAttached();
  await expect(audio).toContainText('Hello line');
  // Execution design §13.4 admission and quote row: the panel shows the run's credits before Run is pressed.
  await expect(c.page.getByTestId('mini-tool-credit')).toHaveText(/\d/, { timeout: 30_000 });
  // The default lip-sync model, at Cut off, the panel's default duration mode.
  const made = await run(c, 1);
  await c.page.keyboard.press('Escape');
  expect(await linkedFrom(c, made[0]!)).toEqual([video, 'speech2.mp3'].sort());
  const [synced] = await stored(c, made);
  // Cut off: the result lasts until the shorter of the video and the dialogue ends.
  const expected = Math.min(duration(await contentOf(c, video)), duration(await contentOf(c, 'speech2.mp3')));
  expect(synced.type).toBe('video');
  expect(Math.abs(duration(synced.content) - expected)).toBeLessThanOrEqual(2 * FRAME);
  return synced;
}

test('lip-sync: one person and one line of dialogue give one video as long as the result @needs-model @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'lip-sync');
  try {
    expect((await lipSync(c, 'driving3.mp4')).type).toBe('video');
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

// Execution design §9: an odd-sized source's masks and faces are read at the prepared video's size and laid onto the output.
test('lip-sync: an odd-sized video gives one video as long as the result @needs-model @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'lip-sync-odd');
  try {
    const stream = videoStream((await lipSync(c, 'driving3odd.webm')).content);
    // An opaque odd side is taken down to even for the H.264 result.
    expect([stream.width, stream.height]).toEqual([852, 480]);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

// Execution design §9: a transparent source gives a VP9 WebM result that keeps its alpha.
test('lip-sync: a transparent video gives a result that keeps its alpha @needs-model @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'lip-sync-alpha');
  try {
    const stream = videoStream((await lipSync(c, 'driving3alpha.webm')).content);
    const tags = Object.fromEntries(Object.entries(stream.tags ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
    expect(/a/.test((stream.pix_fmt ?? '').replace(/^yuv/, '')) || tags.alpha_mode === '1', JSON.stringify(stream)).toBe(true);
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
    const area = nodeOf(c, 'driving3.mp4').getByTestId('video-tool-region-layer');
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

/**
 * The mean RGB level of a stored video's frame at a time, read small. Read as RGB with exact rounding, since the result
 * may be stored with another colour matrix than its source and luma values differ between matrices.
 * @param url - The video.
 * @param seconds - The time.
 * @returns The mean, 0 to 255.
 */
function levelAt(url: string, seconds: number): number {
  const pixels = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(seconds), '-i', url, '-frames:v', '1',
    '-vf', 'scale=64:36:flags=area+accurate_rnd+full_chroma_int,format=rgb24', '-f', 'rawvideo', 'pipe:1']);
  return pixels.reduce((total, value) => total + value, 0) / pixels.length;
}

/**
 * Run a segment retake of one span through the panel and check what every retake keeps (inner#2262 design §2): one video
 * as long and as large as the source, with its sound.
 * @param page - The case's page.
 * @param label - The Space's name.
 * @param span - The span in seconds.
 * @param span.start - Its start.
 * @param span.end - Its end.
 * @returns The stored result's and the source's URLs.
 */
async function retakeCase(page: Page, label: string, span: { start: number; end: number }): Promise<{ retaken: string; source: string }> {
  const c = await openCanvas(page, label);
  try {
    await upload(c, 'driving8.mp4');
    await presented(c, 'driving8.mp4');
    await openTool(c, 'driving8.mp4', 'video.retake');
    const start = c.page.getByTestId('video-range-start');
    const end = c.page.getByTestId('video-range-end');
    // The End first: the span opens 5 s long, and a Start moved past its last 4 s is held 4 s before the End.
    await end.fill(String(span.end));
    await end.press('Tab');
    await start.fill(String(span.start));
    await start.press('Tab');
    await expect(start).toHaveValue(String(span.start));
    await expect(end).toHaveValue(String(span.end));
    // The length reads the stored span, so it shows the typed times were taken when each field was left.
    await expect(c.page.getByTestId('video-range-length')).toHaveText(`${String(span.end - span.start)} s`);
    await c.page.getByPlaceholder(/^What happens in this range/).fill('He turns to the camera and waves, then keeps walking.');
    const made = await run(c, 1);
    await c.page.keyboard.press('Escape');
    const [retaken] = await stored(c, made);
    expect(retaken.type).toBe('video');
    expect(probe(retaken.content).streams.map((s) => s.codec_type)).toEqual(expect.arrayContaining(['video', 'audio']));
    const source = await contentOf(c, 'driving8.mp4');
    expect(Math.abs(duration(retaken.content) - duration(source))).toBeLessThanOrEqual(2 * FRAME);
    const [before, after] = [videoStream(source), videoStream(retaken.content)];
    expect([after.width, after.height, after.avg_frame_rate]).toEqual([before.width, before.height, before.avg_frame_rate]);
    return { retaken: retaken.content, source };
  } finally {
    await deleteSpace(page, c.spaceId);
  }
}

// inner#2262 design §4: the span between its neighbouring frames is made again; before and after it the source stays.
test('segment retake: a 4 s span in the middle gives one video like the source, the same outside the span @needs-model @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const { retaken, source } = await retakeCase(page, 'retake-middle', { start: 2, end: 6 });
  for (const time of [0.5, 1.5, 6.5, 7.5]) expect(Math.abs(levelAt(retaken, time) - levelAt(source, time)), `frame at ${String(time)} s`).toBeLessThan(3);
});

test('segment retake: a span that closes the video gives one video like the source, the same before the span @needs-model @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const { retaken, source } = await retakeCase(page, 'retake-end', { start: 4, end: 8 });
  for (const time of [0.5, 3.5]) expect(Math.abs(levelAt(retaken, time) - levelAt(source, time)), `frame at ${String(time)} s`).toBeLessThan(3);
});
