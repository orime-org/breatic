// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A canvas generation asked for N results at once (inner#2037 design 2.1, 4.1; acceptance A8).
 *
 * One task row and one job; the N results are N result steps in `task_upstream_steps` (position = cell index), each
 * carrying the `generationResult` type marker, its own provider ticket, its own vendor-returned fact, its output
 * grants, its outcome and its failure reason. Each cell sends one model request; every pickup advances every cell, and
 * while a cell has no outcome the job sleeps. Whatever a cell throws stays with that cell. Once every cell has an
 * outcome the task joins: at least one success completes it, billed once with the sum of the successful cells' costs,
 * `task.result.cells` written in the same commit, one history row per successful cell and one node settle carrying
 * every cell; no success is the existing failure path with no charge. The billed re-entry and the crash net rebuild the
 * same delivery from `task.result.cells`.
 *
 * The run itself stays behind `runModelTask` (answering what provider would, per cell) and the storage behind
 * `storeOutputsAtIngest` (answering what the ingest Worker's instances would). The task row and the step table are
 * stateful doubles: any write the dispatcher makes through a writer these doubles do not name is merged into the row's
 * result or the named step's output, so these cases pin what is stored, not the name of the function that stores it.
 */

import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import fc from "fast-check";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";

const { NOW, DEADLINE, LEAD, OURS, TASK, RESERVED } = vi.hoisted(() => ({
  NOW: 1_700_000_000_000,
  DEADLINE: 1_700_000_000_000 + 7_200_000,
  LEAD: 60_000,
  OURS: "https://cdn.ours.test/",
  TASK: "task-1",
  /** Fields of a module double that are handed out as is, never as a generic writer. */
  RESERVED: (prop: string | symbol): boolean => typeof prop !== "string" || prop === "then" || prop.startsWith("__"),
}));

const h = vi.hoisted(() => {
  type Row = Record<string, unknown> & { result: Record<string, unknown> | null };
  type Step = {
    id: string;
    taskId: string;
    position: number;
    kind: string;
    endpoint: string;
    itemIndex: number | null;
    status: string;
    predictionId: string | null;
    output: Record<string, unknown>;
    inlineCostUsd: number;
  };
  const STATUSES = new Set(["pending", "submitted", "done", "failed"]);
  const world = {
    row: {} as Row,
    steps: [] as Step[],
    /** Every write worth ordering, in the order it happened. */
    log: [] as string[],
    /** Charge requests the completion recorded, and which of them were settled. */
    requests: [] as { id: string; amount: number; settled: boolean }[],
    stepSeq: 0,
    /** The cell whose `markDone` throws, or null when none does. */
    failMarkDoneAt: null as number | null,
    /** How many billing commits fail before one lands. */
    failBills: 0,
  };
  const isPlain = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
  /** Merge an unnamed write's fields into the row's result. */
  const rowWrite = (args: unknown[]): boolean => {
    for (const arg of args) {
      if (!isPlain(arg)) continue;
      world.row.result = { ...(world.row.result ?? {}), ...arg };
      for (const key of Object.keys(arg)) world.log.push(`row:${key}`);
      return true;
    }
    return true;
  };
  /** Find the step a call names: by its id, or by its task and position. */
  const stepNamed = (args: unknown[]): Step | undefined => {
    const strings = args.filter((a): a is string => typeof a === "string");
    const byId = world.steps.find((s) => strings.includes(s.id));
    if (byId !== undefined) return byId;
    const position = args.find((a): a is number => typeof a === "number");
    if (position === undefined) return undefined;
    return world.steps.find((s) => strings.includes(s.taskId) && s.position === position);
  };
  /** Apply a patch to a step: column fields to the columns, everything else into its output. */
  const patchStep = (step: Step, patch: Record<string, unknown>): void => {
    const { output, status, predictionId, ...rest } = patch;
    if (isPlain(output)) step.output = { ...step.output, ...output };
    if (typeof status === "string" && STATUSES.has(status)) step.status = status;
    else if (status !== undefined) step.output = { ...step.output, status };
    if (typeof predictionId === "string") step.predictionId = predictionId;
    if (Object.keys(rest).length > 0) step.output = { ...step.output, ...rest };
  };
  /** A step write or read through a function the double does not name. */
  const stepCall = (name: string, args: unknown[]): unknown => {
    const patch = args.find(isPlain);
    const statusArg = args.find((a): a is string => typeof a === "string" && STATUSES.has(a));
    let step = stepNamed(args);
    if (step === undefined && patch === undefined && statusArg === undefined) {
      // A read of a task's steps.
      return structuredClone(world.steps.filter((s) => args.includes(s.taskId)).sort((a, b) => a.position - b.position));
    }
    if (step === undefined) {
      const position = args.find((a): a is number => typeof a === "number");
      const taskId = args.find((a): a is string => a === TASK);
      if (position === undefined || taskId === undefined) return true;
      step = { id: `step-${++world.stepSeq}`, taskId, position, kind: "generate", endpoint: "", itemIndex: null, status: "pending", predictionId: null, output: {}, inlineCostUsd: 0 };
      world.steps.push(step);
    }
    if (patch === undefined && statusArg === undefined) return structuredClone(step);
    if (patch !== undefined) patchStep(step, patch);
    if (statusArg !== undefined) step.status = statusArg;
    world.log.push(`step:${step.position}:${name}`);
    return true;
  };
  /** What a cell's own ticket held when it is given up, by ticket id. */
  const abandon = vi.fn((ticket: { id?: string } | null) => ({
    costs: ticket?.id === "cell-ticket-1" ? [{ state: "known", usd: 0.7, source: "billing" }] : [],
  }));
  /**
   * What a run's ticket cost when it is given up: the task row's ticket for a run of one (none here), or the result
   * step's own ticket when a cell is named; and whether the mark of a send with no answer is still on.
   */
  const abandonedCosts = vi.fn(async (taskId: string, cell?: number) => {
    if (cell === undefined) return { held: [], unanswered: world.row.providerSendingAt !== undefined };
    const step = world.steps.find((s) => s.taskId === taskId && s.position === cell && s.output.type === "generationResult");
    const ticket = step?.output.providerTicket as { id?: string } | undefined;
    return { held: ticket === undefined ? [] : abandon(ticket).costs, unanswered: step?.output.providerSendingAt !== undefined };
  });
  return {
    world,
    rowWrite,
    stepCall,
    abandon,
    abandonedCosts,
    runModelTask: vi.fn(),
    storeOutputsAtIngest: vi.fn(),
    moveToDelayed: vi.fn(async () => undefined),
    moveToWaitingChildren: vi.fn(async () => true),
    settleTaskForNode: vi.fn(async () => ({ landed: true })),
    recordGenerationSuccess: vi.fn(async (entry: { resultIndex?: number }) => ({ id: `history-${entry.resultIndex ?? 0}` })),
    recordGenerationFailure: vi.fn(async () => undefined),
    upsertGenerationSucceeded: vi.fn(async () => ({ id: "activity-1" })),
    insertGenerationFailedIfAbsent: vi.fn(async () => null),
    releaseHold: vi.fn(async () => undefined),
    failTask: vi.fn(async () => ({ failed: true, publishFailures: [] })),
    costLookup: vi.fn(),
    /** The second call a run makes (inner#1696); none by default. */
    followedRun: vi.fn(),
    recordModelCall: vi.fn(),
    recordLookedUpCall: vi.fn(),
    updateGenerationCredits: vi.fn(async () => undefined),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), fatal: vi.fn(), trace: vi.fn() },
  };
});

vi.mock("@worker/handlers/model-task.js", () => ({
  runModelTask: h.runModelTask,
  abandonedCosts: h.abandonedCosts,
  mediaRunner: () => ({ abandon: h.abandon }),
}));
vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: async () => DEADLINE }));
vi.mock("@worker/handlers/aigc/store-outputs.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  storeOutputsAtIngest: h.storeOutputsAtIngest,
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const real = await importOriginal<typeof coreModule>();
  return {
    ...real,
    env: { CREDIT_MULTIPLIER: 1, ENV: "test" },
    logger: h.logger,
    runWithConsent: (_consent: unknown, fn: () => unknown) => fn(),
    reportCollaboratorFirstAction: vi.fn(async () => undefined),
    serverAnalyticsWanted: () => false,
    trackServerEvent: vi.fn(),
    claimFirstMilestone: vi.fn(async () => false),
    projectsRepo: { ...real.projectsRepo, findOwnerStudioId: vi.fn(async () => "studio-1") },
    getStreamRedis: () => ({}),
    getStorageAdapter: async () => ({ keyFromUrl: (url: string) => (url.startsWith(OURS) ? url.slice(OURS.length) : null) }),
    getWorkerConfig: () => ({ poll_interval: 3_000, lock_duration_ms: 30_000 }),
    getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000, final_check_lead_ms: LEAD, cost_wait_delay_ms: 1_000, cost_wait_attempts: 3 }),
    getUnderstandConfig: () => ({}),
    getAgentConfig: () => ({}),
    projectActivitiesRepo: { upsertGenerationSucceeded: h.upsertGenerationSucceeded, insertGenerationFailedIfAbsent: h.insertGenerationFailedIfAbsent },
    publishActivityNew: vi.fn(async () => undefined),
    announceSpaceTasksVersion: vi.fn(async () => undefined),
  };
});

