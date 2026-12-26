// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Preparing a container video tool on a transparent source (inner#2261): transparency is the selected presentation
 * version's; the output format and the class the job runs on are frozen into its params; a transparent run is held to
 * its estimate, refused past one job's share, and a transparent HDR result past the single-video cap is refused before
 * any row opens; a source whose transparent playback was too large to pack is refused.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";

/** A presentation version as far as admission reads it. */
interface FakeVersion {
  playback: { kind: "native" | "alpha-packed" };
  display: { width: number; height: number; fps: { numerator: number; denominator: number }; frameCount: number; realFrameCount: number; leadFrames: number };
  toolSource: { sourceDecodeKey: string; videoFrames?: number };
  plan: { color: { toneMap: "none" | "sdr-bt709" } };
}

const h = vi.hoisted(() => ({
  assets: new Map<string, { kind: string; sizeBytes: number; mimeType: string; width: number | null; height: number | null; durationSeconds: number | null; contentHash: string }>(),
  versions: new Map<string, unknown>(),
  failures: new Map<string, string | null>(),
  selected: vi.fn(),
  presentationRead: vi.fn(),
}));

const CONFIG = {
  report_grace_ms: 10_000,
  prices: { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 },
  classes: {
    MiniToolContainerStd1: { instance_type: "standard-1", vcpu: 0.5, memory_gib: 4, disk_gb: 8 },
    MiniToolContainerStd4: { instance_type: "standard-4", vcpu: 4, memory_gib: 12, disk_gb: 20 },
  },
  ops: {
    cut: { container_class: "MiniToolContainerStd1", precheck_seconds: 300 },
    crop: { container_class: "MiniToolContainerStd1", precheck_seconds: 300 },
    speed: { container_class: "MiniToolContainerStd1", precheck_seconds: 300 },
    adjust: { container_class: "MiniToolContainerStd1", precheck_seconds: 300 },
    stabilize: { container_class: "MiniToolContainerStd1", precheck_seconds: 300 },
    audio_denoise: { container_class: "MiniToolContainerStd1", precheck_seconds: 300 },
    hdr: { container_class: "MiniToolContainerStd4", precheck_seconds: 600 },
    join: { container_class: "MiniToolContainerStd4", precheck_seconds: 600 },
  },
  join_max_clips: 20,
  presentation: { policy_version: 1, max_fps: 120, crf: 18 },
  encoding: {
    chunk_share: 0.5,
    encoder: {
      container_class: "MiniToolContainerStd4",
      start_seconds: 3,
      encode_pixels_per_second: 248_000_000,
      vp9_alpha_encode_pixels_per_second: 9_000_000,
      prores_4444_encode_pixels_per_second: 26_000_000,
      prores_alpha_bits_per_pixel: 8,
      tonemap_pixels_per_second: 420_000_000,
      decode_convert_pixels_per_second: { sdr_8bit: 910_000_000, sdr_prores: 820_000_000, sdr_other: 1_080_000_000, sdr_jpeg2000: 25_000_000 },
    },
  },
};

const BUCKET = "https://assets.example.com/";

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  env: { CREDIT_MULTIPLIER: 1, CLOUD_PROVIDER: "cloudflare" },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  getMiniToolsConfig: () => CONFIG,
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000 }),
  getStorageConfig: () => ({ upload: { max_upload_bytes: 2_147_483_648 } }),
  getStorageAdapter: async () => ({
    keyFromUrl: (url: string): string | null => (url.startsWith(BUCKET) ? url.slice(BUCKET.length) : null),
  }),
}));

vi.mock("@breatic/domain", async () => ({
  containerCostUsd: (await import("../../../../../domain/src/credit/container-cost.js")).containerCostUsd,
  creditsForUsd: (await import("../../../../../domain/src/credit/usage-cost.js")).creditsForUsd,
  MIN_TASK_CREDIT_COST: 5,
  estimateTaskCredits: vi.fn().mockResolvedValue(5),
  modelCatalog: { getModelCatalog: vi.fn().mockReturnValue({ image: [], video: [], audio: [], tts: [], three_d: [] }) },
  assetRepo: {
    findLiveByStorageKey: vi.fn(async (key: string) => {
      const asset = h.assets.get(key);
      return asset === undefined ? null : { storageKey: key, ...asset };
    }),
  },
  selectedToolInput: h.selected,
  presentsTransparent: (version: FakeVersion): boolean => version.playback.kind === "alpha-packed",
  readPresentation: h.presentationRead,
  shareSeconds: (config: typeof CONFIG): number => config.encoding.chunk_share * 7200,
}));

