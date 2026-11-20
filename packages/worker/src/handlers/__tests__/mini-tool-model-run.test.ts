// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A model mini-tool runs on the model its registry entry pins (inner#888 A11), as an ai_ instance (#1532 design
 * 4.7): the launch names the tool's own model, the modality and the number of outputs it writes, whatever the request
 * names. What the run hands on once its instance answers is `aigc-callback.test.ts`'s.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { DelayedError, type Job } from "bullmq";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";

const h = vi.hoisted(() => ({ launchSpecFor: vi.fn() }));

vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: async () => DEADLINE }));
vi.mock("@worker/handlers/model-task.js", () => ({ launchSpecFor: h.launchSpecFor }));
vi.mock("@worker/handlers/aigc/ai-instance.js", () => ({
  createAiInstance: vi.fn(async () => undefined),
  readAiInstance: vi.fn(),
  restartAiInstance: vi.fn(),
  terminateAiInstance: vi.fn(),
}));
vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  env: {},
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  getStreamRedis: vi.fn(),
  getWorkerConfig: () => ({ poll_interval: 3_000, lock_duration_ms: 30_000 }),
  getNodeTaskConfig: () => ({ final_check_lead_ms: 60_000 }),
}));
vi.mock("@breatic/domain", async (importOriginal) => ({
  ...(await importOriginal<typeof domainModule>()),
  modelCatalog: { getModelCatalog: () => ({ image: [], video: [], audio: [], tts: [], three_d: [] }) },
  taskService: { getByIdInternal: vi.fn(async () => null), markRunning: vi.fn(async () => new Date()), markFailed: vi.fn() },
  taskRepo: { recordCallbackMode: vi.fn(async () => undefined) },
  openAigcOutputs: vi.fn(async () => [{ storageKey: "k.mp4", contentType: "video/mp4" }]),
}));

import { runTask } from "@worker/handlers/dispatch.js";

const DEADLINE = 1_800_000_000_000;

/**
 * A mini-tool job on its first pickup.
 * @param toolId - The tool.
 * @param params - What the request named.
 * @returns The job.
 */
function toolJob(toolId: string, params: Record<string, unknown>): Job {
  return {
    id: "job-1",
    attemptsMade: 0,
    stalledCounter: 0,
    opts: { attempts: 3 },
    moveToDelayed: vi.fn(),
    updateData: vi.fn(),
    data: { taskId: "task-1", taskType: "video", userId: "u1", projectId: "p1", source: "mini_tool", toolId, params },
  } as unknown as Job;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.launchSpecFor.mockResolvedValue({ spec: {}, sealedKeys: "sealed" });
});

describe("a model mini-tool", () => {
  it("runs on the pinned model, under the tool's modality, writing the tool's outputs", async () => {
    const params = { prompt: "keep going", model: "some-other-model", video: "https://cdn/x.mp4" };

    await expect(runTask(toolJob("video.extend", params), "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.launchSpecFor).toHaveBeenCalledExactlyOnceWith({
      taskId: "task-1",
      modality: "video",
      model: "seedance-2.5-video-extend",
      params,
      projectId: "p1",
      outputCount: 1,
      deadlineAt: DEADLINE,
    });
  });
});
