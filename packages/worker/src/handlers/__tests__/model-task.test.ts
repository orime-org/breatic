// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A model run, a canvas generation or a model mini-tool, as provider is handed it (inner#1743): the prompt lifted
 * out before the params are validated (#1967), the run laid out in our param names, the route the estimate used,
 * Nano Banana 2's prompt rewritten only when the run is opened, and what a task from before provider left behind.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as sharedModule from "@breatic/shared";
import type { LegacyRows, MediaInput } from "@breatic/provider/media";

const h = vi.hoisted(() => ({
  runMedia: vi.fn(),
  rewrittenPrompt: vi.fn(),
  preparedFiles: vi.fn(),
  createMediaRunner: vi.fn(),
  getByIdInternal: vi.fn(),
  listSteps: vi.fn(),
  resolveOwnerStudioId: vi.fn(),
  findLiveByStorageKey: vi.fn(),
  getProviderTicket: vi.fn(),
}));

vi.mock("@breatic/core", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  getWorkerConfig: () => ({ poll_interval: 5000 }),
  getUnderstandConfig: () => ({ max_media_bytes: 20_000_000 }),
  getStorageAdapter: async () => ({ keyFromUrl: (url: string) => (url.startsWith("https://assets/") ? url.slice("https://assets/".length) : null) }),
}));
vi.mock("@breatic/domain", () => ({
  RESULT_STEP: "generationResult",
  // As domain's: the reference on the result's step, or on the task row for the first result.
  draftRefOf: async (taskId: string, resultIndex: number): Promise<string | undefined> => {
    const steps = (await h.listSteps(taskId)) as Array<{ position: number; output: { type?: string; draftRef?: unknown } }>;
    const step = steps.find((s) => s.position === resultIndex && s.output.type === "generationResult");
    const ref = step !== undefined ? step.output.draftRef : resultIndex === 0 ? ((await h.getByIdInternal(taskId)) as { result?: { draftRef?: unknown } } | null)?.result?.draftRef : undefined;
    return typeof ref === "string" ? ref : undefined;
  },
  provider: () => ({ name: "the-provider" }),
  taskRepo: { getProviderTicket: h.getProviderTicket },
  taskService: { getByIdInternal: h.getByIdInternal },
  upstreamStepRepo: { listSteps: h.listSteps },
  upstreamCloneRepo: { name: "upstreamCloneRepo" },
  assetService: { resolveOwnerStudioId: h.resolveOwnerStudioId },
  assetRepo: { findLiveByStorageKey: h.findLiveByStorageKey },
}));
vi.mock("@breatic/shared", async (importOriginal) => ({ ...(await importOriginal<typeof sharedModule>()) }));
vi.mock("@breatic/provider/media", async (importOriginal) => ({ ...(await importOriginal<object>()), createMediaRunner: h.createMediaRunner }));
vi.mock("@worker/handlers/media-run.js", () => ({ runMedia: h.runMedia }));
vi.mock("@worker/handlers/prepare-files.js", () => ({ preparedFiles: h.preparedFiles }));
vi.mock("@worker/handlers/prompt-rewrite.js", () => ({ rewrittenPrompt: h.rewrittenPrompt, REWRITTEN_MODELS: new Set(["nano-banana-2"]) }));
// The validator behaves like the real one: it drops every key the model does not declare.
vi.mock("@worker/handlers/model-params.js", () => ({
  validateModelParams: (_modality: string, model: string, params: Record<string, unknown>): [string, Record<string, unknown>] => {
    const declared = MODELS[model]!.params;
    return [model, Object.fromEntries(Object.entries(params).filter(([k]) => k in declared))];
  },
  entryOf: (_modality: string, model: string): unknown => MODELS[model],
}));

