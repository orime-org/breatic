// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The provider-sync job (inner#2160): it sends the ticket its tasks job stored, mark first, recovering a
 * send an earlier delivery cut; a done answer runs the vendor-returned step here, naming the tasks job as the waiter
 * of every output; anything else goes back as a serializable outcome.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as dispatchModule from "@worker/handlers/dispatch.js";

const h = vi.hoisted(() => ({
  getByIdInternal: vi.fn(),
  produced: vi.fn(),
  endOnOutputMismatch: vi.fn(),
  handOverReturned: vi.fn(),
  handOverCell: vi.fn(),
  /** The task's upstream steps, as the step table holds them. */
  steps: [] as { id: string; taskId: string; position: number; status: string; output: Record<string, unknown> }[],
}));

vi.mock("@breatic/core", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }, getStreamRedis: () => "stream-redis", createQueue: vi.fn() }));
vi.mock("@breatic/domain", async () => ({
  // The real grading, so a failed run is logged and stored as it is.
  ...(await import("@domain/provider/grade-failure.js")),
  RESULT_STEP: "generationResult",
  keysById: vi.fn(),
  taskRepo: {},
  taskService: { getByIdInternal: h.getByIdInternal },
  upstreamCloneRepo: {},
  upstreamStepRepo: { listSteps: async (taskId: string) => structuredClone(h.steps.filter((step) => step.taskId === taskId)) },
}));
vi.mock("@worker/handlers/model-task.js", () => ({ keysWhenAsked: vi.fn(), mediaRunner: vi.fn() }));
vi.mock("@worker/handlers/dispatch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof dispatchModule>()),
  produced: h.produced,
  endOnOutputMismatch: h.endOnOutputMismatch,
  handOverReturned: h.handOverReturned,
  handOverCell: h.handOverCell,
  runContextOf: (data: { taskId: string; toolId?: string; params?: Record<string, unknown> }, streamRedis: unknown) => ({
    taskId: data.taskId,
    streamRedis,
    ...(data.toolId !== undefined && { toolId: data.toolId, params: data.params ?? {} }),
  }),
  runDoneOf: (result: { runDone?: unknown } | null) => result?.runDone ?? null,
  settledAtOf: (result: { settledAt?: unknown } | null) => typeof result?.settledAt === "string",
}));

import type { Job } from "bullmq";
import { AccountKeyFailure, BilledAnswerLost, DeadlinePassed as ProviderDeadlinePassed, SendNotAccepted, UpstreamRequestRejected, UpstreamTaskFailed, type Cost, type KeySet } from "@breatic/provider";
import type { MediaAnswer, MediaRunner, MediaTicket } from "@breatic/provider/media";
import { logger } from "@breatic/core";

import { keyFailureStored } from "@worker/handlers/media-run.js";
import { runProviderSync, type ProviderSyncDeps } from "@worker/handlers/provider-sync.js";
import type { ProviderSyncJobData } from "@worker/handlers/provider-sync-wait.js";

const TICKET = { version: 4, phase: "send", steps: [{ kind: "generate", status: "pending" }], syncSend: true } as unknown as MediaTicket;
const COST: Cost = { state: "known", usd: 0.06, upstreamUsd: 0.04, source: "reported", upstream: "openrouter" };
const NONE = { clones: [], retiredClones: [], warnings: [] };
const DONE: MediaAnswer = { state: "done", outputs: [{ kind: "bytes", bytes: new Uint8Array([1, 2]), contentType: "audio/mpeg" }], costs: [COST], servedBy: "openrouter", passedOverCosts: [], ...NONE };
const ACCOUNT_KEYS: KeySet = { owner: "account", keyOf: () => "sk-or-acct" };

const DATA: ProviderSyncJobData = {
  taskId: "task-1",
  parentJobId: "job-1",
  task: { taskId: "task-1", taskType: "audio", userId: "user-1", projectId: "proj-1", spaceId: "space-1", params: {} },
  version: 4,
  model: "lyria-3-pro",
  displayName: "Lyria 3 Pro",
  deadlineAt: 1_900_000_000_000,
  lastAttempt: false,
  outputCount: 1,
  feature: "canvas_generation",
  studioId: "studio-1",
  cloneOwner: "row-media",
  keyId: "row-media",
  llmKeyId: null,
};

/** What the fake store saw. */
interface Seen {
  log: string[];
  sendingAt: Date | null;
}

/**
 * The job's dependencies over a fake runner and store.
 * @param runner - The runner's answers.
 * @param held - The ticket and mark on the row.
 * @param held.ticket - The stored ticket.
 * @param held.sendingAt - The sending mark.
 * @returns The dependencies and what they saw.
 */