import { AppError } from "@breatic/core";
import { t } from "@breatic/shared";
import { miniToolById, type MiniToolRequest, type MiniToolSpec } from "@breatic/shared/mini-tools";

import { containerCostUsd } from "../../../../../domain/src/credit/container-cost.js";
import { creditsForUsd } from "../../../../../domain/src/credit/usage-cost.js";
import { prepareRun } from "@server/modules/mini-tool/mini-tool.service.js";

const REF = { toolInputId: "a".repeat(64), planSha256: "b".repeat(64) };

/**
 * A presentation version.
 * @param transparent - Whether its playback is alpha-packed.
 * @param seconds - Its length at 30 fps.
 * @param hdr - Whether its source is tone mapped.
 * @param frame - Its display size.
 * @param frame.width - Its width.
 * @param frame.height - Its height.
 * @returns The version.
 */
function version(transparent: boolean, seconds: number, hdr = false, frame = { width: 1920, height: 1080 }): FakeVersion {
  return {
    playback: { kind: transparent ? "alpha-packed" : "native" },
    display: { ...frame, fps: { numerator: 30, denominator: 1 }, frameCount: seconds * 30, realFrameCount: seconds * 30, leadFrames: 0 },
    toolSource: { sourceDecodeKey: "sdr_8bit" },
    plan: { color: { toneMap: hdr ? "sdr-bt709" : "none" } },
  };
}

/**
 * File a video and the presentation its ref names.
 * @param key - Its storage key.
 * @param options - Its type, length and presentation.
 * @param options.mimeType - The stored type.
 * @param options.seconds - Its length.
 * @param options.presented - Its selected version, or none.
 * @param options.failure - Its preparation's failure code when it has no version.
 * @param options.unsized - Whether its registered width and height are unknown.
 * @returns Its address.
 */
function stored(key: string, options: { mimeType?: string; seconds?: number | null; presented?: FakeVersion; failure?: string | null; unsized?: boolean } = {}): string {
  const seconds = options.seconds === undefined ? 10 : options.seconds;
  const side = (value: number): number | null => (options.unsized === true ? null : value);
  h.assets.set(key, { kind: "video", sizeBytes: 10_000_000, mimeType: options.mimeType ?? "video/webm", width: side(1920), height: side(1080), durationSeconds: seconds, contentHash: `${key}-hash` });
  if (options.presented !== undefined) h.versions.set(key, options.presented);
  h.failures.set(key, options.failure ?? null);
  return `${BUCKET}${key}`;
}

/**
 * A request for one tool.
 * @param id - The tool.
 * @param source - The source's address.
 * @param params - Its params.
 * @param refs - Whether the source carries its ref.
 * @param clips - A join's clips, each with or without its ref.
 * @returns The request.
 */
function request(id: string, source: string, params: Record<string, unknown>, refs = true, clips: { url: string; ref: boolean }[] = []): MiniToolRequest {
  return {
    tool: id,
    project_id: "11111111-1111-4111-8111-111111111111",
    space_id: "22222222-2222-4222-9222-222222222222",
    node_ids: ["33333333-3333-4333-8333-333333333333"],
    source: { url: source, ...(refs && { presentation_ref: REF }) },
    params,
    slots: id === "video.join" ? { clips: clips.map((clip) => ({ url: clip.url, ...(clip.ref && { presentation_ref: REF }) })) } : {},
  };
}

/**
 * The credits a run of so many seconds on a class is held to.
 * @param seconds - The seconds.
 * @param cls - The class.
 * @returns The credits.
 */
