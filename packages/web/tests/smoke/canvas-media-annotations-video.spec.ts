// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Media node annotations on a real video (inner#2222): a pin belongs to the frame on screen when its note is sent,
 * and a range dragged along the filmstrip becomes a band on it. The video is uploaded and prepared
 * by the ingest Worker, so its picture takes pins once its presentation is ready.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { deleteSpace } from '../helpers/space';
import { ffmpeg, nodeOf, openCanvas, presented, upload } from '../helpers/video-canvas';

/**
 * A listed note's row, found by its words: an open note's row keeps only its number and time, its words being in the
 * card under it, so the two are matched together.
 * @param page - The page.
 * @param words - What the note says.
 * @returns The row.
 */
function noteRow(page: Page, words: string): Locator {
  return page.locator('[data-media-annotation-id]').filter({ hasText: words }).locator('[data-testid^=media-annotation-item-]');
}

test('a pin on a video shows on its own frame, a range marks the strip, and a tall video fits @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  const dir = mkdtempSync(join(tmpdir(), 'media-annotations-'));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an',
    '-metadata', `comment=media-annotations ${String(Date.now())}`, join(dir, 'clip.mp4'));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=25:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an',
    '-metadata', `comment=media-annotations tall ${String(Date.now())}`, join(dir, 'tall.mp4'));
  const c = await openCanvas(page, 'media-annotations-video', dir);
  try {
    await upload(c, 'clip.mp4', 'tall.mp4');
    await presented(c, 'clip.mp4');
    await presented(c, 'tall.mp4');
    await nodeOf(c, 'clip.mp4').click({ button: 'right' });
    await page.getByTestId('node-menu-annotate').click();
    const dialog = page.getByTestId('media-annotation-dialog');
    // The picture takes a pin once the video's presentation is ready.
    await expect(page.getByTestId('media-annotation-tool-pin')).toBeVisible();
    await expect(page.getByTestId('media-annotation-tool-pin')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 5 * 60_000 });

    await page.getByTestId('media-annotation-tool-pin').click();
    const picture = page.getByTestId('media-annotation-picture');
    const box = (await picture.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.3);
    await expect(page.getByTestId('media-annotation-draft-pin')).toBeVisible();
    await page.getByTestId('doc-comment-media-annotation-input').fill('logo is late');
    await page.getByTestId('doc-comment-media-annotation-save').click();
    const pins = picture.locator('[data-testid^=media-annotation-pin-]');
    await expect(pins).toHaveCount(1);

    // Unselected, the pin stays on its frame and goes when the playhead steps off it.
    await page.locator('[data-testid^=media-annotation-item-]').first().click();
    await expect(pins).toHaveCount(1);
    await dialog.locator('header').click();
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowRight');
    await expect(pins).toHaveCount(0);

    // A range dragged along the filmstrip.
    const track = page.getByTestId('video-playback-track');
    const t = (await track.boundingBox())!;
    await page.mouse.move(t.x + t.width * 0.4, t.y + t.height / 2);
    await page.mouse.down();
    await page.mouse.move(t.x + t.width * 0.8, t.y + t.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByTestId('media-annotation-time-chip')).toHaveText(/0:01\.\d\d – 0:03\.\d\d/);
    await page.getByTestId('doc-comment-media-annotation-input').fill('cut this');
    await page.getByTestId('doc-comment-media-annotation-save').click();
    const marks = page.getByTestId('video-playback-marks');
    await expect(marks.locator('[data-testid^=media-annotation-mark-]')).toHaveCount(2);

    // I pressed while playing takes the time being played, and the pin then made carries the frame on screen.
    const video = dialog.locator('video').first();
    /**
     * The playhead once a seek has landed: read until two reads agree.
     * @returns Seconds.
     */
    const settled = async (): Promise<number> => {
      let last = -1;
      await expect.poll(async () => {
        const now = await video.evaluate((el: HTMLVideoElement) => el.currentTime);
        const same = now === last;
        last = now;
        return same;
      }, { intervals: [300] }).toBe(true);
      return last;
    };
    const seconds = (text: string | null): number => {
      const [m, s] = (text ?? '').split(' – ')[0]!.split(':');
      return Number(m) * 60 + Number(s);
    };
    await page.mouse.click(t.x + t.width * 0.1, t.y + t.height / 2);
    await page.getByTestId('media-annotation-play').click();
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(1);
    await dialog.locator('header').click();
    await page.keyboard.press('i');
    const chip = page.getByTestId('media-annotation-time-chip');
    const start = seconds(await chip.textContent());
    expect(start).toBeGreaterThan(0.9);
    for (let i = 0; i < 5; i += 1) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('o');
    await expect(chip).toHaveText(/ – /);
    const pinnedAt = await video.evaluate((el: HTMLVideoElement) => el.currentTime);
    await page.getByTestId('media-annotation-tool-pin').click();
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.6);
    await page.getByTestId('doc-comment-media-annotation-input').fill('range with a pin');
    await page.getByTestId('doc-comment-media-annotation-save').click();
    const ranged = noteRow(page, 'range with a pin');
    await expect(ranged).toBeVisible();

    // Selecting it goes to the frame its pin is on, past the range's start; playing lets go of it, so its pin leaves
    // the frames it is not on.
    await ranged.click();
    await ranged.click();
    await expect.poll(async () => Math.abs(await video.evaluate((el: HTMLVideoElement) => el.currentTime) - pinnedAt)).toBeLessThan(0.04);
    expect(pinnedAt).toBeGreaterThan(start + 0.1);
    await page.getByTestId('media-annotation-play').click();
    await expect(pins).toHaveCount(0);
    await page.getByTestId('media-annotation-play').click();

    // The video's own bar is hidden, so the bottom of the picture takes a pin, and a pin at the top edge is drawn in
    // full above it; a note sent while playing is stored on the frame on screen, where sending stops.
    const write = page.getByTestId('doc-comment-media-annotation-input');
    // Pressing into the box starts a note at once: playback stops and the time it takes shows, before any key.
    await expect(chip).toBeHidden();
    await page.getByTestId('media-annotation-play').click();
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false);
    await write.click();
    await expect(chip).toBeVisible();
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);
    await page.getByTestId('media-annotation-tool-pin').click();
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height - 8);
    await expect(page.getByTestId('media-annotation-draft-pin')).toBeVisible();
    await page.mouse.click(box.x + box.width * 0.5, box.y + 3);
    const placedAt = await video.evaluate((el: HTMLVideoElement) => el.currentTime);
    await write.fill('sent while playing');
    await page.getByTestId('media-annotation-play').click();
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(placedAt + 0.5);
    await page.getByTestId('doc-comment-media-annotation-save').click();
    const sent = noteRow(page, 'sent while playing');
    await expect(sent).toBeVisible();
    expect(await video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);
    const stoppedAt = await video.evaluate((el: HTMLVideoElement) => el.currentTime);
    const [, m, sec] = /(\d):(\d\d\.\d\d)/.exec((await sent.textContent()) ?? '')!;
    // The note keeps the start of the frame on screen and the element rests inside that frame, so they differ by less
    // than a frame (25 fps); that it is the very frame is checked by its pin below.
    expect(Math.abs(Number(m) * 60 + Number(sec) - stoppedAt)).toBeLessThan(0.04);

    // The note just sent is selected; starting another lets go of it without moving the playhead. Unselected, its
    // pin shows only on its own frame, which is the one on screen, and the whole pin takes a click.
    await expect(page.getByTestId('media-annotation-card')).toBeVisible();
    await write.click();
    await page.keyboard.type('next');
    await expect(page.getByTestId('media-annotation-card')).toBeHidden();
    const sentId = (await sent.getAttribute('data-testid'))!.replace('media-annotation-item-', '');
    const sentPin = page.getByTestId(`media-annotation-pin-${sentId}`);
    await expect(sentPin).toBeVisible();
    const head = (await sentPin.boundingBox())!;
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-testid]')?.getAttribute('data-testid'), [head.x + head.width / 2, head.y + 4]))
      .toBe(`media-annotation-pin-${sentId}`);

    // An empty draft left open does not hold on to a note selected afterwards.
    await write.fill('');
    await ranged.click();
    await expect(page.getByTestId('media-annotation-card')).toBeVisible();
    await write.click();
    await page.keyboard.type('x');
    await expect(page.getByTestId('media-annotation-card')).toBeHidden();

    // The dialog's own transport carries the volume.
    await page.getByTestId('media-annotation-play').locator('xpath=..').getByTestId('volume-button').click();
    await page.getByTestId('volume').getByRole('slider').focus();
    await page.keyboard.press('Home');
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.volume)).toBe(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('volume')).toBeHidden();

    // A time taken from the playhead follows it while the draft is written.
    const taken = await chip.textContent();
    await dialog.locator('header').click();
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowRight');
    await expect(chip).not.toHaveText(taken ?? '');

    // Inside the band of the range note 'cut this' the strip still moves the playhead and drags a range; the note is
    // picked from the tab over its start.
    await page.mouse.click(t.x + t.width * 0.5, t.y + t.height * 0.75);
    expect(Math.abs(await settled() - 2)).toBeLessThan(0.1);
    await expect(page.getByTestId('media-annotation-card')).toBeHidden();
    const cut = noteRow(page, 'cut this');
    const cutId = (await cut.getAttribute('data-testid'))!.replace('media-annotation-item-', '');
    const tab = marks.getByTestId(`media-annotation-mark-${cutId}`);
    expect((await tab.locator('span').boundingBox())!.height).toBeGreaterThan(5);
    await expect(tab.locator('span')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await tab.hover();
    await expect(page.getByTestId(`media-annotation-mark-tip-${cutId}`)).toContainText('cut this');
    await tab.click();
    await expect(cut).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('media-annotation-card')).toBeVisible();
    // Selected, the mark keeps the note colour and gains a whole outline. Tabs sit above the track, outside its clip, at
    // their share of the duration as the head is: the note made at 0:00 has its mark centred on the track's inner left edge.
    const mark = tab.locator('span');
    await expect(mark).toHaveCSS('outline-style', 'solid');
    expect(await tab.evaluate((el) => el.closest('[data-testid=video-playback-track]'))).toBeNull();
    const trackBox = (await track.boundingBox())!;
    const logo = noteRow(page, 'logo is late');
    const logoId = (await logo.getAttribute('data-testid'))!.replace('media-annotation-item-', '');
    const logoTab = marks.getByTestId(`media-annotation-mark-${logoId}`);
    await logoTab.click();
    await expect(logoTab.locator('span')).toHaveCSS('outline-style', 'solid');
    const logoMark = (await logoTab.locator('span').boundingBox())!;
    expect(Math.abs(logoMark.x + logoMark.width / 2 - (trackBox.x + 1))).toBeLessThanOrEqual(1);
    await write.click();

    // An arrow on the range slider moves only the range.
    await page.mouse.move(t.x + t.width * 0.4, t.y + t.height * 0.75);
    await page.mouse.down();
    await page.mouse.move(t.x + t.width * 0.6, t.y + t.height * 0.75, { steps: 8 });
    await page.mouse.up();
    await expect(chip).toHaveText(/0:01\.\d\d – 0:02\.\d\d/);
    const rangeEnd = track.locator('xpath=..').locator('[role=slider]').last();
    const end = (await rangeEnd.boundingBox())!;
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2 - 3, end.y + end.height / 2, { steps: 2 });
    await page.mouse.up();
    const rangeBefore = await chip.textContent();
    const headBefore = await settled();
    await expect(rangeEnd).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(chip).not.toHaveText(rangeBefore ?? '');
    expect(await settled()).toBeCloseTo(headBefore, 3);
    await write.fill('');
    await dialog.locator('header').click();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // A tall video fits between the tools and the strip.
    await nodeOf(c, 'tall.mp4').click({ button: 'right' });
    await page.getByTestId('node-menu-annotate').click();
    await expect(page.getByTestId('media-annotation-tool-pin')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 5 * 60_000 });
    const tall = (await page.getByTestId('media-annotation-picture').boundingBox())!;
    const tools = (await page.getByTestId('media-annotation-tools').boundingBox())!;
    const strip = (await page.getByTestId('video-playback-track').boundingBox())!;
    expect(tall.y).toBeGreaterThanOrEqual(tools.y + tools.height);
    expect(tall.y + tall.height).toBeLessThanOrEqual(strip.y);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

