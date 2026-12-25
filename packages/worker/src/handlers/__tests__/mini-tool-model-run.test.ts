// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A model mini-tool runs on the model its registry entry pins (inner#888 A11), as a model run through provider
 * (inner#1743): the tool's own model, the modality and the number of outputs it writes, whatever the request names.
 * How the run's prompt and params are made ready is `model-task.test.ts`'s.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ runModelTask: vi.fn() }));

vi.mock("@breatic/core", () => ({
  env: {},
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  getStreamRedis: vi.fn(),
  getWorkerConfig: vi.fn(),
  getAgentConfig: vi.fn(),
  projectActivitiesRepo: {},
  publishActivityNew: vi.fn(),
  getStorageAdapter: vi.fn(),
  NotFoundError: class NotFoundError extends Error {},
}));
vi.mock("@breatic/domain", async () => ({
  // The real grading, so a failed run is logged and stored as it is.
  ...(await import("@domain/provider/grade-failure.js")),
  taskService: {},
  nodeHistoryService: {},
  settleTaskForNode: vi.fn(),
  creditsForUsd: (usd: number) => usd * 100,
}));
vi.mock("@worker/handlers/model-task.js", () => ({ runModelTask: h.runModelTask, abandonedCosts: async () => ({ held: [], unanswered: false }) }));

import { encodeTaskFailure } from "@breatic/shared";
import { runMiniTool } from "@worker/handlers/dispatch.js";
import { MediaRunFailed } from "@worker/handlers/media-run.js";
import { settlesNow } from "@worker/handlers/understand-failure.js";

const RUN = { userId: "u1", projectId: "p1", taskId: "task-1", deadlineAt: 1_800_000_000_000, lastAttempt: true };

beforeEach(() => {
  h.runModelTask.mockReset();
  h.runModelTask.mockResolvedValue({ outputs: [{ kind: "url", url: "https://cdn/out.mp4" }], costs: [], servedBy: "wavespeed", passedOverCosts: [] });
});

describe("a mini-tool the registry no longer holds", () => {
  it("ends its queued run at once as a failed run, sending nothing, with a cause each viewer reads in their language (inner#2312)", async () => {
    const outcome = runMiniTool({ toolId: "audio.withdrawn", params: {}, ...RUN });
    await expect(outcome).rejects.toBeInstanceOf(MediaRunFailed);
    await expect(outcome).rejects.toMatchObject({ message: encodeTaskFailure("tool_not_offered") });
    const thrown = await outcome.catch((error: unknown) => error);
    expect(settlesNow(thrown, false)).toBe(true);
    expect(h.runModelTask).not.toHaveBeenCalled();
  });
});

describe("a model mini-tool", () => {
  it("runs on the pinned model, under the tool's modality, every output handed back for the tool to pick from", async () => {
    const params = { prompt: "keep going", model: "some-other-model", video: "https://cdn/x.mp4" };

    await runMiniTool({ toolId: "video.extend", params, ...RUN });

    expect(h.runModelTask).toHaveBeenCalledExactlyOnceWith({
      taskId: "task-1",
      modality: "video",
      model: "seedance-2.5-video-extend",
      params,
      projectId: "p1",
      deadlineAt: RUN.deadlineAt,
      lastAttempt: true,
      actorUserId: RUN.userId,
      feature: "mini_tool",
    });
  });

  it("hands on what the run produced, the model it ran on and who served it", async () => {
    const run = await runMiniTool({ toolId: "image.remove-bg", params: {}, ...RUN });

    // The vendor-returned fact the task row is given before its outputs are stored (inner#2072 design 4.7).
    expect(run).toEqual({
      result: { outputs: [{ url: "https://cdn/out.mp4" }], model: "bria-remove-background" },
      credits: 0,
      pending: [],
      servedBy: "wavespeed",
      fact: {
        runDone: {
          outputs: [{ url: "https://cdn/out.mp4" }],
          model: "bria-remove-background",
          credits: 0,
          pending: [],
          servedBy: "wavespeed",
          passedOverCosts: [],
        },
        inline: [undefined],
      },
    });
  });

  it("records a run on the payer's own key as mini-tool usage (inner#1953)", async () => {
    const run = await runMiniTool({ toolId: "image.remove-bg", params: {}, ...RUN, keyId: "media-row" });

    expect(run.recordAs).toMatchObject({ feature: "mini_tool", model: "bria-remove-background", keyId: "media-row" });
  });
});

