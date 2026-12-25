// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One cell of an N-result canvas generation as provider is handed it (inner#2037 design 2.1, 3).
 *
 * A cell is one model request (`outputCount` 1) whose provider ticket and sending mark live on its own result step in
 * `task_upstream_steps` (position = cell index, `output.type` = `generationResult`), never on the task row, and which
 * opens under an idempotency key of its own, so the upstream does not take the N requests for one. A result step is
 * never mistaken for an upstream step a task from before provider left behind.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LegacyRows } from "@breatic/provider/media";

const h = vi.hoisted(() => {
  type Step = { id: string; taskId: string; position: number; kind: string; endpoint: string; itemIndex: number | null; status: string; predictionId: string | null; output: Record<string, unknown>; inlineCostUsd: number };
  const steps: Step[] = [];
  const isPlain = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
  /** A step write or read through a function the double does not name: by step id, or by task and position. */
  const stepCall = (args: unknown[]): unknown => {
    const strings = args.filter((a): a is string => typeof a === "string");
    const position = args.find((a): a is number => typeof a === "number");
    const step = steps.find((s) => strings.includes(s.id)) ?? steps.find((s) => strings.includes(s.taskId) && s.position === position);
    const patch = args.find(isPlain);
    if (step === undefined) return structuredClone(steps.filter((s) => strings.includes(s.taskId)));
    if (patch === undefined) return structuredClone(step);
    const { output, status, ...rest } = patch;
    if (isPlain(output)) step.output = { ...step.output, ...output };
    if (typeof status === "string") step.status = status;
    step.output = { ...step.output, ...rest };
    return true;
  };
  return {
    steps,
    stepCall,
    runMedia: vi.fn(),
    syncPlaceFor: vi.fn(() => async () => {
      throw new Error("not sent in these cases");
    }),
    getByIdInternal: vi.fn(async () => ({ providerTaskId: null })),
    taskTickets: { getProviderTicket: vi.fn(), storeTicket: vi.fn(), markSending: vi.fn(), clearSending: vi.fn() },
  };
});

vi.mock("@breatic/core", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  getWorkerConfig: () => ({ poll_interval: 5000 }),
  getUnderstandConfig: () => ({ max_media_bytes: 20_000_000 }),
  getStorageAdapter: async () => ({ keyFromUrl: () => null }),
}));
vi.mock("@breatic/domain", () => {
  /**
   * The step a task owns, as the repository finds it.
   * @param taskId - The task.
   * @param stepId - The step.
   * @returns The step, or undefined.
   */
  const owned = (taskId: string, stepId: string): (typeof h.steps)[number] | undefined => h.steps.find((s) => s.taskId === taskId && s.id === stepId);
  const known = {
    listSteps: async (taskId: string) => structuredClone(h.steps.filter((s) => s.taskId === taskId).sort((a, b) => a.position - b.position)),
    getStepTicket: async (taskId: string, stepId: string) => {
      const step = owned(taskId, stepId);
      if (step === undefined) return null;
      const output = step.output as { providerTicket?: unknown; providerSendingAt?: string };
      return { ticket: output.providerTicket ?? null, sendingAt: output.providerSendingAt === undefined ? null : new Date(output.providerSendingAt) };
    },
    storeStepTicket: async (taskId: string, stepId: string, ticket: { version: number }) => {
      const step = owned(taskId, stepId);
      if (step === undefined) return null;
      const held = (step.output as { providerTicket?: { version: number } }).providerTicket;
      if (held !== undefined && held.version >= ticket.version) return false;
      step.output = { ...step.output, providerTicket: ticket };
      return true;
    },
    mergeStepOutput: async (taskId: string, stepId: string, patch: Record<string, unknown>) => {
      const step = owned(taskId, stepId);
      if (step === undefined) throw new Error("Model step no longer belongs to its task");
      step.output = { ...step.output, ...patch };
    },
    setStepSending: async (taskId: string, stepId: string, send: { at: string } | null) => {
      const step = owned(taskId, stepId);
      if (step === undefined) return false;
      const { providerSendingAt: _was, ...rest } = step.output;
      step.output = send === null ? rest : { ...rest, providerSendingAt: send.at };
      return true;
    },
  };
  return {
    RESULT_STEP: "generationResult",
    provider: () => ({ name: "the-provider" }),
    taskRepo: h.taskTickets,
    taskService: { getByIdInternal: h.getByIdInternal },
    upstreamStepRepo: new Proxy(known, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && prop !== "then" && !prop.startsWith("__") && !(prop in target)) return async (...args: unknown[]) => h.stepCall(args);
        return Reflect.get(target, prop, receiver);
      },
    }),
    upstreamCloneRepo: { name: "upstreamCloneRepo" },
    assetService: { resolveOwnerStudioId: async () => "studio-1" },
    assetRepo: { findLiveByStorageKey: async () => null },
  };
});
vi.mock("@breatic/provider/media", () => ({ createMediaRunner: () => ({ name: "runner" }) }));
vi.mock("@worker/handlers/media-run.js", () => ({ runMedia: h.runMedia }));
vi.mock("@worker/handlers/provider-sync-wait.js", () => ({ syncPlaceFor: h.syncPlaceFor }));
vi.mock("@worker/handlers/prompt-rewrite.js", () => ({ rewrittenPrompt: vi.fn(), REWRITTEN_MODELS: new Set<string>() }));
vi.mock("@worker/handlers/model-params.js", () => ({
  validateModelParams: (_modality: string, model: string, params: Record<string, unknown>): [string, Record<string, unknown>] => [model, Object.fromEntries(Object.entries(params).filter(([k]) => k === "resolution"))],
  entryOf: (_modality: string, model: string) => ({ name: model, display_name: `Shown ${model}`, takes_prompt: true, params: { resolution: { fill: "panel" } } }),
}));

