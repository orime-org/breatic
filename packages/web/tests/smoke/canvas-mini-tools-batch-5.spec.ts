// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The fifth batch of mini-tools, on audio (inner#1305): denoise, normalize,
 * speed, cut, equalizer, compressor, stereo, reverb, voice enhance and pitch
 * shift.
 *
 * What the unit suite cannot reach: the audio Tools submenu as the canvas
 * opens it, each panel's controls as the real panel draws and reads them, the
 * cut band's waveform decoded by wavesurfer.js from the file. Those cases seed
 * an audio node whose file this spec serves itself, so they need nothing
 * outside the stack.
 *
 * The last case runs every tool for real (@needs-ingest @needs-ffmpeg
 * @needs-internet): two sources uploaded through the canvas,
 * each tool run from its panel, and each stored result read by ffprobe.
 *
 * Needs a running dev stack (`pnpm dev`).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { openTool, seedNode } from '../helpers/mini-tool';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

/** The fixtures with people in them. */
const FIXTURES = resolve(__dirname, '../fixtures/mini-tools');

/**
 * Where the seeded node's file is served from, by this spec: shaped like a
 * stored key, as every audio node's address is, so the band looks for the
 * peaks file beside it (inner#1305 §4.4).
 */
const SERVED = 'https://smoke-audio.test/audio/2026-10-21/1792580000000_18f58aed-b802-4243-a8ea-02d377de9679.mp3';

/** The module the Project page hands an `asset-peaks:ready` message to (#1580). */
const AUDIO_PEAKS_READY = 'spaces/canvas/mini-tool/audio-peaks-ready.ts';

/** What the spec answers for the peaks file beside the audio, and what was asked of it. */
const served = { peaks: null as string | null, decodes: 0, peaksReads: 0 };

/** The audio tools in the order the Tools submenu lists them. */
const AUDIO_TOOLS = [
  'audio.denoise',
  'audio.normalize',
  'audio.speed',
  'audio.cut',
  'audio.join',
  'audio.eq',
  'audio.compress',
  'audio.pan',
  'audio.reverb',
  'audio.voice',
  'audio.pitch',
  'audio.extend',
  'audio.separate',
];

let page: Page;
let projectId = '';
let spaceId = '';
/** Audio nodes seeded in this case, so each lands beside the last. */
let seeded = 0;

/**
 * The node with this id on the visible Space.
 * @param id - The node.
 * @returns Its locator.
 */
