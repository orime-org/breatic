// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The edit stitch reads its chunks from storage instead of downloading them
 * (inner#2181 design 4.7.5, DD H12; test spec SC-02, SC-03, SC-04, SC-06,
 * SC-07). Real FFmpeg, run through `runPlanJob` with every input served over
 * HTTP the way the Worker or a presigned object store address serves it.
 *
 * H12 measured it on a 30-second 720p source cut into three 10-second chunks.
 * These cases keep three chunks but use the 640x360, 6-second source the
 * other edit-stitch cases use (`edit-stitch-disk.node.test.ts`): a 720p
 * ProRes 4444 edit file of 30 seconds is several hundred megabytes, all of it
 * held in this process's memory by the stand-in store.
 *
 * What is compared, as H12 did:
 * - SC-03, SC-04: the stitched file is byte-identical (MD5 of the file and of
 *   `-f framemd5`) to the same concat run over the chunks as local files, the
 *   arguments `stitchEdit` writes (`presentation-recipes.ts`), and has every
 *   grid frame.
 * - SC-06: each chunk is read about once: at least its size and less than one
 *   and a half times it (a ProRes chunk with its index at the end was read
 *   about twice). The codec-header check before the concat reads a chunk's
 *   header again, so the bound is not exact equality.
 * - SC-07: while the stitch runs and after it ends, the run directory holds no
 *   chunk file: only the concat list and the progress file.
 * - SC-02: the concat list names each chunk by its read address
 *   (`file 'http://…'`), and the concat command still carries
 *   `-protocol_whitelist file,http,tcp`, `-c:v copy` and
 *   `+frag_keyframe+empty_moov`.
 */
import type * as childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import type * as os from 'node:os';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { editMuxer } from '@ingest/container/edit-command.js';
import { gridOf, produce, run, stubContainerFetch, type GridFacts } from './helpers/frame-grid-harness.js';

const box = vi.hoisted(() => ({ root: undefined as string | undefined, spawned: [] as string[][] }));
vi.mock('node:os', async (original) => {
  const actual = await original<typeof os>();
  return { ...actual, tmpdir: () => box.root ?? actual.tmpdir() };
});
vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof childProcess>();
  return {
    ...actual,
    spawn: ((command: string, args: readonly string[], options: childProcess.SpawnOptions) => {
      box.spawned.push([command, ...args]);
      return actual.spawn(command, args, options);
    }) as typeof actual.spawn,
  };
});

const SOURCE = '10000000-0000-4000-8000-000000000001';
const CHUNKS = ['10000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000004'];
const COLOR = { matrix: 'bt709', transfer: null, primaries: null, range: 'tv', chromaLocation: 'left' };
const TIERS = [
  { row: 'SC-03', profile: 'edit_h264_intra_8bit_420', contentType: 'video/mp4', encode: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709'], ext: 'mp4' },
  { row: 'SC-04', profile: 'edit_prores', contentType: 'video/quicktime', encode: ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-colorspace', 'bt709'], ext: 'mov' },
] as const;
/** The arguments every planned FFmpeg command starts with (`presentation-recipes.ts` `HEAD`). */
const HEAD = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,http,tcp'];
/** The files design 4.7.5 lets the run directory hold during a stitch. */
const RECORDS = new Set(['stitch.txt', 'stitch-progress.txt']);

let dir: string;
const sources = new Map<string, { path: string; facts: GridFacts }>();

beforeAll(async () => {
  dir = await mkdtemp(join((await vi.importActual<typeof os>('node:os')).tmpdir(), 'edit-stitch-chunk-reads-'));
  for (const tier of TIERS) {
    const path = join(dir, `source-${tier.profile}.${tier.ext}`);
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=6', ...tier.encode, path]);
    sources.set(tier.profile, { path, facts: await gridOf(path, { numerator: 30, denominator: 1 }) });
  }
}, 120_000);
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
beforeEach(() => { stubContainerFetch(); box.spawned.length = 0; });

/**
 * Every file under a directory, by name and content.
 * @param root - The directory.
 * @returns Name to path.
 */
async function filesUnder(root: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) found.set(entry.name, join(entry.parentPath, entry.name));
  }
  return found;
}

/**
 * A file's MD5.
 * @param bytes - Its bytes.
 * @returns The hex digest.
 */
function md5(bytes: Uint8Array): string {
  return createHash('md5').update(bytes).digest('hex');
}

/**
 * The per-frame MD5 listing of a file's video.
 * @param path - The file.
 * @returns FFmpeg's `framemd5` output.
 */
async function frameMd5(path: string): Promise<string> {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', path, '-map', '0:v:0', '-f', 'framemd5', '-'], { maxBuffer: 1 << 26 });
  return stdout;
}