vi.mock("@breatic/domain", async (importOriginal) => {
  const real = await importOriginal<typeof domainModule>();
  const row = (): Record<string, unknown> & { result: Record<string, unknown> | null } => h.world.row;
  /** A module double whose unnamed functions are row writes. */
  const rowModule = (known: Record<string, (...args: never[]) => Promise<unknown>>): unknown =>
    new Proxy(known, {
      get(target, prop, receiver) {
        if (!RESERVED(prop) && !(prop in target)) return async (...args: unknown[]) => h.rowWrite(args);
        return Reflect.get(target, prop, receiver);
      },
      has: (target, prop) => !RESERVED(prop) || prop in target,
    });
  const taskService = rowModule({
    getByIdInternal: async () => structuredClone(row()),
    markRunning: async () => row().startedAt,
    recordProviderResult: async (_id: string, url: string) => {
      h.world.log.push("recordProviderResult");
      row().providerResultUrl = url;
    },
    markFailed: async (_id: string, error: string, options: { settles?: boolean } = {}) => {
      if (row().billedAt !== null) return false;
      h.world.log.push("markFailed");
      Object.assign(row(), { status: "failed", errorMessage: error });
      if (options.settles === true) row().result = { ...(row().result ?? {}), settledAt: new Date(NOW).toISOString() };
      return true;
    },
    markCompletedAndBill: async (_id: string, result: Record<string, unknown>, credits: number, durationMs: number, charge: { amount: number } | null) => {
      if (h.world.failBills > 0) throw new Error(`billing commit lost, ${h.world.failBills--} to go`);
      if (row().billedAt !== null) return false;
      h.world.log.push("markCompletedAndBill");
      Object.assign(row(), { status: "completed", result: structuredClone(result), billedAt: new Date(NOW), billedCredits: credits, durationMs });
      if (charge !== null && charge.amount > 0) h.world.requests.push({ id: `req-${h.world.requests.length + 1}`, amount: charge.amount, settled: false });
      return true;
    },
    markCompleted: async (_id: string, result: Record<string, unknown>, durationMs: number) => {
      if (row().billedAt !== null || row().result?.costWait !== undefined) return false;
      h.world.log.push("markCompleted");
      Object.assign(row(), { status: "completed", result: structuredClone(result), durationMs });
      return true;
    },
    markBilledAndCharge: async (_id: string, credits: number, charge: { amount: number }) => {
      if (row().billedAt !== null) return false;
      h.world.log.push("markBilledAndCharge");
      Object.assign(row(), { billedAt: new Date(NOW), billedCredits: credits });
      if (charge.amount > 0) h.world.requests.push({ id: `req-${h.world.requests.length + 1}`, amount: charge.amount, settled: false });
      return true;
    },
  });
  const taskRepo = rowModule({
    getTaskById: async () => structuredClone(row()),
    clearSending: async () => void h.world.log.push("clearSending"),
    markSending: async () => void h.world.log.push("markSending"),
    storeTicket: async () => (h.world.log.push("storeTicket"), true),
    getProviderTicket: async () => ({ ticket: null, sendingAt: null }),
    recordAttemptError: async (_id: string, error: string) => (row().errorMessage = error, true),
    updateCostWait: async (_id: string, result: Record<string, unknown>) => {
      if (row().billedAt !== null || row().result?.costWait === undefined) return false;
      row().result = structuredClone(result);
      return true;
    },
  });
  const steps = (): typeof h.world.steps => h.world.steps;
  const stepKnown: Record<string, (...args: never[]) => Promise<unknown>> = {
    listSteps: async (taskId: string) => structuredClone(steps().filter((s) => s.taskId === taskId).sort((a, b) => a.position - b.position)),
    ensureSteps: async (taskId: string, plan: Array<Record<string, unknown>>) => {
      plan.forEach((planned, position) => {
        if (steps().some((s) => s.taskId === taskId && s.position === position)) return;
        const { output, ...columns } = planned;
        steps().push({
          id: `step-${++h.world.stepSeq}`,
          taskId,
          position,
          kind: String(columns.kind ?? "generate"),
          endpoint: String(columns.endpoint ?? ""),
          itemIndex: (columns.itemIndex as number | null | undefined) ?? null,
          status: "pending",
          predictionId: null,
          output: typeof output === "object" && output !== null ? structuredClone(output as Record<string, unknown>) : {},
          inlineCostUsd: 0,
        });
      });
      return structuredClone(steps().filter((s) => s.taskId === taskId).sort((a, b) => a.position - b.position));
    },
    markDone: async (stepId: string, output: Record<string, unknown>) => {
      const step = steps().find((s) => s.id === stepId)!;
      if (step.position === h.world.failMarkDoneAt) throw new Error(`step ${step.position} write failed`);
      Object.assign(step, { status: "done", output: { ...step.output, ...output } });
      h.world.log.push(`step:${step.position}:markDone`);
    },
    markFailed: async (stepId: string, reason: string) => {
      const step = steps().find((s) => s.id === stepId)!;
      Object.assign(step, { status: "failed", output: { ...step.output, error: reason } });
      h.world.log.push(`step:${step.position}:markFailed`);
    },
    // The handover writes compare the step's pendingRun with the one the pickup holds, as the SQL does.
    promoteStepPendingRun: async (_taskId: string, stepId: string, pending: Record<string, unknown>) => {
      const step = steps().find((s) => s.id === stepId)!;
      if (JSON.stringify(step.output.pendingRun) !== JSON.stringify(pending)) return false;
      const { pendingRun: _held, ...rest } = step.output;
      step.output = { ...rest, runDone: pending.runDone, outputGrants: pending.outputGrants };
      h.world.log.push(`step:${step.position}:promoteStepPendingRun`);
      return true;
    },
    dropStepPendingRun: async (_taskId: string, stepId: string, pending: Record<string, unknown>, countSyncResend: boolean) => {
      const step = steps().find((s) => s.id === stepId)!;
      if (JSON.stringify(step.output.pendingRun) !== JSON.stringify(pending)) return false;
      const { pendingRun: _held, ...rest } = step.output;
      step.output = countSyncResend ? { ...rest, syncResends: ((rest.syncResends as number | undefined) ?? 0) + 1 } : rest;
      return true;
    },
    holdsStepPendingRun: async (_taskId: string, stepId: string, pending: Record<string, unknown>) =>
      JSON.stringify(steps().find((s) => s.id === stepId)!.output.pendingRun) === JSON.stringify(pending),
    recordInline: async (stepId: string, output: Record<string, unknown>) => {
      const step = steps().find((s) => s.id === stepId)!;
      step.output = { ...step.output, ...output };
      h.world.log.push(`step:${step.position}:recordInline`);
    },
    failOpenSteps: async (taskId: string, reason: string) => {
      for (const step of steps()) {
        if (step.taskId === taskId && (step.status === "pending" || step.status === "submitted")) Object.assign(step, { status: "failed", output: { ...step.output, error: reason } });
      }
      h.world.log.push("failOpenSteps");
    },
  };
  const upstreamStepRepo = new Proxy(stepKnown, {
    get(target, prop, receiver) {
      if (!RESERVED(prop) && !(prop in target)) return async (...args: unknown[]) => h.stepCall(prop as string, args);
      return Reflect.get(target, prop, receiver);
    },
    has: (target, prop) => !RESERVED(prop) || prop in target,
  });
  return {
    ...real,
    taskService,
    taskRepo,
    upstreamStepRepo,
    creditLotService: {
      ...real.creditLotService,
      pendingChargeRequestId: async () => h.world.requests.find((r) => !r.settled)?.id ?? null,
      settleCharge: async (id: string) => {
        const request = h.world.requests.find((r) => r.id === id)!;
        const billed = !request.settled;
        request.settled = true;
        h.world.log.push(`settleCharge:${id}`);
        return { billed, charged: String(request.amount), shortfall: "0.000000", studioId: "studio-1", lotIds: [] };
      },
    },
    creditHoldService: { ...real.creditHoldService, releaseHold: h.releaseHold, extendHold: vi.fn(async () => undefined) },
    runningSlotService: { ...real.runningSlotService, failTask: h.failTask },
    nodeHistoryService: {
      ...real.nodeHistoryService,
      recordGenerationSuccess: h.recordGenerationSuccess,
      recordGenerationFailure: h.recordGenerationFailure,
      updateGenerationCredits: h.updateGenerationCredits,
    },
    settleTaskForNode: h.settleTaskForNode,
    materialFacts: async () => new Map(),
    assetService: { ...real.assetService, resolveOwnerStudioId: vi.fn(async () => "studio-1") },
    createUsageRecorder: vi.fn(() => ({ recordModelCall: h.recordModelCall, recordLookedUpCall: h.recordLookedUpCall, awaitingLookup: () => [], settle: async () => 0 })),
    keysById: async (id: string | null) => (id === null ? null : { keys: { owner: "account", keyOf: () => "acct-key" } }),
    keyOwnerOf: async (id: string | null) => (id === null ? undefined : "payer-account"),
    // A cost still pending is looked up through provider.
    provider: () => ({ cost: { lookup: h.costLookup }, followedRun: h.followedRun }),
    // A dollar is a credit here.
    creditsForUsd: (usd: number) => usd,
    // No model declares an output type, so each output keeps its task type's; Suno makes two songs a request (inner#2370).
    modelCatalog: { ...real.modelCatalog, getModelCatalog: () => ({ image: [], video: [], audio: [{ name: "suno-generate-song", modality: "audio", outputs_per_run: 2 }], tts: [], three_d: [] }) },
  };
});

import { DelayedError, WaitingChildrenError, type Job } from "bullmq";
import { DeadlinePassed, encodeTaskFailure } from "@breatic/shared";
import { NoUpstreamAvailable, UpstreamTaskFailed, type Cost } from "@breatic/provider";
import { toChargeCredits } from "@breatic/domain";

import { handOverCell, produced, runContextOf, runTask, type TaskJobData } from "@worker/handlers/dispatch.js";
import { cleanupFailedJobNodes } from "@worker/handlers/failed-job-cleanup.js";
import { MediaRunFailed } from "@worker/handlers/media-run.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { SyncChildAdded } from "@worker/handlers/provider-sync-wait.js";
import type { OutputsToStore } from "@worker/handlers/aigc/store-outputs.js";
import type { PersistedOutput } from "@worker/handlers/persisted-output.js";

/** The vendor link cell `i` answers with. */
const vendorUrl = (i: number): string => `https://vendor.example/cell-${i}.png`;
/** The storage key cell `i`'s output lands under. */
const keyOf = (url: string): string => `image/${url.slice(url.lastIndexOf("/") + 1)}`;
/** What cell `i`'s output is stored as. */
const storedOutput = (i: number): PersistedOutput => ({
  url: `${OURS}${keyOf(vendorUrl(i))}`,
  asset_id: `asset-${i}`,
  width: 64,
  height: 64,
  duration_seconds: null,
  mime_type: "image/png",
  size_bytes: 2_048,
});
/** What a node is handed for cell `i`. */
const nodeResult = (i: number): Record<string, unknown> => ({
  content: `${OURS}${keyOf(vendorUrl(i))}`,
  coverUrl: null,
  width: 64,
  height: 64,
  duration: null,
  mimeType: "image/png",
  size: 2_048,
});

/** What the vendor answers cell `i` when it is done, costing `usd`. */
const done = (i: number, usd: number): Record<string, unknown> => ({
  outputs: [{ kind: "url", url: vendorUrl(i) }],
  costs: [{ state: "known", usd, source: "billing" }] satisfies Cost[],
  servedBy: "reseller",
  passedOverCosts: [],
});
/** The reason a vendor failure of a cell is stored with. */
const VENDOR_REASON = encodeTaskFailure("generation_failed", { model: "Nano Banana 2", said: "nsfw" });
/** A vendor failure of a cell, which cost `usd` upstream. */
const vendorFailure = (usd = 0): MediaRunFailed =>
  new MediaRunFailed(new UpstreamTaskFailed("reseller", "nsfw"), [{ state: "known", usd, source: "billing" }], "Nano Banana 2");
/** A failure of ours, which another attempt may not meet. */
const ourFailure = (): Error => new Error("the connection was terminated");
/** A passing failure of the payer's own key (a 429). */
const passingKeyFailure = (): Error =>
  new Error("the call failed", { cause: Object.assign(new Error("account_key_failed"), { kind: "account_key_failed", reason: "rate_limited", upstream: "reseller", lasting: false }) });

/** How each cell answers its n-th send (0-based), by cell index. */
type Script = Record<number, (n: number) => unknown>;

/**
 * Answer each cell's model request from a script; a request naming no cell is cell 0's.
 * @param script - What each cell answers.
 */
function answerCells(script: Script): void {
  const sent = new Map<number, number>();
  h.runModelTask.mockImplementation(async (task: { cell?: number }) => {
    const cell = task.cell ?? 0;
    const n = sent.get(cell) ?? 0;
    sent.set(cell, n + 1);
    const answer = script[cell];
    if (answer === undefined) throw new Error(`no answer scripted for cell ${cell}`);
    const value = answer(n);
    if (value instanceof Error) throw value;
    return value;
  });
}

/** The cell index of each model request sent so far, in order. */
const cellsSent = (): number[] => h.runModelTask.mock.calls.map(([task]) => (task as { cell?: number }).cell ?? -1);

/** How storage answers: every output stored at once, or every output still on its way. */
const storage = { mode: "stored" as "stored" | "waiting" };

/**
 * A `tasks` job as the queue hands it over: a canvas image generation asking for `outputCount` results.
 * @param outputCount - How many results it asks for.
 * @param data - What else differs.
 * @returns The job.
 */
function jobOf(outputCount: number, data: Record<string, unknown> = {}): Job {
  return {
    id: "job-1",
    attemptsMade: 0,
    stalledCounter: 0,
    opts: { attempts: 3 },
    moveToDelayed: h.moveToDelayed,
    moveToWaitingChildren: h.moveToWaitingChildren,
    updateData: vi.fn(async () => undefined),
    extendLock: async () => 1,
    data: {
      taskId: TASK,
      taskType: "image",
      userId: "user-1",
      projectId: "proj-1",
      spaceId: "space-1",
      params: { prompt: "a cat", output_count: outputCount },
      model: "nano-banana-2",
      targetNodeIds: ["node-1"],
      mode: "append",
      ...data,
    },
  } as unknown as Job;
}

/** How one pickup ended: back to sleep until a moment, or returned. */
type Pickup = { slept: number } | { returned: Record<string, unknown> };

/**
 * Run one pickup the way BullMQ does.
 * @param job - The job.
 * @returns How it ended.
 */
async function pickup(job: Job): Promise<Pickup> {
  h.moveToDelayed.mockClear();
  try {
    return { returned: await runTask(job, "lock") };
  } catch (err) {
    if (!(err instanceof DelayedError)) throw err;
    return { slept: (h.moveToDelayed.mock.calls.at(-1) as unknown[] | undefined)?.[0] as number };
  }
}

/** The charge the completion recorded: its credits and the request amount, or null when none was. */
const billed = (): { credits: unknown; amounts: number[] } | null =>
  h.world.log.includes("markCompletedAndBill") ? { credits: h.world.row.billedCredits, amounts: h.world.requests.map((r) => r.amount) } : null;

/** Each history success row's result index and content, in the order written. */
const historyRows = (): Array<[unknown, unknown]> =>
  h.recordGenerationSuccess.mock.calls.map(([entry]) => {
    const e = entry as { resultIndex?: unknown; content?: unknown };
    return [e.resultIndex, e.content];
  });

