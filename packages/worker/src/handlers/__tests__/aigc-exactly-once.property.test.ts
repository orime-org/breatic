// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Exactly once for a model run on Cloudflare (#1532 design 5.5 F4, 5.8 F7; acceptance item 7), as a property over
 * every way the result message and the timer can reach the task: the message delivered late, twice, while the task
 * already waits on its cost, or from an older instance id; a grant store that fails once before the instance starts
 * (a retryable failure the queue retries); a pending cost whose lookup answers after any number of tries; and a
 * finished job delivered again. Whatever happens, the output grant is opened once, one instance is started, only the
 * grant's key is ever registered, the task is charged once (the known dollars plus what the worker's own lookup
 * found, or the known part alone when the lookups ran out), the node never sees anything but a done result, and once
 * the message is delivered the task always finishes. A result message delivered again while the task waits on its cost,
 * before its next lookup is due, or any other wake that carries no message, changes neither the lookups made, the wait's
 * attempt count nor the charge.
 *
 * The task row, the ingest Worker's instance and the registration are fakes that keep state the way the repository's
 * compare-and-set writes, the Workflows instance and the idempotent registration do. No real Redis / DB.
 */

import { createHash } from "node:crypto";

import { vi, describe, it, expect, beforeEach } from "vitest";
import type * as coreModule from "@breatic/core";
import fc from "fast-check";

type Phase = "running" | "result" | "terminated";

const h = vi.hoisted(() => {
  const state = {
    now: 0,
    delayedTo: 0,
    row: null as unknown as {
      status: string;
      billedAt: Date | null;
      billedCredits: number | null;
      result: Record<string, unknown> | null;
      durationMs: number | null;
      createdAt: Date;
    },
    charges: [] as number[],
    grantsOpened: 0,
    failOpenOnce: false,
    pending: false,
    found: 0,
    answersAfter: 0,
    lookups: 0,
    instances: new Map<string, { phase: Phase }>(),
    instancesStarted: 0,
    registered: new Set<string>(),
    registeredKeys: [] as string[],
    nodeOutcomes: [] as string[],
    settledFailures: 0,
    messages: { result: null as Record<string, unknown> | null },
  };
  return { state };
});

vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: async () => DEADLINE }));
vi.mock("@worker/handlers/model-task.js", () => ({
  launchSpecFor: async () => ({ spec: { plan: "nano-banana-2@fal" }, sealedKeys: "sealed" }),
}));
vi.mock("@worker/handlers/aigc/ai-instance.js", () => ({
  createAiInstance: async (params: { instanceId: string }) => {
    // A second create under the same id is the platform's 10405: the first instance stands.
    if (h.state.instances.has(params.instanceId)) return;
    h.state.instances.set(params.instanceId, { phase: "running" });
    h.state.instancesStarted += 1;
  },
  readAiInstance: async (instanceId: string) => {
    const instance = h.state.instances.get(instanceId);
    if (instance === undefined) return null;
    if (instance.phase === "terminated") return { status: "terminated" };
    if (instance.phase === "result") return { status: "complete", output: h.state.messages.result };
    return { status: "running" };
  },
  terminateAiInstance: async (instanceId: string) => {
    const instance = h.state.instances.get(instanceId);
    // Terminating an instance that already ended is the platform's error, which the route answers 200: nothing changes.
    if (instance !== undefined && instance.phase !== "result") {
      instance.phase = "terminated";
    }
  },
}));
// Partial: the side-effect table below is read from domain source, whose modules read core when they load.
vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  runWithConsent: (_consent: unknown, fn: () => unknown) => fn(),
  reportCollaboratorFirstAction: vi.fn(async () => undefined),
  serverAnalyticsWanted: vi.fn(() => false),
  trackServerEvent: vi.fn(),
  projectsRepo: { findOwnerStudioId: vi.fn(async () => undefined) },
  getStreamRedis: vi.fn(() => ({})),
  getWorkerConfig: vi.fn(() => ({ lock_duration_ms: 30_000, poll_interval: 3_000 })),
  getAgentConfig: vi.fn(() => ({})),
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000, cost_wait_delay_ms: 1_000, cost_wait_attempts: 3, final_check_lead_ms: 60_000 }),
  projectActivitiesRepo: { insertGenerationFailedIfAbsent: vi.fn(async () => null), upsertGenerationSucceeded: vi.fn(async () => "activity-1") },
  publishActivityNew: vi.fn(),
  getStorageAdapter: vi.fn(async () => ({ keyFromUrl: () => null })),
  getUnderstandConfig: vi.fn(() => ({})),
  env: { CREDIT_MULTIPLIER: 1 },
  NotFoundError: class extends Error {},
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@breatic/domain", async () => ({
  // The real wake-up time, driven by the config mock above.
  ...(await import("@domain/agent/completion-waits.js")),
  failureOutcome: (await import("@domain/node-task/failure-outcome.js")).failureOutcome,
  taskService: {
    getByIdInternal: vi.fn(async () => ({ ...h.state.row, userId: "user-1", providerResultUrl: null })),
    markRunning: vi.fn(async () => new Date(h.state.now - 4_000)),
    markCompleted: vi.fn(async (_taskId: string, result: Record<string, unknown>) => {
      if (h.state.row.billedAt !== null || (h.state.row.result !== null && "costWait" in h.state.row.result)) return false;
      h.state.row = { ...h.state.row, status: "completed", result };
      return true;
    }),
    markCompletedAndBill: vi.fn(async (_taskId: string, result: Record<string, unknown>, credits: number) => {
      if (h.state.row.billedAt !== null) return false;
      h.state.row = { ...h.state.row, status: "completed", result, billedAt: new Date(h.state.now), billedCredits: credits };
      h.state.charges.push(credits);
      return true;
    }),
    markBilledAndCharge: vi.fn(async (_taskId: string, credits: number) => {
      if (h.state.row.billedAt !== null) return false;
      h.state.row = { ...h.state.row, billedAt: new Date(h.state.now), billedCredits: credits };
      h.state.charges.push(credits);
      return true;
    }),
    markFailed: vi.fn(async (_taskId: string, _error: string, options?: { settles?: boolean }) => {
      // As `updateTaskStatus`: only a task waiting on its cost is left alone.
      if (h.state.row.result !== null && "costWait" in h.state.row.result) return false;
      h.state.row = {
        ...h.state.row,
        status: "failed",
        result: { ...(h.state.row.result ?? {}), ...(options?.settles === true && { settledAt: new Date(h.state.now).toISOString() }) },
      };
      if (options?.settles === true) h.state.settledFailures += 1;
      return true;
    }),
    recordProviderResult: vi.fn(),
  },
  taskRepo: {
    recordCallbackMode: vi.fn(async (_taskId: string, outputGrants: unknown[]) => {
      h.state.row = { ...h.state.row, result: { ...(h.state.row.result ?? {}), callbackMode: true, outputGrants } };
    }),
    updateCostWait: vi.fn(async (_taskId: string, result: Record<string, unknown>) => {
      if (h.state.row.billedAt !== null) return false;
      h.state.row = { ...h.state.row, result };
      return true;
    }),
    clearSending: vi.fn(),
  },
  upstreamStepRepo: { failOpenSteps: vi.fn() },
  upstreamCloneRepo: { recordClone: vi.fn(), retireClone: vi.fn(), liveClonesFor: vi.fn(async () => []) },
  assetService: { resolveOwnerStudioId: vi.fn(async () => "studio-1") },
  creditLotService: {
    settleCharge: vi.fn(async () => ({ billed: true, charged: "0", shortfall: "0", studioId: "studio-1", lotIds: [] })),
    pendingChargeRequestId: vi.fn(async () => "req-1"),
  },
  creditHoldService: { extendHold: vi.fn(async () => undefined), releaseHold: vi.fn(async () => undefined) },
  creditsForUsd: (await import("@domain/credit/usage-cost.js")).creditsForUsd,
  toChargeCredits: (await import("@domain/credit/credit-math.js")).toChargeCredits,
  provider: () => ({
    cost: {
      // The worker's own cost wait looks the pending cost up; it answers after `answersAfter` tries.
      lookup: async (lookup: unknown) => {
        h.state.lookups += 1;
        return h.state.lookups > h.state.answersAfter
          ? { state: "known", usd: h.state.found, source: "billing" }
          : { state: "pending", lookup };
      },
    },
  }),
  modelCatalog: { getModelCatalog: () => ({ image: [], video: [], audio: [], tts: [], three_d: [] }) },
  nodeHistoryService: {
    recordGenerationFailure: vi.fn(async () => ({ id: "history-f" })),
    recordGenerationSuccess: vi.fn(async () => ({ id: "history-1" })),
    updateGenerationCredits: vi.fn(async () => undefined),
  },
  settleTaskForNode: vi.fn(async (_redis: unknown, _doc: string, ending: { outcome: string }) => {
    h.state.nodeOutcomes.push(ending.outcome);
  }),
  sceneTaskService: {},
  createUsageRecorder: vi.fn(() => ({ recordLookedUpCall: vi.fn(), settle: async () => 0 })),
  openAigcOutputs: vi.fn(async () => {
    if (h.state.failOpenOnce) {
      h.state.failOpenOnce = false;
      throw new Error("grant store down");
    }
    h.state.grantsOpened += 1;
    return [GRANT];
  }),
  INGEST_SIDE_EFFECT_EVENTS: (await import("@domain/asset/ingest-report.service.js")).INGEST_SIDE_EFFECT_EVENTS,
  settleMeasuredUpload: vi.fn(async (input: { storageKey: string }) => {
    h.state.registeredKeys.push(input.storageKey);
    const already = h.state.registered.has(input.storageKey);
    h.state.registered.add(input.storageKey);
    return {
      outcome: {
        status: already ? "already_registered" : "registered",
        assetId: "asset-1",
        fileUrl: `https://cdn.test/${input.storageKey}`,
        kind: "image",
        coverUrl: null,
        ownRow: true,
        width: 640,
        height: 480,
        durationSeconds: null,
        mimeType: "image/png",
        sizeBytes: 2048,
      },
    };
  }),
  MediaUnavailable: class MediaUnavailable extends Error {},
  UnderstandRefused: class UnderstandRefused extends Error {},
  LongMediaBatchFailureError: class extends Error {},
  UNDERSTAND_PINS: {},
}));