/** The catalog entries the runs below use; none declares a `prompt`. */
const MODELS: Record<string, { name: string; takes_prompt: boolean; mode?: string; params: Record<string, object> }> = {
  "kling-o3-pro": { name: "kling-o3-pro", takes_prompt: true, params: { image: { fill: "canvas" }, duration: { fill: "panel" } } },
  "nano-banana-2": {
    name: "nano-banana-2",
    takes_prompt: true,
    params: { resolution: { fill: "panel" }, enable_camera: { fill: "panel" }, camera: { fill: "panel" } },
  },
  // A Seedance 2.5 draft run (inner#2410): its switch is a param of its own.
  "seedance-2.5-text-to-video": {
    name: "seedance-2.5-text-to-video",
    takes_prompt: true,
    params: { draft: { fill: "panel" }, resolution: { fill: "panel" }, duration: { fill: "panel" } },
  },
  // The final of a Seedance 2.5 draft (inner#2410): the reference, the target resolution and the three estimate params.
  "seedance-2.5-draft-final": {
    name: "seedance-2.5-draft-final",
    takes_prompt: false,
    mode: "final",
    params: { draft: { fill: "tool" }, resolution: { fill: "panel" }, duration: { fill: "tool" }, aspect_ratio: { fill: "tool" }, video_seconds: { fill: "tool" } },
  },
  // The final of a Kling 4.5 draft (inner#2425): the reference, the 1080p target and the draft's length.
  "kling-v4.5-preview-draft-final": {
    name: "kling-v4.5-preview-draft-final",
    takes_prompt: false,
    mode: "final",
    params: { draft: { fill: "tool" }, resolution: { fill: "panel" }, duration: { fill: "tool" } },
  },
};

import type { MediaRunDeps } from "@worker/handlers/media-run.js";
import { runModelTask, type ModelTask } from "@worker/handlers/model-task.js";

const TASK: ModelTask = {
  taskId: "task-1",
  actorUserId: "user-1",
  feature: "canvas_generation",
  modality: "video",
  model: "kling-o3-pro",
  params: { prompt: "a <b>drone</b> shot", image: "https://cdn/x.png", duration: 5, node_ids: ["n1"], project_id: "p1", model: "x", stray: 1 },
  projectId: "p1",
  outputCount: 1,
  deadlineAt: Date.now() + 60_000,
};

/**
 * The run handed to runMedia, and the input it builds for a task that left the given rows.
 * @param task - The task.
 * @param legacy - What the task left behind.
 * @returns The run and its input.
 */
async function handed(task: ModelTask, legacy: LegacyRows = {}): Promise<{ run: Record<string, unknown>; input: MediaInput }> {
  await runModelTask(task);
  const [run] = h.runMedia.mock.calls.at(-1)! as [{ input: (rows: LegacyRows) => Promise<MediaInput> } & Record<string, unknown>];
  return { run, input: await run.input(legacy) };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.preparedFiles.mockImplementation(async (params: unknown) => params);
  h.runMedia.mockResolvedValue({ outputs: [], costs: [], servedBy: "wavespeed" });
  h.resolveOwnerStudioId.mockResolvedValue("studio-1");
  h.rewrittenPrompt.mockResolvedValue({ prompt: '{"subject":"rewritten"}' });
});