function held(seconds: number, cls: keyof typeof CONFIG.classes): number {
  return Math.max(creditsForUsd(containerCostUsd({ wallMs: seconds * 1000, cpuUsec: null }, CONFIG.classes[cls], CONFIG.prices), 1), 5);
}

/**
 * The error a preparation was refused with.
 * @param run - The preparation.
 * @returns The refusal.
 * @throws {Error} When it was not refused.
 */
async function refusal(run: Promise<unknown>): Promise<AppError> {
  const err = await run.then(() => { throw new Error("the run was prepared, not refused"); }, (e: unknown) => e);
  expect(err).toBeInstanceOf(AppError);
  return err as AppError;
}

const tool = (id: string): MiniToolSpec => miniToolById(id) as MiniToolSpec;

beforeEach(() => {
  h.assets.clear();
  h.versions.clear();
  h.failures.clear();
  h.selected.mockReset().mockImplementation(async (_ref: unknown, _binding: unknown, key: string) => h.versions.get(key));
  h.presentationRead.mockReset().mockImplementation(async (key: string) => ({ presentation: null, preparation: { failure: h.failures.get(key) ?? null } }));
});

describe("prepareRun — a container video tool on an opaque source", () => {
  it("leaves the params, the class and the hold as they are", async () => {
    const src = stored("v/a.mp4", { mimeType: "video/mp4", presented: version(false, 10) });
    const run = await prepareRun(tool("video.cut"), request("video.cut", src, { range: { start: 0, end: 5 } }));
    expect(run.params).toEqual({ range: { start: 0, end: 5 } });
    expect(run.credits).toBe(held(300, "MiniToolContainerStd1"));
  });

  // The adjust tone maps an HDR source before it adjusts, the same float conversion the HDR tool makes (inner#1615).
  it("runs an adjust of an HDR source on the HDR tool's class, held to its precheck", async () => {
    const src = stored("v/a.mp4", { mimeType: "video/mp4", presented: version(false, 10, true) });
    const run = await prepareRun(tool("video.adjust"), request("video.adjust", src, { value: {} }));
    expect(run.params).toEqual({ value: {}, container_class: "MiniToolContainerStd4" });
    expect(run.credits).toBe(held(600, "MiniToolContainerStd4"));
  });

  // Without a version nothing tells an HDR source from an SDR one.
  it.each(["edit_over_cap", "classification_unknown", "too_long"])("runs an adjust of a source unpresented for %s on the HDR tool's class", async (failure) => {
    const src = stored("v/a.mp4", { mimeType: "video/mp4", seconds: 200, failure });
    const run = await prepareRun(tool("video.adjust"), request("video.adjust", src, { value: {} }, false));
    expect(run.params).toEqual({ value: {}, container_class: "MiniToolContainerStd4" });
    expect(run.credits).toBe(held(600, "MiniToolContainerStd4"));
  });

  it("leaves an adjust of an SDR source, and a cut of an HDR one, on their own class", async () => {
    const sdr = stored("v/a.mp4", { mimeType: "video/mp4", presented: version(false, 10) });
    const hdr = stored("v/b.mp4", { mimeType: "video/mp4", presented: version(false, 10, true) });
    const runs = await Promise.all([
      prepareRun(tool("video.adjust"), request("video.adjust", sdr, { value: {} })),
      prepareRun(tool("video.cut"), request("video.cut", hdr, { range: { start: 0, end: 5 } })),
    ]);
    expect(runs.map((run) => run.params)).toEqual([{ value: {} }, { range: { start: 0, end: 5 } }]);
    expect(runs.map((run) => run.credits)).toEqual([held(300, "MiniToolContainerStd1"), held(300, "MiniToolContainerStd1")]);
  });
});