/**
 * Each history success row's metadata `resultIndex` and `results`, in the order written.
 * @returns The pairs.
 */
const historyRuns = (): Array<[unknown, unknown]> =>
  h.recordGenerationSuccess.mock.calls.map(([entry]) => {
    const m = (entry as { metadata: Record<string, unknown> }).metadata;
    return [m.resultIndex, m.results];
  });

/** The task's result steps, by position. */
const resultSteps = (): typeof h.world.steps =>
  h.world.steps.filter((s) => s.taskId === TASK && s.output.type === "generationResult").sort((a, b) => a.position - b.position);

/** What each call its vendor answered was logged as costing, in order. */
const answeredCosts = (): unknown[] => h.logger.info.mock.calls.filter(([, message]) => message === "model_run_answered").map(([fields]) => fields);

/** What each call that ended without an answer was logged as costing, in order. */
const failedCosts = (): unknown[] => h.logger.warn.mock.calls.filter(([, message]) => message === "failed_run_costs").map(([fields]) => fields);

/** Reset every double to a fresh running task. */
function freshWorld(): void {
  h.world.row = {
    id: TASK,
    userId: "user-1",
    status: "running",
    startedAt: new Date(NOW - 1_000),
    createdAt: new Date(NOW - 2_000),
    billedAt: null,
    billedCredits: null,
    providerResultUrl: null,
    providerTaskId: null,
    keyId: null,
    llmKeyId: null,
    errorMessage: null,
    durationMs: null,
    params: { prompt: "a cat" },
    result: null,
  };
  h.world.steps.length = 0;
  h.world.log.length = 0;
  h.world.requests.length = 0;
  h.world.stepSeq = 0;
  h.world.failMarkDoneAt = null;
  h.world.failBills = 0;
  storage.mode = "stored";
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  freshWorld();
  h.storeOutputsAtIngest.mockImplementation(async (store: OutputsToStore) => {
    let grants = store.grants;
    if (grants === undefined) {
      grants = store.outputs.map((output) => ({ storageKey: keyOf("url" in output ? output.url : "inline.png"), contentType: "image/png" }));
      await store.recordGrants([...grants]);
    }
    if (storage.mode === "waiting") return { state: "waiting", resumeAt: DEADLINE - LEAD };
    return {
      state: "stored",
      outputs: grants.map((grant) => {
        const i = Number(/cell-(\d+)/.exec(grant!.storageKey)![1]);
        return storedOutput(i);
      }),
    };
  });
});

// A control that passes today: one result keeps the chain as it is, which also shows the doubles above carry a run
// from the vendor's answer to its charge and delivery.
describe("one result", () => {
  it.each([["asking for 1", 1], ["asking for none", undefined]])("opens no result step and keeps the fact and the provider result on the task row, %s", async (_label, outputCount) => {
    answerCells({ 0: () => done(0, 1) });
    const job = jobOf(1);
    if (outputCount === undefined) delete (job.data as { params: Record<string, unknown> }).params.output_count;

    await pickup(job);

    expect(h.runModelTask).toHaveBeenCalledOnce();
    expect((h.runModelTask.mock.calls[0]![0] as { cell?: number }).cell).toBeUndefined();
    expect(resultSteps()).toEqual([]);
    expect(h.world.log).toContain("row:runDone");
    expect(h.world.log).toContain("recordProviderResult");
    expect(billed()).toEqual({ credits: 1, amounts: [1] });
    expect(historyRows().map(([, content]) => content)).toEqual([nodeResult(0).content]);
    expect(h.settleTaskForNode).toHaveBeenCalledWith(expect.anything(), expect.any(String), expect.objectContaining({ outcome: "done", result: nodeResult(0) }));
    expect((h.settleTaskForNode.mock.calls[0] as unknown[])[2]).not.toHaveProperty("results");
  });
});

describe("N results, every cell succeeding", () => {
  it("sends one request per cell, bills once with the sum, writes four history rows and one settle carrying four cells", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => done(1, 2), 2: () => done(2, 3), 3: () => done(3, 4) });

    const result = await pickup(jobOf(4));

    expect("returned" in result && result.returned).not.toMatchObject({ failed: true });
    // One request per cell, each asking for one output.
    expect(cellsSent().sort()).toEqual([0, 1, 2, 3]);
    for (const [task] of h.runModelTask.mock.calls) expect(task).toMatchObject({ outputCount: 1, taskId: TASK });
    // Billed once, with the sum of the four cells' costs.
    expect(h.world.log.filter((entry) => entry === "markCompletedAndBill")).toHaveLength(1);
    expect(billed()).toEqual({ credits: toChargeCredits(1 + 2 + 3 + 4), amounts: [toChargeCredits(10)] });
    // The cells are written in the same commit as the completion.
    expect(h.world.row.result?.cells).toEqual([
      { index: 0, status: "done", output: storedOutput(0), credits: 1 },
      { index: 1, status: "done", output: storedOutput(1), credits: 2 },
      { index: 2, status: "done", output: storedOutput(2), credits: 3 },
      { index: 3, status: "done", output: storedOutput(3), credits: 4 },
    ]);
    expect(historyRows()).toEqual([0, 1, 2, 3].map((i) => [i, nodeResult(i).content]));
    expect(h.settleTaskForNode).toHaveBeenCalledOnce();
    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({
        taskId: TASK,
        nodeId: "node-1",
        outcome: "done",
        result: nodeResult(0),
        results: [0, 1, 2, 3].map((i) => ({ status: "done", result: nodeResult(i) })),
      }),
    );
  });

  it("keeps each cell's vendor-returned fact on its own result step and writes no provider result, send mark or fact on the task row", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => done(1, 1) });

    await pickup(jobOf(2));

    const steps = resultSteps();
    expect(steps.map((s) => s.position)).toEqual([0, 1]);
    for (const step of steps) expect(JSON.stringify(step.output)).toContain(vendorUrl(step.position));
    expect(h.world.row.providerResultUrl).toBeNull();
    expect(h.world.log).not.toContain("recordProviderResult");
    expect(h.world.log).not.toContain("clearSending");
    expect(h.world.log).not.toContain("row:runDone");
    expect(h.world.row.result?.runDone).toBeUndefined();
  });
});

describe("N results, some cells failing", () => {
  it("delivers the cells that succeeded and charges only their costs when one cell's vendor failed and one ran out of time", async () => {
    answerCells({
      0: () => done(0, 1),
      1: () => vendorFailure(5),
      2: () => done(2, 3),
      3: () => new StillRunning(NOW + 5_000),
    });
    const job = jobOf(4);

    // Cell 3 is still running: the job sleeps, and nothing is billed or failed yet.
    const first = await pickup(job);
    expect("slept" in first).toBe(true);
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(h.world.log).not.toContain("markFailed");
    expect(h.world.row.status).toBe("running");

    // At the deadline cell 3 has still not finished: it fails as expired, and the task joins.
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE);
    const second = await pickup(job);

    expect("returned" in second && second.returned).not.toMatchObject({ failed: true });
    // Cells 0, 1 and 2 had an outcome after the first pickup and are never sent again.
    expect(cellsSent().filter((c) => c !== 3).sort()).toEqual([0, 1, 2]);
    expect(h.world.log.filter((entry) => entry === "markCompletedAndBill")).toHaveLength(1);
    expect(billed()).toEqual({ credits: toChargeCredits(1 + 3), amounts: [toChargeCredits(4)] });
    expect(h.world.row.result?.cells).toEqual([
      { index: 0, status: "done", output: storedOutput(0), credits: 1 },
      { index: 1, status: "failed", reason: VENDOR_REASON },
      { index: 2, status: "done", output: storedOutput(2), credits: 3 },
      { index: 3, status: "failed", reason: new DeadlinePassed().message },
    ]);
    // The upstream failed one cell and time ran out on the other: neither is ours to mend (inner#2417).
    const failedCells = h.logger.warn.mock.calls.filter(([, event]) => event === "provider_call_failed").map(([fields]) => fields as { cell: number; cause?: string });
    expect(failedCells.map(({ cell, cause }) => [cell, cause])).toEqual([[1, "upstream_failed"], [3, "deadline"]]);
    expect(h.logger.error).not.toHaveBeenCalledWith(expect.anything(), "provider_call_failed");
    expect(historyRows()).toEqual([[0, nodeResult(0).content], [2, nodeResult(2).content]]);
    expect(h.settleTaskForNode).toHaveBeenCalledOnce();
    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({
        outcome: "done",
        result: nodeResult(0),
        results: [
          { status: "done", result: nodeResult(0) },
          { status: "failed", reason: VENDOR_REASON },
          { status: "done", result: nodeResult(2) },
          { status: "failed", reason: new DeadlinePassed().message },
        ],
      }),
    );
  });

  it("fails the task through the existing failure path with no charge when every cell failed", async () => {
    answerCells({ 0: () => vendorFailure(2), 1: () => vendorFailure(3) });

    const result = await pickup(jobOf(2));

    expect(cellsSent().sort()).toEqual([0, 1]);
    expect("returned" in result && result.returned).toMatchObject({ failed: true });
    expect(h.world.row.status).toBe("failed");
    expect(typeof h.world.row.result?.settledAt).toBe("string");
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(h.world.requests).toEqual([]);
    expect(h.recordGenerationSuccess).not.toHaveBeenCalled();
    expect(h.settleTaskForNode).toHaveBeenCalledWith(expect.anything(), expect.any(String), expect.objectContaining({ nodeId: "node-1", outcome: "failed" }));
    expect(h.releaseHold).toHaveBeenCalledWith(TASK);
  });
});

describe("each cell's own error boundary", () => {
  it("keeps a failure of ours in one cell on that cell: the job sleeps, the task is not failed, the returned cell is not resent", async () => {
    answerCells({ 0: () => done(0, 1), 1: (n) => (n === 0 ? ourFailure() : done(1, 2)) });
    const job = jobOf(2, {});
    h.world.row.keyId = "55555555-5555-4555-8555-555555555555";

    // Not rethrown to the queue: the job goes back to sleep instead.
    const first = await pickup(job);
    expect("slept" in first).toBe(true);
    expect(h.world.row.status).toBe("running");
    expect(h.world.log).not.toContain("markFailed");
    expect(h.world.log).not.toContain("markCompletedAndBill");

    const second = await pickup(job);

    expect("returned" in second && second.returned).not.toMatchObject({ failed: true });
    // Cell 0's vendor had returned: it was sent once. Cell 1 was tried again on the later pickup.
    expect(cellsSent().filter((c) => c === 0)).toHaveLength(1);
    expect(cellsSent().filter((c) => c === 1)).toHaveLength(2);
    expect(billed()).toEqual({ credits: toChargeCredits(3), amounts: [toChargeCredits(3)] });
  });

  it("fails the one cell whose failure of ours keeps coming back once its attempts run out, delivering the other", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => ourFailure() });
    const job = jobOf(2);

    let outcome: Pickup = { slept: 0 };
    for (let i = 0; i < 10 && "slept" in outcome; i++) outcome = await pickup(job);

    expect("returned" in outcome && outcome.returned).not.toMatchObject({ failed: true });
    // The cell gets the queue's own allowance of attempts, counted on its step.
    expect(cellsSent().filter((c) => c === 1)).toHaveLength(3);
    expect(cellsSent().filter((c) => c === 0)).toHaveLength(1);
    expect(billed()).toEqual({ credits: toChargeCredits(1), amounts: [toChargeCredits(1)] });
    const cells = h.world.row.result?.cells as Array<Record<string, unknown>>;
    expect(cells[1]).toMatchObject({ index: 1, status: "failed" });
    expect(String(cells[1]!.reason)).toContain("the connection was terminated");
  });

  it("never calls the runner again for a cell whose vendor-returned fact is on its step, handing storage the grants it recorded", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => done(1, 2), 2: () => done(2, 3), 3: () => done(3, 4) });
    storage.mode = "waiting";
    const job = jobOf(4);

    const first = await pickup(job);
    expect(first).toEqual({ slept: DEADLINE - LEAD });
    expect(h.runModelTask).toHaveBeenCalledTimes(4);
    const firstGrants = h.storeOutputsAtIngest.mock.calls.map(([store]) => (store as OutputsToStore).outputs);

    storage.mode = "stored";
    h.storeOutputsAtIngest.mockClear();
    const second = await pickup(job);

    expect("returned" in second).toBe(true);
    expect(h.runModelTask).toHaveBeenCalledTimes(4);
    // Each cell's storage is resumed from what its step holds: its fact's outputs and the grants it recorded.
    const resumed = h.storeOutputsAtIngest.mock.calls.map(([store]) => store as OutputsToStore);
    expect(resumed).toHaveLength(4);
    expect(resumed.map((store) => store.outputs)).toEqual(expect.arrayContaining(firstGrants));
    for (const store of resumed) {
      const url = (store.outputs[0] as { url: string }).url;
      expect(store.grants).toEqual([{ storageKey: keyOf(url), contentType: "image/png" }]);
    }
    expect(h.world.log.filter((entry) => entry === "markCompletedAndBill")).toHaveLength(1);
    expect(billed()).toEqual({ credits: toChargeCredits(10), amounts: [toChargeCredits(10)] });
  });
});

