// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `POST /api/v1/mini-tools` — the one entry every server-run tool shares.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tool: (c: Record<string, unknown>) => c,
  streamText: vi.fn(), generateText: vi.fn(), stepCountIs: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const { coreMock } = await import("../helpers/mock-core.js");
  return coreMock(importOriginal);
});

vi.mock("@breatic/domain", async () => {
  const { domainMock } = await import("../helpers/mock-core.js");
  return domainMock();
});

vi.mock("@server/modules", async (importOriginal) => {
  const { serverModulesMock } = await import("../helpers/mock-core.js");
  return serverModulesMock(importOriginal);
});

import { ForbiddenError } from "@breatic/core";
import { assetRepo, modelCatalog } from "@breatic/domain";
import { miniToolById } from "@breatic/shared/mini-tools";
import { resetLocales, setLocaleMessages, t } from "@breatic/shared";

import { createApp } from "../../app.js";
import { mocks, mockQueueAdd } from "../helpers/mock-core.js";

// The run-once routes need a key per press; the Redis double in mock-core
// answers every claim as a first press, so one key serves the whole file.
const AUTH = {
  Cookie: "breatic_session=valid-token",
  "Content-Type": "application/json",
  "Idempotency-Key": "test-press",
};
const PID = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-9222-222222222222";
const NODE_A = "33333333-3333-4333-8333-333333333333";
const NODE_B = "44444444-4444-4444-8444-444444444444";
const OURS = "https://assets.example.com/v/abc.mp4";

/**
 * A live ledger row of one kind, as the asset repository answers it.
 * @param kind - What its bytes are.
 * @returns The row.
 */
function row(kind: string): never {
  return { storageKey: "k", kind, sizeBytes: 1_000, durationSeconds: null } as never;
}

const CRYSTAL = {
  name: "pro-upscaler",
  takes_prompt: false,
  params: {
    image: { fill: "tool", accepts: "image" },
    target_megapixels: { fill: "tool", default: 4, min: 1, max: 1500 },
    creativity: { fill: "tool", default: 0, min: 0, max: 10 },
  },
};
const GENFILL = {
  name: "bria-genfill",
  takes_prompt: true,
  params: { image: { fill: "tool", accepts: "image" }, mask_image: { fill: "tool", accepts: "image" } },
};
const SEEDREAM = {
  name: "seedream-v4.5-edit",
  takes_prompt: true,
  params: { images: { fill: "tool", accepts: "image", type: "list", max_items: 1 } },
};
const LIST_IMAGES = { fill: "tool", accepts: "image", type: "list", max_items: 1 };
const RELIGHT = {
  name: "nano-banana-2-relight",
  takes_prompt: true,
  params: {
    images: LIST_IMAGES,
    light_reference: { fill: "tool", accepts: "image", optional: true },
    aspect_ratio: { fill: "none", values: ["auto", "1:1", "2:3", "3:2", "16:9"], absent_value: "auto" },
  },
};
const RESTYLE = {
  name: "gpt-image-2.6-sunburst-edit",
  takes_prompt: true,
  params: {
    images: { ...LIST_IMAGES, max_items: 4 },
    style_images: { fill: "canvas", accepts: "image", type: "list", max_items: 3, optional: true },
  },
};
// inner#2467: the group edit, whose ratio the user may pick and whose references are optional.
const SERIES = {
  name: "seedream-v5.0-lite-edit-sequential",
  takes_prompt: true,
  params: {
    images: LIST_IMAGES,
    reference_images: { fill: "canvas", accepts: "image", type: "list", max_items: 9, optional: true, joins: "images" },
    max_images: { fill: "tool", default: 4, min: 1, max: 14, step: 1 },
    aspect_ratio: { fill: "tool", values: ["auto", "1:1", "2:3", "3:2", "16:9"], default: "auto", absent_value: "auto" },
    resolution: { fill: "tool", values: ["2k", "3k", "4k"], default: "2k" },
  },
};
const QUICK_EDIT = { name: "nano-banana-2-quick-edit", takes_prompt: true, params: { images: LIST_IMAGES } };
const VOCALS = {
  name: "vocal-remover",
  takes_prompt: false,
  params: { audio: { fill: "tool", accepts: "audio", max_total_duration: 1800, max_bytes: 536_870_912 } },
};
const STEMS = {
  name: "seed-audio-1.5-stem-separation",
  takes_prompt: false,
  params: { audio: { fill: "tool", accepts: "audio" } },
};
const OUR_AUDIO = "https://assets.example.com/a/abc.m4a";
// inner#2441: the upscale ways' own models, as the catalog serves them.
const NATURAL = {
  name: "clarity-flux-upscaler",
  takes_prompt: false,
  params: {
    image: { fill: "tool", accepts: "image" },
    target_megapixels: { fill: "tool", default: 4, min: 1, max: 64 },
    creativity: { fill: "tool", default: 0, min: -10, max: 10 },
  },
};
const LOSSLESS = {
  name: "bria-increase-resolution",
  takes_prompt: false,
  params: {
    image: { fill: "tool", accepts: "image" },
    desired_increase: { fill: "tool", values: [2, 4], default: 2, max_result_pixels: 67_108_864 },
    preserve_alpha: { fill: "tool", values: [true, false], default: true },
  },
};
// A tool of one way with a length limit of its own.
const RESTORE = {
  name: "video-restorer",
  takes_prompt: true,
  params: { video: { fill: "tool", accepts: "video", max_total_duration: 120 } },
};
const CREATIVE = {
  name: "flux-3-video-upscale",
  takes_prompt: true,
  params: {
    video: { fill: "tool", accepts: "video", max_total_duration: 60, max_bytes: 52_428_800, containers: ["mp4"], max_frame: [2560, 1440] },
    upscale_factor: { fill: "tool", default: 2, min: 1.5, max: 5, bounds: [{ when: { equals: { creativity: 0 } }, max: 3 }], max_result_pixels: 13_750_000 },
    creativity: { fill: "tool", values: [0, 1], default: 1 },
  },
};