describe("a model mini-tool whose user picked how it runs (inner#2082)", () => {
  const AUDIO = "https://cdn/in.mp3";

  it("runs on the picked option's model, the pick kept off the model's params, every output handed back for the match", async () => {
    await runMiniTool({ toolId: "audio.separate", params: { audio: AUDIO, split: "stems" }, ...RUN });

    expect(h.runModelTask).toHaveBeenCalledWith(expect.objectContaining({
      model: "seed-audio-1.5-stem-separation",
      modality: "audio",
      params: { audio: AUDIO },
    }));
    // A count would cut the answer by position before its tracks are matched to the nodes.
    expect(h.runModelTask.mock.calls[0]![0]).not.toHaveProperty("outputCount");
  });

  it("finds a node's track past the first outputs, dropping tracks no node waits for", async () => {
    h.runModelTask.mockResolvedValue({
      outputs: [
        { kind: "url", url: "https://cdn/speaker-1.mp3", label: "speaker" },
        { kind: "url", url: "https://cdn/speaker-2.mp3", label: "speaker" },
        { kind: "url", url: "https://cdn/sfx.mp3", label: "sfx" },
        { kind: "url", url: "https://cdn/vocals.mp3", label: "vocals" },
        { kind: "url", url: "https://cdn/bgm.mp3", label: "bgm" },
      ],
      costs: [],
      servedBy: "openrouter",
      passedOverCosts: [],
    });

    const run = await runMiniTool({ toolId: "audio.separate", params: { audio: AUDIO, split: "stems" }, ...RUN });

    const laid = [{ url: "https://cdn/speaker-1.mp3" }, { url: "https://cdn/sfx.mp3" }, { url: "https://cdn/bgm.mp3" }];
    expect(run.result).toEqual({ outputs: laid, model: "seed-audio-1.5-stem-separation" });
    expect(run.fact?.runDone.outputs).toEqual(laid);
  });

  it("puts each track on the node waiting for its type, and names the node whose track never came", async () => {
    h.runModelTask.mockResolvedValue({
      outputs: [
        { kind: "url", url: "https://cdn/music.mp3", label: "bgm" },
        { kind: "url", url: "https://cdn/speech.mp3", label: "speaker" },
        { kind: "url", url: "https://cdn/other.mp3", label: "vocals" },
      ],
      costs: [],
      servedBy: "openrouter",
      passedOverCosts: [],
    });

    const run = await runMiniTool({ toolId: "audio.separate", params: { audio: AUDIO, split: "stems" }, ...RUN });

    const missing = [{ index: 1, reason: encodeTaskFailure("track_missing", { track: "sfx" }) }];
    expect(run.result).toEqual({ outputs: [{ url: "https://cdn/speech.mp3" }, { url: "https://cdn/music.mp3" }], model: "seed-audio-1.5-stem-separation", missing });
    expect(run.fact?.runDone).toMatchObject({ outputs: [{ url: "https://cdn/speech.mp3" }, { url: "https://cdn/music.mp3" }], missing });
  });
});

// inner#2370: Suno answers two sets of the same tracks; each node takes its track from the first set.
describe("Suno's splits, answered twice over", () => {
  const AUDIO = "https://cdn/in.mp3";
  const INSTRUMENTS = ["vocals", "backing_vocals", "drums", "bass", "guitar", "keys", "strings", "synth", "percussion", "brass", "woodwinds", "fx"];

  it("puts each of the twelve instrument tracks on its node from the first set", async () => {
    const answered = [1, 2].flatMap((set) => INSTRUMENTS.map((track) => ({ kind: "url" as const, url: `https://cdn/${track}-${String(set)}.mp3`, label: track })));
    h.runModelTask.mockResolvedValue({ outputs: answered, costs: [], servedBy: "orime", passedOverCosts: [] });

    const run = await runMiniTool({ toolId: "audio.separate", params: { audio: AUDIO, split: "suno_instruments" }, ...RUN });

    const laid = INSTRUMENTS.map((track) => ({ url: `https://cdn/${track}-1.mp3` }));
    expect(run.result).toEqual({ outputs: laid, model: "suno-stems-all" });
  });

  it("puts the vocals and the instrumental on their nodes from the first set", async () => {
    h.runModelTask.mockResolvedValue({
      outputs: [
        { kind: "url", url: "https://cdn/vocals-1.mp3", label: "vocals" },
        { kind: "url", url: "https://cdn/instrumental-1.mp3", label: "instrumental" },
        { kind: "url", url: "https://cdn/vocals-2.mp3", label: "vocals" },
        { kind: "url", url: "https://cdn/instrumental-2.mp3", label: "instrumental" },
      ],
      costs: [],
      servedBy: "orime",
      passedOverCosts: [],
    });

    const run = await runMiniTool({ toolId: "audio.separate", params: { audio: AUDIO, split: "suno_vocals" }, ...RUN });

    expect(run.result).toEqual({ outputs: [{ url: "https://cdn/vocals-1.mp3" }, { url: "https://cdn/instrumental-1.mp3" }], model: "suno-stems" });
  });
});