function depsOf(runner: Partial<MediaRunner>, held: { ticket?: MediaTicket | null; sendingAt?: Date | null } = {}): { deps: ProviderSyncDeps; seen: Seen } {
  const seen: Seen = { log: [], sendingAt: held.sendingAt ?? null };
  const deps: ProviderSyncDeps = {
    runner: { plan: vi.fn(), send: vi.fn(), poll: vi.fn(), recover: vi.fn(), ticketFromLegacy: vi.fn(), abandon: vi.fn(), ...runner },
    tickets: {
      getProviderTicket: async () => ({ ticket: (held.ticket === undefined ? TICKET : held.ticket) as never, sendingAt: seen.sendingAt }),
      storeTicket: vi.fn(async () => true),
      markSending: async () => {
        seen.sendingAt = new Date();
        seen.log.push("mark");
      },
      clearSending: async () => {
        seen.sendingAt = null;
        seen.log.push("clear");
      },
    },
    clones: { liveClonesFor: vi.fn(), recordClone: vi.fn(async () => true), retireClone: vi.fn() },
    keysOf: vi.fn(async (keyId: string | null) => (keyId === null ? undefined : ACCOUNT_KEYS)),
    stepTickets: vi.fn(() => {
      throw new Error("a run of one result has no cell");
    }),
  };
  return { deps, seen };
}

const jobOf = (data: Partial<ProviderSyncJobData> = {}): Job<ProviderSyncJobData> => ({ data: { ...DATA, ...data } }) as unknown as Job<ProviderSyncJobData>;

beforeEach(() => {
  vi.clearAllMocks();
  h.getByIdInternal.mockResolvedValue({ result: null });
  h.endOnOutputMismatch.mockResolvedValue(null);
  h.steps.length = 0;
  h.handOverCell.mockResolvedValue(undefined);
  h.handOverReturned.mockResolvedValue({ standing: { state: "waiting", resumeAt: 1 } });
  h.produced.mockImplementation((_taskId: string, _model: string, done: { outputs: unknown[] }) => ({
    result: { outputs: done.outputs },
    fact: { runDone: { outputs: [{ inline: true, contentType: "audio/mpeg" }] }, inline: [new Blob([new Uint8Array([1, 2])])] },
  }));
});

describe("a send the vendor answered done", () => {
  it("sends with the mark written first, on the account's key, then runs the vendor-returned step naming the tasks job as waiter", async () => {
    const { deps, seen } = depsOf({
      send: vi.fn(async (_t, bounds) => {
        expect(seen.log).toEqual(["mark"]);
        expect(bounds).toMatchObject({ deadlineAt: DATA.deadlineAt, final: false, keys: ACCOUNT_KEYS });
        return DONE;
      }),
    });

    await expect(runProviderSync(jobOf(), deps)).resolves.toEqual({ state: "answered" });

    expect(h.produced).toHaveBeenCalledWith("task-1", "lyria-3-pro", expect.objectContaining({ costs: [COST], servedBy: "openrouter" }), { keyId: "row-media", llmKeyId: null }, "canvas_generation", 1, undefined);
    expect(h.handOverReturned).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      runEnd: { taskId: "task-1", streamRedis: "stream-redis" },
      taskType: "audio",
      deadlineAt: DATA.deadlineAt,
      fact: expect.objectContaining({ inline: [expect.any(Blob)] }),
      waiter: { queue: "tasks", jobId: "job-1" },
    }));
    // The mark stays until the vendor-returned step records the result.
    expect(seen.log).toEqual(["mark"]);
  });

  it("hands a mini-tool's results every output the vendor answered, matched to the nodes by track (inner#2082)", async () => {
    const outputs = ["speaker", "speaker", "sfx", "bgm"].map((label) => ({ kind: "url" as const, url: `https://cdn/${label}.mp3`, label }));
    const { deps } = depsOf({ send: vi.fn(async () => ({ ...DONE, outputs })) });
    const task = { ...DATA.task, taskType: "audio", source: "mini_tool", toolId: "audio.separate", params: { split: "stems" } };

    await runProviderSync(jobOf({ task, outputCount: undefined, feature: "mini_tool" }), deps);

    const [, , done, , , count, tool] = h.produced.mock.calls[0]!;
    expect(done.outputs).toEqual(outputs);
    expect(count).toBe(3);
    expect(tool.map((result: { track?: string }) => result.track)).toEqual(["speaker", "sfx", "bgm"]);
  });

  it("writes back the clones the answer made before the step", async () => {
    const clone = { upstream: "openrouter", kind: "voice", sourceKey: "sha-a", upstreamId: "v-1" };
    const { deps } = depsOf({ send: vi.fn(async () => ({ ...DONE, clones: [clone] }) as MediaAnswer) });

    await runProviderSync(jobOf(), deps);

    expect(deps.clones.recordClone).toHaveBeenCalledWith("studio-1", "openrouter", "voice", "sha-a", "v-1", "row-media");
  });

  it("hands nothing over when the outputs do not match the tool's nodes: the mismatch settled the task", async () => {
    h.endOnOutputMismatch.mockResolvedValue({ failed: true, reason: "output_count_mismatch" });
    const { deps } = depsOf({ send: vi.fn(async () => DONE) });

    await expect(runProviderSync(jobOf(), deps)).resolves.toEqual({ state: "answered" });

    expect(h.handOverReturned).not.toHaveBeenCalled();
  });
});