/**
 * Post one mini-tool request.
 * @param body - The request body.
 * @returns The response.
 */
async function post(body: Record<string, unknown>): Promise<Response> {
  return createApp().request("/api/v1/mini-tools", {
    method: "POST",
    headers: AUTH,
    body: JSON.stringify({ project_id: PID, space_id: SID, slots: {}, params: {}, ...body }),
  });
}

describe("POST /mini-tools", () => {
  beforeEach(() => {
    mocks.creditHoldService.reserveCredits.mockReset();
    mocks.creditHoldService.reserveCredits.mockResolvedValue({ ok: true });
    mocks.taskService.create.mockReset();
    mocks.taskService.create.mockResolvedValue({ id: "task-1", taskType: "image" });
    mocks.taskService.markFailed.mockReset();
    mocks.nodeTaskService.open.mockClear();
    mocks.projectService.assertAccess.mockReset();
    mockQueueAdd.mockReset();
    mockQueueAdd.mockResolvedValue({ id: "job-1" });
    mocks.getStorageAdapter.mockResolvedValue({
      keyFromUrl: (url: string) => (url.startsWith("https://assets.example.com/") ? url.slice(27) : null),
    });
    vi.mocked(modelCatalog.getModelCatalog).mockReturnValue({
      image: [CRYSTAL, GENFILL, SEEDREAM, RELIGHT, RESTYLE, SERIES, QUICK_EDIT, NATURAL, LOSSLESS],
      video: [CREATIVE, RESTORE],
      audio: [VOCALS, STEMS],
      tts: [],
      three_d: [],
    } as never);
    // A container tool reads the input's kind and size off its ledger row; a
    // model tool reads the measured length and size off the same row.
    vi.mocked(assetRepo.findLiveByStorageKey).mockReset().mockResolvedValue(row("video"));
  });

  // inner#1305: a container tool reads the medium it declares.
  it("runs an audio edit on a source our bucket files as audio", async () => {
    vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValue(row("audio"));
    const res = await post({
      tool: "audio.denoise",
      node_ids: [NODE_A],
      source: { url: OUR_AUDIO, duration: 8 },
      params: { intensity: 50 },
    });
    expect(res.status).toBe(201);
  });

  it("refuses an audio edit on a video and a video edit on audio", async () => {
    vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce(row("video"));
    const onVideo = await post({
      tool: "audio.denoise",
      node_ids: [NODE_A],
      source: { url: OUR_AUDIO, duration: 8 },
      params: { intensity: 50 },
    });
    vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce(row("audio"));
    const onAudio = await post({
      tool: "video.cut",
      node_ids: [NODE_A],
      source: { url: OURS, duration: 8 },
      params: { range: { start: 0, end: 2 } },
    });
    expect(onVideo.status).toBe(400);
    expect(onAudio.status).toBe(400);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  // inner#1305 §7.2: the model's own ceilings, held against what the ledger
  // measured rather than what the request claims.
  it("refuses an audio source the ledger measured past the model's length or size", async () => {
    for (const measured of [
      { durationSeconds: 1801, sizeBytes: 1_000 },
      { durationSeconds: 60, sizeBytes: 536_870_913 },
    ]) {
      vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce(measured as never);
      const res = await post({
        tool: "audio.separate",
        node_ids: [NODE_A, NODE_B],
        source: { url: OUR_AUDIO, duration: 10 },
        params: {},
      });
      expect(res.status, JSON.stringify(measured)).toBe(400);
    }
    expect(vi.mocked(assetRepo.findLiveByStorageKey)).toHaveBeenCalledWith("a/abc.m4a");
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  it("runs an audio tool within the ceilings, or when the ledger has not measured the source", async () => {
    for (const measured of [{ durationSeconds: 1800, sizeBytes: 536_870_912 }, null]) {
      vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce(measured as never);
      const res = await post({
        tool: "audio.separate",
        node_ids: [NODE_A, NODE_B],
        source: { url: OUR_AUDIO, duration: 10 },
        params: {},
      });
      expect(res.status, JSON.stringify(measured)).toBe(201);
    }
    expect(mocks.taskService.create.mock.calls[0]?.[6]).toBe("vocal-remover");
  });

  // inner#2082: the way the user picked runs its own model, and the task keeps the pick so the worker reads its results.
  it("runs the separate tool on the model of the split the user picked, keeping the pick on the task", async () => {
    vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce(null);
    const res = await post({
      tool: "audio.separate",
      node_ids: [NODE_A, NODE_B, "55555555-5555-4555-8555-555555555555"],
      source: { url: OUR_AUDIO, duration: 10 },
      params: { split: "stems" },
    });
    expect(res.status).toBe(201);
    const call = mocks.taskService.create.mock.calls[0]!;
    expect(call[6]).toBe("seed-audio-1.5-stem-separation");
    expect(call[5]).toMatchObject({ split: "stems", audio: OUR_AUDIO });
  });

  it("opens a mini_tool row on the new node and queues the run on the pinned model", async () => {
    const res = await post({
      tool: "image.upscale",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
      params: { target_megapixels: 16, creativity: 2 },
    });

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { task_id: "task-1", status: "pending" } });
    expect(mocks.taskService.create.mock.calls[0]?.[6]).toBe("pro-upscaler");
    expect(mocks.taskService.create.mock.calls[0]?.[7]).toBe("mini_tool");
    expect(mocks.nodeTaskService.open).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: NODE_A, action: "mini_tool", label: "image.upscale" }),
    );
  });

  // inner#1302: what the user drew reaches the pinned model through the task's params.
  it("sends the drawn mask and the node's own source to the inpaint model", async () => {
    const res = await post({
      tool: "image.inpaint",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
      prompt: "a red bow tie",
      drawing: { mask: "https://assets.example.com/i/mask.png" },
    });

    expect(res.status).toBe(201);
    expect(mocks.taskService.create.mock.calls[0]?.[6]).toBe("bria-genfill");
    expect(mocks.taskService.create.mock.calls[0]?.[5]).toMatchObject({
      image: "https://assets.example.com/i/a.png",
      mask_image: "https://assets.example.com/i/mask.png",
      prompt: "a red bow tie",
    });
  });

  it("sends the padded picture and the mask of its new area to the fill model", async () => {
    const res = await post({
      tool: "image.expand",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
      prompt: "a beach at dusk",
      expand: { image: "https://assets.example.com/i/padded.png", mask: "https://assets.example.com/i/mask.png" },
    });

    expect(res.status).toBe(201);
    expect(mocks.taskService.create.mock.calls[0]?.[6]).toBe("bria-genfill");
    expect(mocks.taskService.create.mock.calls[0]?.[5]).toMatchObject({
      image: "https://assets.example.com/i/padded.png",
      mask_image: "https://assets.example.com/i/mask.png",
      prompt: "a beach at dusk",
    });
  });

  it("fills an empty expand prompt with the tool's own and records it on the task", async () => {
    await post({
      tool: "image.expand",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
      prompt: "  ",
      expand: { image: "https://assets.example.com/i/padded.png", mask: "https://assets.example.com/i/mask.png" },
    });

    expect(mocks.taskService.create.mock.calls[0]?.[5]).toMatchObject({
      prompt: miniToolById("image.expand")?.prompt?.defaultText,
    });
  });

  // inner#1304: the restyle prefix always goes; what the user wrote follows it.
  it("sends the restyle prefix alone, or with the user's words after it", async () => {
    const preamble = miniToolById("image.restyle")?.prompt?.preamble;
    const run = (prompt: string): Promise<Response> =>
      post({
        tool: "image.restyle",
        node_ids: [NODE_A],
        source: { url: "https://assets.example.com/i/a.png" },
        prompt,
        slots: { style: [{ url: "https://assets.example.com/i/s.png" }] },
      });
    await run(" ");
    await run("thick brush strokes");
    expect(mocks.taskService.create.mock.calls[0]?.[5]).toMatchObject({ prompt: preamble });
    expect(mocks.taskService.create.mock.calls[1]?.[5]).toMatchObject({
      prompt: `${preamble} Also: thick brush strokes`,
    });
  });

  it("sends an empty relight note as it is", async () => {
    await post({
      tool: "image.relight",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png", width: 768, height: 1152 },
      prompt: "",
    });
    expect(mocks.taskService.create.mock.calls[0]?.[5]).toMatchObject({ prompt: "" });
  });

  it("records the catalog ratio nearest the source's size on a relight run", async () => {
    await post({
      tool: "image.relight",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png", width: 768, height: 1152 },
    });
    await post({ tool: "image.relight", node_ids: [NODE_A], source: { url: "https://assets.example.com/i/a.png" } });
    expect(mocks.taskService.create.mock.calls[0]?.[5]).toMatchObject({ aspect_ratio: "2:3" });
    expect(mocks.taskService.create.mock.calls[1]?.[5]).toMatchObject({ aspect_ratio: "auto" });
  });

  describe("a group edit (inner#2467)", () => {
    const SOURCE = "https://assets.example.com/i/a.png";
    const sized = { url: SOURCE, width: 768, height: 1152 };
    const run = (over: Record<string, unknown>): Promise<Response> => post({ tool: "image.series", node_ids: [NODE_A], source: sized, prompt: "four seasons", ...over });
    const recorded = (): unknown => mocks.taskService.create.mock.calls.at(-1)?.[5];

    it("keeps the ratio the user picked, and takes the source's nearest when none was", async () => {
      await run({ params: { aspect_ratio: "16:9" } });
      expect(recorded()).toMatchObject({ aspect_ratio: "16:9" });
      await run({ params: { aspect_ratio: "auto" } });
      expect(recorded()).toMatchObject({ aspect_ratio: "2:3" });
      await run({ params: {} });
      expect(recorded()).toMatchObject({ aspect_ratio: "2:3" });
      await run({ params: { aspect_ratio: "auto" }, source: { url: SOURCE } });
      expect(recorded()).toMatchObject({ aspect_ratio: "auto" });
    });

    it("keeps the source apart from the references, and runs with none", async () => {
      const references = ["https://assets.example.com/i/r1.png", "https://assets.example.com/i/r2.png"];
      expect((await run({ slots: { references: references.map((url) => ({ url })) } })).status).toBe(201);
      expect(recorded()).toMatchObject({ images: [SOURCE], reference_images: references });
      expect((await run({})).status).toBe(201);
      expect(recorded()).toMatchObject({ images: [SOURCE] });
    });

    it("refuses a ratio the model does not offer", async () => {
      expect((await run({ params: { aspect_ratio: "5:1" } })).status).toBe(400);
      expect(mocks.taskService.create).not.toHaveBeenCalled();
    });
  });

  it("records no ratio on a tool that does not declare one", async () => {
    await post({
      tool: "image.quickEdit",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png", width: 768, height: 1152 },
      prompt: "make it night",
    });
    expect(mocks.taskService.create.mock.calls[0]?.[5]).not.toHaveProperty("aspect_ratio");
  });

  it("refuses an expand run that carries no padded picture, before any row opens", async () => {
    const res = await post({
      tool: "image.expand",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
      prompt: "",
    });

    expect(res.status).toBe(422);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  it("sends the sketch composite as the only image in the list", async () => {
    await post({
      tool: "image.sketch",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
      prompt: "a party hat",
      drawing: { image: "https://assets.example.com/i/sketch.png" },
    });

    expect(mocks.taskService.create.mock.calls[0]?.[5]).toMatchObject({
      images: ["https://assets.example.com/i/sketch.png"],
    });
  });

  it("refuses a drawing tool's run that carries no drawing, before any row opens", async () => {
    const res = await post({
      tool: "image.erase",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
    });

    expect(res.status).toBe(422);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  it("opens one row per output for vocal separation", async () => {
    await post({
      tool: "audio.separate",
      node_ids: [NODE_A, NODE_B],
      source: { url: "https://assets.example.com/a/s.mp3", duration: 30 },
    });

    expect(mocks.nodeTaskService.open).toHaveBeenCalledTimes(2);
  });

  // A refusal holds nothing and opens no task or row (inner#1968 design 3.10
  // U9): the credits are held before the task row is written, the browser is
  // answered 402 and shows the sentence, and the node gets no failed row.
  it("refuses with 402 and opens no task or row when the balance is short", async () => {
    mocks.creditHoldService.reserveCredits.mockResolvedValue({ ok: false, studioId: "s1", spendable: "0.000000", held: "0.000000", available: "0.000000" });
    const res = await post({
      tool: "image.upscale",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
    });

    expect(res.status).toBe(402);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
    expect(mocks.nodeTaskService.open).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("names the hold when running work holds what the run needs", async () => {
    mocks.creditHoldService.reserveCredits.mockResolvedValue({ ok: false, studioId: "s1", spendable: "100.000000", held: "90.000000", available: "10.000000" });
    const res = await post({
      tool: "image.upscale",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
    });

    expect(res.status).toBe(402);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(t("server.credit.held_by_running", { held: "90", available: "10" }));
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  it("points at the unassigned credits when the caller has some, and still opens nothing", async () => {
    mocks.creditHoldService.reserveCredits.mockResolvedValue({ ok: false, studioId: "s1", spendable: "100.000000", held: "90.000000", available: "10.000000" });
    mocks.creditLotService.getUnassignedCredits.mockResolvedValueOnce("50.000000");
    const res = await post({
      tool: "image.upscale",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
    });

    expect(res.status).toBe(402);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(t("server.credit.unassigned", { available: "50" }));
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  it("refuses a param the tool does not expose, before any row opens", async () => {
    const res = await post({
      tool: "image.upscale",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
      params: { model: "some-other-model" },
    });

    expect(res.status).toBe(422);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  // inner#2441 design §4: each upscale way runs its own model on its own settings.
  it("runs the lossless way on its own model with only its settings, keeping the pick on the task", async () => {
    vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce({ storageKey: "k", kind: "image", sizeBytes: 1_000, durationSeconds: null, width: 1600, height: 900, mimeType: "image/png" } as never);
    const res = await post({
      tool: "image.upscale",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
      params: { method: "lossless", desired_increase: 2, preserve_alpha: true },
    });
    expect(res.status).toBe(201);
    const call = mocks.taskService.create.mock.calls[0]!;
    expect(call[6]).toBe("bria-increase-resolution");
    expect(call[5]).toMatchObject({ method: "lossless", desired_increase: 2, preserve_alpha: true });
    expect(call[5]).not.toHaveProperty("target_megapixels");
  });

  it("refuses a setting of another way, before any row opens", async () => {
    const res = await post({
      tool: "image.upscale",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
      params: { method: "lossless", desired_increase: 2, target_megapixels: 4 },
    });
    expect(res.status).toBe(400);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  it("refuses a lossless factor whose result passes 8192 by 8192 on the stored picture", async () => {
    vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce({ storageKey: "k", kind: "image", sizeBytes: 1_000, durationSeconds: null, width: 6000, height: 4000, mimeType: "image/png" } as never);
    const res = await post({
      tool: "image.upscale",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
      params: { method: "lossless", desired_increase: 2 },
    });
    expect(res.status).toBe(400);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  it("sends the creative way's prompt to the worker", async () => {
    vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce({ storageKey: "k", kind: "video", sizeBytes: 1_000, durationSeconds: 12, mimeType: "video/mp4" } as never);
    const res = await post({
      tool: "video.upscale",
      node_ids: [NODE_A],
      source: { url: OURS, duration: 12, width: 1280, height: 720 },
      prompt: "sharper leaves",
      params: { method: "creative", upscale_factor: 2, creativity: 1 },
    });
    expect(res.status).toBe(201);
    const call = mocks.taskService.create.mock.calls[0]!;
    expect(call[6]).toBe("flux-3-video-upscale");
    expect(call[5]).toMatchObject({ prompt: "sharper leaves", upscale_factor: 2, method: "creative" });
    // The price of an upstream that bills by the pixels made reads the clip's frame (inner#2504).
    expect(mocks.inputRefusalFor).toHaveBeenLastCalledWith("flux-3-video-upscale", expect.objectContaining({ pixels: { video: [921_600] } }), undefined, undefined);
  });

  it("refuses a creative run on a clip the ledger measured past 60 seconds, saying so", async () => {
    vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce({ storageKey: "k", kind: "video", sizeBytes: 1_000, durationSeconds: 61, mimeType: "video/mp4" } as never);
    const res = await post({
      tool: "video.upscale",
      node_ids: [NODE_A],
      source: { url: OURS, duration: 61 },
      params: { method: "creative" },
    });
    expect(res.status).toBe(400);
    const message = ((await res.json()) as { error: { message: string } }).error.message;
    expect(message).toBe(t("server.mini_tool.sourceTooLong", { by: "way", amount: 60, unit: "seconds", kind: "video" }));
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  it("refuses a creative run on a clip the ledger measured past 2560 by 1440, and takes one at it (inner#2496)", async () => {
    const stored = (width: number, height: number) => ({ storageKey: "k", kind: "video", sizeBytes: 1_000, durationSeconds: 12, width, height, mimeType: "video/mp4" }) as never;
    const body = { tool: "video.upscale", node_ids: [NODE_A], source: { url: OURS, duration: 12 }, params: { method: "creative" } };
    vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce(stored(3840, 2160));
    const refused = await post(body);
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: { message: string } }).error.message).toBe(t("server.mini_tool.sourceFrameTooLarge", { by: "way", width: 2560, height: 1440 }));
    expect(mocks.taskService.create).not.toHaveBeenCalled();
    // Twice as large is past the model's output cap here, which it meets by enlarging less.
    vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce(stored(2560, 1440));
    expect((await post(body)).status).toBe(201);
  });

  it("refuses a creative run on a clip the ledger files as something other than MP4", async () => {
    vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce({ storageKey: "k", kind: "video", sizeBytes: 1_000, durationSeconds: 12, mimeType: "video/quicktime" } as never);
    const res = await post({
      tool: "video.upscale",
      node_ids: [NODE_A],
      source: { url: OURS, duration: 12 },
      params: { method: "creative" },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(t("server.mini_tool.sourceFormat", { by: "way", formats: "MP4" }));
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  it("says the way picked takes no larger a file, and says so of the tool where it has one way (inner#2496)", async () => {
    const stored = { storageKey: "k", kind: "video", sizeBytes: 52_428_801, durationSeconds: 601, mimeType: "video/mp4" } as never;
    const refusal = async (tool: string, params: Record<string, unknown>, durationSeconds: number): Promise<string> => {
      vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce({ ...(stored as object), durationSeconds } as never);
      const res = await post({ tool, node_ids: [NODE_A], source: { url: OURS, duration: durationSeconds }, params });
      expect(res.status).toBe(400);
      return ((await res.json()) as { error: { message: string } }).error.message;
    };
    setLocaleMessages("en", JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../../locales/en.json"), "utf8")) as Record<string, unknown>);
    try {
      expect(await refusal("video.upscale", { method: "creative" }, 12)).toMatch(/^This way takes files up to /);
      expect(await refusal("video.restore", {}, 601)).toMatch(/^This tool takes video up to /);
    } finally {
      resetLocales();
    }
  });

  it("refuses a run no upstream here takes, before any row opens (#1521)", async () => {
    mocks.inputRefusalFor.mockResolvedValueOnce({ reason: "upstream refuses", limit: { field: "prompt", measure: "characters", max: 10 } });
    const res = await post({
      tool: "image.upscale",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
      params: { target_megapixels: 16, creativity: 2 },
    });

    expect(res.status).toBe(422);
    expect(mocks.inputRefusalFor).toHaveBeenLastCalledWith("pro-upscaler", expect.objectContaining({ params: expect.any(Object) }), undefined, undefined);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  it("refuses a value outside the pinned model's range", async () => {
    const res = await post({
      tool: "image.upscale",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
      params: { creativity: 99 },
    });

    expect(res.status).toBe(400);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  it("refuses a container source that is not one of our addresses", async () => {
    const res = await post({
      tool: "video.cut",
      node_ids: [NODE_A],
      source: { url: "https://elsewhere.example.org/v.mp4" },
      params: { range: { start: 0, end: 2 } },
    });

    expect(res.status).toBe(400);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  // Every container operation reads a video; another file in the bucket is
  // only reachable by a forged request.
  it("refuses a container source our bucket files as something other than a video", async () => {
    for (const kind of ["image", null]) {
      vi.mocked(assetRepo.findLiveByStorageKey).mockResolvedValueOnce(kind === null ? null : row(kind));
      const res = await post({
        tool: "video.cut",
        node_ids: [NODE_A],
        source: { url: OURS, duration: 8 },
        params: { range: { start: 0, end: 2 } },
      });
      expect(res.status, String(kind)).toBe(400);
    }
    expect(vi.mocked(assetRepo.findLiveByStorageKey)).toHaveBeenCalledWith("v/abc.mp4");
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  // inner#1825 §6.4: the worker reads the source and then the clips, in the order the user set.
  it("queues a join with the source key and the other clips' keys in order", async () => {
    vi.mocked(assetRepo.findLiveByStorageKey).mockImplementation(
      async (key: string) => ({ storageKey: key, kind: "video", sizeBytes: 1_000, durationSeconds: 4 }) as never,
    );
    const res = await post({
      tool: "video.join",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/v/a.mp4", duration: 4 },
      params: { crossfade: 0 },
      slots: { clips: [{ url: "https://assets.example.com/v/b.mp4" }, { url: "https://assets.example.com/v/c.mp4" }] },
    });

    expect(res.status).toBe(201);
    expect(mockQueueAdd.mock.calls[0]?.[1]).toMatchObject({
      sourceKey: "v/a.mp4",
      extraKeys: ["v/b.mp4", "v/c.mp4"],
    });
  });

  it("queues a one-input container tool without extra keys", async () => {
    await post({
      tool: "video.cut",
      node_ids: [NODE_A],
      source: { url: OURS, duration: 8 },
      params: { range: { start: 0, end: 2 } },
    });

    expect(mockQueueAdd.mock.calls[0]?.[1]).toMatchObject({ sourceKey: "v/abc.mp4" });
    expect(mockQueueAdd.mock.calls[0]?.[1]).not.toHaveProperty("extraKeys");
  });

  it("accepts a container source in our bucket whatever studio filed it", async () => {
    const res = await post({
      tool: "video.cut",
      node_ids: [NODE_A],
      source: { url: OURS, duration: 8 },
      params: { range: { start: 0, end: 2 } },
    });

    expect(res.status).toBe(201);
  });

  it("answers 503 when the pinned model is not served", async () => {
    vi.mocked(modelCatalog.getModelCatalog).mockReturnValue({
      image: [],
      video: [],
      audio: [],
      tts: [],
      three_d: [],
    } as never);
    const res = await post({
      tool: "image.upscale",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
    });

    expect(res.status).toBe(503);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
  });

  it("refuses a browser tool, which never reaches the server", async () => {
    const res = await post({
      tool: "image.crop",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
    });

    expect(res.status).toBe(422);
  });

  it("refuses a caller below editor on the project, before spending or opening a row", async () => {
    mocks.projectService.assertAccess.mockRejectedValue(new ForbiddenError("forbidden"));
    const res = await post({
      tool: "image.upscale",
      node_ids: [NODE_A],
      source: { url: "https://assets.example.com/i/a.png" },
    });

    expect(res.status).toBe(403);
    expect(mocks.projectService.assertAccess).toHaveBeenCalledWith(PID, "user-1", "editor");
    expect(mocks.creditHoldService.reserveCredits).not.toHaveBeenCalled();
    expect(mocks.taskService.create).not.toHaveBeenCalled();
    expect(mocks.nodeTaskService.open).not.toHaveBeenCalled();
  });
});