import type { MediaRunDeps } from "@worker/handlers/media-run.js";
import { runModelTask, type ModelTask } from "@worker/handlers/model-task.js";

const TASK: ModelTask = {
  taskId: "task-1",
  actorUserId: "user-1",
  feature: "canvas_generation",
  modality: "image",
  model: "nano-banana-2",
  params: { prompt: "a cat", resolution: "1k", output_count: 4 },
  projectId: "p1",
  outputCount: 1,
  deadlineAt: Date.now() + 60_000,
  lastAttempt: false,
};

/** A result step for cell `position`, holding nothing yet but its marker. */
const resultStep = (position: number): (typeof h.steps)[number] => ({
  id: `step-${position}`,
  taskId: "task-1",
  position,
  kind: "generate",
  endpoint: "",
  itemIndex: null,
  status: "pending",
  predictionId: null,
  output: { type: "generationResult" },
  inlineCostUsd: 0,
});

/**
 * The run and the dependencies handed to runMedia for one model task.
 * @param task - The task.
 * @returns What runMedia was handed.
 */
async function handed(task: ModelTask & { cell?: number }): Promise<{ run: Record<string, unknown>; deps: MediaRunDeps }> {
  await runModelTask(task);
  const [run, deps] = h.runMedia.mock.calls.at(-1)! as [Record<string, unknown>, MediaRunDeps];
  return { run, deps };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.steps.length = 0;
  for (let i = 0; i < 4; i++) h.steps.push(resultStep(i));
  h.runMedia.mockResolvedValue({ outputs: [], costs: [], servedBy: "wavespeed", passedOverCosts: [] });
});

describe("what a task from before provider left behind", () => {
  it("leaves the result steps of an N-result generation out of the steps it hands provider as legacy", async () => {
    const legacyStep = { ...resultStep(9), id: "old", position: 9, kind: "generate", status: "submitted", predictionId: "pred-1", output: {} };
    h.steps.push(legacyStep);

    const { deps } = await handed({ ...TASK, cell: 1 });
    const legacy: LegacyRows = await deps.legacy("task-1");

    expect(legacy.steps?.map((step) => step.position)).toEqual([9]);
  });
});

describe("a cell's ticket", () => {
  it("is stored, read and marked on the cell's own result step, never on the task row", async () => {
    const { deps } = await handed({ ...TASK, cell: 2 });
    const ticket = { version: 3, phase: "running", steps: [] };

    expect(await deps.tickets.getProviderTicket("task-1")).toEqual({ ticket: null, sendingAt: null });
    expect(await deps.tickets.storeTicket("task-1", ticket as never)).toBe(true);
    await deps.tickets.markSending("task-1");
    const marked = await deps.tickets.getProviderTicket("task-1");
    expect(marked.ticket).toEqual(ticket);
    expect(marked.sendingAt).not.toBeNull();
    await deps.tickets.clearSending("task-1");
    expect((await deps.tickets.getProviderTicket("task-1")).sendingAt).toBeNull();

    // Only cell 2's step holds it.
    expect(JSON.stringify(h.steps.find((s) => s.position === 2)!.output)).toContain('"version":3');
    for (const other of h.steps.filter((s) => s.position !== 2)) expect(other.output).toEqual({ type: "generationResult" });
    for (const fn of Object.values(h.taskTickets)) expect(fn).not.toHaveBeenCalled();
  });

  it("opens each cell under an idempotency key of its own, and a single result under the task's", async () => {
    const keys: unknown[] = [];
    for (const cell of [0, 1, 2, 3]) keys.push((await handed({ ...TASK, cell })).run.idempotencyKey);
    const single = await handed(TASK);

    expect(keys.every((key) => typeof key === "string" && key !== "task-1")).toBe(true);
    expect(new Set(keys).size).toBe(4);
    expect(single.run.idempotencyKey ?? single.run.taskId).toBe("task-1");
    expect(single.deps.tickets).toBe(h.taskTickets);
  });
});

describe("what a failure names the model as", () => {
  it("is the run's own model, or the one the user picked when this run is a second call on another (inner#1696)", async () => {
    expect((await handed({ ...TASK, cell: 0 })).run).toMatchObject({ model: "nano-banana-2", displayName: "Shown nano-banana-2" });
    expect((await handed({ ...TASK, cell: 0, displayModel: "picked" })).run).toMatchObject({ model: "nano-banana-2", displayName: "Shown picked" });
  });
});

describe("a cell's synchronous send (inner#2160)", () => {
  const SYNC = { job: { id: "job-1" }, token: "lock-1" } as unknown as NonNullable<ModelTask["sync"]>;

  it("goes to a provider-sync child naming the cell and the cell's own attempt, one result each", async () => {
    const { deps } = await handed({ ...TASK, cell: 2, cellAttempts: 1, sync: SYNC });

    expect(deps.syncPlace).toBeTypeOf("function");
    expect(h.syncPlaceFor).toHaveBeenCalledExactlyOnceWith(SYNC, expect.objectContaining({ taskId: "task-1", outputCount: 1, cell: { index: 2, attempt: 1 } }));
  });

  it("counts a cell with no attempt yet as its first", async () => {
    await handed({ ...TASK, cell: 0, sync: SYNC });

    expect(h.syncPlaceFor).toHaveBeenCalledWith(SYNC, expect.objectContaining({ cell: { index: 0, attempt: 0 } }));
  });

  it("names no cell for a run of one result", async () => {
    await handed({ ...TASK, sync: SYNC });

    const [, child] = h.syncPlaceFor.mock.calls.at(-1)! as unknown as [unknown, Record<string, unknown>];
    expect(child).not.toHaveProperty("cell");
  });
});