describe("runModelTask", () => {
  it("hands provider the cleaned prompt and only the declared params, under our names", async () => {
    const { run, input } = await handed(TASK);

    expect(input).toEqual({ prompt: "a drone shot", params: { image: "https://cdn/x.png", duration: 5 } });
    expect(run).toMatchObject({ taskId: "task-1", studioId: "studio-1", model: "kling-o3-pro", outputCount: 1, deadlineAt: TASK.deadlineAt });
    // An entry that declares no display name is known by its name.
    expect(run).toMatchObject({ displayName: "kling-o3-pro" });
  });

  it("runs on the route the estimate used, and on the default one when the task names none", async () => {
    const pinned = await handed({ ...TASK, params: { ...TASK.params, route: { mode: "upstream", upstream: "wavespeed" } } });
    expect(pinned.run.route).toEqual({ mode: "upstream", upstream: "wavespeed" });
    expect(pinned.input.params).not.toHaveProperty("route");

    expect((await handed(TASK)).run.route).toEqual({ mode: "default" });
  });

  it("leaves the clone cache alone for a task with no project", async () => {
    const { run } = await handed({ ...TASK, projectId: undefined });
    expect(run.studioId).toBeNull();
    expect(h.resolveOwnerStudioId).not.toHaveBeenCalled();
  });

  it("reads a source's hash, length and size off its asset, and nothing for a url that is not ours", async () => {
    h.findLiveByStorageKey.mockImplementation(async (key: string) => (key === "k/a.mp3" ? { contentHash: "sha-1", durationSeconds: 7.5, width: 1280, height: 720 } : null));
    await runModelTask(TASK);
    const deps = h.runMedia.mock.calls[0]![1] as MediaRunDeps;

    expect(await deps.sourceOf("https://assets/k/a.mp3")).toEqual({ sha256: "sha-1", durationSeconds: 7.5, width: 1280, height: 720 });
    expect(h.findLiveByStorageKey).toHaveBeenCalledWith("k/a.mp3");
    expect(await deps.sourceOf("https://assets/k/a.mp3.agent-v1-4096-q90.jpg")).toMatchObject({ sha256: "sha-1" });
    expect(await deps.sourceOf("https://assets/k/a.mp3.model-v1-192k.mp3")).toMatchObject({ sha256: "sha-1", durationSeconds: 7.5 });
    expect(await deps.sourceOf("https://assets/k/gone.mp3")).toBeNull();
    expect(await deps.sourceOf("https://elsewhere/a.png")).toBeNull();
  });

  it("builds the process's one media runner once, with the reading limit and the poll pace", async () => {
    // A fresh module, so the runner an earlier case built does not count.
    vi.resetModules();
    h.createMediaRunner.mockReturnValue({ name: "runner" });
    const fresh = await import("@worker/handlers/model-task.js");
    await fresh.runModelTask(TASK);
    await fresh.runModelTask(TASK);

    expect(h.createMediaRunner).toHaveBeenCalledTimes(1);
    expect(h.createMediaRunner).toHaveBeenCalledWith({ name: "the-provider" }, { mediaLimits: { maxMediaBytes: 20_000_000 }, pollIntervalMs: 5000 });
  });
});

describe("what a task from before provider left behind", () => {
  it("hands over its stored vendor task id and its steps, the container job left out", async () => {
    h.getByIdInternal.mockResolvedValue({ providerTaskId: "pred-0" });
    const step = { id: "s1", position: 0, kind: "generate", endpoint: "kwaivgi/x", itemIndex: null, status: "submitted", predictionId: "pred-1", output: {}, inlineCostUsd: 0 };
    h.listSteps.mockResolvedValue([step, { ...step, id: "s2", position: 1, kind: "container_job" }]);
    await runModelTask(TASK);
    const deps = h.runMedia.mock.calls[0]![1] as { legacy(taskId: string): Promise<LegacyRows> };

    expect(await deps.legacy("task-1")).toEqual({
      providerTaskId: "pred-0",
      steps: [{ position: 0, kind: "generate", endpoint: "kwaivgi/x", status: "submitted", predictionId: "pred-1", output: {}, inlineCostUsd: 0 }],
    });
  });
});