describe("prepareRun — a container video tool on a transparent source", () => {
  it("estimates the tone map of an adjust of a transparent HDR source", async () => {
    const src = stored("v/a.mov", { mimeType: "video/quicktime", seconds: 240, presented: version(true, 240, true) });
    const run = await prepareRun(tool("video.adjust"), request("video.adjust", src, { value: {} }));
    const seconds = 3 + 7200 * (2_073_600 / 910_000_000 + 2_073_600 / 420_000_000 + 2_073_600 / 9_000_000);
    expect(run.credits).toBeCloseTo(held(seconds, "MiniToolContainerStd4"), 9);
  });

  it("writes WebM on the encoder class and holds the larger of the precheck and the estimate", async () => {
    const src = stored("v/a.webm", { presented: version(true, 10) });
    const run = await prepareRun(tool("video.cut"), request("video.cut", src, { range: { start: 0, end: 5 } }));
    expect(run.params).toMatchObject({ output_format: "webm", container_class: "MiniToolContainerStd4", output_crf: 18 });
    expect(run.credits).toBe(held(300, "MiniToolContainerStd4"));
  });

  it("holds the estimate when it is longer than the precheck", async () => {
    const src = stored("v/a.webm", { presented: version(true, 120) });
    const run = await prepareRun(tool("video.speed"), request("video.speed", src, { rate: 1 }));
    // 3600 frames × (2,073,600 ÷ 910,000,000 + 2,073,600 ÷ 9,000,000) + 3 start seconds.
    const seconds = 3 + 3600 * (2_073_600 / 910_000_000 + 2_073_600 / 9_000_000);
    expect(run.credits).toBeCloseTo(held(seconds, "MiniToolContainerStd4"), 9);
  });

  it("writes ProRes MOV for HDR", async () => {
    const src = stored("v/a.webm", { presented: version(true, 10) });
    const run = await prepareRun(tool("video.hdr"), request("video.hdr", src, { transfer: "pq" }));
    expect(run.params).toMatchObject({ output_format: "mov", container_class: "MiniToolContainerStd4" });
  });

  it("refuses a transparent HDR result past the single-video cap", async () => {
    const src = stored("v/a.webm", { seconds: 60, presented: version(true, 60) });
    const err = await refusal(prepareRun(tool("video.hdr"), request("video.hdr", src, { transfer: "pq" })));
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe(t("server.mini_tool.hdrAlphaTooLong", { seconds: 34 }));
  });

  it("refuses a run whose encode would pass one job's share", async () => {
    const src = stored("v/a.webm", { seconds: 1200, presented: version(true, 1200) });
    const err = await refusal(prepareRun(tool("video.adjust"), request("video.adjust", src, { value: {} })));
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe(t("server.mini_tool.alphaRunTooLong"));
  });

  it("estimates a cut by its range, so a short piece of a long video runs", async () => {
    const src = stored("v/a.webm", { seconds: 1200, presented: version(true, 1200) });
    const run = await prepareRun(tool("video.cut"), request("video.cut", src, { range: { start: 0, end: 10 } }));
    expect(run.params).toMatchObject({ output_format: "webm" });
  });

  it("copies a WebM source through a crop that keeps the frame: the crop's own class, no estimate", async () => {
    const src = stored("v/a.webm", { seconds: 1200, presented: version(true, 1200) });
    const run = await prepareRun(tool("video.crop"), request("video.crop", src, { rect: null }));
    expect(run.params).toMatchObject({ output_format: "webm", container_class: "MiniToolContainerStd1" });
    expect(run.credits).toBe(held(300, "MiniToolContainerStd1"));
  });

  it("encodes a crop that keeps the frame of a source that is not WebM", async () => {
    const src = stored("v/a.mov", { mimeType: "video/quicktime", presented: version(true, 10) });
    const run = await prepareRun(tool("video.crop"), request("video.crop", src, { rect: null }));
    expect(run.params).toMatchObject({ output_format: "webm", container_class: "MiniToolContainerStd4" });
  });

  it("passes on a ref that is not the selected version", async () => {
    const src = stored("v/a.webm", { presented: version(true, 10) });
    h.selected.mockRejectedValueOnce(new AppError(400, t("server.mini_tool.foreignSource")));
    const err = await refusal(prepareRun(tool("video.cut"), request("video.cut", src, { range: { start: 0, end: 5 } })));
    expect(err.message).toBe(t("server.mini_tool.foreignSource"));
  });
});

