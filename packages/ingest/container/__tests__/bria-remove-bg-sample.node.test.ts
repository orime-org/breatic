// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A real Bria background-removal result is presented as a transparent video (inner#1306 execution design §12.7 容器测试 row,
 * §12.4 暂存后统一登记 row; frames-split design §3.5 alpha-packed, §5.1 step 2, §5.3 remove-bg row).
 *
 * The remove-bg output is registered as a new original and presented by the existing presentation preparation: the probe
 * classifies its alpha, the playback chunks are written `alpha: "packed"` and their stitch reports the packed geometry from
 * which the presentation object publishes `playback.kind: "alpha-packed"` (RD02 in `src/__tests__/video-presentation-prepare
 * .test.ts` covers that last step). The sample is the WebM the §12.7 real-request check received from
 * `bria-fibo-video-background-remover` (VP9 with alpha, `alpha_mode=1`), committed beside its provenance; no FFmpeg
 * encoder here writes exactly what that model writes.
 */
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as runOwner from '@ingest/container/presentation-run.js';
import { presentationProbeAnswerSchema, presentationRunRequestSchema, type PresentationProbeAnswerParsed } from '@ingest/presentation-run-contract.js';
import { classifyVideoAlpha } from '@ingest/video-alpha-classification.js';
import { packedCarrierWidth } from '@shared/mini-tools/video-encode-plan.js';
import { gridOf, produce, run, runJob, stubContainerFetch } from './helpers/frame-grid-harness.js';

type Planned = Extract<PresentationProbeAnswerParsed, { kind: 'planned' }>;

/** The committed Bria remove-bg output; its provenance file says which request returned it. */
const SAMPLE = fileURLToPath(new URL('./fixtures/presentation/bria-remove-bg.webm', import.meta.url));
const SOURCE = '10000000-0000-4000-8000-000000000001';
const CHUNK = '10000000-0000-4000-8000-0000000000c0';
const SOURCE_URL = 'http://source.test/bria-remove-bg.webm';
const SOURCE_RATES = {
  sdr_8bit: 910e6, sdr_10bit: 810e6, sdr_12bit: 690e6, sdr_alpha_layer: 600e6, sdr_prores: 820e6, sdr_dnx: 735e6, sdr_av1_8bit: 740e6, sdr_av1_10bit: 570e6,
  sdr_av1_12bit: 610e6, sdr_jpeg2000: 25e6, sdr_ffv1: 75e6, sdr_png: 340e6, sdr_other: 1080e6,
};
const EDIT_TIERS = { edit_h264_intra_8bit_420: 1500e6, edit_h264_intra_10bit_420: 1200e6, edit_h264_intra_8bit_444: 1100e6, edit_h264_intra_10bit_444: 900e6, edit_prores: 950e6 };
const ENCODING = {
  chunkShare: 0.5, maxParallelChunks: 8,
  encoder: { startSeconds: 3, encodePixelsPerSecond: 248e6, tonemapPixelsPerSecond: 1170e6, decodeConvertPixelsPerSecond: { ...SOURCE_RATES, ...EDIT_TIERS },
    editEncodePixelsPerSecond: EDIT_TIERS, aacEncodeSecondsPerSecond: 100 },
  edit: { crf: 15, preset: 'medium', proresProfile: '4444', bytesPerPixel: 0.5, maxEditBytes: 10_000_000_000 },
  carrier: { maxShortSide: 1080, color: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', range: 'tv' } },
};
const LIMITS = { maxSourceBytes: 1073741824, maxPackedBytes: 1073741824, crf: 18, preset: 'medium', probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 };
const PROBE = { sampleFrames: 1, singleFrameDurationMs: 5000, maxFps: 120 };
const TARGET = { displayRect: null, colorMatrix: 'bt709', toneMap: 'none', crf: 18, preset: 'medium' };
/** The packed carrier's colour plane width in these cases; its height keeps the sample's display aspect. */
const PLANE_WIDTH = 160;

let dir: string | undefined;
let probedAnswer: Planned | undefined;

beforeAll(async () => {
  try { await access(SAMPLE); } catch {
    throw new Error(`Missing fixture ${SAMPLE}: commit the WebM the §12.7 real-request check received from bria-fibo-video-background-remover, with its provenance file`);
  }
  dir = await mkdtemp(join(tmpdir(), 'bria-remove-bg-sample-'));
}, 120_000);
afterAll(async () => { if (dir !== undefined) await rm(dir, { recursive: true, force: true }); });

describe('the stored Bria result is confirmed transparent (§12.7; frames-split §5.1 step 2)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== SOURCE_URL) return new Response('missing', { status: 404 });
      const bytes = await readFile(SAMPLE);
      return new Response(bytes, { headers: { 'content-length': String(bytes.byteLength) } });
    }));
  });

  it('BR01 classifyVideoAlpha reads the sample\'s own stream facts as confirmed_alpha: VP9 in WebM with alpha_mode 1', async () => {
    const probe = JSON.parse((await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', SAMPLE])).stdout) as { streams: Record<string, unknown>[]; format: Record<string, unknown> };
    const pixelFormats = JSON.parse((await run('ffprobe', ['-v', 'error', '-show_pixel_formats', '-of', 'json'], { maxBuffer: 1 << 24 })).stdout) as unknown;
    const videoStreams = probe.streams.filter(stream => stream.codec_type === 'video');
    expect(videoStreams).toHaveLength(1);
    const tags = Object.fromEntries(Object.entries((videoStreams[0]!.tags ?? {}) as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value]));
    expect([videoStreams[0]!.codec_name, tags.alpha_mode], 'the sample is what Bria returns for a transparent background').toEqual(['vp9', '1']);
    expect(classifyVideoAlpha(probe, pixelFormats)).toBe('confirmed_alpha');
  });

  it('BR02 the presentation probe plans it as a transparent source read through the alpha-layer decode', async () => {
    const body = presentationRunRequestSchema.parse({
      action: 'probe', jobId: 'video-presentation-bria', sourceFingerprint: createHash('sha256').update(await readFile(SAMPLE)).digest('hex'), deadlineAt: Date.now() + 3_600_000,
      sourceURL: SOURCE_URL, limits: LIMITS, encoding: ENCODING, probe: PROBE,
    });
    const answer = presentationProbeAnswerSchema.parse(await runOwner.runPresentationProbe(body));
    expect(answer.kind, JSON.stringify(answer)).toBe('planned');
    probedAnswer = answer as Planned;
    expect(probedAnswer.source).toMatchObject({ alpha: true, sourceDecodeKey: 'sdr_alpha_layer' });
  });
});