describe("Nano Banana 2's rewrite", () => {
  const NANO: ModelTask = { ...TASK, modality: "image", model: "nano-banana-2", params: { prompt: "a cat", resolution: "1k", enable_camera: true, camera: "ARRI Alexa 35" } };

  it("rewrites a new run's prompt, the catalog's own shape as its fallback", async () => {
    const { input } = await handed(NANO);

    expect(input.prompt).toBe('{"subject":"rewritten"}');
    expect(h.rewrittenPrompt).toHaveBeenCalledWith(
      "a cat",
      { resolution: "1k", enable_camera: true, camera: "ARRI Alexa 35" },
      JSON.stringify({ subject: "a cat", technical: { camera: "ARRI Alexa 35" } }),
      NANO.deadlineAt,
      undefined,
    );
    expect(input.params).toEqual({ resolution: "1k" });
  });

  it("rewrites a run from before provider whose generate step was never submitted", async () => {
    const pending = { position: 0, kind: "generate", endpoint: "google/nano-banana-2", status: "pending", predictionId: null, output: {}, inlineCostUsd: 0 } as const;
    expect((await handed(NANO, { steps: [pending] })).input.prompt).toBe('{"subject":"rewritten"}');
  });

  it("does not rewrite a run whose generate step an upstream already took", async () => {
    const submitted = { position: 0, kind: "generate", endpoint: "google/nano-banana-2", status: "submitted", predictionId: "pred-1", output: {}, inlineCostUsd: 0 } as const;
    const camera = JSON.stringify({ subject: "a cat", technical: { camera: "ARRI Alexa 35" } });

    expect((await handed(NANO, { steps: [submitted] })).input.prompt).toBe(camera);
    expect((await handed(NANO, { providerTaskId: "pred-0" })).input.prompt).toBe(camera);
    expect(h.rewrittenPrompt).not.toHaveBeenCalled();
  });

  it("leaves every other model's prompt as written", async () => {
    await handed(TASK);
    expect(h.rewrittenPrompt).not.toHaveBeenCalled();
  });
});

describe("the pictures a model does not take as they are (inner#2134)", () => {
  it("are replaced before the run goes out, their messages waking the task's job", async () => {
    h.preparedFiles.mockResolvedValue({ image: "https://cdn/x.jpg", duration: 5 });
    const { input } = await handed({ ...TASK, sync: { job: { id: "job-9" } as never, token: "t" } });

    expect(input.params).toEqual({ image: "https://cdn/x.jpg", duration: 5 });
    expect(h.preparedFiles).toHaveBeenCalledWith({ image: "https://cdn/x.png", duration: 5 }, MODELS["kling-o3-pro"]!.params, {
      taskId: "task-1", deadlineAt: TASK.deadlineAt, waiter: { queue: "tasks", jobId: "job-9" },
    });
  });

  it("are waited for before the prompt rewrite, which is paid for", async () => {
    h.preparedFiles.mockRejectedValue(new Error("still running"));
    await expect(handed({ ...TASK, modality: "image", model: "nano-banana-2" })).rejects.toThrow("still running");
    expect(h.rewrittenPrompt).not.toHaveBeenCalled();
  });

  it("are left alone for a run from before provider that an upstream already took", async () => {
    await handed(TASK, { providerTaskId: "pred-1", steps: [] });
    expect(h.preparedFiles).not.toHaveBeenCalled();
  });
});

describe("abandonedCosts", () => {
  const HELD = [{ state: "pending", lookup: { upstream: "wavespeed" } }];
  const SEND = { version: 3, phase: "send", steps: [{ kind: "generate", status: "planned" }] };

  it.each([
    ["a send that got no answer", { ticket: SEND, sendingAt: new Date() }, HELD],
    ["a send that never went out", { ticket: SEND, sendingAt: null }, HELD],
    ["a task holding no ticket", { ticket: null, sendingAt: null }, []],
  ])("tells what %s cost", async (_what, stored, told) => {
    vi.resetModules();
    const abandon = vi.fn(() => ({ costs: HELD }));
    h.createMediaRunner.mockReturnValue({ abandon });
    h.getProviderTicket.mockResolvedValueOnce(stored);
    const fresh = await import("@worker/handlers/model-task.js");

    expect(await fresh.abandonedCosts("task-1")).toEqual(told);
    if (stored.ticket !== null) expect(abandon).toHaveBeenCalledWith(stored.ticket, stored.sendingAt !== null);
  });
});

