// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A failed model call keeps its cause on the way from the provider-sync job to the tasks job (inner#2417): the two pass
 * JSON, and the tasks job stores the same text and knows the same cause as if it had made the call, without reporting it
 * a second time.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@breatic/core", async (original) => ({ ...(await original<object>()), logger: h.logger, createQueue: vi.fn() }));

import type { Job } from "bullmq";
import { gradeFailure } from "@breatic/domain";
import { NoUpstreamAvailable, SendNotAccepted, UpstreamRequestRejected, UpstreamTaskFailed } from "@breatic/provider";
import type { MediaAnswer, MediaTicket } from "@breatic/provider/media";
import { readTaskFailure } from "@breatic/shared";
import { logFailedJob } from "@worker/handlers/log-failed-job.js";
import { MediaRunFailed } from "@worker/handlers/media-run.js";
import { runProviderSync, type ProviderSyncDeps } from "@worker/handlers/provider-sync.js";
import { syncPlaceFor, type ProviderSyncJobData, type SyncOutcome, type SyncQueue } from "@worker/handlers/provider-sync-wait.js";
import { storedFailure } from "@worker/handlers/stored-failure.js";

const TICKET = { version: 4, phase: "send", steps: [] } as unknown as MediaTicket;
const CHILD: Omit<ProviderSyncJobData, "version" | "parentJobId" | "task"> = {
  taskId: "task-1", model: "gpt-image-2.6", displayName: "GPT Image 2.6", deadlineAt: 1_900_000_000_000, lastAttempt: false, outputCount: 1,
  feature: "canvas_generation", studioId: null, cloneOwner: "deployment", keyId: null, llmKeyId: null,
};

vi.mock("@breatic/domain", async (original) => {
  const actual = await original<{ taskService: object }>();
  return { ...actual, taskService: { ...actual.taskService, getByIdInternal: async () => null } };
});

/**
 * What a child job answers when its send ends as given, after the JSON it is kept as.
 * @param send - The send.
 * @returns The outcome the tasks job reads.
 */
async function childAnswer(send: () => Promise<MediaAnswer>): Promise<SyncOutcome> {
  const tickets = { getProviderTicket: async () => ({ ticket: TICKET, sendingAt: null }), storeTicket: vi.fn(), markSending: vi.fn(), clearSending: vi.fn() };
  const deps = { runner: { send }, tickets, clones: {}, keysOf: async () => undefined, stepTickets: () => tickets } as unknown as ProviderSyncDeps;
  const job = { data: { ...CHILD, version: 4, parentJobId: "job-1", task: { taskId: "task-1", taskType: "image" } } } as unknown as Job<ProviderSyncJobData>;
  return JSON.parse(JSON.stringify(await runProviderSync(job, deps))) as SyncOutcome;
}

/**
 * What the tasks job throws once it reads its child.
 * @param child - The child's outcome, or the text it failed with.
 * @returns The error.
 */
async function thrownByParent(child: SyncOutcome | string): Promise<unknown> {
  const key = "bull:provider-sync:provider-sync-task-1-4-0";
  const job = {
    id: "job-1", attemptsMade: 0, queueQualifiedName: "bull:tasks", data: { taskId: "task-1", taskType: "image" },
    getChildrenValues: async () => (typeof child === "string" ? {} : { [key]: child }),
    getIgnoredChildrenFailures: async () => (typeof child === "string" ? { [key]: child } : {}),
    moveToWaitingChildren: async () => true,
  } as unknown as Job;
  const queue = { add: vi.fn() } as unknown as SyncQueue;
  return syncPlaceFor({ job, token: "t" }, CHILD, () => queue)(TICKET).then(() => undefined, (e: unknown) => e);
}

const failed = (reason: Error) => (): Promise<MediaAnswer> => Promise.resolve({ state: "failed", reason, costs: [], warnings: [], retiredClones: [], madeClones: [] } as unknown as MediaAnswer);

beforeEach(() => vi.clearAllMocks());

describe("a synchronous call that failed in its provider-sync job", () => {
  it.each([
    ["a content refusal", new UpstreamTaskFailed("up", "Flagged", undefined, "content_blocked"), "content_blocked", "warn"],
    ["a failure of the upstream", new UpstreamTaskFailed("up", "boom"), "upstream_failed", "warn"],
    ["an input no upstream takes", new NoUpstreamAvailable("m", [{ upstream: "up", kind: "unsupported_input", reason: "too long" } as never]), "input_refused", "warn"],
    ["our request refused", new UpstreamRequestRejected("m", "up", "no", [], { status: 400, upstreamError: "bad field" }), "request_rejected", "error"],
  ] as const)("stores what %s stores in place, keeps its cause and is reported once", async (_name, reason, cause, level) => {
    const outcome = await childAnswer(failed(reason));
    expect(h.logger[level]).toHaveBeenCalledTimes(1);
    expect(h.logger[level === "warn" ? "error" : "warn"]).not.toHaveBeenCalled();

    const thrown = await thrownByParent(outcome);

    expect(storedFailure("image", thrown, { model: CHILD.displayName })).toBe(new MediaRunFailed(reason, [], CHILD.displayName).message);
    expect(gradeFailure(thrown)).toEqual({ level: "warn", cause });
  });

  it("stores a send whose answer was lost as the model not finishing, naming no upstream", async () => {
    const lost = new SendNotAccepted("up", new Error("reset"));
    const outcome = await childAnswer(() => Promise.reject(Object.assign(new Error("Request to https://up.example got no answer"), { cause: lost })));
    const thrown = await thrownByParent(outcome);

    expect(readTaskFailure(storedFailure("image", thrown, { model: "GPT Image 2.6" }))).toEqual({ reason: "generation_failed", model: "GPT Image 2.6" });
    expect(gradeFailure(thrown)).toEqual({ level: "warn", cause: "upstream_unavailable" });
  });

  it("reports a child job that threw once, where it failed, and one BullMQ failed as stalled here, where nobody logged it", async () => {
    expect(gradeFailure(await thrownByParent("task task-1 has no result step 0"))).toEqual({ level: "warn", cause: undefined });
    expect(gradeFailure(await thrownByParent("job stalled more than allowable limit"))).toEqual({ level: "error", cause: undefined });
  });

  it("reads an outcome an older worker left without its cause", async () => {
    const thrown = await thrownByParent({ state: "failed", message: "openrouter task failed: blocked", costs: [] });
    expect((thrown as Error).message).toBe("openrouter task failed: blocked");
    expect(gradeFailure(thrown).level).toBe("warn");
  });
});

describe("logFailedJob", () => {
  const job = { id: "j", attemptsMade: 1, opts: { attempts: 3 }, data: { taskId: "task-1" } } as unknown as Job;
  it("is an error for a failure nobody logged, and a warning for one its handler logged or an upstream caused", () => {
    const ours = new TypeError("x is undefined");
    logFailedJob(job, ours, "job_failed");
    expect(h.logger.error).toHaveBeenCalledExactlyOnceWith({ err: ours, cause: undefined, jobId: "j", taskId: "task-1", attemptsMade: 1, attemptsAllowed: 3 }, "job_failed");
    logFailedJob(job, ours, "job_failed");
    logFailedJob(undefined, new SendNotAccepted("up", new Error("503")), "job_failed");
    expect(h.logger.error).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledTimes(2);
  });
});