describe("a delivery that finds the run already past its send", () => {
  it.each([
    ["a vendor-returned fact", { runDone: { outputs: [] } }],
    ["a settled failure", { settledAt: "2026-11-29T00:00:00.000Z" }],
  ])("answers answered at once for %s on the row, sending nothing", async (_what, result) => {
    h.getByIdInternal.mockResolvedValue({ result });
    const { deps, seen } = depsOf({});

    await expect(runProviderSync(jobOf(), deps)).resolves.toEqual({ state: "answered" });

    expect(deps.runner.send).not.toHaveBeenCalled();
    expect(seen.log).toEqual([]);
  });

  it("recovers a send an earlier delivery cut, its mark still set, then sends again", async () => {
    const recovered: MediaAnswer = { state: "send", ticket: TICKET, step: { kind: "generate", sync: true }, ...NONE, warnings: [{ code: "potential_duplicate_cost", detail: { model: "lyria-3-pro" } }] };
    const { deps, seen } = depsOf({ recover: vi.fn(async () => recovered), send: vi.fn(async () => DONE) }, { sendingAt: new Date() });

    await expect(runProviderSync(jobOf(), deps)).resolves.toEqual({ state: "answered" });

    expect(deps.runner.recover).toHaveBeenCalledOnce();
    expect(deps.runner.send).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ taskId: "task-1", model: "lyria-3-pro" }), "potential_duplicate_cost");
    expect(seen.log).toEqual(["mark"]);
  });

  it("sends nothing when the row holds another ticket version than the one it was added for", async () => {
    const { deps } = depsOf({}, { ticket: { ...TICKET, version: 5 } as unknown as MediaTicket });

    await expect(runProviderSync(jobOf(), deps)).resolves.toMatchObject({ state: "unanswered", costs: [] });

    expect(deps.runner.send).not.toHaveBeenCalled();
  });
});

