// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Media node annotations on a real video (inner#2222): a pin belongs to the frame it was placed on,
 * and a range dragged along the filmstrip becomes a band on it. The video is uploaded and prepared
 * by the ingest Worker, so its picture takes pins once its presentation is ready.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect } from 'playwright/test';
import { test } from '../helpers/slot';

import { deleteSpace } from '../helpers/space';
import { ffmpeg, nodeOf, openCanvas, presented, upload } from '../helpers/video-canvas';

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
    await expect(track.locator('[data-testid^=media-annotation-mark-]')).toHaveCount(2);

    // I pressed while playing takes the time being played, and the pin then made carries the frame on screen.
    const video = dialog.locator('video').first();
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
    await page.getByTestId('media-annotation-tool-pin').click();
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.6);
    await page.getByTestId('doc-comment-media-annotation-input').fill('range with a pin');
    await page.getByTestId('doc-comment-media-annotation-save').click();
    const ranged = page.locator('[data-testid^=media-annotation-item-]').filter({ hasText: 'range with a pin' });
    await expect(ranged).toBeVisible();

    // Selecting it goes to the range's start; playing lets go of it, so its pin leaves the frames it is not on.
    await ranged.click();
    await ranged.click();
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeLessThan(start + 0.05);
    await page.getByTestId('media-annotation-play').click();
    await expect(pins).toHaveCount(0);
    await page.getByTestId('media-annotation-play').click();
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