function nodeOf(id: string): Locator {
  return visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`);
}

/**
 * Seed an audio node holding the served speech, with the length and size its
 * record would carry.
 * @param media - The length in seconds and the size in bytes.
 * @param media.duration - The length.
 * @param media.size - The size.
 * @returns The node id.
 */
async function seedAudio(media: { duration: number; size: number } = { duration: 6.144, size: 98_304 }): Promise<string> {
  const id = randomUUID();
  await seedNode(page, { projectId, spaceId }, id, 'audio', seeded++ * 320, { content: SERVED, mimeType: 'audio/mpeg', ...media });
  return id;
}

/**
 * Press a key on a slider's thumb.
 * @param slider - The slider's test id.
 * @param key - The key.
 * @param times - How many presses.
 */
async function nudge(slider: string, key: string, times = 1): Promise<void> {
  const thumb = page.getByTestId(slider).getByRole('slider').first();
  await thumb.focus();
  for (let i = 0; i < times; i += 1) await thumb.press(key);
}

test.describe('panels', () => {
  test.beforeEach(async ({ browser }) => {
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 } });
    const speech = readFileSync(join(FIXTURES, 'speech.mp3'));
    served.peaks = null;
    served.decodes = 0;
    served.peaksReads = 0;
    await page.route('https://smoke-audio.test/**', (route) => {
      const url = route.request().url();
      const cors = { 'access-control-allow-origin': '*' };
      if (url.endsWith('.peaks.json')) {
        served.peaksReads += 1;
        return served.peaks === null
          ? route.fulfill({ status: 404, body: 'Not found', headers: cors })
          : route.fulfill({ status: 200, body: served.peaks, headers: { ...cors, 'content-type': 'application/json' } });
      }
      // The band's own decode reads over a fresh CORS fetch; the node's player does not.
      if (url.includes('cors=1')) served.decodes += 1;
      return route.fulfill({ status: 200, body: speech, headers: { ...cors, 'content-type': 'audio/mpeg' } });
    });
    await openSmokeProject(page);
    projectId = smokeProjectId();
    spaceId = await createSpace(page, 'canvas', `mini-tools-batch-5-${Date.now()}`);
    await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  });

  test.afterEach(async () => {
    // A menu left open, on a red case too, would sit over the Space's tab.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    if (spaceId !== '') await deleteSpace(page, spaceId);
    await page?.close();
    spaceId = '';
    seeded = 0;
  });

  test('the audio Tools submenu lists the ten new tools ahead of extend and separate', async () => {
    const id = await seedAudio();
    await nodeOf(id).click({ button: 'right' });
    await page.getByTestId('node-menu-tools').hover();
    await expect(page.getByTestId('node-menu-tool-audio.denoise')).toBeVisible();
    const listed = await page
      .getByTestId('node-menu-tool-audio.denoise')
      .locator('xpath=..')
      .locator('[data-testid^="node-menu-tool-audio."]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.replace('node-menu-tool-', '')));
    expect(listed).toEqual(AUDIO_TOOLS);
  });

  test('normalize opens on podcasts with the peak limit noted, speed reads its rate and keeps pitch', async () => {
    const id = await seedAudio();
    await openTool(page, id, 'audio.normalize');
    await expect(page.getByTestId('mini-tool-param-target--16')).toHaveAttribute('aria-current', 'true');
    for (const target of ['-14', '-23', '-24']) {
      await expect(page.getByTestId(`mini-tool-param-target-${target}`)).toBeVisible();
    }
    await expect(page.getByTestId('mini-tool-note')).toHaveText('Peak limit −1 dBTP');
    await expect(page.getByTestId('mini-tool-run')).toBeEnabled();
    await page.keyboard.press('Escape');

    await openTool(page, id, 'audio.speed');
    await expect(page.getByTestId('mini-tool-param-rate-value')).toHaveText('1×');
    await nudge('mini-tool-param-rate-slider', 'ArrowRight', 2);
    await expect(page.getByTestId('mini-tool-param-rate-value')).toHaveText('1.5×');
    const keep = page.getByTestId('mini-tool-param-keepPitch-switch');
    await expect(keep).toHaveAttribute('aria-checked', 'true');
    await keep.click();
    await expect(keep).toHaveAttribute('aria-checked', 'false');
  });

  test('cut decodes the file while it has no peaks, and a source past the ceiling keeps the strip plain', async () => {
    const id = await seedAudio();
    await openTool(page, id, 'audio.cut');
    const band = page.getByTestId('video-playback-track');
    // wavesurfer.js draws into a canvas inside its own shadow root.
    await expect
      .poll(
        () =>
          band.getByTestId('mini-tool-waveform').evaluate((box) => {
            const canvas = box.firstElementChild?.shadowRoot?.querySelector('canvas');
            return canvas === null || canvas === undefined ? 0 : canvas.width;
          }),
        { timeout: 15_000 },
      )
      .toBeGreaterThan(0);
    await expect(band.getByTestId('mini-tool-waveform')).toHaveAttribute('data-state', 'drawn');
    await expect(band.getByTestId('mini-tool-waveform')).toHaveAttribute('data-from', 'decode');
    await page.keyboard.press('Escape');

    // Longer than the ten minutes the strip decodes.
    const seededReads = served.peaksReads;
    const long = await seedAudio({ duration: 4000, size: 98_304 });
    // The node's own player reads the peaks beside its audio first (inner#2060).
    await expect.poll(() => served.peaksReads - seededReads).toBeGreaterThanOrEqual(1);
    const reads = served.peaksReads;
    const decodes = served.decodes;
    await openTool(page, long, 'audio.cut');
    await expect(page.getByTestId('video-playback-strip')).toBeVisible();
    // Past the ceiling the strip reads the missing peaks, decodes nothing, and
    // stays plain with no timer asking again (#1580).
    await expect.poll(() => served.peaksReads - reads, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    await page.waitForTimeout(1_000);
    const settled = served.peaksReads;
    await page.waitForTimeout(6_000);
    expect(served.peaksReads).toBe(settled);
    await expect(page.getByTestId('mini-tool-waveform')).toHaveCount(0);
    expect(served.decodes).toBe(decodes);
  });

  test('cut draws an hour-long source from its peaks file without decoding the audio', async () => {
    served.peaks = JSON.stringify({ version: 1, peaks: Array.from({ length: 1000 }, (_, i) => (i * 7) % 256) });
    const long = await seedAudio({ duration: 3600, size: 144_000_000 });
    await openTool(page, long, 'audio.cut');
    const waveform = page.getByTestId('video-playback-track').getByTestId('mini-tool-waveform');
    await expect(waveform).toHaveAttribute('data-from', 'peaks', { timeout: 15_000 });
    await expect
      .poll(() =>
        waveform.evaluate((box) => box.firstElementChild?.shadowRoot?.querySelector('canvas')?.width ?? 0),
      )
      .toBeGreaterThan(0);
    expect(served.decodes).toBe(0);
  });

  test('cut turns a plain strip into the waveform once the peaks of a just-made source are written', async () => {
    const long = await seedAudio({ duration: 3600, size: 144_000_000 });
    // The node's own player reads the peaks beside its audio first (inner#2060).
    await expect.poll(() => served.peaksReads).toBeGreaterThanOrEqual(1);
    const reads = served.peaksReads;
    await openTool(page, long, 'audio.cut');
    await expect(page.getByTestId('video-playback-strip')).toBeVisible();
    await expect.poll(() => served.peaksReads - reads).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId('mini-tool-waveform')).toHaveCount(0);

    // No timer reads the peaks again (#1580): the strip waits for the server to say they were written.
    await page.waitForTimeout(1_000);
    const settled = served.peaksReads;
    await page.waitForTimeout(6_000);
    expect(served.peaksReads).toBe(settled);

    // Written while the strip is open, and announced as the Project page announces an `asset-peaks:ready` message.
    served.peaks = JSON.stringify({ version: 1, peaks: [10, 200, 90] });
    const ready = await liveModuleUrl(page, AUDIO_PEAKS_READY);
    await page.evaluate(
      async ([at, url]: [string, string]) => {
        const module = (await import(/* @vite-ignore */ at)) as { announceAudioPeaksReady: (audioUrl: string) => void };
        module.announceAudioPeaksReady(url);
      },
      [ready, SERVED] as [string, string],
    );
    await expect(page.getByTestId('mini-tool-waveform')).toHaveAttribute('data-from', 'peaks', { timeout: 15_000 });
    expect(served.decodes).toBe(0);
  });

  test('the audio node draws its peaks, and the fixed shape turns into them once they are announced', async () => {
    const id = await seedAudio();
    const bars = (nodeId: string): Promise<string[]> =>
      nodeOf(nodeId).getByTestId('waveform-bar').evaluateAll((els) => els.map((el) => (el as HTMLElement).style.height));
    await expect.poll(() => served.peaksReads).toBeGreaterThanOrEqual(1);
    const fixed = await bars(id);
    // One 3px bar per 4px of the player's width, so the node draws more than 48.
    expect(fixed.length).toBeGreaterThan(48);

    // Written while the node is on screen, and announced as the Project page announces an `asset-peaks:ready` message.
    served.peaks = JSON.stringify({ version: 1, peaks: [10, 200, 90] });
    const ready = await liveModuleUrl(page, AUDIO_PEAKS_READY);
    await page.evaluate(
      async ([at, url]: [string, string]) => {
        const module = (await import(/* @vite-ignore */ at)) as { announceAudioPeaksReady: (audioUrl: string) => void };
        module.announceAudioPeaksReady(url);
      },
      [ready, SERVED] as [string, string],
    );
    // Three peaks over the node's bars: runs at 10/200, 200/200 and 90/200 of the height, in that order.
    const runs = (heights: string[]): string[] => heights.filter((h, i) => h !== heights[i - 1]);
    await expect.poll(async () => runs(await bars(id)), { timeout: 15_000 }).toEqual(['5%', '100%', '45%']);
    const drawn = await bars(id);
    expect(drawn).toHaveLength(fixed.length);
    expect(fixed).not.toEqual(drawn);

    // A node placed once the peaks are there draws them at once.
    const other = await seedAudio();
    await expect.poll(() => bars(other), { timeout: 15_000 }).toEqual(drawn);
  });

  // wavesurfer.js lifts its waveform with a z-index inside its shadow root;
  // the strip's range bars and dimmed ends must still sit above it.
  test('cut drags a range bar over the drawn waveform with the mouse and dims the cut-away end', async () => {
    served.peaks = JSON.stringify({ version: 1, peaks: Array.from({ length: 1000 }, () => 255) });
    const id = await seedAudio();
    await openTool(page, id, 'audio.cut');
    const track = page.getByTestId('video-playback-track');
    await expect(track.getByTestId('mini-tool-waveform')).toHaveAttribute('data-from', 'peaks', { timeout: 15_000 });
    const start = track.getByRole('slider').first();
    const at = (await start.boundingBox())!;
    const box = (await track.boundingBox())!;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.4, at.y + at.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByTestId('video-range-start')).not.toHaveValue('0');
    // Under the range bars, the dimmed end is painted over the waveform. It takes no pointer, which elementsFromPoint
    // skips, so the hit test lets it take one to read the painting order.
    await page.getByTestId('video-playback-before').evaluate((el) => { (el as HTMLElement).style.pointerEvents = 'auto'; });
    const upper = await page.evaluate(
      ([x, y]) => {
        const hit = document
          .elementsFromPoint(x!, y!)
          .find((el) => el.getAttribute('data-testid') === 'video-playback-before' || el.closest('[data-testid="mini-tool-waveform"]') !== null);
        return hit?.getAttribute('data-testid') === 'video-playback-before' ? 'before' : 'waveform';
      },
      [box.x + box.width * 0.2, box.y + box.height / 2],
    );
    expect(upper).toBe('before');
  });

  // inner#2370: Extend's start is one line on the waveform, ten seconds before the end until dragged, the rest dimmed.
  test('extend marks where the song continues on its waveform, and the line moves with the mouse', async () => {
    served.peaks = JSON.stringify({ version: 1, peaks: Array.from({ length: 1000 }, () => 255) });
    const id = await seedAudio({ duration: 95.2, size: 1_523_200 });
    await openTool(page, id, 'audio.extend');
    const band = page.getByTestId('mini-tool-point-band');
    await expect(band.getByTestId('mini-tool-waveform')).toHaveAttribute('data-from', 'peaks', { timeout: 15_000 });
    await expect(page.getByTestId('mini-tool-point-reading')).toHaveText('01:25.2 / 01:35.2');
    const thumb = band.getByRole('slider');
    const at = (await thumb.boundingBox())!;
    const box = (await band.boundingBox())!;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.4, at.y + at.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByTestId('mini-tool-point-reading')).not.toHaveText('01:25.2 / 01:35.2');
    // Right of the line, the dimmed part is painted over the waveform.
    const upper = await page.evaluate(
      ([x, y]) => {
        const hit = document
          .elementsFromPoint(x!, y!)
          .find((el) => el.getAttribute('data-part') === 'after' || el.closest('[data-testid="mini-tool-waveform"]') !== null);
        return hit?.getAttribute('data-part') ?? 'waveform';
      },
      [box.x + box.width * 0.8, box.y + box.height / 2],
    );
    expect(upper).toBe('after');
    await expect(page.getByTestId('mini-tool-prompt')).toBeVisible();
  });

  test('the equalizer fills its bands from a preset and turns Custom when one band moves', async () => {
    const id = await seedAudio();
    await openTool(page, id, 'audio.eq');
    await expect(page.getByTestId('mini-tool-eq-preset-flat')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('mini-tool-eq-preset-custom')).toHaveCount(0);
    await expect(page.getByTestId('mini-tool-eq-band-0-label')).toHaveText('31');
    await expect(page.getByTestId('mini-tool-eq-band-9-label')).toHaveText('16k');

    await page.getByTestId('mini-tool-eq-preset-bass_boost').click();
    await expect(page.getByTestId('mini-tool-eq-band-0-value')).toHaveText('+6');
    await expect(page.getByTestId('mini-tool-eq-band-9-value')).toHaveText('0');

    await nudge('mini-tool-eq-band-9-slider', 'ArrowDown', 3);
    await expect(page.getByTestId('mini-tool-eq-band-9-value')).toHaveText('\u22123');
    await expect(page.getByTestId('mini-tool-eq-preset-custom')).toHaveAttribute('aria-current', 'true');

    await page.getByTestId('mini-tool-eq-preset-flat').click();
    await expect(page.getByTestId('mini-tool-eq-preset-custom')).toHaveCount(0);
    await expect(page.getByTestId('mini-tool-eq-band-9-value')).toHaveText('0');
  });

  test('the compressor reads each setting in its unit and turns Custom when one moves', async () => {
    const id = await seedAudio();
    await openTool(page, id, 'audio.compress');
    await expect(page.getByTestId('mini-tool-dynamics-preset-medium')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('mini-tool-dynamics-threshold-value')).toHaveText('\u221224 dB');
    await expect(page.getByTestId('mini-tool-dynamics-ratio-value')).toHaveText('3:1');
    await expect(page.getByTestId('mini-tool-dynamics-attack-value')).toHaveText('10 ms');
    await expect(page.getByTestId('mini-tool-dynamics-makeup-value')).toHaveText('+4 dB');

    await page.getByTestId('mini-tool-dynamics-preset-heavy').click();
    await expect(page.getByTestId('mini-tool-dynamics-ratio-value')).toHaveText('6:1');
    await nudge('mini-tool-dynamics-ratio-slider', 'ArrowLeft');
    await expect(page.getByTestId('mini-tool-dynamics-preset-custom')).toHaveAttribute('aria-current', 'true');
  });

  test('stereo, reverb and pitch read their settings as a mix engineer would', async () => {
    const id = await seedAudio();
    await openTool(page, id, 'audio.pan');
    await expect(page.getByTestId('mini-tool-param-pan-value')).toHaveText('Center');
    await nudge('mini-tool-param-pan-slider', 'ArrowLeft', 2);
    await expect(page.getByTestId('mini-tool-param-pan-value')).toHaveText('L 2');
    await nudge('mini-tool-param-pan-slider', 'ArrowRight', 5);
    await expect(page.getByTestId('mini-tool-param-pan-value')).toHaveText('R 3');
    await expect(page.getByTestId('mini-tool-param-width-value')).toHaveText('100%');
    await page.keyboard.press('Escape');

    await openTool(page, id, 'audio.reverb');
    await expect(page.getByTestId('mini-tool-param-room-large_room')).toHaveAttribute('aria-current', 'true');
    for (const room of ['small_room', 'medium_room', 'church_hall', 'cathedral', 'bathroom']) {
      await expect(page.getByTestId(`mini-tool-param-room-${room}`)).toBeVisible();
    }
    await expect(page.getByTestId('mini-tool-param-amount-value')).toHaveText('50%');
    await page.keyboard.press('Escape');

    await openTool(page, id, 'audio.pitch');
    await expect(page.getByTestId('mini-tool-param-semitones-value')).toHaveText('0');
    await nudge('mini-tool-param-semitones-slider', 'ArrowRight', 3);
    await expect(page.getByTestId('mini-tool-param-semitones-value')).toHaveText('+3');
    await nudge('mini-tool-param-cents-slider', 'ArrowLeft', 20);
    await expect(page.getByTestId('mini-tool-param-cents-value')).toHaveText('\u221220');
  });
});

/** One node as the document holds it. */
interface DocNode {
  id: string;
  content: string;
}

/** One real run: the tool, its source and what is set on its panel first. */
interface Run {
  tool: string;
  /** What the result is looked up by, when the tool runs more than once. */
  name?: string;
  source: 'speech.mp3' | 'music.wav';
  set?: () => Promise<void>;
}

/** Where this run's media are put together. */
let MEDIA = '';
/** Uploaded source nodes by file name. */
const sources = new Map<string, string>();
/** Result node ids by run name, or by tool. */
const results = new Map<string, string>();

/**
 * The canvas document's nodes.
 * @returns Every node, with its content.
 */
async function documentNodes(): Promise<DocNode[]> {
  const at = await liveModuleUrl(page, CANVAS_SPACE);
  return page.evaluate(
    async ([pid, sid, url]: [string, string, string]) => {
      const canvas = (await import(/* @vite-ignore */ url)) as {
        readCanvasGraph: (p: string, s: string) => { nodes: { id: string; data?: { content?: string } }[] };
      };
      return canvas.readCanvasGraph(pid, sid).nodes.map((n) => ({ id: n.id, content: n.data?.content ?? '' }));
    },
    [projectId, spaceId, at] as [string, string, string],
  );
}

/**
 * Move a node in the canvas document.
 * @param nodeId - The node.
 * @param to - Its new position.
 */
async function moveNode(nodeId: string, to: { x: number; y: number }): Promise<void> {
  const at = await liveModuleUrl(page, CANVAS_SPACE);
  await page.evaluate(
    async ([pid, sid, id, x, y, url]: [string, string, string, number, number, string]) => {
      const canvas = (await import(/* @vite-ignore */ url)) as {
        setNodePosition: (p: string, s: string, n: string, at: { x: number; y: number }, parent: null) => void;
      };
      canvas.setNodePosition(pid, sid, id, { x, y }, null);
    },
    [projectId, spaceId, nodeId, to.x, to.y, at] as [string, string, string, number, number, string],
  );
}

/**
 * Upload one file and wait for its node to hold a stored URL.
 * @param file - The file name in the media directory.
 * @returns The node id.
 */
async function upload(file: string): Promise<string> {
  const before = new Set((await documentNodes()).map((n) => n.id));
  await page.locator('input[data-testid="canvas-upload-input"][multiple]').setInputFiles([
    { name: file, mimeType: file.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg', buffer: readFileSync(join(MEDIA, file)) },
  ]);
  let id = '';
  await expect
    .poll(
      async () => {
        id = (await documentNodes()).find((n) => !before.has(n.id) && /^https?:\/\//.test(n.content))?.id ?? '';
        return id;
      },
      { timeout: 5 * 60_000, intervals: [2_000] },
    )
    .not.toBe('');
  await moveNode(id, { x: sources.size * 450, y: 0 });
  return id;
}

/**
 * What ffmpeg's meters print, on stderr, while it reads a stored URL.
 * @param args - The input and filter arguments.
 * @returns ffmpeg's stderr.
 * @throws {Error} When ffmpeg exits with an error.
 */
function ffmpegReport(args: string[]): string {
  const run = spawnSync('ffmpeg', ['-v', 'info', '-nostats', ...args, '-f', 'null', '-'], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`ffmpeg exited ${String(run.status)}: ${run.stderr.slice(-500)}`);
  return run.stderr;
}

/**
 * A stored URL's integrated loudness, as the EBU R128 meter reads it.
 * @param url - The URL.
 * @returns Its loudness in LUFS.
 */
function loudness(url: string): number {
  const out = ffmpegReport(['-i', url, '-af', 'ebur128']);
  return Number(/Integrated loudness:\s+I:\s+(-?[\d.]+) LUFS/.exec(out)?.[1]);
}

/**
 * The level of a stretch of a stored URL.
 * @param url - The URL.
 * @param from - Where the stretch starts, in seconds.
 * @param seconds - How long it is.
 * @returns Its RMS level in dBFS.
 */
function rmsLevel(url: string, from: number, seconds: number): number {
  const out = ffmpegReport(['-ss', String(from), '-t', String(seconds), '-i', url, '-af', 'astats=measure_perchannel=none']);
  return Number(/RMS level dB:\s+(-?[\d.]+)/.exec(out)?.[1]);
}

/**
 * How often a stored URL's first channel crosses zero, which follows its pitch.
 * @param url - The URL.
 * @returns Crossings per sample.
 */
function zeroCrossings(url: string): number {
  const out = ffmpegReport(['-i', url, '-af', 'astats']);
  return Number(/Zero crossings rate:\s+([\d.]+)/.exec(out)?.[1]);
}

/**
 * A stored URL as ffprobe reads it.
 * @param url - The URL.
 * @returns Its container, length and audio stream.
 */
function probe(url: string): { format: string; duration: number; codec: string; channels: number } {
  const out = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', url], { encoding: 'utf8' }),
  ) as {
    streams: { codec_type: string; codec_name: string; channels?: number }[];
    format: { format_name: string; duration?: string };
  };
  const audio = out.streams.find((s) => s.codec_type === 'audio')!;
  return {
    format: out.format.format_name,
    duration: Number(out.format.duration),
    codec: audio.codec_name,
    channels: audio.channels ?? 0,
  };
}

const RUNS: Run[] = [
  { tool: 'audio.denoise', source: 'speech.mp3' },
  {
    tool: 'audio.normalize',
    source: 'music.wav',
    set: () => page.getByTestId('mini-tool-param-target--23').click(),
  },
  { tool: 'audio.speed', source: 'music.wav', set: () => nudge('mini-tool-param-rate-slider', 'ArrowRight', 2) },
  {
    tool: 'audio.speed',
    name: 'audio.speed pitch follows',
    source: 'music.wav',
    set: async () => {
      await nudge('mini-tool-param-rate-slider', 'ArrowRight', 2);
      await page.getByTestId('mini-tool-param-keepPitch-switch').click();
    },
  },
  // Two seconds off the start, typed into the time strip's Start field.
  { tool: 'audio.cut', source: 'music.wav', set: () => page.getByTestId('video-range-start').fill('2') },
  { tool: 'audio.eq', source: 'music.wav', set: () => page.getByTestId('mini-tool-eq-preset-bass_boost').click() },
  { tool: 'audio.compress', source: 'music.wav', set: () => page.getByTestId('mini-tool-dynamics-preset-heavy').click() },
  { tool: 'audio.pan', source: 'music.wav', set: () => nudge('mini-tool-param-width-slider', 'End') },
  {
    tool: 'audio.reverb',
    source: 'speech.mp3',
    set: () => page.getByTestId('mini-tool-param-room-cathedral').click(),
  },
  { tool: 'audio.voice', source: 'speech.mp3' },
  { tool: 'audio.pitch', source: 'music.wav', set: () => nudge('mini-tool-param-semitones-slider', 'ArrowRight', 3) },
];

// Measured on the image the container runs (2026-10-21): each container op
// finishes in seconds on these sources.
const RUN_MS = 15 * 60_000;

test.describe('real runs', () => {
  test.use({ actionTimeout: 20_000 });

  test.beforeAll(async ({ browser }) => {
    MEDIA = mkdtempSync(join(tmpdir(), 'mini-tools-batch-5-'));
    // Every file carries a mark of this run, so its bytes are ones the studio
    // has not stored before (see canvas-mini-tools-real-run.spec.ts).
    const mark = ['-metadata', `comment=mini-tools-batch-5 ${String(Date.now())}`];
    const ffmpeg = (...args: string[]): void => {
      execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
    };
    // Eight seconds of stereo at 44.1 kHz: a different tone on each side.
    ffmpeg(
      '-f', 'lavfi', '-i', 'sine=frequency=220:duration=8:sample_rate=44100',
      '-f', 'lavfi', '-i', 'sine=frequency=330:duration=8:sample_rate=44100',
      '-filter_complex', '[0][1]amerge=inputs=2,volume=0.5', ...mark, join(MEDIA, 'music.wav'),
    );
    // The speech between two seconds of nothing, all of it under white noise
    // at about -50 dBFS, so denoise has something to take away: the last
    // 1.5 s hold the noise alone.
    ffmpeg(
      '-i', join(FIXTURES, 'speech.mp3'),
      '-f', 'lavfi', '-i', 'anoisesrc=color=white:amplitude=0.0056:duration=10.2:sample_rate=48000',
      '-filter_complex', '[0]aresample=48000,adelay=2000:all=1,apad=pad_dur=2[s];[s][1]amix=inputs=2:normalize=0:duration=first',
      '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '192k', ...mark, join(MEDIA, 'speech.mp3'),
    );
    page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
    await openSmokeProject(page);
    projectId = smokeProjectId();
    spaceId = await createSpace(page, 'canvas', `mini-tools-batch-5-real-${String(process.pid)}`);
  });

  test.afterAll(async () => {
    if (spaceId !== '') await deleteSpace(page, spaceId);
    if (MEDIA !== '') rmSync(MEDIA, { recursive: true, force: true });
    await page?.close();
  });

  test('every audio tool runs to a new audio node that holds what its name says @needs-ingest @needs-ffmpeg @needs-internet', async () => {
    test.setTimeout(RUN_MS + 10 * 60_000);
    for (const file of ['speech.mp3', 'music.wav'] as const) sources.set(file, await upload(file));
    await page.getByRole('button', { name: 'Fit to viewport' }).click();

    for (const run of RUNS) {
      const source = sources.get(run.source)!;
      await expect(nodeOf(source)).toBeVisible();
      await openTool(page, source, run.tool);
      await expect(page.getByTestId('mini-tool-panel-title')).toBeVisible();
      await run.set?.();
      const before = new Set((await documentNodes()).map((n) => n.id));
      await page.getByTestId('mini-tool-run').click();
      let made: string[] = [];
      await expect
        .poll(
          async () => {
            made = (await documentNodes()).filter((n) => !before.has(n.id)).map((n) => n.id);
            return made.length;
          },
          { timeout: 30_000 },
        )
        .toBe(1);
      results.set(run.name ?? run.tool, made[0]!);
      // Results open beside their source; they are read from the document,
      // so they move off below, out of the way of the next menu.
      await moveNode(made[0]!, { x: results.size * 450, y: 3000 });
      await page.keyboard.press('Escape');
    }

    await expect
      .poll(
        async () => {
          const nodes = new Map((await documentNodes()).map((n) => [n.id, n.content]));
          return [...results].filter(([, id]) => !/^https?:\/\//.test(nodes.get(id) ?? '')).map(([tool]) => tool);
        },
        { timeout: RUN_MS, intervals: [10_000] },
      )
      .toEqual([]);

    const nodes = new Map((await documentNodes()).map((n) => [n.id, n.content]));
    const read = (tool: string): ReturnType<typeof probe> => probe(nodes.get(results.get(tool)!)!);
    for (const run of RUNS) {
      const out = read(run.name ?? run.tool);
      expect(out.format, run.tool).toContain('mp4');
      expect(out.codec, run.tool).toBe('aac');
    }
    expect(Math.abs(loudness(nodes.get(results.get('audio.normalize')!)!) + 23)).toBeLessThanOrEqual(1);
    // B2 at the default strength: the noise alone comes down by its 20 dB and
    // the speech keeps its level.
    const noisy = nodes.get(sources.get('speech.mp3')!)!;
    const denoised = nodes.get(results.get('audio.denoise')!)!;
    expect(rmsLevel(noisy, 8.4, 1.5) - rmsLevel(denoised, 8.4, 1.5)).toBeGreaterThan(15);
    expect(Math.abs(rmsLevel(noisy, 3, 4) - rmsLevel(denoised, 3, 4))).toBeLessThan(1);
    expect(read('audio.speed').duration).toBeCloseTo(8 / 1.5, 0);
    expect(read('audio.speed pitch follows').duration).toBeCloseTo(8 / 1.5, 0);
    // At 1.5× the 220 Hz side keeps its pitch, or rises with the speed to 330 Hz.
    const url = (name: string): string => nodes.get(results.get(name)!)!;
    expect(zeroCrossings(url('audio.speed pitch follows')) / zeroCrossings(url('audio.speed'))).toBeCloseTo(1.5, 1);
    expect(read('audio.cut').duration).toBeCloseTo(6, 0);
    expect(read('audio.pitch').duration).toBeCloseTo(8, 0);
    expect(read('audio.pan').channels).toBe(2);
    // A mono source stays mono, its tail added.
    expect(read('audio.reverb').channels).toBe(1);
    expect(read('audio.reverb').duration).toBeGreaterThan(10.2);

    // inner#1305 §4.4: every audio row an upload or a run wrote gets a peaks
    // file beside it, read after it registered.
    const peaksOf = async (url: string): Promise<unknown> => {
      const answer = await fetch(`${url}.peaks.json`);
      return answer.ok ? ((await answer.json()) as unknown) : null;
    };
    for (const url of [
      nodes.get(sources.get('speech.mp3')!)!,
      nodes.get(sources.get('music.wav')!)!,
      nodes.get(results.get('audio.speed')!)!,
    ]) {
      await expect.poll(() => peaksOf(url), { timeout: 5 * 60_000, intervals: [5_000] }).toMatchObject({ version: 1 });
      const file = (await peaksOf(url)) as { peaks: number[] };
      expect(file.peaks.length, url).toBeGreaterThan(0);
      expect(file.peaks.length, url).toBeLessThanOrEqual(1000);
      expect(Math.max(...file.peaks), url).toBeGreaterThan(0);
    }
  });
});
