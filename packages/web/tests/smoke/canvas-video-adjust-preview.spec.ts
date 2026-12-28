// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The video adjust's live preview against what its run makes (inner#1615): one frame of an SDR, an HDR and a transparent
 * video, as the node previews it and as ffmpeg reads it out of the stored result. The media are drawn by ffmpeg as the
 * run starts, each carrying a mark of this run so its bytes are new to the studio.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect } from 'playwright/test';
import { test } from '../helpers/slot';

import { deleteSpace } from '../helpers/space';
import { contentOf, ffmpeg, nodeOf, openCanvas, openTool, presented, run, seek, showControls, stored, upload, videoStream } from '../helpers/video-canvas';

let MEDIA = '';
const RATE = 25;
const SECONDS = 3;

/** How far each slider goes from zero, by the arrow key: colour, blur and the darkened corners, and no grain, which is random. */
const SLIDERS = [['exposure', 25], ['contrast', 20], ['temperature', 40], ['noiseReduction', 20], ['vignette', 60]] as const;

test.use({ viewport: { width: 1680, height: 950 }, actionTimeout: 20_000 });
test.setTimeout(30 * 60_000);

test.beforeAll(() => {
  MEDIA = mkdtempSync(join(tmpdir(), 'video-adjust-'));
  const mark = (name: string): string[] => ['-metadata', `comment=video-adjust ${name} ${String(Date.now())}`];
  ffmpeg('-f', 'lavfi', '-i', `testsrc2=size=1280x720:rate=${String(RATE)}:duration=3`, '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-c:v', 'libx264', '-crf', '12', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-an', ...mark('sdr'), join(MEDIA, 'sdr.mp4'));
  // The pattern's codes read as PQ, a stop or more down so its white is a bright one rather than 10,000 nits.
  ffmpeg('-f', 'lavfi', '-i', `testsrc2=size=1280x720:rate=${String(RATE)}:duration=3`, '-vf', 'lutrgb=r=val*0.6:g=val*0.6:b=val*0.6,scale=out_color_matrix=bt2020:out_range=tv,format=yuv420p10le',
    '-c:v', 'libx265', '-crf', '12', '-tag:v', 'hvc1', '-x265-params', 'log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:range=limited',
    '-colorspace', 'bt2020nc', '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-an', ...mark('hdr'), join(MEDIA, 'hdr.mp4'));
  ffmpeg('-f', 'lavfi', '-i', `color=c=0x00000000:s=640x480:r=${String(RATE)}:d=3,format=rgba`, '-f', 'lavfi', '-i', `testsrc2=s=320x240:r=${String(RATE)}:d=3`,
    '-filter_complex', '[0][1]overlay=160:120,format=yuva420p', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', '-crf', '12', '-b:v', '0',
    ...mark('alpha'), join(MEDIA, 'alpha.webm'));
});
test.afterAll(() => {
  if (MEDIA !== '') rmSync(MEDIA, { recursive: true, force: true });
});

/**
 * One frame of a stored video as RGBA, at a size.
 * @param url - The video.
 * @param frame - The frame's number.
 * @param width - The size's width.
 * @param height - The size's height.
 * @returns Its pixels.
 */
function frameOf(url: string, frame: number, width: number, height: number): Uint8Array {
  // FFmpeg's own VP9 decoder leaves the alpha out.
  const decoder = videoStream(url).codec_name === 'vp9' ? ['-c:v', 'libvpx-vp9'] : [];
  return execFileSync('ffmpeg', ['-v', 'error', ...decoder, '-i', url, '-vf', `select=eq(n\\,${String(frame)}),scale=${String(width)}:${String(height)}:flags=area,format=rgba`,
    '-frames:v', '1', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });
}

/**
 * How far two pictures are apart: the mean over the channels of the pixels neither shows as transparent, and over the alpha of
 * those either shows as partly so, the edge a blur softens.
 * @param a - One picture.
 * @param b - The other.
 * @returns The two means, in levels.
 */
function apart(a: ArrayLike<number>, b: ArrayLike<number>): { colour: number; alpha: number } {
  let colour = 0;
  let seen = 0;
  let alpha = 0;
  let edge = 0;
  for (let i = 0; i < a.length; i += 4) {
    if ([a, b].some((picture) => picture[i + 3]! > 0 && picture[i + 3]! < 255)) {
      alpha += Math.abs(a[i + 3]! - b[i + 3]!);
      edge++;
    }
    if (a[i + 3]! < 250 || b[i + 3]! < 250) continue;
    for (let k = 0; k < 3; k++) colour += Math.abs(a[i + k]! - b[i + k]!);
    seen += 3;
  }
  return { colour: colour / seen, alpha: edge === 0 ? 0 : alpha / edge };
}

for (const file of ['sdr.mp4', 'hdr.mp4', 'alpha.webm']) {
  test(`previews ${file} as its adjust comes out @needs-ingest @needs-ffmpeg`, async ({ page }) => {
    const c = await openCanvas(page, 'video-adjust', MEDIA);
    try {
      await upload(c, file);
      const node = nodeOf(c, file);
      const before = (await node.boundingBox())!.width;
      await openTool(c, file, 'video.adjust');
      await presented(c, file);
      // It comes close: the node grows on screen as the panel opens.
      await expect.poll(async () => (await node.boundingBox())!.width).toBeGreaterThan(before * 1.2);

      const preview = node.getByTestId('video-adjust-preview');
      await expect(preview).toHaveClass(/invisible/);
      const frame = Math.floor((await seek(c, file, 0.4)) * SECONDS * RATE + 0.01);
      for (const [slider, times] of SLIDERS) {
        const thumb = page.getByTestId(`mini-tool-adjust-${slider}-slider`).getByRole('slider');
        for (let i = 0; i < times; i++) await thumb.press('ArrowRight');
      }
      await expect(preview).not.toHaveClass(/invisible/);
      await page.waitForTimeout(500);
      const shown = await preview.evaluate((el: HTMLCanvasElement) => {
        const { data } = el.getContext('2d')!.getImageData(0, 0, el.width, el.height);
        return { width: el.width, height: el.height, data: Array.from(data) };
      });

      const source = frameOf(await contentOf(c, file), frame, shown.width, shown.height);
      const [result] = await stored(c, await run(c, 1));
      const made = frameOf(result!.content, frame, shown.width, shown.height);
      const gap = apart(shown.data, made);
      // The sliders change the picture by far more than the preview is off by.
      expect(apart(source, made).colour).toBeGreaterThan(12);
      // The browser hands the page 8-bit RGB with what falls outside it cut off, which the pattern's pure colours show the
      // most: about 4. Another matrix than the video's own is 7 to 9 off.
      expect(gap.colour).toBeLessThan(5);
      expect(gap.alpha).toBeLessThan(2);
    } finally {
      await deleteSpace(page, c.spaceId);
    }
  });
}

test('keeps the picture clear of the play bar and shows the original while Compare is held @needs-ingest @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'video-adjust', MEDIA);
  try {
    await upload(c, 'sdr.mp4');
    const node = nodeOf(c, 'sdr.mp4');
    const bar = node.getByTestId('controls');
    await openTool(c, 'sdr.mp4', 'video.adjust');
    await presented(c, 'sdr.mp4');
    const reset = page.getByTestId('mini-tool-adjust-reset');
    const compare = page.getByTestId('mini-tool-adjust-compare');
    await expect(reset).toBeDisabled();
    await expect(compare).toBeDisabled();

    // The bar comes for the pointer and goes with it.
    await reset.locator('..').hover();
    await expect(bar).toBeHidden();
    await showControls(node);
    // A seek dragged off the picture keeps it until the button is let go.
    const seekBar = node.getByTestId('seek');
    const box = (await seekBar.boundingBox())!;
    const picture = (await node.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, picture.y - 30, { steps: 8 });
    // Long enough for the slide to have finished had it started.
    await page.waitForTimeout(400);
    await expect(bar).toBeVisible();
    await page.mouse.up();
    await expect(bar).toBeHidden();
    // So does an open volume popover, which lies outside the player.
    await showControls(node);
    await node.getByTestId('volume-button').click();
    await page.getByTestId('volume').hover();
    await page.waitForTimeout(400);
    await expect(bar).toBeVisible();
    await page.keyboard.press('Escape');
    await reset.locator('..').hover();
    await expect(bar).toBeHidden();

    const preview = node.getByTestId('video-adjust-preview');
    const thumb = page.getByTestId('mini-tool-adjust-exposure-slider').getByRole('slider');
    for (let i = 0; i < 20; i++) await thumb.press('ArrowRight');
    await expect(preview).toBeVisible();
    await compare.hover();
    await page.mouse.down();
    await expect(preview).toBeHidden();
    // Let go off the button.
    await page.mouse.move(8, 500, { steps: 5 });
    await expect(preview).toBeHidden();
    await page.mouse.up();
    await expect(preview).toBeVisible();
    await expect(thumb).toHaveAttribute('aria-valuenow', '20');
    await reset.click();
    await expect(preview).toBeHidden();
    await expect(compare).toBeDisabled();
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});