describe("rebuilding a billed N-result delivery", () => {
  /** A task billed for cells 1 and 3 of four, as the completion stored it. */
  const billedRow = (): void => {
    Object.assign(h.world.row, {
      status: "completed",
      billedAt: new Date(NOW),
      billedCredits: 4,
      durationMs: 900,
      result: {
        model: "nano-banana-2",
        outputs: [storedOutput(1), storedOutput(3)],
        cells: [
          { index: 0, status: "failed", reason: VENDOR_REASON },
          { index: 1, status: "done", output: storedOutput(1), credits: 1 },
          { index: 2, status: "failed", reason: new DeadlinePassed().message },
          { index: 3, status: "done", output: storedOutput(3), credits: 3 },
        ],
      },
    });
  };
  const expectedSettle = expect.objectContaining({
    taskId: TASK,
    nodeId: "node-1",
    outcome: "done",
    result: nodeResult(1),
    results: [
      { status: "failed", reason: VENDOR_REASON },
      { status: "done", result: nodeResult(1) },
      { status: "failed", reason: new DeadlinePassed().message },
      { status: "done", result: nodeResult(3) },
    ],
  });

  it("re-emits every cell and one history row per successful cell on a billed redelivery, charging nothing again", async () => {
    billedRow();

    await pickup(jobOf(4));

    expect(h.runModelTask).not.toHaveBeenCalled();
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(historyRows()).toEqual([[1, nodeResult(1).content], [3, nodeResult(3).content]]);
    expect(h.settleTaskForNode).toHaveBeenCalledOnce();
    expect(h.settleTaskForNode).toHaveBeenCalledWith(expect.anything(), expect.any(String), expectedSettle);
  });

  it("writes each rebuilt history row with the run's cells and its own place, as the live delivery does", async () => {
    billedRow();

    await pickup(jobOf(4));

    const cells = (h.settleTaskForNode.mock.calls[0] as unknown[])[2] as { results: unknown };
    expect(historyRuns()).toEqual([[1, cells.results], [3, cells.results]]);
  });

  it("writes each history row the crash net rebuilds with the run's cells and its own place", async () => {
    billedRow();
    const job = jobOf(4);

    await cleanupFailedJobNodes({} as never, { data: job.data, name: "image", finishedOn: NOW }, "worker died");

    const cells = (h.settleTaskForNode.mock.calls[0] as unknown[])[2] as { results: unknown };
    expect(historyRuns()).toEqual([[1, cells.results], [3, cells.results]]);
  });

  it("rebuilds the same settle and history rows from the stored cells in the crash net's billed recovery", async () => {
    billedRow();
    const job = jobOf(4);

    await cleanupFailedJobNodes({} as never, { data: job.data, name: "image", finishedOn: NOW }, "worker died");

    expect(h.failTask).not.toHaveBeenCalled();
    expect(historyRows()).toEqual([[1, nodeResult(1).content], [3, nodeResult(3).content]]);
    expect(h.settleTaskForNode).toHaveBeenCalledOnce();
    expect(h.settleTaskForNode).toHaveBeenCalledWith(expect.anything(), expect.any(String), expectedSettle);
  });
});

describe("N results waiting on a cost the vendor has not billed yet", () => {
  /** Cell 0's run: 1 credit known, the rest pending upstream. */
  const PENDING_LOOKUP = { upstream: "reseller", predictionId: "p-0" };
  const pendingCell0 = (): Record<string, unknown> => ({
    ...done(0, 1),
    costs: [{ state: "known", usd: 1, source: "billing" }, { state: "pending", lookup: PENDING_LOOKUP }] satisfies Cost[],
  });
  const bothDelivered = expect.objectContaining({
    outcome: "done",
    result: nodeResult(0),
    results: [{ status: "done", result: nodeResult(0) }, { status: "done", result: nodeResult(1) }],
  });

  it("delivers both cells and both history rows before billing, then bills once with both cells' costs when the lookup answers", async () => {
    answerCells({ 0: () => pendingCell0(), 1: () => done(1, 2) });
    h.costLookup.mockResolvedValue({ state: "known", usd: 0.5, source: "billing" });
    const job = jobOf(2);

    const first = await pickup(job);

    expect(first).toEqual({ slept: NOW + 1_000 });
    expect(h.world.log).toContain("markCompleted");
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(h.world.log).not.toContain("markBilledAndCharge");
    expect(historyRows()).toEqual([[0, nodeResult(0).content], [1, nodeResult(1).content]]);
    expect(h.settleTaskForNode).toHaveBeenCalledOnce();
    expect(h.settleTaskForNode).toHaveBeenCalledWith(expect.anything(), expect.any(String), bothDelivered);
    expect(h.world.row.result?.cells).toEqual([
      { index: 0, status: "done", output: storedOutput(0), credits: 1 },
      { index: 1, status: "done", output: storedOutput(1), credits: 2 },
    ]);

    vi.spyOn(Date, "now").mockReturnValue(NOW + 1_000);
    await pickup(job);

    expect(h.costLookup).toHaveBeenCalledWith(PENDING_LOOKUP, expect.anything());
    expect(h.world.log.filter((entry) => entry === "markBilledAndCharge")).toHaveLength(1);
    const sum = toChargeCredits(1 + 0.5 + 2);
    expect(h.world.row.billedCredits).toBe(sum);
    expect(h.world.requests).toEqual([{ id: "req-1", amount: sum, settled: true }]);
    // Delivered once, before billing.
    expect(h.settleTaskForNode).toHaveBeenCalledOnce();
    expect(h.runModelTask).toHaveBeenCalledTimes(2);
  });

  it("delivers both stored cells and bills once in the crash net for a task completed and waiting on its cost but never delivered", async () => {
    Object.assign(h.world.row, {
      status: "completed",
      durationMs: 900,
      result: {
        model: "nano-banana-2",
        outputs: [storedOutput(0), storedOutput(1)],
        cells: [
          { index: 0, status: "done", output: storedOutput(0), credits: 1 },
          { index: 1, status: "done", output: storedOutput(1), credits: 2 },
        ],
        costWait: { credits: 3, attempts: 0, servedBy: "reseller", windowEndsAt: NOW + 1_000 },
        pendingCosts: [{ lookup: PENDING_LOOKUP, cost: { state: "known", usd: 0.5, source: "billing" } }],
      },
    });
    const job = jobOf(2);

    await cleanupFailedJobNodes({} as never, { data: job.data, name: "image", finishedOn: NOW }, "worker died");

    expect(historyRows()).toEqual([[0, nodeResult(0).content], [1, nodeResult(1).content]]);
    expect(h.settleTaskForNode).toHaveBeenCalledOnce();
    expect(h.settleTaskForNode).toHaveBeenCalledWith(expect.anything(), expect.any(String), bothDelivered);
    expect(h.world.log.filter((entry) => entry === "markBilledAndCharge")).toHaveLength(1);
    expect(h.world.row.billedCredits).toBe(toChargeCredits(3.5));
    expect(h.failTask).not.toHaveBeenCalled();
  });
});

describe("what an N-result run is charged (credit critical path)", () => {
  it("charges once, exactly the cent-rounded sum of the successful cells' costs, and nothing when no cell succeeded", async () => {
    // Costs in 1/1024 credit steps: exact in binary, so the sum does not depend on the order it is added in.
    const cellArb = fc.record({ ok: fc.boolean(), usd: fc.integer({ min: 0, max: 20_000 }).map((k) => k / 1024) });
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(2, 4).chain((n) => fc.array(cellArb, { minLength: n, maxLength: n })),
        async (cells) => {
          vi.clearAllMocks();
          freshWorld();
          const script: Script = {};
          cells.forEach((cell, i) => {
            script[i] = () => (cell.ok ? done(i, cell.usd) : vendorFailure(cell.usd));
          });
          answerCells(script);
          const job = jobOf(cells.length);

          await pickup(job);
          // A redelivery after the join changes nothing.
          await pickup(job);

          expect(cellsSent().sort()).toEqual(cells.map((_, i) => i));
          const successes = cells.filter((cell) => cell.ok);
          if (successes.length === 0) {
            expect(h.world.log).not.toContain("markCompletedAndBill");
            expect(h.world.requests).toEqual([]);
            expect(h.world.row.status).toBe("failed");
            return;
          }
          const sum = toChargeCredits(successes.reduce((total, cell) => total + cell.usd, 0));
          expect(h.world.log.filter((entry) => entry === "markCompletedAndBill")).toHaveLength(1);
          expect(h.world.row.billedCredits).toBe(sum);
          expect(h.world.requests).toEqual(sum > 0 ? [{ id: "req-1", amount: sum, settled: true }] : []);
          expect(h.world.log.filter((entry) => entry.startsWith("settleCharge:"))).toHaveLength(sum > 0 ? 1 : 0);
          // The redelivery re-records each row, which the history's unique key keeps to one row per result.
          expect([...new Set(historyRows().map(([index]) => index))]).toEqual(cells.flatMap((cell, i) => (cell.ok ? [i] : [])));
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("only a picture, video, music or sound-effect run is split into cells", () => {
  it("runs a music or sound-effect job asking for 2 as two cells, settling the node with both", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => done(1, 2) });

    await pickup(jobOf(2, { taskType: "audio" }));

    expect(cellsSent().sort()).toEqual([0, 1]);
    expect(historyRows()).toEqual([0, 1].map((i) => [i, nodeResult(i).content]));
    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ outcome: "done", results: [0, 1].map((i) => ({ status: "done", result: nodeResult(i) })) }),
    );
  });

  it("runs a speech job whose params carry output_count 2 as one result", async () => {
    answerCells({ 0: () => done(0, 1) });

    await pickup(jobOf(2, { taskType: "tts" }));

    expect(h.runModelTask).toHaveBeenCalledOnce();
    expect((h.runModelTask.mock.calls[0]![0] as { cell?: number }).cell).toBeUndefined();
    expect(resultSteps()).toEqual([]);
    expect(historyRows()).toHaveLength(1);
    expect(historyRows()[0]![0]).toBeUndefined();
  });
});

/**
 * The credits each history row of the run ends up with, by result index: what its success row was written with,
 * then every later credit update (one naming a result index sets that row; one naming none sets every row of the task).
 * @returns Result index to credits.
 */
function rowCredits(): Record<number, unknown> {
  const rows: Record<number, unknown> = {};
  for (const [entry] of h.recordGenerationSuccess.mock.calls) {
    const e = entry as { resultIndex?: number; metadata?: { credits?: unknown } };
    rows[e.resultIndex ?? 0] = e.metadata?.credits;
  }
  for (const call of h.updateGenerationCredits.mock.calls as unknown[][]) {
    const [taskId, credits, resultIndex] = call;
    expect(taskId).toBe(TASK);
    if (typeof resultIndex === "number") rows[resultIndex] = credits;
    else for (const index of Object.keys(rows)) rows[Number(index)] = credits;
  }
  return rows;
}