describe('the Bria result is prepared as an alpha-packed carrier (§12.7; frames-split §3.5)', () => {
  beforeEach(() => { stubContainerFetch(); });

  it('BR03 its packed playback chunk keeps the transparency and its stitch reports the packed geometry the presentation publishes as alpha-packed', async () => {
    expect(probedAnswer?.kind, 'BR02 planned the sample').toBe('planned');
    const planned = probedAnswer!;
    const facts = await gridOf(SAMPLE, planned.plan.grid.fps, false);
    const display = planned.plan.display;
    const planeHeight = 2 * Math.round((PLANE_WIDTH * display.height) / display.width / 2);
    const target = { ...TARGET, width: packedCarrierWidth(PLANE_WIDTH), height: planeHeight, alpha: 'packed' };
    const frames = { start: 0, end: facts.grid.realFrameCount };
    const [chunk] = await produce({ [SOURCE]: SAMPLE }, [{ recipe: { kind: 'chunk_encode', inputId: SOURCE, grid: facts.grid, source: facts.source, frames, target }, contentType: 'video/mp4' }]);
    const chunkFile = join(dir!, 'bria-chunk.mp4');
    await writeFile(chunkFile, chunk!);
    // The alpha plane, right of the gap, stored as grey: a removed background is transparent (limited-range luma 16), the
    // subject opaque (235); a frame whose whole alpha plane averaged opaque would mean the alpha was lost.
    const alphaX = packedCarrierWidth(PLANE_WIDTH) - PLANE_WIDTH;
    const { stdout } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', chunkFile, '-fps_mode', 'passthrough',
      '-vf', `extractplanes=y,crop=${PLANE_WIDTH}:${planeHeight}:${alphaX}:0`, '-f', 'rawvideo', '-'], { encoding: 'buffer', maxBuffer: 1 << 28 });
    const plane = PLANE_WIDTH * planeHeight;
    const bytes = stdout as unknown as Buffer;
    const means = Array.from({ length: bytes.length / plane }, (_unused, at) => bytes.subarray(at * plane, (at + 1) * plane).reduce((sum, value) => sum + value, 0) / plane);
    expect(means).toHaveLength(frames.end);
    expect(Math.min(...means), `alpha plane means ${means.slice(0, 5).map(Math.round).join(',')}`).toBeLessThan(200);

    const { report } = await runJob({ [SOURCE]: SAMPLE, [CHUNK]: chunkFile }, [{
      recipe: { kind: 'stitch', inputId: SOURCE, grid: facts.grid, target, chunks: [{ inputId: CHUNK, frames }], audio: false }, contentType: 'video/mp4',
    }]);
    expect(report.ok, JSON.stringify(report)).toBe(true);
    expect(report.outputs).toHaveLength(1);
    expect(report.outputs![0]!.packing).toEqual({ packedWidth: packedCarrierWidth(PLANE_WIDTH), packedHeight: planeHeight,
      colorRect: { x: 0, y: 0, width: PLANE_WIDTH, height: planeHeight }, alphaRect: { x: alphaX, y: 0, width: PLANE_WIDTH, height: planeHeight } });
  }, 120_000);
});