describe("Suno Extend's two songs", () => {
  const AUDIO = "https://cdn/in.mp3";
  it("puts one song on each of its two nodes", async () => {
    h.runModelTask.mockResolvedValue({
      outputs: [{ kind: "url", url: "https://cdn/take-1.mp3" }, { kind: "url", url: "https://cdn/take-2.mp3" }],
      costs: [],
      servedBy: "orime",
      passedOverCosts: [],
    });

    const run = await runMiniTool({ toolId: "audio.extend", params: { audio: AUDIO, continue_at: 80, prompt: "la la" }, ...RUN });

    expect(run.result).toEqual({ outputs: [{ url: "https://cdn/take-1.mp3" }, { url: "https://cdn/take-2.mp3" }], model: "suno-extend" });
  });

  it("lands the one song a request returned and fails the other node alone", async () => {
    h.runModelTask.mockResolvedValue({ outputs: [{ kind: "url", url: "https://cdn/take-1.mp3" }], costs: [], servedBy: "orime", passedOverCosts: [] });

    const run = await runMiniTool({ toolId: "audio.extend", params: { audio: AUDIO, continue_at: 80, prompt: "la la" }, ...RUN });

    const missing = [{ index: 1, reason: "no_result" }];
    expect(run.result).toEqual({ outputs: [{ url: "https://cdn/take-1.mp3" }], model: "suno-extend", missing });
    expect(run.fact?.runDone).toMatchObject({ outputs: [{ url: "https://cdn/take-1.mp3" }], missing });
  });
});

describe("a model mini-tool whose upstream answers more than the result it writes (inner#2082)", () => {
  it("stores the dubbed video, not the subtitles or the audio answered beside it", async () => {
    h.runModelTask.mockResolvedValue({
      outputs: [
        { kind: "url", url: "https://cdn/dub.srt" },
        { kind: "url", url: "https://cdn/dub.mp3" },
        { kind: "url", url: "https://cdn/dub.mp4?sig=1" },
      ],
      costs: [],
      servedBy: "wavespeed",
      passedOverCosts: [],
    });

    const run = await runMiniTool({ toolId: "video.translate", params: { video: "https://cdn/in.mp4", language: "en" }, ...RUN });

    expect(h.runModelTask.mock.calls[0]![0]).not.toHaveProperty("outputCount");
    expect(run.result).toMatchObject({ outputs: [{ url: "https://cdn/dub.mp4?sig=1" }] });
    expect(run.fact?.runDone.outputs).toEqual([{ url: "https://cdn/dub.mp4?sig=1" }]);
  });

  it("picks by the type bytes were answered as", async () => {
    h.runModelTask.mockResolvedValue({
      outputs: [
        { kind: "bytes", bytes: new Uint8Array([1]), contentType: "application/x-subrip" },
        { kind: "bytes", bytes: new Uint8Array([2]), contentType: "video/mp4" },
      ],
      costs: [],
      servedBy: "wavespeed",
      passedOverCosts: [],
    });

    const run = await runMiniTool({ toolId: "video.translate", params: { video: "https://cdn/in.mp4" }, ...RUN });

    expect(run.fact?.runDone.outputs).toEqual([{ inline: true, contentType: "video/mp4" }]);
  });

  it("keeps the first output of a tool whose upstream names no type, as before", async () => {
    h.runModelTask.mockResolvedValue({
      outputs: [{ kind: "url", url: "https://cdn/a" }, { kind: "url", url: "https://cdn/b" }],
      costs: [],
      servedBy: "wavespeed",
      passedOverCosts: [],
    });

    const run = await runMiniTool({ toolId: "image.remove-bg", params: {}, ...RUN });

    expect(run.result).toMatchObject({ outputs: [{ url: "https://cdn/a" }] });
  });
});

// inner#2467: a layer run makes as many pictures as the source holds layers, known only once the vendor answers.
describe("a model mini-tool whose one node takes every result", () => {
  const picture = (n: number): { kind: "url"; url: string } => ({ kind: "url", url: `https://cdn/layer-${String(n)}.png` });
  const answered = (outputs: unknown[]): unknown => ({ outputs, costs: [], servedBy: "wavespeed", passedOverCosts: [] });

  it("keeps every picture in the order answered, in the result and the fact", async () => {
    h.runModelTask.mockResolvedValue(answered(Array.from({ length: 23 }, (_, n) => picture(n))));

    const run = await runMiniTool({ toolId: "image.layers", params: { image: "https://cdn/in.png", max_images: 100 }, ...RUN });

    const all = Array.from({ length: 23 }, (_, n) => ({ url: `https://cdn/layer-${String(n)}.png` }));
    expect(run.result).toEqual({ outputs: all, model: "seedream-v5.5-layer-decomposition" });
    expect(run.fact?.runDone.outputs).toEqual(all);
    expect(run.fact?.inline).toHaveLength(23);
  });

  it("keeps the one picture a run answered, naming no node as missing", async () => {
    h.runModelTask.mockResolvedValue(answered([picture(0)]));

    const run = await runMiniTool({ toolId: "image.series", params: { images: ["https://cdn/in.png"], max_images: 4 }, ...RUN });

    expect(run.result).toEqual({ outputs: [{ url: "https://cdn/layer-0.png" }], model: "seedream-v5.0-lite-edit-sequential" });
  });

  it("drops what is no picture beside them", async () => {
    h.runModelTask.mockResolvedValue(answered([picture(0), { kind: "url", url: "https://cdn/layers.json" }, picture(1)]));

    const run = await runMiniTool({ toolId: "image.layers", params: {}, ...RUN });

    expect(run.result).toMatchObject({ outputs: [{ url: "https://cdn/layer-0.png" }, { url: "https://cdn/layer-1.png" }] });
  });
});