describe("each history row carries its own result's credits", () => {
  it("writes every success row with its own cell's credits, not the run's total", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => done(1, 2), 2: () => done(2, 3), 3: () => done(3, 4) });

    await pickup(jobOf(4));

    expect(rowCredits()).toEqual({ 0: toChargeCredits(1), 1: toChargeCredits(2), 2: toChargeCredits(3), 3: toChargeCredits(4) });
  });

  it("after a cost wait, leaves each row with its own cell's billed credits", async () => {
    answerCells({
      0: () => ({ ...done(0, 1), costs: [{ state: "known", usd: 1, source: "billing" }, { state: "pending", lookup: { upstream: "reseller", predictionId: "p-0" } }] satisfies Cost[] }),
      1: () => done(1, 2),
    });
    h.costLookup.mockResolvedValue({ state: "known", usd: 0.5, source: "billing" });
    const job = jobOf(2);

    await pickup(job);
    vi.spyOn(Date, "now").mockReturnValue(NOW + 1_000);
    await pickup(job);

    expect(h.world.log.filter((entry) => entry === "markBilledAndCharge")).toHaveLength(1);
    expect(rowCredits()).toEqual({ 0: toChargeCredits(1 + 0.5), 1: toChargeCredits(2) });
  });
});

/**
 * A credit figure in whole cents, failing when it is not a whole-cent figure.
 * @param credits - The figure.
 * @returns Its cents.
 */
function centsOf(credits: unknown): number {
  expect(typeof credits).toBe("number");
  const cents = Math.round((credits as number) * 100);
  expect(Math.abs((credits as number) * 100 - cents)).toBeLessThan(1e-6);
  return cents;
}

/**
 * Each history row's credits in cents, in result order.
 * @returns The cents of each row.
 */
const rowCents = (): number[] =>
  Object.entries(rowCredits())
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, credits]) => centsOf(credits));

describe("the history rows of an N-result run add up to what it was charged (credit critical path)", () => {
  it("splits the charged cents across the rows by each cell's share, the leftover cents going to the largest remainders", async () => {
    answerCells({ 0: () => done(0, 0.251), 1: () => done(1, 0.251), 2: () => done(2, 0.251), 3: () => done(3, 0.247) });

    await pickup(jobOf(4));

    // Charged once: the sum 1.000 rounded up to the cent. Shares of 100 cents are 25.1, 25.1, 25.1 and 24.7: floors
    // add to 99, and the one leftover cent goes to the largest remainder, cell 3's. Rounding each cell up would give 1.03.
    expect(centsOf(h.world.row.billedCredits)).toBe(100);
    expect(rowCents()).toEqual([25, 25, 25, 25]);
    expect(rowCents().reduce((a, b) => a + b, 0)).toBe(centsOf(h.world.row.billedCredits));
  });

  it("splits the billed cents the same way after a cost wait, by each cell's billed share", async () => {
    answerCells({
      0: () => ({ ...done(0, 0.25), costs: [{ state: "known", usd: 0.25, source: "billing" }, { state: "pending", lookup: { upstream: "reseller", predictionId: "p-0" } }] satisfies Cost[] }),
      1: () => done(1, 0.251),
      2: () => done(2, 0.251),
      3: () => done(3, 0.247),
    });
    // Cell 0 ends at 0.251 once its lookup answers.
    h.costLookup.mockResolvedValue({ state: "known", usd: 0.001, source: "billing" });
    const job = jobOf(4);

    await pickup(job);
    vi.spyOn(Date, "now").mockReturnValue(NOW + 1_000);
    await pickup(job);

    expect(h.world.log.filter((entry) => entry === "markBilledAndCharge")).toHaveLength(1);
    expect(centsOf(h.world.row.billedCredits)).toBe(100);
    expect(rowCents()).toEqual([25, 25, 25, 25]);
    expect(rowCents().reduce((a, b) => a + b, 0)).toBe(centsOf(h.world.row.billedCredits));
  });

  it("keeps the successful rows' credits summing exactly to the billed credits, each row non-negative, for any costs and outcomes", async () => {
    // Costs in 1/1024 credit steps, so cent rounding of single cells often overshoots their rounded sum.
    const cellArb = fc.record({ ok: fc.boolean(), usd: fc.integer({ min: 0, max: 20_000 }).map((k) => k / 1024) });
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(2, 4).chain((n) => fc.array(cellArb, { minLength: n, maxLength: n })),
        async (cells) => {
          vi.clearAllMocks();
          freshWorld();
          const script: Script = {};
          cells.forEach((cell, i) => {
            script[i] = () => (cell.ok ? done(i, cell.usd) : vendorFailure(cell.usd));
          });
          answerCells(script);

          await pickup(jobOf(cells.length));

          if (!cells.some((cell) => cell.ok)) return;
          const rows = rowCents();
          expect(rows).toHaveLength(cells.filter((cell) => cell.ok).length);
          for (const row of rows) expect(row).toBeGreaterThanOrEqual(0);
          expect(rows.reduce((a, b) => a + b, 0)).toBe(centsOf(h.world.row.billedCredits));
        },
      ),
      { numRuns: 60 },
    );
  });
});

/** The cost cell 1's own ticket held when it was given up. */
const ABANDONED = { state: "known", usd: 0.7, source: "billing" };

/** Leave that ticket on every result step, whatever became of it. */
const ticketEveryStep = (): void => {
  for (const step of resultSteps()) step.output = { ...step.output, providerTicket: { id: "cell-ticket-1" } };
};

/** What a call that went out and got no answer is logged as costing. */
const UNKNOWN = { state: "missing", reason: "no answer came back, so what the call was billed is not known" };

/** Leave the mark of a send that got no answer: on the task row, or on a result's step. */
const cutSend = (cell?: number): void => {
  if (cell === undefined) h.world.row.providerSendingAt = new Date(NOW);
  else resultSteps().find((s) => s.position === cell)!.output.providerSendingAt = new Date(NOW).toISOString();
};

describe("what a cell that ends without a failed answer cost upstream", () => {
  /** Put cell 1's own ticket on its result step, as the cell's ticket store does when its request is sent. */
  const ticketCell1 = (): void => {
    const step = resultSteps().find((s) => s.position === 1)!;
    step.output = { ...step.output, providerTicket: { id: "cell-ticket-1" } };
  };
  /** The costs logged as `failed_run_costs` for cell 1. */
  const loggedCell1Costs = (): unknown[] =>
    h.logger.warn.mock.calls
      .filter(([fields, message]) => message === "failed_run_costs" && (fields as { cell?: number }).cell === 1)
      .flatMap(([fields]) => (fields as { costs: unknown[] }).costs);

  it("logs the cell ticket's abandoned costs when the cell ends on the deadline", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => (ticketCell1(), new StillRunning(NOW + 5_000)) });
    const job = jobOf(2);

    expect("slept" in (await pickup(job))).toBe(true);
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE);
    await pickup(job);

    expect((h.world.row.result?.cells as Array<Record<string, unknown>>)[1]).toMatchObject({ index: 1, status: "failed" });
    expect(loggedCell1Costs()).toEqual([ABANDONED]);
  });

  it("logs the cell ticket's abandoned costs when the cell ends on a throw that is not a failed answer", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => (ticketCell1(), ourFailure()) });
    const job = jobOf(2);

    let outcome: Pickup = { slept: 0 };
    for (let i = 0; i < 10 && "slept" in outcome; i++) outcome = await pickup(job);

    expect((h.world.row.result?.cells as Array<Record<string, unknown>>)[1]).toMatchObject({ index: 1, status: "failed" });
    expect(loggedCell1Costs()).toEqual([ABANDONED]);
  });
});

describe("what a call cost upstream, logged when its vendor answers", () => {
  const MODEL = "nano-banana-2";
  /** The line of a call that answered. */
  const line = (credits: number, cell?: number): Record<string, unknown> =>
    ({ taskId: TASK, ...(cell !== undefined && { cell }), model: MODEL, credits, costs: [{ state: "known", usd: credits, source: "billing" }] });

  it("logs a run of one, charged or not", async () => {
    answerCells({ 0: () => done(0, 1.5) });
    await pickup(jobOf(1));
    expect(billed()?.credits).toBe(1.5);
    expect(answeredCosts()).toEqual([line(1.5)]);

    freshWorld();
    h.logger.info.mockClear();
    answerCells({ 0: () => done(0, 1.5) });
    h.storeOutputsAtIngest.mockRejectedValue(new Error("grants not opened"));
    expect(await pickup(jobOf(1))).toMatchObject({ returned: { failed: true } });
    expect(answeredCosts()).toEqual([line(1.5)]);
  });

  it("logs a mini-tool's run that made another number of outputs than it has nodes", async () => {
    answerCells({ 0: () => done(0, 1.5) });

    expect(await pickup(jobOf(1, { source: "mini_tool", targetNodeIds: ["node-1", "node-2"] }))).toEqual({ returned: { failed: true, reason: "output_count_mismatch" } });

    expect(answeredCosts()).toEqual([line(1.5)]);
  });

  it("logs each result's call once, though one is refused by storage and the billing commit never lands", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => done(1, 2) });
    const store = h.storeOutputsAtIngest.getMockImplementation()!;
    h.storeOutputsAtIngest.mockImplementation(async (arg: OutputsToStore) => ((arg.outputs[0] as { url: string }).url === vendorUrl(1) ? (await store(arg), { state: "failed" }) : store(arg)));
    h.world.failBills = 3;
    const job = jobOf(2);

    for (let i = 0; i < 3; i++) await expect(pickup(job)).rejects.toThrow("billing commit lost");

    expect(answeredCosts()).toEqual([line(1, 0), line(2, 1)]);
    expect(failedCosts()).toEqual([]);
  });

  it.each<[string, Cost]>([
    ["still to be billed", { state: "pending", lookup: { upstream: "reseller", predictionId: "late" } }],
    ["never to be known", { state: "missing", reason: "the vendor named no price" }],
    ["paid on the account's own key", { state: "known", usd: 2, source: "billing", payer: "account" }],
  ])("names a cost %s, which its credits say nothing of", async (_what, cost) => {
    answerCells({ 0: () => ({ ...done(0, 0), costs: [cost] }) });

    await pickup(jobOf(1));

    expect(answeredCosts()).toEqual([{ ...line(0), costs: [cost] }]);
  });

  it("logs what a call that is tried again had cost, on a run of one and on a result alike, each naming its model", async () => {
    const lost: Cost = { state: "known", usd: 3, source: "billing" };
    /** A throw a further attempt may get past, carrying what the call it lost had cost. */
    const interrupted = (): Error => Object.assign(ourFailure(), { costs: [lost] });

    answerCells({ 0: (n) => (n === 0 ? interrupted() : done(0, 1)) });
    await expect(pickup(jobOf(1))).rejects.toThrow();
    expect(failedCosts()).toEqual([{ taskId: TASK, model: MODEL, costs: [lost] }]);

    freshWorld();
    h.logger.warn.mockClear();
    answerCells({ 0: () => done(0, 1), 1: (n) => (n === 0 ? interrupted() : done(1, 2)) });
    const job = jobOf(2);
    expect("slept" in (await pickup(job))).toBe(true);
    await pickup(job);
    expect(billed()?.credits).toBe(3);
    expect(failedCosts()).toEqual([{ taskId: TASK, cell: 1, model: MODEL, costs: [lost] }]);
  });

  it("logs a call that got no answer as one whose cost is not known, before it is tried again and when it ends the run", async () => {
    answerCells({ 0: () => (cutSend(), new Error("the connection was reset")) });
    await expect(pickup(jobOf(1))).rejects.toThrow();
    expect(failedCosts()).toEqual([{ taskId: TASK, model: MODEL, costs: [UNKNOWN] }]);

    vi.spyOn(Date, "now").mockReturnValue(DEADLINE);
    await pickup(jobOf(1));
    expect(failedCosts()).toEqual(Array(2).fill({ taskId: TASK, model: MODEL, costs: [UNKNOWN] }));
  });

  it("logs one of several results that got no answer in the same way, each time it is sent", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => (cutSend(1), new Error("the connection was reset")) });
    const job = jobOf(2);

    let outcome: Pickup = { slept: 0 };
    for (let i = 0; i < 10 && "slept" in outcome; i++) outcome = await pickup(job);

    expect(failedCosts()).toEqual(Array(3).fill({ taskId: TASK, cell: 1, model: MODEL, costs: [UNKNOWN] }));
  });

  it("names a lost answer's own cost alone when it is known", async () => {
    const lost: Cost = { state: "missing", reason: "the answer could not be read" };
    answerCells({ 0: () => (cutSend(), Object.assign(new Error("no answer"), { costs: [lost] })) });

    await expect(pickup(jobOf(1))).rejects.toThrow();

    expect(failedCosts()).toEqual([{ taskId: TASK, model: MODEL, costs: [lost] }]);
  });

  it("logs no cost of a call that never went out", async () => {
    answerCells({ 0: () => new Error("the vendor did not take it") });

    await expect(pickup(jobOf(1))).rejects.toThrow();

    expect(failedCosts()).toEqual([]);
  });

  it("names the model of a call its vendor failed", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => vendorFailure(5) });

    await pickup(jobOf(2));

    expect(failedCosts()).toEqual([expect.objectContaining({ taskId: TASK, cell: 1, model: MODEL, costs: [expect.objectContaining({ usd: 5 })] })]);
  });

  it("names the tool's own model of a mini-tool's call its vendor failed, which its job does not", async () => {
    answerCells({ 0: () => vendorFailure(5) });

    await pickup(jobOf(1, { source: "mini_tool", toolId: "image.remove-bg", model: undefined }));

    expect(failedCosts()).toEqual([{ taskId: TASK, model: "bria-remove-background", costs: [{ state: "known", usd: 5, source: "billing" }] }]);
  });
});