import { DelayedError, type Job } from "bullmq";

import { toChargeCredits } from "@domain/credit/credit-math.js";
import { creditsForUsd } from "@domain/credit/usage-cost.js";
import { runTask } from "@worker/handlers/dispatch.js";

const NOW = 1_700_000_000_000;
const DEADLINE = NOW + 7_200_000;
const TASK_ID = "task-1";
const AI_ID = `ai_${createHash("sha256").update(TASK_ID, "utf8").digest("hex").slice(0, 40)}`;
const GRANT = { storageKey: "1756555200000_out-1.png", contentType: "image/png" };
const ATTEMPTS = 3;
const REPORT = {
  storageKey: GRANT.storageKey,
  sha256: "a".repeat(64),
  sizeBytes: 2048,
  contentType: "image/png",
  width: 640,
  height: 480,
  durationSeconds: null,
  cover: null,
  upright: null,
};

/** One thing that happens to the task. */
type Op =
  | { kind: "advance" }
  | { kind: "timer"; after: number }
  | { kind: "deliver"; message: "result" | "stale" }
  | { kind: "redeliver" }
  /** Another completion message promotes the sleeping job with no message of its own. */
  | { kind: "wake" };

/** The job as the queue holds it between pickups. */
interface QueuedJob {
  data: Record<string, unknown>;
  attemptsMade: number;
  state: "delayed" | "waiting" | "completed" | "failed";
}

/**
 * The job object one pickup is handed.
 * @param queued - The queued job.
 * @returns The job.
 */
function jobOf(queued: QueuedJob): Job {
  return {
    id: "job-1",
    attemptsMade: queued.attemptsMade,
    stalledCounter: 0,
    opts: { attempts: ATTEMPTS },
    moveToDelayed: async (until: number) => {
      h.state.delayedTo = until;
    },
    updateData: async (data: Record<string, unknown>) => {
      queued.data = data;
    },
    extendLock: async () => 1,
    data: queued.data,
  } as unknown as Job;
}

