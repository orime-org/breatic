// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every model the batch-seven part-one mini-tools added run once for real (inner#2441): extract an object, the
 * natural and lossless ways of image upscale, video restore, the degraded and creative ways of video upscale, and
 * person replace. Each tool is opened from its source node's Tools submenu, its way and settings are picked in the
 * panel, and a result counts once its node holds a stored URL; ffprobe then reads what was stored.
 *
 * They spend money upstream, so each runs at its cheapest settings: `portrait.jpg` and `driving.mp4` are fixtures
 * made with our own generators, cut short here; the pattern clips are drawn by ffmpeg, as short as each model bills.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { deleteSpace, visibleSpace } from '../helpers/space';
import {
  contentOf, duration, ffmpeg, moveNode, openCanvas, openTool, probe, run, stored, upload, videoStream, type Canvas,
} from '../helpers/video-canvas';

/** The fixtures with people in them. */
const FIXTURES = resolve(__dirname, '../fixtures/mini-tools');

/** Where this run's media are put together. */
let MEDIA = '';

/**
 * Put the run's media in a directory of their own. Every file carries a mark of this run, so its bytes are ones the
 * studio has not stored before.
 * @returns The directory.
 */
function prepareMedia(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mini-tools-batch-7-'));
  const run = Date.now();
  const mark = ['-metadata', `comment=mini-tools-batch-7 ${String(run)}`];
  const colour = (run % 0xffffff).toString(16).padStart(6, '0');
  ffmpeg(
    '-i', join(FIXTURES, 'portrait.jpg'),
    '-vf', `drawbox=x=0:y=0:w=1:h=1:color=0x${colour}:thickness=fill`, '-q:v', '3', join(dir, 'portrait.jpg'),
  );
  const mp4 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', ...mark];
  const clip = (name: string, seconds: number): void => ffmpeg(
    '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=25:duration=${String(seconds)}`,
    '-f', 'lavfi', '-i', `sine=frequency=330:duration=${String(seconds)}`,
    ...mp4, join(dir, name),
  );
  // The restorer and FlashVSR bill at least 3 s; the creative upscaler bills by the second from 1 s.
  clip('pattern3.mp4', 3);
  clip('pattern1.mp4', 1);
  // Person replace bills by the second; two seconds of a person moving.
  ffmpeg('-i', join(FIXTURES, 'driving.mp4'), '-t', '2', '-vf', 'scale=-2:480', ...mp4, join(dir, 'driving2.mp4'));
  return dir;
}

test.use({ viewport: { width: 1680, height: 950 }, actionTimeout: 20_000 });
test.setTimeout(45 * 60_000);

test.beforeAll(() => {
  MEDIA = prepareMedia();
});

test.afterAll(() => {
  if (MEDIA !== '') rmSync(MEDIA, { recursive: true, force: true });
});

/** One run: the tool, its source, the way and settings picked, and what it is handed. */
interface Run {
  label: string;
  tool: string;
  source: string;
  /** Options pressed before Run, by test id, in order (a way first, since it decides the settings shown). */
  clicks?: string[];
  prompt?: string;
  slots?: Record<string, string>;
}

const RUNS: Run[] = [
  { label: 'extract', tool: 'image.extract', source: 'portrait.jpg' },
  {
    label: 'upscale natural', tool: 'image.upscale', source: 'portrait.jpg',
    clicks: ['generate-param-method-option-natural', 'mini-tool-size-target_megapixels-2K'],
  },
  { label: 'upscale lossless', tool: 'image.upscale', source: 'portrait.jpg', clicks: ['generate-param-method-option-lossless'] },
  { label: 'restore', tool: 'video.restore', source: 'pattern3.mp4', clicks: ['generate-param-target_resolution-option-480p'] },
  {
    label: 'upscale degraded', tool: 'video.upscale', source: 'pattern3.mp4',
    clicks: ['generate-param-method-option-degraded', 'generate-param-target_resolution-option-720p'],
  },
  {
    label: 'upscale creative', tool: 'video.upscale', source: 'pattern1.mp4',
    clicks: ['generate-param-method-option-creative', 'generate-param-creativity-option-0'], prompt: 'Sharper edges on the pattern',
  },
  { label: 'replace', tool: 'video.replace', source: 'driving2.mp4', slots: { characters: 'portrait.jpg' } },
];