describe("what the calls of a run that died with its worker cost upstream", () => {
  const MODEL = "nano-banana-2";
  const HELD: Cost = { state: "pending", lookup: { upstream: "reseller", predictionId: "lost" } };
  /** The queue gives the run up, its worker gone. */
  const giveUp = async (job: Job): Promise<void> => {
    await cleanupFailedJobNodes({} as never, { data: job.data as TaskJobData, name: "image", finishedOn: NOW }, "worker died");
  };

  it("logs a run of one its vendor had taken and not answered", async () => {
    h.abandonedCosts.mockResolvedValueOnce({ held: [HELD], unanswered: false } as never);

    await giveUp(jobOf(1));

    expect(failedCosts()).toEqual([{ taskId: TASK, model: MODEL, costs: [HELD] }]);
  });

  it("logs what a run's earlier step cost beside its last send's unknown cost", async () => {
    h.abandonedCosts.mockResolvedValueOnce({ held: [HELD], unanswered: true } as never);

    await giveUp(jobOf(1));

    expect(failedCosts()).toEqual([{ taskId: TASK, model: MODEL, costs: [UNKNOWN, HELD] }]);
  });

  it("logs each result's call with no answer yet, none that answered or failed", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => new StillRunning(NOW + 5_000), 2: () => new StillRunning(NOW + 5_000), 3: () => vendorFailure(5) });
    const job = jobOf(4);
    await pickup(job);
    h.logger.warn.mockClear();
    ticketEveryStep();

    await giveUp(job);

    expect(failedCosts()).toEqual([
      { taskId: TASK, cell: 1, model: MODEL, costs: [ABANDONED] },
      { taskId: TASK, cell: 2, model: MODEL, costs: [ABANDONED] },
    ]);
  });

  it.each(["runDone", "pendingRun"])("logs no call again whose answer the worker died storing (%s)", async (answer) => {
    h.world.row.result = { [answer]: {} };
    await giveUp(jobOf(1));
    expect(h.failTask).toHaveBeenCalledOnce();
    expect(h.abandonedCosts).not.toHaveBeenCalled();

    freshWorld();
    answerCells({ 0: () => new StillRunning(NOW + 5_000), 1: () => new StillRunning(NOW + 5_000) });
    const job = jobOf(2);
    await pickup(job);
    ticketEveryStep();
    const [first] = resultSteps();
    first!.output = { ...first!.output, [answer]: {} };
    await giveUp(job);
    expect(failedCosts()).toEqual([{ taskId: TASK, cell: 1, model: MODEL, costs: [ABANDONED] }]);
  });

  it("logs each call it was cut in the middle of as one whose cost is not known, and none that never went out", async () => {
    await giveUp(jobOf(1));
    expect(failedCosts()).toEqual([]);

    cutSend();
    await giveUp(jobOf(1));
    expect(failedCosts()).toEqual([{ taskId: TASK, model: MODEL, costs: [UNKNOWN] }]);

    freshWorld();
    h.logger.warn.mockClear();
    answerCells({ 0: () => new StillRunning(NOW + 5_000), 1: () => new StillRunning(NOW + 5_000) });
    const job = jobOf(2);
    await pickup(job);
    cutSend(1);
    await giveUp(job);
    expect(failedCosts()).toEqual([{ taskId: TASK, cell: 1, model: MODEL, costs: [UNKNOWN] }]);
  });

  it("logs nothing of a run that had ended by itself", async () => {
    h.failTask.mockResolvedValueOnce({ failed: false, publishFailures: [] });

    await giveUp(jobOf(1));

    expect(h.failTask).toHaveBeenCalledOnce();
    expect(h.abandonedCosts).not.toHaveBeenCalled();
  });

  it("ends the run's nodes though the costs cannot be read", async () => {
    h.abandonedCosts.mockRejectedValueOnce(new Error("database gone"));

    await giveUp(jobOf(1));

    expect(h.logger.error).toHaveBeenCalledWith(expect.objectContaining({ taskId: TASK }), "crash_net_costs_log_failed");
  });
});

describe("one cell's step write failing", () => {
  it("lets every other cell's request settle before the pickup rejects", async () => {
    h.world.failMarkDoneAt = 0;
    const order: string[] = [];
    let answerCell1: (value: unknown) => void = () => undefined;
    h.runModelTask.mockImplementation(async (task: { cell?: number }) => {
      if (task.cell === 1) {
        const value = await new Promise((resolve) => { answerCell1 = resolve; });
        order.push("cell-1 answered");
        return value;
      }
      return done(0, 1);
    });

    const pickedUp = runTask(jobOf(2), "lock").then(
      () => order.push("resolved"),
      () => order.push("rejected"),
    );
    // Cell 0's step write has failed by now; cell 1 is still waiting on its vendor.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(order).toEqual([]);

    answerCell1(done(1, 2));
    await pickedUp;

    expect(order).toEqual(["cell-1 answered", "rejected"]);
  });
});

describe("a cell whose send was not taken (inner#2177)", () => {
  it.each([
    ["the payer's key was rate limited", passingKeyFailure, "account_key_failed"],
    ["no upstream took it", () => new MediaRunFailed(new NoUpstreamAvailable("nano-banana-2", [{ upstream: "reseller", kind: "failed", failure: "http_status", status: 503 }]), [], "Nano Banana 2"), "generation_failed"],
  ] as const)("fails at once when %s, sent once, the other cell delivered", async (_name, failure, reason) => {
    answerCells({ 0: () => done(0, 1), 1: () => failure() });

    const outcome = await pickup(jobOf(2));

    expect("returned" in outcome && outcome.returned).not.toMatchObject({ failed: true });
    expect(cellsSent().filter((c) => c === 1)).toHaveLength(1);
    const cells = h.world.row.result?.cells as Array<Record<string, unknown>>;
    expect(cells[1]).toMatchObject({ index: 1, status: "failed" });
    expect(String(cells[1]!.reason)).toContain(reason);
  });
});

describe("each cell's usage under its own upstream", () => {
  it("records a cell's known costs under the upstream that served that cell", async () => {
    h.world.row.keyId = "55555555-5555-4555-8555-555555555555";
    answerCells({ 0: () => ({ ...done(0, 1), servedBy: "wavespeed" }), 1: () => ({ ...done(1, 2), servedBy: "openrouter" }) });

    await pickup(jobOf(2));

    const { createUsageRecorder } = await import("@breatic/domain");
    const recorded = vi.mocked(createUsageRecorder).mock.results.flatMap(
      (result) => (result.value as { recordModelCall: ReturnType<typeof vi.fn> }).recordModelCall.mock.calls.map(([call]) => call as { upstream: string; cost: { usd: number } }),
    );
    expect(recorded.map((call) => [call.cost.usd, call.upstream]).sort()).toEqual([[1, "wavespeed"], [2, "openrouter"]]);
  });
});

describe("a history row of a run of several results carries the run's strip", () => {
  it("writes on each success row the cells the node is settled with, failed ones too, and the row's own place", async () => {
    answerCells({ 0: () => done(0, 1), 1: () => vendorFailure(), 2: () => done(2, 3), 3: () => done(3, 4) });

    await pickup(jobOf(4));

    const settled = ((h.settleTaskForNode.mock.calls[0] as unknown[])[2] as { results: unknown }).results;
    expect(settled).toEqual([
      { status: "done", result: nodeResult(0) },
      { status: "failed", reason: VENDOR_REASON },
      { status: "done", result: nodeResult(2) },
      { status: "done", result: nodeResult(3) },
    ]);
    expect(historyRuns()).toEqual([[0, settled], [2, settled], [3, settled]]);
  });

  it("writes neither on the row of a run of one result", async () => {
    answerCells({ 0: () => done(0, 1) });

    await pickup(jobOf(1));

    const [entry] = h.recordGenerationSuccess.mock.calls[0] as [{ metadata: Record<string, unknown> }];
    expect(entry.metadata).not.toHaveProperty("results");
    expect(entry.metadata).not.toHaveProperty("resultIndex");
  });
});

describe("cells whose sends are synchronous upstream calls (inner#2160)", () => {
  beforeEach(() => {
    h.moveToWaitingChildren.mockResolvedValue(true);
  });

  it("adds every cell's provider-sync child before the job waits on them once, holding no place and failing nothing", async () => {
    const order: string[] = [];
    h.runModelTask.mockImplementation(async (task: { cell?: number }) => {
      order.push(`cell-${task.cell}`);
      throw new SyncChildAdded(`child-${task.cell}`);
    });
    h.moveToWaitingChildren.mockImplementation(async () => {
      order.push("wait");
      return true;
    });

    await expect(runTask(jobOf(2), "lock")).rejects.toBeInstanceOf(WaitingChildrenError);

    expect([...order].sort()).toEqual(["cell-0", "cell-1", "wait"]);
    expect(order.at(-1)).toBe("wait");
    expect(h.moveToWaitingChildren).toHaveBeenCalledExactlyOnceWith("lock");
    for (const [task] of h.runModelTask.mock.calls) expect(task).toMatchObject({ sync: { token: "lock" } });
    expect(resultSteps().map((s) => [s.status, s.output.attempts])).toEqual([["pending", undefined], ["pending", undefined]]);
    expect(h.world.row.status).toBe("running");
    expect(h.moveToDelayed).not.toHaveBeenCalled();
  });

  it("comes straight back when every child ended before the job could wait on them", async () => {
    h.runModelTask.mockImplementation(async (task: { cell?: number }) => {
      throw new SyncChildAdded(`child-${task.cell}`);
    });
    h.moveToWaitingChildren.mockResolvedValue(false);

    await expect(pickup(jobOf(2))).resolves.toEqual({ slept: NOW });
  });

  it("waits on the children before any cell's own sleep, the children's wake bringing every cell round again", async () => {
    answerCells({ 0: () => new StillRunning(NOW + 60_000), 1: () => new SyncChildAdded("child-1") });

    await expect(runTask(jobOf(2), "lock")).rejects.toBeInstanceOf(WaitingChildrenError);

    expect(h.moveToDelayed).not.toHaveBeenCalled();
  });

  it("hands each cell its own attempts so far, for the child's id", async () => {
    answerCells({ 0: () => done(0, 0.1), 1: (n) => (n === 0 ? ourFailure() : new SyncChildAdded("child-1")) });
    await pickup(jobOf(2));
    h.runModelTask.mockClear();
    answerCells({ 1: () => new SyncChildAdded("child-1") });

    await expect(runTask(jobOf(2), "lock")).rejects.toBeInstanceOf(WaitingChildrenError);

    expect(h.runModelTask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cell: 1, cellAttempts: 1 }));
  });
});