describe('the edit stitch reads its chunks from storage (design 4.7.5, H12)', () => {
  it.each(TIERS)('$row $profile: byte-identical to the local-file stitch, each chunk read once, no chunk file on disk, the list naming read addresses', async (tier) => {
    const { path, facts } = sources.get(tier.profile)!;
    const end = facts.grid.frameCount;
    const bounds = [0, 60, 120, end];
    const edit = (start: number, stop: number): Record<string, unknown> => ({
      kind: 'edit_encode', inputId: SOURCE, grid: facts.grid, source: facts.source, frames: { start, end: stop },
      edit: { profile: tier.profile, crf: 15, preset: 'ultrafast' }, color: COLOR, toneMap: 'none',
    });
    const encoded = await produce({ [SOURCE]: path }, CHUNKS.map((_, at) => ({ recipe: edit(bounds[at]!, bounds[at + 1]!), contentType: tier.contentType })));
    const parts = CHUNKS.map((_, at) => join(dir, `${tier.profile}-${at}.${tier.ext}`));
    for (const [at, part] of parts.entries()) await writeFile(part, encoded[at]!);

    // The control: the same concat over the chunks as local files.
    const list = join(dir, `${tier.profile}-local.txt`);
    await writeFile(list, parts.map((part, at) => `file '${part}'\nduration ${(((bounds[at + 1]! - bounds[at]!) * facts.grid.fps.denominator) / facts.grid.fps.numerator).toFixed(9)}\n`).join(''));
    const control = (await run('ffmpeg', [...HEAD, '-f', 'concat', '-safe', '0', '-i', list, '-map', '0:v:0', '-c:v', 'copy', '-an', ...editMuxer(tier.profile), 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 1 << 30 })).stdout as unknown as Buffer;

    const root = await mkdtemp(join(dir, 'run-root-'));
    const read = new Map<string, number>(CHUNKS.map((id) => [id, 0]));
    let during: Map<string, string> | undefined;
    let listed: string | undefined;
    const store = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (init?.method === 'PUT' && init.body instanceof ReadableStream) {
        // Look at the run directory while the stitched file is on its way to the upload.
        const watched = (init.body as ReadableStream<Uint8Array>).pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          async transform(chunk, controller) {
            if (during === undefined) {
              during = await filesUnder(root);
              const named = during.get('stitch.txt');
              listed = named === undefined ? undefined : await readFile(named, 'utf8');
            }
            controller.enqueue(chunk);
          },
        }));
        return store(input, { ...init, body: watched });
      }
      const answer = await store(input, init);
      const chunk = CHUNKS.find((id) => url.endsWith(`/${id}`));
      if (chunk === undefined || answer.body === null) return answer;
      const counted = answer.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(bytes, controller) { read.set(chunk, read.get(chunk)! + bytes.byteLength); controller.enqueue(bytes); },
      }));
      return new Response(counted, { status: answer.status, headers: answer.headers });
    });
    box.root = root;
    let stitched: Uint8Array | undefined;
    try {
      [stitched] = await produce(Object.fromEntries(CHUNKS.map((id, at) => [id, parts[at]!])), [{
        recipe: { kind: 'stitch', chunks: CHUNKS.map((inputId, at) => ({ inputId, frames: { start: bounds[at]!, end: bounds[at + 1]! } })), grid: facts.grid,
          edit: { profile: tier.profile } },
        contentType: tier.contentType,
      }]);
    } finally { box.root = undefined; }

    // SC-03, SC-04: the same file as the local-file stitch, with every grid frame.
    const file = join(dir, `${tier.profile}-edit.${tier.ext}`);
    const controlFile = join(dir, `${tier.profile}-control.${tier.ext}`);
    await writeFile(file, stitched!);
    await writeFile(controlFile, control);
    expect(md5(stitched!), 'the stitched file is byte-identical to the local-file stitch').toBe(md5(control));
    expect(await frameMd5(file)).toBe(await frameMd5(controlFile));
    const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file]);
    expect(Number(stdout.trim()), 'every grid frame').toBe(end);

    // SC-06: each chunk read about once.
    for (const [at, id] of CHUNKS.entries()) {
      const size = encoded[at]!.byteLength;
      expect(read.get(id), `chunk ${at} read at least once`).toBeGreaterThanOrEqual(size);
      expect(read.get(id), `chunk ${at} read once, not about twice`).toBeLessThan(size * 1.5);
    }

    // SC-07: no chunk file in the run directory, during the stitch or after it.
    expect(during, 'the run directory was looked at while the stitch ran').toBeDefined();
    expect([...during!.keys()].filter((name) => !RECORDS.has(name)), 'only the concat list and the progress file').toEqual([]);
    expect([...(await filesUnder(root)).keys()].filter((name) => !RECORDS.has(name)), 'nothing else is left behind').toEqual([]);

    // SC-02: the list names read addresses, and the concat command is today's.
    expect(listed, 'the concat list').toBeDefined();
    const named = [...listed!.matchAll(/^file '([^']*)'$/gmu)].map((match) => match[1]!);
    expect(named).toHaveLength(CHUNKS.length);
    for (const address of named) expect(address, basename(address)).toMatch(/^http:\/\//u);
    const concat = box.spawned.find((args) => args[0] === 'ffmpeg' && args.includes('concat'));
    expect(concat, 'the concat command').toBeDefined();
    expect(concat!.join(' ')).toContain('-protocol_whitelist file,http,tcp');
    expect(concat!.join(' ')).toContain('-c:v copy');
    expect(concat!.join(' ')).toContain('+frag_keyframe+empty_moov');
  }, 240_000);
});