describe("the final of a Seedance 2.5 draft (inner#2410 design 5.3)", () => {
  const DRAFT_TASK = "33333333-3333-4333-8333-333333333333";
  const REF = "orf_0123456789abcdef0123456789abcdef";
  const ESTIMATED = { duration: 8, aspect_ratio: "9:16", video_seconds: 0 };
  /**
   * A final run of the draft's result `resultIndex`.
   * @param resultIndex - The draft's result.
   * @returns The task.
   */
  const final = (resultIndex: number): ModelTask => ({
    ...TASK,
    model: "seedance-2.5-draft-final",
    params: { draft_of: { taskId: DRAFT_TASK, resultIndex }, resolution: "1080p", ...ESTIMATED },
  });

  it("reads the reference for every final model, a Kling 4.5 final as a Seedance one (inner#2425)", async () => {
    h.getByIdInternal.mockImplementation(async (id: string) => (id === DRAFT_TASK ? { id, status: "completed", providerTaskId: null, result: { draftRef: REF } } : { id, providerTaskId: null, result: null }));
    h.listSteps.mockResolvedValue([]);

    const { input } = await handed({ ...TASK, model: "kling-v4.5-preview-draft-final", params: { draft_of: { taskId: DRAFT_TASK, resultIndex: 0 }, resolution: "1080p", duration: 12 } });

    expect(input).toEqual({ prompt: "", params: { draft: REF, resolution: "1080p", duration: 12 } });
  });

  it("sends the reference of a single-result draft as the draft param, and never the draft it names", async () => {
    h.getByIdInternal.mockImplementation(async (id: string) => (id === DRAFT_TASK ? { id, status: "completed", providerTaskId: null, result: { draftRef: REF } } : { id, providerTaskId: null, result: null }));
    h.listSteps.mockResolvedValue([]);

    const { input } = await handed(final(0));

    expect(input).toEqual({ prompt: "", params: { draft: REF, resolution: "1080p", ...ESTIMATED } });
  });

  it("sends the reference kept on the result step of the result it names, for a draft of several results", async () => {
    const OTHER = "orf_fedcba9876543210fedcba9876543210";
    h.getByIdInternal.mockImplementation(async (id: string) => ({ id, status: "completed", providerTaskId: null, result: { cells: [] } }));
    h.listSteps.mockImplementation(async (taskId: string) => (taskId === DRAFT_TASK
      ? [
          { id: "s0", taskId, position: 0, kind: "generate", itemIndex: null, status: "done", predictionId: null, output: { type: "generationResult", draftRef: OTHER } },
          { id: "s1", taskId, position: 1, kind: "generate", itemIndex: null, status: "done", predictionId: null, output: { type: "generationResult", draftRef: REF } },
        ]
      : []));

    const { input } = await handed(final(1));

    expect(input.params).toEqual({ draft: REF, resolution: "1080p", ...ESTIMATED });
    expect(JSON.stringify(input)).not.toContain("draft_of");
  });

  it("reads no draft reference for a run of any other model that carries draft_of, and sends neither draft_of nor a reference", async () => {
    h.getByIdInternal.mockImplementation(async (id: string) => (id === DRAFT_TASK ? { id, status: "completed", providerTaskId: null, result: { draftRef: REF } } : { id, providerTaskId: null, result: null }));
    h.listSteps.mockResolvedValue([]);

    const { input } = await handed({
      ...TASK,
      model: "seedance-2.5-text-to-video",
      params: { prompt: "a fox", draft: true, resolution: "480p", duration: 8, draft_of: { taskId: DRAFT_TASK, resultIndex: 0 } },
    });

    expect(h.getByIdInternal).not.toHaveBeenCalledWith(DRAFT_TASK);
    expect(h.listSteps).not.toHaveBeenCalledWith(DRAFT_TASK);
    expect(JSON.stringify(input)).not.toContain("draft_of");
    expect(JSON.stringify(input)).not.toContain("orf_");
    expect(input.params.draft).not.toBe(REF);
  });
});