describe("a cell whose vendor answered in its provider-sync job (inner#2160)", () => {
  /**
   * Run, as the cell's provider-sync job does, the vendor-returned step of cell `i` with what the vendor answered.
   * @param job - The tasks job the child names as its parent.
   * @param i - The cell.
   * @param answer - What the vendor answered.
   * @returns Whether the cell's fact was on its step when storage was asked.
   */
  async function childReturns(job: Job, i: number, answer: Record<string, unknown>): Promise<boolean> {
    const step = resultSteps()[i]!;
    const store = h.storeOutputsAtIngest.getMockImplementation()!;
    let heldWhileStoring = false;
    h.storeOutputsAtIngest.mockImplementationOnce(async (arg: OutputsToStore) => {
      const standing = await store(arg);
      // Once the grants are open and before the fact is written, the step holds the answer as pendingRun.
      const output = resultSteps()[i]!.output;
      heldWhileStoring = output.pendingRun !== undefined && output.runDone === undefined;
      return standing;
    });
    const fact = produced(TASK, "nano-banana-2", answer as never, { keyId: null, llmKeyId: null }, "canvas_generation", 1).fact!;
    await handOverCell({ runEnd: runContextOf(job.data as never, {} as never), taskType: "image", deadlineAt: DEADLINE, step, fact, waiter: { queue: "tasks", jobId: "job-1" } });
    const after = resultSteps()[i]!.output;
    return heldWhileStoring && after.pendingRun === undefined && after.runDone !== undefined;
  }

  it("holds each cell's answer as pendingRun while its output is stored, then writes the fact, and the woken job delivers and bills them without sending again", async () => {
    answerCells({ 0: () => new SyncChildAdded("c0"), 1: () => new SyncChildAdded("c1") });
    await expect(runTask(jobOf(2), "lock")).rejects.toBeInstanceOf(WaitingChildrenError);

    storage.mode = "waiting";
    expect(await childReturns(jobOf(2), 0, done(0, 1))).toBe(true);
    expect(await childReturns(jobOf(2), 1, done(1, 2))).toBe(true);
    for (const [store] of h.storeOutputsAtIngest.mock.calls) expect(store).toMatchObject({ waiter: { queue: "tasks", jobId: "job-1" } });
    expect(resultSteps().map((step) => (step.output.runDone as { outputs: unknown[] }).outputs)).toEqual([[{ url: vendorUrl(0) }], [{ url: vendorUrl(1) }]]);

    storage.mode = "stored";
    h.runModelTask.mockReset();
    const woken = await pickup(jobOf(2));

    expect(h.runModelTask).not.toHaveBeenCalled();
    expect("returned" in woken).toBe(true);
    expect(billed()).toEqual({ credits: toChargeCredits(3), amounts: [toChargeCredits(3)] });
    expect(historyRows().map(([index]) => index).sort()).toEqual([0, 1]);
  });

  it("hands storage the bytes the vendor answered inline, which only the child holds", async () => {
    answerCells({ 0: () => new SyncChildAdded("c0"), 1: () => new SyncChildAdded("c1") });
    await expect(runTask(jobOf(2), "lock")).rejects.toBeInstanceOf(WaitingChildrenError);
    storage.mode = "waiting";
    h.storeOutputsAtIngest.mockClear();

    await childReturns(jobOf(2), 0, { ...done(0, 1), outputs: [{ kind: "bytes", bytes: new Uint8Array([7, 8]), contentType: "image/png" }] });

    const [store] = h.storeOutputsAtIngest.mock.calls[0]! as [OutputsToStore];
    expect(store.inline).toHaveLength(1);
    expect(new Uint8Array(await store.inline![0]!.arrayBuffer())).toEqual(new Uint8Array([7, 8]));
    expect(resultSteps()[0]!.output.runDone).toMatchObject({ outputs: [{ inline: true, contentType: "image/png" }] });
  });
});

describe("Seedance 2.5 drafts (inner#2410 design 5.3)", () => {
  /** The `orf_` reference the gateway answers for result `i`. */
  const ref = (i: number): string => `orf_${String(i).repeat(32)}`;
  /** A draft's vendor answer for result `i`: its file, and its reference as a value beside it. */
  const draftDone = (i: number, usd: number): Record<string, unknown> => ({ ...done(i, usd), values: [ref(i)] });
  /** The draft info every result of the runs below carries, but for its place and its time. */
  const INFO = { taskId: TASK, duration: 8, aspectRatio: "9:16", videoSeconds: 0 };
  /**
   * A canvas Seedance 2.5 draft asking for `outputCount` results.
   * @param outputCount - How many.
   * @returns The job.
   */
  const draftJob = (outputCount: number): Job =>
    jobOf(outputCount, { taskType: "video", model: "seedance-2.5-text-to-video", params: { prompt: "a fox", draft: true, duration: 8, aspect_ratio: "9:16", resolution: "480p", output_count: outputCount } });
  /** The node settle's ending. */
  const ending = (): { result: Record<string, unknown>; results?: Array<{ status: string; result: Record<string, unknown> }> } =>
    (h.settleTaskForNode.mock.calls[0] as unknown[])[2] as { result: Record<string, unknown>; results?: Array<{ status: string; result: Record<string, unknown> }> };
  /** Each history success row's metadata, in the order written. */
  const historyMetadata = (): Array<Record<string, unknown>> =>
    h.recordGenerationSuccess.mock.calls.map(([entry]) => (entry as { metadata: Record<string, unknown> }).metadata);
  /**
   * Hold that a draft info is the one result `index` of the runs below carries, made when the run finished.
   * @param draft - The info.
   * @param index - The result's place.
   */
  const expectInfo = (draft: unknown, index: number): void => {
    expect(draft, `the info of result ${index}`).toMatchObject({ ...INFO, resultIndex: index });
    // Exactly these fields: the reference never rides on it.
    expect(Object.keys(draft as Record<string, unknown>).sort()).toEqual(["aspectRatio", "createdAt", "duration", "finalModel", "resultIndex", "taskId", "videoSeconds"]);
    expect((draft as { finalModel?: unknown }).finalModel).toBe("seedance-2.5-draft-final");
    expect(new Date((draft as { createdAt: string | number }).createdAt).getTime()).toBe(NOW);
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps a single-result draft's reference on the task row and its info on the node and the history row, the reference nowhere else", async () => {
    answerCells({ 0: () => draftDone(0, 1) });

    await pickup(draftJob(1));

    expect(h.world.row.result?.draftRef).toBe(ref(0));
    // The reference is a value, never stored as a file.
    expect(JSON.stringify(h.storeOutputsAtIngest.mock.calls)).not.toContain("orf_");
    expect(ending().result.content).toBe(nodeResult(0).content);
    expectInfo(ending().result.draft, 0);
    expect(historyMetadata()).toHaveLength(1);
    expectInfo(historyMetadata()[0]!.draft, 0);
    expect(JSON.stringify(h.settleTaskForNode.mock.calls)).not.toContain("orf_");
    expect(JSON.stringify(h.recordGenerationSuccess.mock.calls)).not.toContain("orf_");
    // A draft is charged once, like any run.
    expect(billed()).toEqual({ credits: 1, amounts: [1] });
  });

  it("keeps each result's reference on its own result step and each result's info on its cell and its history row", async () => {
    answerCells({ 0: () => draftDone(0, 1), 1: () => draftDone(1, 2) });

    await pickup(draftJob(2));

    expect(resultSteps().map((s) => s.output.draftRef)).toEqual([ref(0), ref(1)]);
    expect(h.world.row.result).not.toHaveProperty("draftRef");
    const { result, results } = ending();
    // The node shows the first result, so it carries the first result's info.
    expectInfo(result.draft, 0);
    expect(results?.map((cell) => cell.result.content)).toEqual([nodeResult(0).content, nodeResult(1).content]);
    expectInfo(results?.[0]?.result.draft, 0);
    expectInfo(results?.[1]?.result.draft, 1);
    expect(historyMetadata().map((m) => (m.draft as { resultIndex?: number } | undefined)?.resultIndex)).toEqual([0, 1]);
    expect(JSON.stringify(h.settleTaskForNode.mock.calls)).not.toContain("orf_");
    expect(JSON.stringify(h.recordGenerationSuccess.mock.calls)).not.toContain("orf_");
    // Each result is charged as its own draft; the run is billed once with both.
    expect(billed()).toEqual({ credits: toChargeCredits(3), amounts: [toChargeCredits(3)] });
  });

  it("gives every draft info of one run the same createdAt: the node's, each cell's and each history row's", async () => {
    answerCells({ 0: () => draftDone(0, 1), 1: () => draftDone(1, 2) });
    // Time moves on while the run is delivered: each history row is written a second after the one before.
    const original = h.recordGenerationSuccess.getMockImplementation()!;
    h.recordGenerationSuccess.mockImplementation(async (entry: { resultIndex?: number }) => {
      vi.setSystemTime(Date.now() + 1_000);
      return original(entry);
    });
    try {
      await pickup(draftJob(2));
    } finally {
      h.recordGenerationSuccess.mockImplementation(original);
    }

    const { result, results } = ending();
    const stamps = [
      (result.draft as { createdAt?: unknown } | undefined)?.createdAt,
      ...(results ?? []).map((cell) => (cell.result.draft as { createdAt?: unknown } | undefined)?.createdAt),
      ...historyMetadata().map((m) => (m.draft as { createdAt?: unknown } | undefined)?.createdAt),
      ...historyMetadata().flatMap((m) => ((m.results ?? []) as Array<{ status: string; result?: { draft?: { createdAt?: unknown } } }>).map((cell) => cell.result?.draft?.createdAt)),
    ];
    expect(stamps.length).toBeGreaterThanOrEqual(5);
    expect(stamps.every((stamp) => typeof stamp === "string")).toBe(true);
    expect(new Set(stamps).size).toBe(1);
  });

  it("keeps the reference off what a run produces for the node and the history, and on its vendor-returned fact", () => {
    const produce = produced(TASK, "seedance-2.5-text-to-video", draftDone(0, 1) as never, { keyId: null, llmKeyId: null }, "canvas_generation", 1);

    expect(produce.result).not.toHaveProperty("draftRef");
    expect(JSON.stringify(produce.result)).not.toContain("orf_");
    expect(produce.fact?.runDone.draftRef).toBe(ref(0));
  });

  it("puts no draft info and keeps no reference for a run with the switch off", async () => {
    answerCells({ 0: () => done(0, 1) });

    await pickup(jobOf(1, { taskType: "video", model: "seedance-2.5-text-to-video", params: { prompt: "a fox", draft: false, duration: 8, aspect_ratio: "9:16", output_count: 1 } }));

    expect(h.world.row.result).not.toHaveProperty("draftRef");
    expect(ending().result).not.toHaveProperty("draft");
    expect(historyMetadata()[0]).not.toHaveProperty("draft");
  });
});

describe("a model whose one request makes two results (inner#2370)", () => {
  const SONG = { taskType: "audio", model: "suno-generate-song" };
  /** What request `step` answers: two outputs, its two cells', costing `usd` together. */
  const pair = (step: number, usd: number): Record<string, unknown> => ({
    outputs: [{ kind: "url", url: vendorUrl(step * 2) }, { kind: "url", url: vendorUrl(step * 2 + 1) }],
    costs: [{ state: "known", usd, source: "billing" }] satisfies Cost[],
    servedBy: "orime",
    passedOverCosts: [],
  });

  it("sends one request for two results, each cell holding half its cost, billed once", async () => {
    answerCells({ 0: () => pair(0, 1) });

    await pickup(jobOf(2, SONG));

    expect(cellsSent()).toEqual([0]);
    expect(h.runModelTask.mock.calls[0]![0]).toMatchObject({ outputCount: 2 });
    expect(h.world.row.result?.cells).toEqual([
      { index: 0, status: "done", output: storedOutput(0), credits: 0.5 },
      { index: 1, status: "done", output: storedOutput(1), credits: 0.5 },
    ]);
    expect(billed()).toEqual({ credits: toChargeCredits(1), amounts: [toChargeCredits(1)] });
    expect(historyRows()).toEqual([0, 1].map((i) => [i, nodeResult(i).content]));
  });

  it("runs a request naming no count at one request's two results", async () => {
    answerCells({ 0: () => pair(0, 1) });
    const job = jobOf(2, SONG);
    delete (job.data as { params: Record<string, unknown> }).params.output_count;

    await pickup(job);

    expect(cellsSent()).toEqual([0]);
    expect((h.world.row.result?.cells as unknown[] | undefined)?.length).toBe(2);
  });

  it("sends two requests for four results, request k filling cells 2k and 2k + 1", async () => {
    answerCells({ 0: () => pair(0, 1), 1: () => pair(1, 3) });

    await pickup(jobOf(4, SONG));

    expect(cellsSent().sort()).toEqual([0, 1]);
    expect(h.world.row.result?.cells).toEqual([
      { index: 0, status: "done", output: storedOutput(0), credits: 0.5 },
      { index: 1, status: "done", output: storedOutput(1), credits: 0.5 },
      { index: 2, status: "done", output: storedOutput(2), credits: 1.5 },
      { index: 3, status: "done", output: storedOutput(3), credits: 1.5 },
    ]);
    expect(billed()).toEqual({ credits: toChargeCredits(4), amounts: [toChargeCredits(4)] });
  });

  it("fails both cells of a request that failed, and delivers the other request's", async () => {
    answerCells({ 0: () => vendorFailure(), 1: () => pair(1, 1) });

    await pickup(jobOf(4, SONG));

    expect(h.world.row.result?.cells).toEqual([
      { index: 0, status: "failed", reason: VENDOR_REASON },
      { index: 1, status: "failed", reason: VENDOR_REASON },
      { index: 2, status: "done", output: storedOutput(2), credits: 0.5 },
      { index: 3, status: "done", output: storedOutput(3), credits: 0.5 },
    ]);
    expect(billed()).toEqual({ credits: toChargeCredits(1), amounts: [toChargeCredits(1)] });
  });

  it("shares a request's cost billed late evenly across the songs it landed", async () => {
    const LATE = { upstream: "orime", predictionId: "late-0" };
    answerCells({ 0: () => ({ ...pair(0, 0), costs: [{ state: "pending", lookup: LATE }] satisfies Cost[] }) });
    h.costLookup.mockResolvedValue({ state: "known", usd: 1, source: "billing" });
    const job = jobOf(2, SONG);

    await pickup(job);
    vi.spyOn(Date, "now").mockReturnValue(NOW + 1_000);
    await pickup(job);

    expect(h.costLookup).toHaveBeenCalledWith(LATE, expect.anything());
    const rows = rowCredits();
    expect(rows[0]).toBe(rows[1]);
    expect(Number(rows[0]) + Number(rows[1])).toBeCloseTo(Number(h.world.row.billedCredits));
  });

  it("fails the cell a request left without an output, its cost carried by the cell that got one", async () => {
    answerCells({ 0: () => ({ ...pair(0, 1), outputs: [{ kind: "url", url: vendorUrl(0) }] }) });

    await pickup(jobOf(2, SONG));

    expect(h.world.row.result?.cells).toEqual([
      { index: 0, status: "done", output: storedOutput(0), credits: 1 },
      { index: 1, status: "failed", reason: "no_result" },
    ]);
    expect(billed()).toEqual({ credits: toChargeCredits(1), amounts: [toChargeCredits(1)] });
  });
});

