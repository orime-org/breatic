// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Canvas limits route tests — the knobs the frontend reads before it can
 * gate anything (#1782, #2175): config yaml → GET /canvas/limits.
 *
 * inner#2047 (execution design §13.3 duration bounds row, §13.4 admission and quote row; restore DD server rows `/canvas/limits` lipSync
 * and lipSyncLimits): the panel reads the lip-sync limits from `lipSync`, null where the deployment offers none. Each
 * the model's seconds and the tracker's come only from provider rejects through domain `modelSecondsRange`, in the
 * names `eraseLimits` uses (`minSeconds`, `maxSeconds`); `config/mini-tools.yaml` gives the one model (inner#2403), the
 * tracker's name and the two caps. A model whose vendor states no longest call keeps `maxSeconds: null` (the panel then
 * checks only its shortest, web lip-sync range test); a tracker with no longest clip offers no lip-sync.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tool: (c: Record<string, unknown>) => c,
  streamText: vi.fn(), generateText: vi.fn(), stepCountIs: vi.fn(),
}));

// The optional erase, expand and lip-sync executions the mocked mini-tools config carries (inner#2048, inner#2047); a test sets them.
const optional: { erase: unknown; expand: unknown; lipSync: unknown; retake: unknown } = vi.hoisted(() => ({ erase: undefined, expand: undefined, lipSync: undefined, retake: undefined }));
const retakeLimits = vi.hoisted(() => vi.fn<(model: unknown) => unknown>());
const secondsRange = vi.hoisted(() => vi.fn<(model: string) => { minSeconds: number; maxSeconds: number | null }>());

vi.mock("@breatic/core", async (importOriginal) => {
  const { coreMock } = await import("../helpers/mock-core.js");
  return {
    ...(await coreMock(importOriginal)),
    getUnderstandConfig: vi.fn(() => ({
      max_media_bytes: 20_971_520,
      long_media: { max_source_bytes: 2_147_483_648 },
    })),
    getMiniToolsConfig: vi.fn(() => ({
      waveform_max_seconds: 600,
      waveform_max_bytes: 200_000_000,
      // Left in the stub so the case sees a route that still reads and sends them.
      waveform_peaks_retry_ms: 5000,
      waveform_peaks_retry_max_ms: 600_000,
      executions: {
        "video.extract-frames": { container_class: "MiniToolContainerStd4", precheck_seconds: 300, max_outputs: 8, max_outputs_per_job: 8 },
        "video.split": { container_class: "MiniToolContainerStd4", precheck_seconds: 300, max_outputs: 9, max_outputs_per_job: 8 },
        ...(optional.erase === undefined ? {} : { "video.erase": optional.erase }),
        ...(optional.expand === undefined ? {} : { "video.expand": optional.expand }),
        ...(optional.lipSync === undefined ? {} : { "video.lip-sync": optional.lipSync }),
        ...(optional.retake === undefined ? {} : { "video.retake": optional.retake }),
      },
      // Not the shipped 20, so the case proves the route reads the accessor.
      join_max_clips: 17,
      // Not the shipped 8, for the same reason (inner#2261).
      encoding: { encoder: { prores_alpha_bits_per_pixel: 7 } },
    })),
  };
});

vi.mock("@breatic/domain", async () => {
  const { domainMock } = await import("../helpers/mock-core.js");
  return { ...(await domainMock()), modelSecondsRange: secondsRange, retakeLimits };
});

vi.mock("@server/modules", async (importOriginal) => {
  const { serverModulesMock } = await import("../helpers/mock-core.js");
  return serverModulesMock(importOriginal);
});

// The route layer only translates HTTP → the config accessor, so the
// accessor is mocked here (the loader itself — real yaml read + schema —
// is covered by src/config/__tests__/limits.test.ts; these values differ from
// the shipped yaml so the test proves the route reads the accessor).
vi.mock("../../config/limits.js", () => ({
  getCanvasReferencePoolCap: vi.fn(() => 42),
  getNodeHistoryPageSize: vi.fn(() => 15),
  getAudioRecordingMaxSeconds: vi.fn(() => 321),
  getCanvasTextFontWaitMs: vi.fn(() => 1234),
  getUnderstandConfig: vi.fn(() => ({ max_media_bytes: 20_971_520 })),
}));