/**
 * Press one option, opening its menu first when the choice is drawn as one.
 * @param page - The page.
 * @param testId - The option's test id.
 */
async function press(page: Page, testId: string): Promise<void> {
  const option = page.getByTestId(testId);
  if (!(await option.isVisible())) {
    const menu = testId.replace(/-option-[^-]+$/, '-menu');
    await page.getByTestId(menu).click();
  }
  await option.click();
}

/**
 * Start one run from its panel.
 * @param c - The canvas.
 * @param r - The run.
 * @returns The node it built.
 */
async function start(c: Canvas, r: Run): Promise<string> {
  await openTool(c, r.source, r.tool);
  for (const [slot, file] of Object.entries(r.slots ?? {})) {
    await c.page.getByTestId(`mini-tool-slot-${r.tool}-${slot}`).click();
    await visibleSpace(c.page).locator(`.react-flow__node[data-id="${c.sources.get(file)!}"]`).click();
    await expect(c.page.getByTestId(`mini-tool-slot-${r.tool}-${slot}-thumb`).first()).toBeVisible();
  }
  for (const id of r.clicks ?? []) await press(c.page, id);
  if (r.prompt !== undefined) await c.page.getByTestId('mini-tool-prompt').fill(r.prompt);
  const [made] = await run(c, 1);
  await c.page.keyboard.press('Escape');
  return made;
}

test('batch seven: every new model runs to a stored result at its cheapest settings @needs-model @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  const c = await openCanvas(page, 'batch-7', MEDIA);
  try {
    await upload(c, 'portrait.jpg', 'pattern3.mp4', 'pattern1.mp4', 'driving2.mp4');
    const made = new Map<string, string>();
    for (const r of RUNS) {
      const id = await start(c, r);
      made.set(r.label, id);
      // Results open beside their source; they are read from the document, so they move off below.
      await moveNode(c, id, { x: (made.size - 1) * 700, y: 3000 });
    }
    const results = new Map((await stored(c, [...made.values()])).map((n) => [n.id, n]));
    const out = (label: string): string => results.get(made.get(label)!)!.content;
    const image = probe(await contentOf(c, 'portrait.jpg')).streams[0];

    // Design §2 rows 1 and 2: a cut-out keeps its transparency; each way of image upscale makes a larger picture,
    // the lossless one exactly twice the size.
    expect(probe(out('extract')).streams[0].pix_fmt, 'extract').toMatch(/a/);
    expect(probe(out('upscale natural')).streams[0].width!, 'upscale natural').toBeGreaterThan(image.width!);
    expect(probe(out('upscale lossless')).streams[0].width, 'upscale lossless').toBe(image.width! * 2);

    // Rows 3 to 5: each video way gives one video; the upscalers make it taller, restore and replace keep its length.
    const pattern = videoStream(await contentOf(c, 'pattern3.mp4'));
    expect(videoStream(out('restore')).height, 'restore').toBeGreaterThan(0);
    expect(Math.abs(duration(out('restore')) - 3), 'restore length').toBeLessThan(0.5);
    expect(videoStream(out('upscale degraded')).height!, 'upscale degraded').toBeGreaterThan(pattern.height!);
    expect(videoStream(out('upscale creative')).height!, 'upscale creative').toBeGreaterThan(pattern.height!);
    const driving = await contentOf(c, 'driving2.mp4');
    expect(Math.abs(duration(out('replace')) - duration(driving)), 'replace length').toBeLessThan(0.5);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});