describe("a panorama drawn from a picture, whose seam a second call repairs (inner#1696)", () => {
  const MODEL = "seedream-v5.5-panorama";
  const REPAIR = "gpt-image-2.6-sunburst-seam-repair";
  const PLACE = "https://cdn.ours.test/image/place.png";
  /** A panorama job asking for `count` results, its picture filled. */
  const panorama = (count: number, params: Record<string, unknown> = {}, data: Record<string, unknown> = {}): Job =>
    jobOf(count, { model: MODEL, params: { prompt: "a cabin", images: [PLACE], output_count: count, ...params }, ...data });
  /** What the vendor answers a call costing `usd` on an account's key. */
  const billedTo = (i: number, usd: number, servedBy: string): Record<string, unknown> => ({
    ...done(i, usd), servedBy, costs: [{ state: "known", usd, source: "billing", payer: "account" }],
  });
  /** The model and pictures each request went out with, by the step it was sent on, in order. */
  const sent = (): Array<[number, string, unknown]> =>
    h.runModelTask.mock.calls.map(([task]) => {
      const t = task as { cell: number; model: string; params: { images?: unknown } };
      return [t.cell, t.model, t.params.images];
    });
  /** Sleep and wake the job until it returns. */
  const run = async (job: Job): Promise<Record<string, unknown>> => {
    for (let i = 0; i < 10; i++) {
      const outcome = await pickup(job);
      if ("returned" in outcome) return outcome.returned;
    }
    throw new Error("the job never returned");
  };

  beforeEach(() => {
    h.followedRun.mockImplementation((model: string, params: { images?: unknown[]; resolution?: string }) =>
      model === MODEL && (params.images?.length ?? 0) > 0
        ? { model: REPAIR, params: { aspect_ratio: "2:1", quality: "low", ...(params.resolution !== undefined && { resolution: params.resolution === "1k" ? "1k" : "2k" }), images: params.images } }
        : undefined);
  });
  afterEach(() => {
    h.followedRun.mockReset();
  });

  it("draws on the model picked, then repairs on the second with the turned picture, and delivers one plain result billed with both calls", async () => {
    answerCells({ 1: () => done(1, 2), 0: () => done(0, 0.5) });

    await run(panorama(1));

    expect(sent()).toEqual([[1, MODEL, [PLACE]], [0, REPAIR, [storedOutput(1).url]]]);
    expect(h.world.row.result).toMatchObject({ model: MODEL, outputs: [storedOutput(0)] });
    expect(h.world.row.result).not.toHaveProperty("cells");
    expect(billed()).toEqual({ credits: 2.5, amounts: [2.5] });
    expect(historyRows()).toEqual([[undefined, nodeResult(0).content]]);
  });

  it("logs what the second call had cost under its own model when the run dies with its worker", async () => {
    answerCells({ 1: () => done(1, 2), 0: () => new StillRunning(NOW + 5_000) });
    const job = panorama(1);
    for (let i = 0; i < 6 && sent().length < 2; i++) await pickup(job);
    ticketEveryStep();

    await cleanupFailedJobNodes({} as never, { data: job.data as TaskJobData, name: "image", finishedOn: NOW }, "worker died");

    expect(failedCosts()).toEqual([{ taskId: TASK, cell: 0, model: REPAIR, costs: [ABANDONED] }]);
  });

  it("stores both pictures turned half way round, the first as one that only feeds the second, the second laid into it", async () => {
    let held: unknown;
    answerCells({ 1: () => done(1, 1), 0: () => { held = structuredClone(h.world.steps.find((step) => step.position === 0)!.output.rollHalfWidth); return done(0, 1); } });

    await run(panorama(1));

    const stores = h.storeOutputsAtIngest.mock.calls.map(([store]) => store as OutputsToStore);
    expect(stores.map((store) => [store.rollHalfWidth, store.kinds[0]!.intermediate])).toEqual([[true, true], [{ repairOf: keyOf(vendorUrl(1)) }, undefined]]);
    // On the step before the second is sent, where a provider-sync child that stores its answer reads it.
    expect(held).toEqual({ repairOf: keyOf(vendorUrl(1)) });
  });

  it("gives the second call the resolution matching the first's, its default included, and the run's route", async () => {
    answerCells({ 1: () => done(1, 1), 0: () => done(0, 1) });

    await run(panorama(1, { route: { mode: "upstream", upstream: "wavespeed" } }));

    expect(h.runModelTask.mock.calls[1]![0]).toMatchObject({ params: { resolution: "2k", route: { mode: "upstream", upstream: "wavespeed" } } });
  });

  it("names the model the user picked in what the second call failed with, charges nothing and logs what each cost under its own", async () => {
    answerCells({ 1: () => done(1, 2), 0: () => vendorFailure(5) });

    const returned = await run(panorama(1));

    expect(returned).toEqual({ failed: true, reason: VENDOR_REASON });
    expect(h.runModelTask.mock.calls[1]![0]).toMatchObject({ model: REPAIR, displayModel: MODEL });
    expect(h.runModelTask.mock.calls[0]![0]).not.toHaveProperty("displayModel");
    expect(billed()).toBeNull();
    expect(answeredCosts()).toEqual([{ taskId: TASK, cell: 1, model: MODEL, credits: 2, costs: [{ state: "known", usd: 2, source: "billing" }] }]);
    expect(failedCosts()).toEqual([expect.objectContaining({ taskId: TASK, cell: 0, model: REPAIR })]);
  });

  it("fails without the second call when the first failed, and when its picture was refused", async () => {
    answerCells({ 1: () => vendorFailure() });
    expect(await run(panorama(1))).toEqual({ failed: true, reason: VENDOR_REASON });
    expect(sent()).toHaveLength(1);

    freshWorld();
    h.runModelTask.mockClear();
    answerCells({ 1: () => done(1, 1) });
    h.storeOutputsAtIngest.mockResolvedValueOnce({ state: "failed" });
    expect(await run(panorama(1))).toEqual({ failed: true, reason: "internal" });
    expect(sent()).toHaveLength(1);
    expect(billed()).toBeNull();
  });

  it("waits for the first picture's storage before the second call, and asks the first of no vendor again on a later pickup", async () => {
    answerCells({ 1: () => done(1, 1), 0: () => done(0, 1) });
    const job = panorama(1);
    storage.mode = "waiting";
    expect("slept" in (await pickup(job))).toBe(true);
    expect("slept" in (await pickup(job))).toBe(true);
    expect(sent()).toHaveLength(1);

    storage.mode = "stored";
    await run(job);

    expect(sent().map(([cell]) => cell)).toEqual([1, 0]);
    // A later pickup may have to start the storing again, so it says how the picture is stored each time.
    const firsts = h.storeOutputsAtIngest.mock.calls.map(([store]) => store as OutputsToStore).filter((store) => store.kinds[0]!.intermediate === true);
    expect(firsts.map((store) => store.rollHalfWidth)).toEqual([true, true, true]);
  });

  it("asks the second again, never the first, when the job is picked up while the second runs", async () => {
    answerCells({ 1: () => done(1, 1), 0: (n) => (n === 0 ? new StillRunning(NOW + 5_000) : done(0, 1)) });

    await run(panorama(1));

    expect(sent().map(([cell]) => cell)).toEqual([1, 0, 0]);
    expect(billed()?.credits).toBe(2);
  });

  it("draws each of several results on its own pair of steps, one failing alone", async () => {
    answerCells({ 2: () => done(2, 1), 3: () => done(3, 1), 0: () => done(0, 0.5), 1: () => vendorFailure() });

    await run(panorama(2));

    expect(sent()).toEqual(expect.arrayContaining([[0, REPAIR, [storedOutput(2).url]], [1, REPAIR, [storedOutput(3).url]]]));
    expect(h.world.row.result?.cells).toEqual([
      { index: 0, status: "done", output: storedOutput(0), credits: 1.5 },
      { index: 1, status: "failed", reason: VENDOR_REASON },
    ]);
    expect(billed()).toEqual({ credits: 1.5, amounts: [1.5] });
  });

  it("fails the result whose first call failed, under its own place", async () => {
    answerCells({ 2: () => done(2, 1), 3: () => vendorFailure(), 0: () => done(0, 0.5) });

    await run(panorama(2));

    expect(h.world.row.result?.cells).toEqual([
      { index: 0, status: "done", output: storedOutput(0), credits: 1.5 },
      { index: 1, status: "failed", reason: VENDOR_REASON },
    ]);
  });

  it("records each call's usage under its own model and upstream on an account's keys", async () => {
    h.world.row.keyId = "key-row";
    answerCells({ 1: () => billedTo(1, 0, "wavespeed"), 0: () => billedTo(0, 0, "openrouter") });

    await run(panorama(1, {}, { keyId: "key-row" }));

    expect(h.recordModelCall.mock.calls.map(([call]) => [(call as { model: string }).model, (call as { upstream: string }).upstream])).toEqual([[MODEL, "wavespeed"], [REPAIR, "openrouter"]]);
  });

  it("waits on what either call has not been billed yet, then charges both at once under their own models", async () => {
    h.world.row.keyId = "key-row";
    const pending = (id: string): Cost => ({ state: "pending", lookup: { upstream: "reseller", predictionId: id } });
    answerCells({ 1: () => ({ ...done(1, 0), costs: [pending("first")] }), 0: () => ({ ...done(0, 0), costs: [pending("second")] }) });
    h.costLookup.mockImplementation(async (lookup: { predictionId: string }) => ({ state: "known", usd: lookup.predictionId === "first" ? 2 : 0.5, source: "billing" }));
    const job = panorama(1, {}, { keyId: "key-row" });

    await pickup(job);
    vi.spyOn(Date, "now").mockReturnValue(NOW + 1_000);
    await pickup(job);

    expect(h.world.row.billedCredits).toBe(2.5);
    expect(h.world.requests.map((request) => request.amount)).toEqual([2.5]);
    expect(h.recordLookedUpCall.mock.calls.map(([call]) => (call as { model: string }).model)).toEqual([MODEL, REPAIR]);
  });

  it("runs as one call, on the task row, when no picture is filled", async () => {
    answerCells({ 0: () => done(0, 1) });

    await run(panorama(1, { images: [] }));

    expect(sent()).toEqual([[undefined, MODEL, []]]);
    expect(resultSteps()).toEqual([]);
  });
});