describe("what goes back to the tasks job", () => {
  it("a continuation answer as it is, for the run loop to store", async () => {
    const next: MediaAnswer = { state: "running", ticket: { version: 5, phase: "running" } as unknown as MediaTicket, askAgainAt: 5, ...NONE };
    const { deps } = depsOf({ send: vi.fn(async () => next) });

    await expect(runProviderSync(jobOf(), deps)).resolves.toEqual({ state: "answer", answer: next });

    expect(h.handOverReturned).not.toHaveBeenCalled();
  });

  it("a failed run as the message its row stores, its costs, the mark cleared", async () => {
    const { deps, seen } = depsOf({ send: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason: new UpstreamTaskFailed("openrouter", "blocked"), costs: [COST], ...NONE })) });

    await expect(runProviderSync(jobOf(), deps)).resolves.toEqual({ state: "failed", message: expect.stringContaining("blocked"), costs: [COST], cause: "upstream_failed" });

    expect(seen.log).toEqual(["mark", "clear"]);
  });

  it("logs a failed run with provider's whole reason, which the message the tasks job reads back no longer carries", async () => {
    // A failure the upstream caused is a warning; our own request refused is an error (inner#2417).
    for (const [level, cause, reason] of [
      ["warn", "upstream_failed", new UpstreamTaskFailed("openrouter", "blocked")],
      ["error", "request_rejected", new UpstreamRequestRejected("lyria-3-pro", "openrouter", "no", [], { status: 400 })],
    ] as const) {
      vi.clearAllMocks();
      const { deps } = depsOf({ send: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [COST], ...NONE })) });

      await runProviderSync(jobOf(), deps);

      expect(logger[level]).toHaveBeenCalledWith(expect.objectContaining({ err: reason, taskId: "task-1", model: "lyria-3-pro", cause }), "provider_sync_run_failed");
      expect(logger[level === "warn" ? "error" : "warn"]).not.toHaveBeenCalled();
    }
  });

  it("logs a send with no answer with the error it ended in", async () => {
    const lost = new Error("socket hang up");
    const { deps } = depsOf({ send: vi.fn(async () => { throw lost; }) });

    await runProviderSync(jobOf(), deps);

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ err: lost, taskId: "task-1" }), "provider_sync_send_unanswered");
  });

  it("a run the account's key failed with the key's facts and the row it stores", async () => {
    const reason = new AccountKeyFailure("lyria-3-pro", "account_key_failed", { upstream: "openrouter", reason: "no_balance" });
    const { deps } = depsOf({ send: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [], ...NONE })) });

    const outcome = await runProviderSync(jobOf(), deps);

    const facts = { kind: "account_key_failed", upstream: "openrouter", reason: "no_balance", lasting: true } as const;
    expect(outcome).toEqual({ state: "failed", message: keyFailureStored(facts, { model: "Lyria 3 Pro" }), cause: "account_key", keyFailure: facts, costs: [] });
  });

  it("a send the upstream did not take as not_accepted", async () => {
    const { deps } = depsOf({ send: vi.fn(async () => { throw new SendNotAccepted("openrouter", new Error("503")); }) });

    await expect(runProviderSync(jobOf(), deps)).resolves.toEqual({ state: "not_accepted", upstream: "openrouter" });
  });

  it("logs why the upstream did not take the send, which the tasks job reads back only as the upstream's name", async () => {
    const refused = new SendNotAccepted("openrouter", new Error("503"));
    const { deps } = depsOf({ send: vi.fn(async () => { throw refused; }) });

    await runProviderSync(jobOf(), deps);

    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ err: refused, taskId: "task-1", cause: "upstream_unavailable" }), "provider_sync_send_not_accepted");
  });

  it("a deadline that cut the call, with what the cut answer cost", async () => {
    const cut = new ProviderDeadlinePassed(DATA.deadlineAt, new BilledAnswerLost("cut mid-body"));
    const { deps } = depsOf({ send: vi.fn(async () => { throw cut; }) });

    await expect(runProviderSync(jobOf(), deps)).resolves.toEqual({ state: "deadline", costs: [{ state: "missing", reason: "cut mid-body" }] });
  });

  it("a send with no answer with its message, costs and key facts, the mark left for recovery", async () => {
    const lost = new AccountKeyFailure("lyria-3-pro", "upstream_unavailable", { upstream: "openrouter", lasting: false, cause: new BilledAnswerLost("reset") });
    const { deps, seen } = depsOf({ send: vi.fn(async () => { throw lost; }) });

    const outcome = await runProviderSync(jobOf(), deps);

    expect(outcome).toEqual({
      state: "unanswered",
      message: lost.message,
      costs: [{ state: "missing", reason: "reset" }],
      cause: "account_key",
      keyFailure: { kind: "upstream_unavailable", upstream: "openrouter", lasting: false },
    });
    expect(seen.sendingAt).not.toBeNull();
  });

  it("a key row that cannot be read as a send with no answer, nothing sent", async () => {
    const { deps } = depsOf({});
    deps.keysOf = vi.fn(async () => { throw new AccountKeyFailure("lyria-3-pro", "account_key_missing"); });

    await expect(runProviderSync(jobOf(), deps)).resolves.toMatchObject({ state: "unanswered", keyFailure: { kind: "account_key_missing" } });

    expect(deps.runner.send).not.toHaveBeenCalled();
  });
});