const UHD = { width: 3840, height: 2160 };
const SMALL = { width: 640, height: 360 };

describe("prepareRun — the estimate counts what the container encodes", () => {
  it("counts a crop at the size of its rect", async () => {
    // 7200 frames of 4K decoded, 640x360 encoded: about 250 s. Counted at 4K it would be about 6700 s.
    const src = stored("v/a.webm", { seconds: 240, presented: version(true, 240, false, UHD) });
    const run = await prepareRun(tool("video.crop"), request("video.crop", src, { rect: { x: 0, y: 0, w: 640, h: 360 } }));
    const seconds = 3 + 7200 * (8_294_400 / 910_000_000 + 230_400 / 9_000_000);
    expect(run.credits).toBeCloseTo(held(seconds, "MiniToolContainerStd4"), 9);
  });

  it("counts a slowed-down run at the source's frames", async () => {
    // Slowing down retimes the source's 6000 frames and adds none: about 1400 s, where 24,000 frames would be about 5600 s.
    const src = stored("v/a.webm", { seconds: 200, presented: version(true, 200) });
    const run = await prepareRun(tool("video.speed"), request("video.speed", src, { rate: 0.25 }));
    const seconds = 3 + 6000 * (2_073_600 / 910_000_000 + 2_073_600 / 9_000_000);
    expect(run.credits).toBeCloseTo(held(seconds, "MiniToolContainerStd4"), 9);
  });

  it("refuses a join whose later clips are encoded at a large first clip's frame", async () => {
    // Every clip is written at the first clip's 4K: 302 s at 30 fps of 4K VP9 is far past one job's share.
    const src = stored("v/a.webm", { seconds: 2, presented: version(true, 2, false, UHD) });
    const clip = stored("v/b.webm", { seconds: 300, presented: version(true, 300, false, SMALL) });
    const err = await refusal(prepareRun(tool("video.join"), request("video.join", src, { crossfade: 0 }, true, [{ url: clip, ref: true }])));
    expect(err.message).toBe(t("server.mini_tool.alphaRunTooLong"));
  });

  it("runs a join whose large later clip is encoded at a small first clip's frame", async () => {
    const src = stored("v/a.webm", { seconds: 10, presented: version(true, 10, false, SMALL) });
    const clip = stored("v/b.webm", { seconds: 150, presented: version(true, 150, false, UHD) });
    // About 170 s: 4500 frames of 4K decoded and written at 640x360. Counted at 4K it would be about 4190 s.
    const run = await prepareRun(tool("video.join"), request("video.join", src, { crossfade: 0 }, true, [{ url: clip, ref: true }]));
    expect(run.params).toMatchObject({ output_format: "webm", container_class: "MiniToolContainerStd4" });
  });
});