// Design 4.1.1: annotations opened on a video at once after its upload, used before its presentation is ready and, in
// the same dialog, once it binds, then opened again over the node playing it. Each time the node playing when they open
// stops, play and pause move only the dialog's video, and the playhead shown lands on the note selected.
test('before and after its presentation binds, a fresh video plays only in the dialog and goes to the note selected @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  // The presentation is prepared by the ingest Worker after the upload, which the case waits for (up to 5 minutes).
  test.setTimeout(8 * 60_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  const dir = mkdtempSync(join(tmpdir(), 'media-annotations-fresh-'));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an',
    '-metadata', `comment=media-annotations fresh ${String(Date.now())}`, join(dir, 'fresh.mp4'));
  const c = await openCanvas(page, 'media-annotations-fresh', dir);
  try {
    await upload(c, 'fresh.mp4');
    const node = nodeOf(c, 'fresh.mp4');
    const dialog = page.getByTestId('media-annotation-dialog');
    const pinTool = page.getByTestId('media-annotation-tool-pin');
    const play = page.getByTestId('media-annotation-play');

    /**
     * Where each playing video on the page sits: true for one inside the dialog.
     * @returns One entry per playing video.
     */
    const playing = (): Promise<boolean[]> => page.evaluate(() => [...document.querySelectorAll('video')]
      .filter((video) => !video.paused)
      .map((video) => video.closest('[data-testid=media-annotation-dialog]') !== null));
    /**
     * The dialog's video time.
     * @returns Seconds.
     */
    const dialogTime = (): Promise<number> => dialog.locator('video').first().evaluate((el: HTMLVideoElement) => el.currentTime);
    /**
     * The playhead the dialog shows, read from the strip's time label (m:ss.cc, as the list writes times).
     * @returns Seconds.
     */
    const shownTime = async (): Promise<number> => {
      const shown = /(\d+):(\d+\.\d+)$/.exec((await dialog.getByTestId('video-playback-times').locator('span').nth(1).textContent()) ?? '');
      return shown === null ? NaN : Number(shown[1]) * 60 + Number(shown[2]);
    };
    /**
     * Plays the node on the canvas, then opens its annotations, which stop it.
     */
    const openWhilePlaying = async (): Promise<void> => {
      await node.getByTestId('play-toggle').click();
      await expect.poll(playing, { timeout: 30_000 }).toEqual([false]);
      await node.click({ button: 'right' });
      await page.getByTestId('node-menu-annotate').click();
      await expect(dialog).toBeVisible();
      await expect.poll(playing).toEqual([]);
    };
    /**
     * Plays, then pauses, from the dialog's transport, with only the dialog's video ever playing.
     */
    const playThenPause = async (): Promise<void> => {
      const from = await dialogTime();
      await play.click();
      await expect.poll(playing).toEqual([true]);
      // A file just uploaded may take a while to arrive from storage before it moves.
      await expect.poll(dialogTime, { timeout: 30_000 }).toBeGreaterThan(from + 0.3);
      await play.click();
      await expect.poll(playing).toEqual([]);
      // Stopped, the playhead shown is where the video stands.
      await expect.poll(async () => Math.abs(await shownTime() - await dialogTime())).toBeLessThan(0.05);
    };

    await openWhilePlaying();
    // The picture is not bound yet: the pin tool waits for it.
    await expect(pinTool).toHaveAttribute('aria-disabled', 'true');
    // Before the presentation binds: play and pause, a time point taken where the playhead stopped, then a select.
    await playThenPause();
    const stoppedAt = await shownTime();
    await dialog.locator('header').click();
    await page.keyboard.press('i');
    await page.getByTestId('doc-comment-media-annotation-input').fill('fresh note');
    await page.getByTestId('doc-comment-media-annotation-save').click();
    const note = noteRow(page, 'fresh note');
    await expect(note).toBeVisible();
    const [, m, s] = /(\d):(\d\d\.\d\d)/.exec((await note.textContent()) ?? '')!;
    const noteAt = Number(m) * 60 + Number(s);
    expect(Math.abs(noteAt - stoppedAt)).toBeLessThan(0.02);
    /**
     * The video and the playhead shown stand on the note.
     */
    const onNote = async (): Promise<void> => {
      await expect.poll(async () => Math.abs(await dialogTime() - noteAt)).toBeLessThan(0.05);
      await expect.poll(async () => Math.abs(await shownTime() - noteAt)).toBeLessThan(0.05);
    };
    await playThenPause();
    await note.click();
    await onNote();
    await expect(pinTool).toHaveAttribute('aria-disabled', 'true');

    // Once it binds, in the same dialog, the presented picture takes the place the original left, and the same reach it.
    await expect(pinTool).not.toHaveAttribute('aria-disabled', 'true', { timeout: 5 * 60_000 });
    await onNote();
    await playThenPause();
    await note.click();
    await onNote();
    expect(await playing()).toEqual([]);

    // Opened again over the node playing the presented picture.
    await dialog.locator('header').click();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await openWhilePlaying();
    await playThenPause();
    await note.click();
    await onNote();
    expect(await playing()).toEqual([]);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});