/**
 * Pick the job up once, as a worker would, and file how the pickup ended.
 * @param queued - The queued job.
 */
async function pickUp(queued: QueuedJob): Promise<void> {
  try {
    await runTask(jobOf(queued), "lock");
    queued.state = "completed";
  } catch (err) {
    if (err instanceof DelayedError) {
      queued.state = "delayed";
      return;
    }
    queued.attemptsMade += 1;
    queued.state = queued.attemptsMade >= ATTEMPTS ? "failed" : "waiting";
  }
}

/**
 * The instance moves one step on: it writes its result message, carrying a pending cost when the run has one.
 * @param pending - Whether the run has a cost to look up.
 * @param known - The dollars known when it finished.
 */
function advance(pending: boolean, known: number): void {
  const instance = h.state.instances.get(AI_ID);
  if (instance === undefined || instance.phase === "terminated") return;
  const result = {
    kind: "aigc_result",
    waiter: { queue: "tasks", jobId: "job-1" },
    objectId: TASK_ID,
    source: AI_ID,
    status: "done",
    outputs: [REPORT],
    costs: [{ state: "known", usd: known, source: "reported" }],
    passedOverCosts: [],
    pending: pending ? [{ state: "pending", lookup: { upstream: "fal", requestId: "r-1" } }] : [],
    servedBy: "fal",
    clones: [],
    retiredClones: [],
    warnings: [],
  };
  if (instance.phase === "running") {
    instance.phase = "result";
    h.state.messages.result = result;
  }
}

/**
 * Hand the task a message the way the pull loop does: only to a job sleeping in the delayed set.
 * @param queued - The queued job.
 * @param message - The message.
 * @returns Whether the job was woken.
 */
function wake(queued: QueuedJob, message: Record<string, unknown>): boolean {
  if (queued.state !== "delayed") return false;
  queued.data = { ...queued.data, callbackMessage: message };
  return true;
}

/**
 * The task's cost wait, as its row carries it.
 * @param result - The row's result.
 * @returns The wait, or null when the task is not waiting on its cost.
 */
function costWaitOf(result: Record<string, unknown> | null): { attempts: number; nextAt?: number } | null {
  const wait = result?.costWait as { attempts: number; nextAt?: number } | undefined;
  return wait === undefined || h.state.row.billedAt !== null ? null : wait;
}

/**
 * What a pickup woken now must leave as it is: the task waits on its cost and its next lookup is not due yet. Every
 * write of a next lookup time also marks the result delivered, so the time alone decides.
 * @returns The lookups, charges and attempts so far, or null when the pickup may look the cost up.
 */
function earlyInWait(): { lookups: number; charges: number; attempts: number } | null {
  const wait = costWaitOf(h.state.row.result);
  if (wait === null || wait.nextAt === undefined || h.state.now >= wait.nextAt) return null;
  return { lookups: h.state.lookups, charges: h.state.charges.length, attempts: wait.attempts };
}

const usd = fc.integer({ min: 0, max: 3_000 }).map((micro) => micro / 1_000_000);
const op: fc.Arbitrary<Op> = fc.oneof(
  fc.constant<Op>({ kind: "advance" }),
  fc.integer({ min: 0, max: 200_000 }).map<Op>((after) => ({ kind: "timer", after })),
  fc.constantFrom<"result" | "stale">("result", "stale").map<Op>((message) => ({ kind: "deliver", message })),
  fc.constant<Op>({ kind: "redeliver" }),
  fc.constant<Op>({ kind: "wake" }),
);

beforeEach(() => {
  vi.spyOn(Date, "now").mockImplementation(() => h.state.now);
});