describe("prepareRun — the estimate counts the original's own frames", () => {
  it("counts a source faster than the grid at the frames it really has", async () => {
    // 150 s at 240 fps on a 30 fps grid: 36,000 frames written, far past one job's share; the grid's 4500 would pass.
    const fast = { ...version(true, 150), toolSource: { sourceDecodeKey: "sdr_8bit", videoFrames: 36_000 } };
    const src = stored("v/a.webm", { seconds: 150, presented: fast });
    const err = await refusal(prepareRun(tool("video.adjust"), request("video.adjust", src, { value: {} })));
    expect(err.message).toBe(t("server.mini_tool.alphaRunTooLong"));
  });

  it("counts only the picture of a source whose sound runs on past it", async () => {
    // 60 s of picture under 15 min of sound: the grid holds 27,000 slots, the container writes the 1800 real frames.
    const tail = { ...version(true, 900), display: { ...version(true, 900).display, realFrameCount: 1800 } };
    const src = stored("v/a.webm", { seconds: 900, presented: tail });
    const run = await prepareRun(tool("video.crop"), request("video.crop", src, { rect: { x: 0, y: 0, w: 1920, h: 1080 } }));
    const seconds = 3 + 1800 * (2_073_600 / 910_000_000 + 2_073_600 / 9_000_000);
    expect(run.credits).toBeCloseTo(held(seconds, "MiniToolContainerStd4"), 9);
  });

  it("reads a first clip's own rate over its picture alone when its sound starts first", async () => {
    // Clip 1: sound from 0 s, its 30 frames from 2 s to 3 s, so 30 fps; read over the lead it would be 10 fps. The join
    // writes the 600 s clip 2 at 30 fps, 18,000 frames of 1080p, past one job's share.
    const led = { ...version(true, 3), display: { ...version(true, 3).display, leadFrames: 60 }, toolSource: { sourceDecodeKey: "sdr_8bit", videoFrames: 30 } };
    const src = stored("v/a.webm", { seconds: 3, presented: led });
    const clip = stored("v/b.webm", { seconds: 600, presented: version(true, 600) });
    const err = await refusal(prepareRun(tool("video.join"), request("video.join", src, { crossfade: 0 }, true, [{ url: clip, ref: true }])));
    expect(err.message).toBe(t("server.mini_tool.alphaRunTooLong"));
  });

  it("freezes a transparent join's output rate as the higher of the first clip's grid rate and its own", async () => {
    // A first clip of 80 frames over 4 s on a 30 fps grid, 20 fps on average: the container writes it at 30.
    const vfr = { ...version(true, 4), toolSource: { sourceDecodeKey: "sdr_8bit", videoFrames: 80 } };
    const src = stored("v/a.webm", { seconds: 4, presented: vfr });
    const clip = stored("v/b.webm", { presented: version(true, 10) });
    const run = await prepareRun(tool("video.join"), request("video.join", src, { crossfade: 0 }, true, [{ url: clip, ref: true }]));
    expect(run.params).toMatchObject({ output_format: "webm", output_fps: 30 });
  });

  it("freezes the presentation's rate cap for a transparent join led by a clip with no version", async () => {
    const src = stored("v/a.mp4", { mimeType: "video/mp4", seconds: 4, failure: "too_long" });
    const clip = stored("v/b.webm", { presented: version(true, 10) });
    const run = await prepareRun(tool("video.join"), request("video.join", src, { crossfade: 0 }, false, [{ url: clip, ref: true }]));
    expect(run.params).toMatchObject({ output_format: "webm", output_fps: 120 });
  });

  it("freezes a transparent speed-up's output rate and counts its written frames at it", async () => {
    // 12,000 frames over 600 s on a 30 fps grid, 20 fps on average: sped up 4x, its 150 s are written at 30, 4500 frames.
    const vfr = { ...version(true, 600), toolSource: { sourceDecodeKey: "sdr_8bit", videoFrames: 12_000 } };
    const src = stored("v/a.webm", { seconds: 600, presented: vfr });
    const run = await prepareRun(tool("video.speed"), request("video.speed", src, { rate: 4 }));
    expect(run.params).toMatchObject({ output_format: "webm", output_fps: 30 });
    const seconds = 3 + 12_000 * 2_073_600 / 910_000_000 + 4500 * 2_073_600 / 9_000_000;
    expect(run.credits).toBeCloseTo(held(seconds, "MiniToolContainerStd4"), 9);
  });

  it("leaves a transparent slow-down to write the frames it reads", async () => {
    const src = stored("v/a.webm", { seconds: 10, presented: version(true, 10) });
    const run = await prepareRun(tool("video.speed"), request("video.speed", src, { rate: 0.5 }));
    expect(run.params).not.toHaveProperty("output_fps");
  });

  it("counts stabilize's two reads of its source", async () => {
    const src = stored("v/a.webm", { seconds: 120, presented: version(true, 120) });
    const run = await prepareRun(tool("video.stabilize"), request("video.stabilize", src, {}));
    const seconds = 3 + 3600 * (2 * 2_073_600 / 910_000_000 + 2_073_600 / 9_000_000);
    expect(run.credits).toBeCloseTo(held(seconds, "MiniToolContainerStd4"), 9);
  });

  it("refuses a transparent join with a clip whose length was never measured", async () => {
    const src = stored("v/a.webm", { presented: version(true, 10) });
    const clip = stored("v/b.webm", { seconds: null, failure: "too_long" });
    const err = await refusal(prepareRun(tool("video.join"), request("video.join", src, { crossfade: 0 }, true, [{ url: clip, ref: false }])));
    expect(err.message).toBe(t("server.mini_tool.sourceUnsupported"));
  });

  it("refuses a transparent join with a clip whose size was never measured", async () => {
    const src = stored("v/a.webm", { presented: version(true, 10) });
    const clip = stored("v/b.webm", { unsized: true, failure: "too_long" });
    const err = await refusal(prepareRun(tool("video.join"), request("video.join", src, { crossfade: 0 }, true, [{ url: clip, ref: false }])));
    expect(err.message).toBe(t("server.mini_tool.sourceUnsupported"));
  });

  it("keeps an opaque join with an unmeasured clip as it is", async () => {
    const src = stored("v/a.mp4", { mimeType: "video/mp4", presented: version(false, 10) });
    const clip = stored("v/b.webm", { seconds: null, failure: "too_long" });
    const run = await prepareRun(tool("video.join"), request("video.join", src, { crossfade: 0 }, true, [{ url: clip, ref: false }]));
    expect(run.params).toEqual({ crossfade: 0 });
  });
});