describe("one cell's send in a run asking for several results (inner#2037)", () => {
  const CELL_DATA: Partial<ProviderSyncJobData> = { cell: { index: 2, attempt: 0 } };

  /**
   * The job's dependencies with the cell's own ticket store beside the task row's.
   * @param runner - The runner's answers.
   * @param cellHeld - The cell's mark.
   * @returns The dependencies, what the row's store saw and what the cell's saw.
   */
  function cellDepsOf(runner: Partial<MediaRunner>, cellHeld: { sendingAt?: Date | null } = {}): { deps: ProviderSyncDeps; row: Seen; cell: Seen } {
    const { deps, seen: row } = depsOf(runner);
    const cell: Seen = { log: [], sendingAt: cellHeld.sendingAt ?? null };
    h.steps.push({ id: "step-2", taskId: "task-1", position: 2, status: "pending", output: { type: "generationResult", rollHalfWidth: true, intermediate: true } });
    deps.stepTickets = vi.fn(() => ({
      getProviderTicket: async () => ({ ticket: TICKET as never, sendingAt: cell.sendingAt }),
      storeTicket: vi.fn(async () => true),
      markSending: async () => {
        cell.sendingAt = new Date();
        cell.log.push("mark");
      },
      clearSending: async () => {
        cell.sendingAt = null;
        cell.log.push("clear");
      },
    }));
    return { deps, row, cell };
  }

  it("sends the cell's own ticket with the cell's mark, then writes that cell's fact and hands its output to storage naming the tasks job", async () => {
    const { deps, row, cell } = cellDepsOf({ send: vi.fn(async () => DONE) });

    await expect(runProviderSync(jobOf(CELL_DATA), deps)).resolves.toEqual({ state: "answered" });

    expect(deps.stepTickets).toHaveBeenCalledWith("task-1", "step-2");
    expect(cell.log).toEqual(["mark"]);
    expect(row.log).toEqual([]);
    // Its cost is logged under the step it was sent on.
    expect(h.produced.mock.calls[0]![3]).toEqual({ keyId: "row-media", llmKeyId: null, cell: 2 });
    expect(h.handOverCell).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      runEnd: { taskId: "task-1", streamRedis: "stream-redis" },
      taskType: "audio",
      deadlineAt: DATA.deadlineAt,
      // How its picture is stored goes with it.
      step: expect.objectContaining({ id: "step-2", position: 2, output: expect.objectContaining({ rollHalfWidth: true, intermediate: true }) }),
      fact: expect.objectContaining({ inline: [expect.any(Blob)] }),
      waiter: { queue: "tasks", jobId: "job-1" },
    }));
    expect(h.handOverReturned).not.toHaveBeenCalled();
    expect(h.endOnOutputMismatch).not.toHaveBeenCalled();
  });

  it.each([
    ["holds its vendor-returned fact", { output: { type: "generationResult", runDone: { outputs: [] } } }],
    ["is done", { status: "done" }],
    ["failed", { status: "failed" }],
  ])("answers answered at once for a cell whose step %s, sending nothing", async (_what, patch) => {
    const { deps, cell } = cellDepsOf({});
    Object.assign(h.steps[0]!, patch);

    await expect(runProviderSync(jobOf(CELL_DATA), deps)).resolves.toEqual({ state: "answered" });

    expect(deps.runner.send).not.toHaveBeenCalled();
    expect(cell.log).toEqual([]);
  });

  it("reads only the named cell's step, never another cell's", async () => {
    const { deps } = cellDepsOf({ send: vi.fn(async () => DONE) });
    h.steps.push({ id: "step-1", taskId: "task-1", position: 1, status: "pending", output: { type: "generationResult", runDone: { outputs: [] } } });

    await expect(runProviderSync(jobOf(CELL_DATA), deps)).resolves.toEqual({ state: "answered" });

    expect(deps.runner.send).toHaveBeenCalledOnce();
  });

  it("fails the job, sending nothing, when the task has no result step for the cell", async () => {
    const { deps } = cellDepsOf({ send: vi.fn(async () => DONE) });
    h.steps.length = 0;

    await expect(runProviderSync(jobOf(CELL_DATA), deps)).rejects.toThrow(/no result step 2/);

    expect(deps.runner.send).not.toHaveBeenCalled();
  });

  it("is not stopped by the task row of a run of several results, which holds no fact of its own", async () => {
    h.getByIdInternal.mockResolvedValue({ result: { runDone: { outputs: [] } } });
    const { deps } = cellDepsOf({ send: vi.fn(async () => DONE) });

    await expect(runProviderSync(jobOf(CELL_DATA), deps)).resolves.toEqual({ state: "answered" });

    expect(deps.runner.send).toHaveBeenCalledOnce();
  });

  it("clears the cell's own mark when provider answers the cell failed", async () => {
    const { deps, row, cell } = cellDepsOf({ send: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason: new UpstreamTaskFailed("openrouter", "blocked"), costs: [COST], ...NONE })) });

    await expect(runProviderSync(jobOf(CELL_DATA), deps)).resolves.toMatchObject({ state: "failed" });

    expect(cell.log).toEqual(["mark", "clear"]);
    expect(row.log).toEqual([]);
  });

  it("recovers a send of the cell an earlier delivery cut, from the cell's own mark", async () => {
    const recovered: MediaAnswer = { state: "send", ticket: TICKET, step: { kind: "generate", sync: true }, ...NONE };
    const { deps } = cellDepsOf({ recover: vi.fn(async () => recovered), send: vi.fn(async () => DONE) }, { sendingAt: new Date() });

    await runProviderSync(jobOf(CELL_DATA), deps);

    expect(deps.runner.recover).toHaveBeenCalledOnce();
  });
});
