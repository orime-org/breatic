// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every batch-one mini-tool run once for real (inner#888 A11, A12): the model
 * tools against their pinned WaveSpeed models, the container tools in the
 * ingest Worker's container. Each source is uploaded through the canvas, each
 * tool is opened from the node's Tools submenu and run from its panel, and a
 * result counts when the downstream node holds a stored URL.
 *
 * It spends money upstream and needs an ingest Worker serving this checkout's
 * `/jobs`; its tags keep it out of the default run.
 *
 * The media with people in it — `portrait.jpg` (a face), `driving.mp4` (a
 * person moving) and `speech.mp3` (a few seconds of speech) — are fixtures,
 * made with our own generators; the run cuts the sound to 3.9 s and the
 * movement to 3 s, the least the talking head and animate models bill (the
 * motion model bills it as 4 s, its least).
 * The rest are drawn by ffmpeg as the run starts: `song.mp3` (that speech over
 * a tone), `short720.mp4` (8 s with sound, for the container tools),
 * `brief720.mp4` (2 s with sound) and `low360.mp4` (3 s of 640x360 with sound),
 * the model tools' sources at the length they bill least for, `silent.mp4` (no
 * audio stream), `shaky.mp4` (a moving crop of ffmpeg's animated test pattern)
 * and `long1080.mp4` (60 s of 1080p with sound).
 *
 * Every model run is set to its cheapest settings (docs/TEST-MANDATE.md 2.2).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

/** The fixtures with people in them. */
const FIXTURES = resolve(__dirname, '../fixtures/mini-tools');

/** Where this run's media are put together. */
let MEDIA = '';

/**
 * Run ffmpeg quietly, failing on any error.
 * @param args - Its arguments after the global flags.
 */
function ffmpeg(...args: string[]): void {
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
}

/**
 * Put the run's media in a directory of their own: the fixtures copied in,
 * the rest drawn.
 *
 * Every file carries a mark of this run, so its bytes are ones the studio has
 * not stored before. An upload of bytes already stored is answered with the
 * row that holds them, media numbers and all, so a run that met a fault while
 * those numbers were read would hand its gaps to every run after it.
 * @returns The directory.
 */
function prepareMedia(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mini-tools-real-'));
  const run = Date.now();
  const mark = ['-metadata', `comment=mini-tools-real-run ${String(run)}`];
  const colour = (run % 0xffffff).toString(16).padStart(6, '0');
  ffmpeg(
    '-i', join(FIXTURES, 'portrait.jpg'),
    '-vf', `drawbox=x=0:y=0:w=1:h=1:color=0x${colour}:thickness=fill`, '-q:v', '3', join(dir, 'portrait.jpg'),
  );
  // The talking head bills at least 4 s of sound; 3.9 keeps a cut on an mp3 frame under it.
  ffmpeg('-i', join(FIXTURES, 'speech.mp3'), '-t', '3.9', '-c', 'copy', ...mark, join(dir, 'speech.mp3'));
  // Motion and animate bill at least 3 s; re-encoded, since a copied cut ends on a later keyframe.
  ffmpeg(
    '-i', join(FIXTURES, 'driving.mp4'), '-t', '3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', ...mark, join(dir, 'driving.mp4'),
  );
  const pattern = (size: string, seconds: number): string[] => [
    '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=25:duration=${String(seconds)}`,
  ];
  const tone = (seconds: number): string[] => [
    '-f', 'lavfi', '-i', `sine=frequency=330:duration=${String(seconds)}`,
  ];
  const mp4 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', ...mark];
  ffmpeg(
    '-i', join(dir, 'speech.mp3'), ...tone(8),
    '-filter_complex', 'amix=inputs=2:duration=longest', ...mark, join(dir, 'song.mp3'),
  );
  ffmpeg(...pattern('1280x720', 8), ...tone(8), ...mp4, join(dir, 'short720.mp4'));
  ffmpeg(...pattern('1280x720', 2), ...tone(2), ...mp4, join(dir, 'brief720.mp4'));
  ffmpeg(...pattern('640x360', 3), ...tone(3), ...mp4, join(dir, 'low360.mp4'));
  ffmpeg(...pattern('1280x720', 5), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', ...mark, join(dir, 'silent.mp4'));
  ffmpeg(
    ...pattern('1440x864', 6), ...tone(6),
    '-vf', 'crop=1280:720:x=\'80+60*sin(t*9)\':y=\'72+50*cos(t*11)\'',
    ...mp4, join(dir, 'shaky.mp4'),
  );
  // A low bitrate keeps the minute of 1080p at about 7 MB, so its upload and read-back stay inside the poll.
  ffmpeg(...pattern('1920x1080', 60), ...tone(60), '-crf', '40', ...mp4, join(dir, 'long1080.mp4'));
  return dir;
}

test.use({ actionTimeout: 20_000 });
test.setTimeout(45 * 60_000);

/** One node as the document holds it. */
interface DocNode {
  id: string;
  type: string;
  content: string;
  name: string;
}

/** One run: the tool, its source and what it is handed. */
interface Run {
  label: string;
  tool: string;
  source: string;
  slots?: Record<string, string>;
  prompt?: string;
  /** Options clicked before Run, by test id. */
  clicks?: string[];
  /** Switches turned off before Run, by test id. */
  off?: string[];
  /** Sliders moved by key before Run. */
  keys?: { slider: string; key: string; times: number }[];
  /** Result nodes the run builds. */
  outputs: number;
  /** Set when the run must fail instead, with the task row's cause. */
  fails?: string;
}

let page: Page;
let projectId = '';
let spaceId = '';
/** Uploaded source nodes by file name. */
const sources = new Map<string, string>();
/** Result node ids by run label. */
const results = new Map<string, string[]>();

/**
 * The canvas document's nodes.
 * @returns Every node, with its content.
 */
async function documentNodes(): Promise<DocNode[]> {
  const at = await liveModuleUrl(page, CANVAS_SPACE);
  return page.evaluate(
    async ([pid, sid, url]: [string, string, string]) => {
      const canvas = (await import(/* @vite-ignore */ url)) as {
        readCanvasGraph: (p: string, s: string) => {
          nodes: { id: string; type: string; data?: { content?: string; name?: string } }[];
        };
      };
      return canvas.readCanvasGraph(pid, sid).nodes.map((n) => ({
        id: n.id,
        type: n.type,
        content: n.data?.content ?? '',
        name: n.data?.name ?? '',
      }));
    },
    [projectId, spaceId, at] as [string, string, string],
  );
}

/**
 * Upload one file and wait for its node to hold a stored URL.
 * @param file - The file name in the media directory.
 * @returns The node id.
 */
async function upload(file: string): Promise<string> {
  const before = new Set((await documentNodes()).map((n) => n.id));
  const mimeType = file.endsWith('.jpg')
    ? 'image/jpeg'
    : file.endsWith('.mp3')
      ? 'audio/mpeg'
      : 'video/mp4';
  await page
    .locator('input[data-testid="canvas-upload-input"][multiple]')
    .setInputFiles([{ name: file, mimeType, buffer: readFileSync(join(MEDIA, file)) }]);
  let id = '';
  await expect
    .poll(
      async () => {
        const made = (await documentNodes()).find((n) => !before.has(n.id) && /^https?:\/\//.test(n.content));
        id = made?.id ?? '';
        return id;
      },
      { timeout: 5 * 60_000, intervals: [2_000] },
    )
    .not.toBe('');
  // Every upload lands where the last one did; the sources line up in one row.
  await moveNode(id, { x: sources.size * 450, y: 0 });
  return id;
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
 * Open a tool from a node's Tools submenu.
 * @param nodeId - The source node.
 * @param tool - The tool id.
 */
async function openTool(nodeId: string, tool: string): Promise<void> {
  const node = visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`);
  await expect(node).toBeVisible();
  await node.click({ button: 'right' });
  await page.getByTestId('node-menu-tools').hover();
  await page.getByTestId(`node-menu-tool-${tool}`).click();
  await expect(page.getByRole('menu')).toHaveCount(0, { timeout: 5_000 });
  await expect(page.getByTestId('mini-tool-panel-title')).toBeVisible();
}

/**
 * Start one run from its panel and record the nodes it built.
 * @param run - The run.
 */
async function start(run: Run): Promise<void> {
  await openTool(sources.get(run.source)!, run.tool);
  for (const [slot, file] of Object.entries(run.slots ?? {})) {
    await page.getByTestId(`mini-tool-slot-${run.tool}-${slot}`).click();
    await visibleSpace(page).locator(`.react-flow__node[data-id="${sources.get(file)!}"]`).click();
  }
  if (run.prompt !== undefined) await page.getByTestId('mini-tool-prompt').fill(run.prompt);
  for (const id of run.clicks ?? []) await page.getByTestId(id).click();
  for (const id of run.off ?? []) {
    const toggle = page.getByTestId(id);
    if ((await toggle.getAttribute('data-state')) === 'checked') await toggle.click();
    await expect(toggle).toHaveAttribute('data-state', 'unchecked');
  }
  for (const keys of run.keys ?? []) {
    const thumb = page.getByTestId(keys.slider).getByRole('slider');
    for (let i = 0; i < keys.times; i += 1) await thumb.press(keys.key);
  }
  const before = new Set((await documentNodes()).map((n) => n.id));
  // A container video tool holds Run until its source's presentation is prepared (inner#2261).
  await expect(page.getByTestId('mini-tool-run')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 10 * 60_000 });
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
    .toBe(run.outputs);
  results.set(run.label, made);
  // Results open beside their source, over the next one in the row; they are
  // read from the document, so they move off below, out of the way.
  for (const [i, id] of made.entries()) await moveNode(id, { x: results.size * 450, y: 3000 + i * 500 });
  await page.keyboard.press('Escape');
}

/**
 * A stored URL's streams, read by ffprobe.
 * @param url - The URL.
 * @returns ffprobe's JSON.
 */
function probe(url: string): {
  streams: { codec_type: string; codec_name: string; color_transfer?: string; color_primaries?: string; pix_fmt?: string }[];
  format: { duration?: string };
} {
  return JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', url], {
      encoding: 'utf8',
    }),
  ) as ReturnType<typeof probe>;
}

/**
 * Mean frame-to-frame motion vidstab measures in a clip, in pixels.
 * @param url - The clip.
 * @returns The mean absolute shift of its local motions.
 */
function jitter(url: string): number {
  const trf = join(MEDIA, `jitter-${String(Math.abs(url.length))}-${String(results.size)}.trf`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', url, '-vf', `vidstabdetect=result=${trf}`, '-f', 'null', '-']);
  const shifts = [...readFileSync(trf, 'utf8').matchAll(/\(LM (-?\d+) (-?\d+)/g)].map(
    (m) => Math.abs(Number(m[1])) + Math.abs(Number(m[2])),
  );
  return shifts.reduce((a, b) => a + b, 0) / Math.max(1, shifts.length);
}

const RUNS: Run[] = [
  { label: 'remove background', tool: 'image.remove-bg', source: 'portrait.jpg', outputs: 1 },
  { label: 'upscale image', tool: 'image.upscale', source: 'portrait.jpg', clicks: ['mini-tool-size-target_megapixels-2K'], outputs: 1 },
  { label: 'upscale video', tool: 'video.upscale', source: 'low360.mp4', clicks: ['generate-param-target_resolution-option-720p'], outputs: 1 },
  { label: 'interpolate', tool: 'video.interpolate', source: 'brief720.mp4', outputs: 1 },
  {
    label: 'extend video', tool: 'video.extend', source: 'brief720.mp4', prompt: 'The pattern keeps scrolling',
    clicks: ['generate-param-resolution-option-480p'], off: ['generate-param-generate_audio-toggle'],
    keys: [{ slider: 'generate-param-duration-slider', key: 'Home', times: 1 }], outputs: 1,
  },
  {
    label: 'edit video', tool: 'video.edit', source: 'brief720.mp4', prompt: 'Make the colours warmer',
    clicks: ['generate-param-resolution-option-480p'], off: ['generate-param-generate_audio-toggle'],
    keys: [{ slider: 'generate-param-duration-slider', key: 'Home', times: 1 }], outputs: 1,
  },
  {
    label: 'motion transfer', tool: 'video.motion', source: 'driving.mp4', slots: { character: 'portrait.jpg' }, prompt: 'A man dancing',
    clicks: ['generate-param-resolution-option-480p'], outputs: 1,
  },
  { label: 'animate', tool: 'video.animate', source: 'driving.mp4', slots: { character: 'portrait.jpg' }, prompt: 'A man in a plain room', outputs: 1 },
  { label: 'separate vocals', tool: 'audio.separate', source: 'song.mp3', outputs: 2 },
  { label: 'crop video', tool: 'video.crop', source: 'short720.mp4', outputs: 1 },
  { label: 'speed', tool: 'video.speed', source: 'short720.mp4', outputs: 1 },
  { label: 'cut', tool: 'video.cut', source: 'short720.mp4', outputs: 1 },
  { label: 'adjust', tool: 'video.adjust', source: 'short720.mp4', keys: [{ slider: 'mini-tool-adjust-exposure-slider', key: 'ArrowRight', times: 10 }], outputs: 1 },
  { label: 'denoise', tool: 'video.audio-denoise', source: 'short720.mp4', outputs: 1 },
  { label: 'stabilize', tool: 'video.stabilize', source: 'shaky.mp4', outputs: 1 },
  { label: 'hdr', tool: 'video.hdr', source: 'short720.mp4', outputs: 1 },
  // Four steps of 0.25 from the default 1× play the minute at 2×, so the result runs about 30 s.
  {
    label: 'speed a minute of 1080p', tool: 'video.speed', source: 'long1080.mp4',
    keys: [{ slider: 'mini-tool-param-rate-slider', key: 'ArrowRight', times: 4 }], outputs: 1,
  },
  { label: 'denoise a silent video', tool: 'video.audio-denoise', source: 'silent.mp4', outputs: 1, fails: 'no_audio_track' },
];

test.beforeAll(async ({ browser }) => {
  MEDIA = prepareMedia();
  page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
  await openSmokeProject(page);
  projectId = smokeProjectId();
  spaceId = await createSpace(page, 'canvas', `mini-tools-real-${String(process.pid)}`);
});

test.afterAll(async () => {
  if (spaceId !== '') await deleteSpace(page, spaceId);
  if (MEDIA !== '') rmSync(MEDIA, { recursive: true, force: true });
});

test('every tool runs to a result, and the silent denoise fails as such @needs-model @needs-ingest @needs-ffmpeg @needs-internet', async () => {
  // The sources upload here, under this case's budget: through the local
  // ingest Worker each part crosses to R2, which outlasts a hook's budget.
  for (const file of [
    'speech.mp3', 'portrait.jpg', 'driving.mp4', 'song.mp3', 'short720.mp4', 'brief720.mp4', 'low360.mp4',
    'silent.mp4', 'shaky.mp4', 'long1080.mp4',
  ]) {
    sources.set(file, await upload(file));
  }
  for (const run of RUNS) {
    // The panel of the run before may have zoomed in on its source, which takes the other sources out of the view.
    await page.getByRole('button', { name: 'Fit to viewport' }).click();
    await start(run);
  }

  const pending = new Set(RUNS.filter((run) => run.fails === undefined).map((run) => run.label));
  await expect
    .poll(
      async () => {
        const nodes = new Map((await documentNodes()).map((n) => [n.id, n]));
        for (const label of pending) {
          const ids = results.get(label)!;
          if (ids.every((id) => /^https?:\/\//.test(nodes.get(id)?.content ?? ''))) pending.delete(label);
        }
        return [...pending];
      },
      { timeout: 40 * 60_000, intervals: [15_000] },
    )
    .toEqual([]);

  const nodes = new Map((await documentNodes()).map((n) => [n.id, n]));
  const out = (label: string): string => nodes.get(results.get(label)![0])!.content;

  // A12: what each container tool made is what its name says.
  const hdr = probe(out('hdr')).streams.find((s) => s.codec_type === 'video')!;
  expect(hdr.color_primaries).toBe('bt2020');
  expect(['smpte2084', 'arib-std-b67']).toContain(hdr.color_transfer);
  expect(hdr.pix_fmt).toContain('10le');
  expect(jitter(out('stabilize'))).toBeLessThan(jitter(nodes.get(sources.get('shaky.mp4')!)!.content));
  expect(Number(probe(out('cut')).format.duration)).toBeGreaterThan(7);
  expect(probe(out('denoise')).streams.map((s) => s.codec_type)).toContain('audio');
  expect(Number(probe(out('speed a minute of 1080p')).format.duration)).toBeLessThan(40);
  // Two result nodes for the two stems.
  expect(results.get('separate vocals')).toHaveLength(2);
});