describe("a model run on Cloudflare, however its messages arrive", () => {
  it("opens its grant once, starts one instance, registers only its grant, charges once and always finishes", async () => {
    await fc.assert(
      fc.asyncProperty(
        usd,
        usd,
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 0, max: 4 }),
        fc.array(op, { maxLength: 14 }),
        async (known, found, pending, failOpenOnce, answersAfter, ops) => {
          h.state.now = NOW;
          h.state.delayedTo = 0;
          h.state.row = { status: "running", billedAt: null, billedCredits: null, result: null, durationMs: null, createdAt: new Date(NOW - 1_000) };
          h.state.charges = [];
          h.state.grantsOpened = 0;
          h.state.failOpenOnce = failOpenOnce;
          h.state.pending = pending;
          h.state.found = found;
          h.state.answersAfter = answersAfter;
          h.state.lookups = 0;
          h.state.instances = new Map();
          h.state.instancesStarted = 0;
          h.state.registered = new Set();
          h.state.registeredKeys = [];
          h.state.nodeOutcomes = [];
          h.state.settledFailures = 0;
          h.state.messages = { result: null };
          const queued: QueuedJob = {
            data: {
              taskId: TASK_ID,
              taskType: "image",
              userId: "user-1",
              projectId: "proj-1",
              spaceId: "space-1",
              params: { prompt: "a cat" },
              model: "nano-banana-2",
              targetNodeIds: ["node-1"],
              mode: "append",
            },
            attemptsMade: 0,
            state: "waiting",
          };

          await pickUp(queued);
          for (const step of ops) {
            if (step.kind === "advance") {
              advance(pending, known);
            } else if (step.kind === "timer") {
              h.state.now += step.after;
              if ((queued.state === "delayed" && h.state.now >= h.state.delayedTo) || queued.state === "waiting") await pickUp(queued);
            } else if (step.kind === "redeliver") {
              await pickUp(queued);
            } else if (step.kind === "wake") {
              if (queued.state !== "delayed") continue;
              const before = earlyInWait();
              await pickUp(queued);
              // Woken before its next lookup: nothing about the wait or the charge moved.
              if (before !== null) {
                expect(h.state.lookups).toBe(before.lookups);
                expect(h.state.charges).toHaveLength(before.charges);
                expect(costWaitOf(h.state.row.result)?.attempts).toBe(before.attempts);
              }
            } else {
              const written = h.state.messages.result;
              const message = step.message === "stale"
                ? written === null ? null : { ...written, source: `ai_${"0".repeat(40)}` }
                : h.state.messages[step.message];
              if (message !== null && wake(queued, message)) {
                const before = earlyInWait();
                await pickUp(queued);
                // Woken before its next lookup: nothing about the wait or the charge moved.
                if (before !== null) {
                  expect(h.state.lookups).toBe(before.lookups);
                  expect(h.state.charges).toHaveLength(before.charges);
                  expect(costWaitOf(h.state.row.result)?.attempts).toBe(before.attempts);
                }
              }
            }
          }
          // Drain: the instance finishes, its message is delivered once, and the timer runs out the job.
          let drainDelivered = false;
          for (let round = 0; round < 40 && queued.state !== "completed" && queued.state !== "failed"; round += 1) {
            advance(pending, known);
            const last = h.state.messages.result;
            if (!drainDelivered && last !== null && wake(queued, last)) {
              drainDelivered = true;
              await pickUp(queued);
              continue;
            }
            if (queued.state === "delayed") h.state.now = Math.max(h.state.now, h.state.delayedTo);
            await pickUp(queued);
          }

          const knownCredits = creditsForUsd(known, 1);
          const full = toChargeCredits(knownCredits + (pending ? creditsForUsd(found, 1) : 0));
          const knownOnly = toChargeCredits(knownCredits);
          expect(h.state.grantsOpened).toBe(1);
          expect(h.state.instancesStarted).toBe(1);
          expect(new Set(h.state.registeredKeys)).toEqual(new Set([GRANT.storageKey]));
          expect(h.state.charges).toHaveLength(1);
          expect([full, knownOnly]).toContain(h.state.charges[0]);
          // The task's own first lookup finds a cost that answers at once.
          if (pending && answersAfter === 0) expect(h.state.charges[0]).toBe(full);
          expect(h.state.settledFailures).toBe(0);
          expect(h.state.nodeOutcomes.every((outcome) => outcome === "done")).toBe(true);
          expect(queued.state).toBe("completed");
          expect(h.state.row.status).toBe("completed");
        },
      ),
      { numRuns: 200 },
    );
  });
});
