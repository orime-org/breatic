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

test('a pin on a video shows on its own frame, and a dragged range marks the strip @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  const dir = mkdtempSync(join(tmpdir(), 'media-annotations-'));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an',
    '-metadata', `comment=media-annotations ${String(Date.now())}`, join(dir, 'clip.mp4'));
  const c = await openCanvas(page, 'media-annotations-video', dir);
  try {
    await upload(c, 'clip.mp4');
    await presented(c, 'clip.mp4');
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
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});
