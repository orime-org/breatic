// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a generation's output is stored as, and what `persistOutputs` accepts
 * (#181, #1532 design 4.7).
 *
 * A model run's outputs are stored by its ai_ instance against grants opened
 * before it starts, so the key's extension and the served type are declared on
 * the grant, off the model's declared output type or else the task type's.
 * `persistOutputs` then accepts only media that is already ours and takes the
 * registered row's canonical URL for it.
 *
 * No real Redis / DB / storage — everything is mocked.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";
import { DelayedError, type Job } from "bullmq";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";

const h = vi.hoisted(() => ({
  openAigcOutputs: vi.fn(),
  getByIdInternal: vi.fn(),
  resolveRegisteredProjectMedia: vi.fn(),
}));

// Owned-object acceptance is covered against PostgreSQL in the cross-service
// suite; this suite isolates the output from the Project directory.
vi.mock("@worker/services/project-media.service.js", () => ({
  resolveRegisteredProjectMedia: h.resolveRegisteredProjectMedia,
}));
vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: async () => DEADLINE }));
vi.mock("@worker/handlers/model-task.js", () => ({
  launchSpecFor: vi.fn(async () => ({ spec: {}, sealedKeys: "sealed" })),
}));
vi.mock("@worker/handlers/aigc/ai-instance.js", () => ({
  createAiInstance: vi.fn(async () => undefined),
  readAiInstance: vi.fn(),
  restartAiInstance: vi.fn(),
  terminateAiInstance: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  getStorageAdapter: vi.fn().mockResolvedValue({
    // Only a URL already in our own bucket answers with a key.
    keyFromUrl: (url: string) =>
      url.startsWith("https://our-bucket/") ? url.slice("https://our-bucket/".length) : null,
    publicUrl: (key: string) => `https://our-bucket/${key}`,
  }),
  getStreamRedis: vi.fn(),
  getWorkerConfig: () => ({ poll_interval: 3_000, lock_duration_ms: 30_000 }),
  getNodeTaskConfig: () => ({ final_check_lead_ms: 60_000 }),
  env: { ENV: "test", CREDIT_MULTIPLIER: 1 },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  NotFoundError: class NotFoundError extends Error {},
}));
vi.mock("@breatic/domain", async (importOriginal) => ({
  ...(await importOriginal<typeof domainModule>()),
  // The catalog serves only models with a key set, and tests set none; this
  // holds one model that declares what it returns and one that does not.
  modelCatalog: {
    getModelCatalog: () => ({
      image: [],
      video: [],
      audio: [
        { name: "veed-clean-audio", output_type: "audio/wav" },
        { name: "plain-audio" },
      ],
      tts: [],
      three_d: [],
    }),
  },
  taskService: {
    getByIdInternal: h.getByIdInternal,
    markRunning: vi.fn(async () => new Date(Date.now() - 1_000)),
    markFailed: vi.fn(),
  },
  taskRepo: { recordCallbackMode: vi.fn(async () => undefined) },
  openAigcOutputs: h.openAigcOutputs,
}));

import { declaredOutputType, persistOutputs, runTask } from "@worker/handlers/dispatch.js";

const DEADLINE = Date.now() + 3_600_000;

/**
 * A model run's job, as the queue hands it over on its first pickup.
 * @param model - The model it runs.
 * @returns The job.
 */
function audioJob(model: string): Job {
  return {
    id: "job-1",
    attemptsMade: 0,
    stalledCounter: 0,
    opts: { attempts: 3 },
    moveToDelayed: vi.fn(),
    updateData: vi.fn(),
    data: { taskId: "t1", taskType: "audio", userId: "u1", projectId: "p1", params: { prompt: "x" }, model },
  } as unknown as Job;
}

/**
 * The output kind the run's grant was opened under.
 * @returns It.
 */
function grantedKind(): unknown {
  return (h.openAigcOutputs.mock.calls[0]?.[0] as { outputs: unknown[] }).outputs[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getByIdInternal.mockResolvedValue(null);
  h.openAigcOutputs.mockResolvedValue([{ storageKey: "k.wav", contentType: "audio/wav" }]);
  h.resolveRegisteredProjectMedia.mockImplementation(async (_projectId: string, url: string) => ({
    assetId: "a1",
    fileUrl: url,
    coverUrl: null,
    width: null,
    height: null,
    durationSeconds: null,
    mimeType: null,
    sizeBytes: null,
  }));
});

// inner#1305 §7.4: a model that declares what it returns is stored as that,
// key and served type alike; the rest keep the task type's.
describe("the type a declared output is stored as", () => {
  it("names a run's key and type after the model's declared output", async () => {
    await expect(runTask(audioJob("veed-clean-audio"), "lock")).rejects.toBeInstanceOf(DelayedError);
    expect(grantedKind()).toMatchObject({ ext: ".wav", contentType: "audio/wav" });
  });

  // A mini-tool's job carries no model: a model tool's comes from the
  // registry, which is what its run is pinned to.
  it("reads the declared output of the model a mini-tool is pinned to", () => {
    expect(declaredOutputType(undefined, "audio.enhance")).toBe("audio/wav");
  });

  it("reads none for a container mini-tool or a model that declares nothing", () => {
    expect(declaredOutputType(undefined, "audio.denoise")).toBeUndefined();
    expect(declaredOutputType(undefined, undefined)).toBeUndefined();
  });

  it("keeps the task type's when the model declares nothing", async () => {
    await expect(runTask(audioJob("plain-audio"), "lock")).rejects.toBeInstanceOf(DelayedError);
    expect(grantedKind()).toMatchObject({ ext: ".mp3", contentType: "audio/mpeg" });
  });
});

describe("persistOutputs — registered media only", () => {
  it("leaves a url already ours alone", async () => {
    // A container mini-tool's output was stored and registered before it
    // reaches here. Pulling our own object would store a second copy of it.
    const oursUrl = "https://our-bucket/image/2026-01-01/local-tool.png";

    const out = await persistOutputs([{ url: oursUrl }], { projectId: "p1", taskId: "t1" });

    expect(out[0]!.url).toBe(oursUrl);
  });

  it("fails the task on an output that is not stored with us", async () => {
    await expect(
      persistOutputs([{ url: "https://provider.example/tmp/out.png" }], { projectId: "p1", taskId: "t1" }),
    ).rejects.toThrow("not stored with us");
    expect(h.resolveRegisteredProjectMedia).not.toHaveBeenCalled();
  });
});