describe("prepareRun — a container video tool without a presentation version", () => {
  it("runs as opaque when the preparation failed for another reason", async () => {
    const src = stored("v/a.mp4", { mimeType: "video/mp4", failure: "too_long" });
    const run = await prepareRun(tool("video.cut"), request("video.cut", src, { range: { start: 0, end: 5 } }, false));
    expect(run.params).toEqual({ range: { start: 0, end: 5 } });
    expect(h.selected).not.toHaveBeenCalled();
  });

  it("refuses a source whose transparent playback was too large to pack", async () => {
    const src = stored("v/a.webm", { failure: "packed_over_cap" });
    const err = await refusal(prepareRun(tool("video.cut"), request("video.cut", src, { range: { start: 0, end: 5 } }, false)));
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe(t("server.mini_tool.sourceUnsupported"));
  });
});

describe("prepareRun — a join", () => {
  it("writes WebM when any clip is transparent", async () => {
    const src = stored("v/a.mp4", { mimeType: "video/mp4", presented: version(false, 10) });
    const clip = stored("v/b.webm", { presented: version(true, 10) });
    const run = await prepareRun(tool("video.join"), request("video.join", src, { crossfade: 0 }, true, [{ url: clip, ref: true }]));
    expect(run.params).toMatchObject({ output_format: "webm", container_class: "MiniToolContainerStd4" });
  });

  it("stays MP4 when every clip is opaque", async () => {
    const src = stored("v/a.mp4", { mimeType: "video/mp4", presented: version(false, 10) });
    const clip = stored("v/b.mp4", { mimeType: "video/mp4", presented: version(false, 10) });
    const run = await prepareRun(tool("video.join"), request("video.join", src, { crossfade: 0 }, true, [{ url: clip, ref: true }]));
    expect(run.params).toEqual({ crossfade: 0 });
  });

  it("counts a clip without a version at the presentation's frame rate cap", async () => {
    const src = stored("v/a.webm", { presented: version(true, 10) });
    // 600 s at 120 fps is 72,000 frames: far past one job's share at the VP9 rate.
    const clip = stored("v/b.mp4", { mimeType: "video/mp4", seconds: 600, failure: "too_long" });
    const err = await refusal(prepareRun(tool("video.join"), request("video.join", src, { crossfade: 0 }, true, [{ url: clip, ref: false }])));
    expect(err.message).toBe(t("server.mini_tool.alphaRunTooLong"));
  });

  it("refuses a clip whose transparent playback was too large to pack", async () => {
    const src = stored("v/a.mp4", { mimeType: "video/mp4", presented: version(false, 10) });
    const clip = stored("v/b.webm", { failure: "packed_over_cap" });
    const err = await refusal(prepareRun(tool("video.join"), request("video.join", src, { crossfade: 0 }, true, [{ url: clip, ref: false }])));
    expect(err.message).toBe(t("server.mini_tool.sourceUnsupported"));
  });
});