import { createApp } from "../../app.js";

const AUTH = { Cookie: "breatic_session=valid-token" };

describe("GET /canvas/limits", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    optional.erase = undefined;
    optional.expand = undefined;
    optional.lipSync = undefined;
    optional.retake = undefined;
    secondsRange.mockImplementation((model) => (model === "eraser-from-config" ? { minSeconds: 1, maxSeconds: 5 } : { minSeconds: 0, maxSeconds: null }));
  });

  it("requires auth", async () => {
    const app = createApp();
    const res = await app.request("/api/v1/canvas/limits");
    expect(res.status).toBe(401);
  });

  it("serves exactly what the limits accessor returns", async () => {
    const app = createApp();
    const res = await app.request("/api/v1/canvas/limits", { headers: AUTH });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        referencePoolCap: number;
        nodeHistoryPageSize: number;
        audioRecordingMaxSeconds: number;
        textFontWaitMs: number;
        understandMaxBytes: number;
        understandLongMediaMaxBytes: number;
        waveformMaxSeconds: number;
        waveformMaxBytes: number;
        joinMaxClips: number;
        proresAlpha: { bitsPerPixel: number; maxBytes: number };
      };
    };
    expect(body.data.referencePoolCap).toBe(42);
    expect(body.data.nodeHistoryPageSize).toBe(15);
    // inner#1697: the record panel stops by itself at this length.
    expect(body.data.audioRecordingMaxSeconds).toBe(321);
    // inner#1858: an arrange waits this long for its words' fonts.
    expect(body.data.textFontWaitMs).toBe(1234);
    // The browser refuses a file over this before it builds anything, and its
    // toast says the number — so the number has to reach it, and it comes
    // from the same file the run itself reads.
    expect(body.data.understandMaxBytes).toBe(20_971_520);
    expect(body.data.understandLongMediaMaxBytes).toBe(2_147_483_648);
    // inner#1305 §4.4: the cut band draws a waveform only under both.
    expect(body.data.waveformMaxSeconds).toBe(600);
    expect(body.data.waveformMaxBytes).toBe(200_000_000);
    // #1580 G-10: an open band reads peaks again when they are announced, so no retry timing is sent.
    expect(body.data).not.toHaveProperty("waveformPeaksRetryMs");
    expect(body.data).not.toHaveProperty("waveformPeaksRetryMaxMs");
    // inner#1825 §6.3: the join panel's add tile and slot pick stop at this many clips.
    expect(body.data.joinMaxClips).toBe(17);
    // inner#2261: the HDR panel holds a transparent result to the single-video cap at the configured ProRes density.
    expect(body.data.proresAlpha).toEqual({ bitsPerPixel: 7, maxBytes: 1024 });
  });

  // inner#2048 restore DD row CanvasLimits.erase/expand: the panel checks the erase range and the expand size before Run.
  it("serves the eraser's seconds from its vendor and the grid ceiling from the config, and the expand limits", async () => {
    optional.erase = { model: { name: "eraser-from-config", max_grid_fps: 30 } };
    optional.expand = { max_duration_seconds: 170, max_target_side: 4000 };
    const body = (await (await createApp().request("/api/v1/canvas/limits", { headers: AUTH })).json()) as { data: Record<string, unknown> };
    expect(body.data.erase).toEqual({ minSeconds: 1, maxSeconds: 5, maxGridFps: 30 });
    expect(secondsRange).toHaveBeenCalledWith("eraser-from-config");
    expect(body.data.expand).toEqual({ maxDurationSeconds: 170, maxTargetSide: 4000 });
  });

  it("says erase and expand are not offered when the deployment configures neither, or the eraser states no longest call", async () => {
    let body = (await (await createApp().request("/api/v1/canvas/limits", { headers: AUTH })).json()) as { data: Record<string, unknown> };
    expect(body.data).toHaveProperty("erase", null);
    expect(body.data).toHaveProperty("expand", null);
    optional.erase = { model: { name: "unbounded-eraser", max_grid_fps: 30 } };
    body = (await (await createApp().request("/api/v1/canvas/limits", { headers: AUTH })).json()) as { data: Record<string, unknown> };
    expect(body.data).toHaveProperty("erase", null);
  });

  // inner#2262: the panel stops its span at the model's own seconds and says which pictures the model cannot take.
  it("serves the segment retake's limits as domain reads them, or null where the deployment offers none", async () => {
    let body = (await (await createApp().request("/api/v1/canvas/limits", { headers: AUTH })).json()) as { data: Record<string, unknown> };
    expect(body.data).toHaveProperty("retake", null);
    const model = { name: "retaker-from-config", min_aspect: 0.5, max_aspect: 2 };
    const limits = { minSeconds: 3, maxSeconds: 12, defaultSeconds: 6, minAspect: 0.5, maxAspect: 2 };
    optional.retake = { model };
    retakeLimits.mockReturnValue(limits);
    body = (await (await createApp().request("/api/v1/canvas/limits", { headers: AUTH })).json()) as { data: Record<string, unknown> };
    expect(body.data.retake).toEqual(limits);
    expect(retakeLimits).toHaveBeenCalledWith(model);
  });

  // Frames-split design §10.7: the panel refuses more outputs than one run creates before it makes any node.
  it("serves each configured tool's max_outputs", async () => {
    const res = await createApp().request("/api/v1/canvas/limits", { headers: AUTH });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { maxOutputs?: Record<string, number> } };
    expect(body.data.maxOutputs?.["video.split"]).toBe(9);
  });

  // inner#2047 restore DD row canvas-limits lip-sync cases, the model seconds now from provider rejects (§13.3).
  describe("lip-sync", () => {
    /** Seconds per model as its provider rejects state them; `unbounded` states no longest call. */
    const RANGES: Record<string, { minSeconds: number; maxSeconds: number | null }> = {
      "lipsync-first": { minSeconds: 1.5, maxSeconds: 300 },
      "lipsync-unbounded": { minSeconds: 1, maxSeconds: null },
      "tracker-from-config": { minSeconds: 0.5, maxSeconds: 600 },
    };

    /**
     * The lip-sync execution as `config/mini-tools.yaml` writes it, with fields the browser must never receive.
     * @param model - The model's name.
     * @returns The execution.
     */
    function execution(model: string): Record<string, unknown> {
      return {
        container_class: "MiniToolContainerStd4", precheck_seconds: 300, max_outputs: 1,
        model: { name: model, crop_size: 512 }, tracking: { model: "tracker-from-config" }, max_people: 3, max_dialogues: 7,
      };
    }

    /**
     * The `lipSync` field the route serves.
     * @returns It, `undefined` when the route sends no such field.
     */
    async function served(): Promise<unknown> {
      const res = await createApp().request("/api/v1/canvas/limits", { headers: AUTH });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { data: Record<string, unknown> };
      expect(body.data).toHaveProperty("lipSync");
      return body.data.lipSync;
    }

    beforeEach(() => {
      secondsRange.mockImplementation((model) => RANGES[model] ?? { minSeconds: 0, maxSeconds: null });
    });

    it("serves the configured model with its seconds from its vendor, the tracker's seconds and the caps, and nothing else", async () => {
      optional.lipSync = execution("lipsync-first");
      expect(await served()).toEqual({
        model: { minSeconds: 1.5, maxSeconds: 300 },
        tracking: { minSeconds: 0.5, maxSeconds: 600 },
        maxPeople: 3,
        maxDialogues: 7,
      });
      expect(secondsRange).toHaveBeenCalledWith("lipsync-first");
      expect(secondsRange).toHaveBeenCalledWith("tracker-from-config");
    });

    it("keeps a model whose vendor states no longest call, with no maximum", async () => {
      optional.lipSync = execution("lipsync-unbounded");
      const lipSync = (await served()) as { model: unknown };
      expect(lipSync.model).toEqual({ minSeconds: 1, maxSeconds: null });
    });

    it("does not offer lip-sync when the tracker's vendor states no longest clip", async () => {
      optional.lipSync = execution("lipsync-first");
      secondsRange.mockImplementation((model) => (model === "tracker-from-config" ? { minSeconds: 0, maxSeconds: null } : RANGES[model] ?? { minSeconds: 0, maxSeconds: null }));
      expect(await served()).toBeNull();
    });

    it("does not offer lip-sync when the deployment configures none", async () => {
      expect(await served()).toBeNull();
    });
  });
});
