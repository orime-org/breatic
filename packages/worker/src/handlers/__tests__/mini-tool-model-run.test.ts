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
vi.mock("@breatic/domain", () => ({
  taskService: {},
  nodeHistoryService: {},
  settleTaskForNode: vi.fn(),
  creditsForUsd: (usd: number) => usd * 100,
}));
vi.mock("@worker/handlers/model-task.js", () => ({ runModelTask: h.runModelTask, abandonedCosts: async () => [] }));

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
  it("runs on the pinned model, under the tool's modality, writing the tool's outputs", async () => {
    const params = { prompt: "keep going", model: "some-other-model", video: "https://cdn/x.mp4" };

    await runMiniTool({ toolId: "video.extend", params, ...RUN });

    expect(h.runModelTask).toHaveBeenCalledExactlyOnceWith({
      taskId: "task-1",
      modality: "video",
      model: "seedance-2.5-video-extend",
      params,
      projectId: "p1",
      outputCount: 1,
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

  it("runs on the picked option's model, the pick kept off the model's params", async () => {
    await runMiniTool({ toolId: "audio.separate", params: { audio: AUDIO, split: "stems" }, ...RUN });

    expect(h.runModelTask).toHaveBeenCalledWith(expect.objectContaining({
      model: "seed-audio-1.5-stem-separation",
      modality: "audio",
      params: { audio: AUDIO },
      outputCount: 3,
    }));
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
