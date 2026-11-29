// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The tasks job's side of a synchronous send (inner#2160 design 4.1): its provider-sync child is added once per ticket
 * version and attempt, the tasks job waits on it, and the child's outcome is turned back into what the run loop would
 * have got from the send made in place.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@breatic/core", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }, createQueue: vi.fn() }));

import { WaitingChildrenError, type Job } from "bullmq";
import { costsOf, DeadlinePassed as ProviderDeadlinePassed, SendNotAccepted, accountKeyFailureIn, AccountKeyFailure, type Cost } from "@breatic/provider";
import type { MediaAnswer, MediaTicket } from "@breatic/provider/media";

import { keyFailureStored, MediaRunFailed } from "@worker/handlers/media-run.js";
import { syncPlaceFor, type ProviderSyncJobData, type SyncOutcome, type SyncQueue } from "@worker/handlers/provider-sync-wait.js";
import { StillRunning } from "@worker/handlers/still-running.js";

const TICKET = { version: 4, phase: "send", steps: [] } as unknown as MediaTicket;
const CHILD_ID = "provider-sync-task-1-4-0";
const CHILD_KEY = `bull:provider-sync:${CHILD_ID}`;
const COST: Cost = { state: "known", usd: 0.04, source: "reported", upstream: "openrouter" };
const DEADLINE = 1_900_000_000_000;

const CHILD: Omit<ProviderSyncJobData, "version" | "parentJobId" | "task"> = {
  taskId: "task-1",
  model: "gpt-image-2.5",
  displayName: "GPT Image 2.5",
  deadlineAt: DEADLINE,
  lastAttempt: false,
  outputCount: 1,
  feature: "canvas_generation",
  studioId: "studio-1",
  cloneOwner: "deployment",
  keyId: null,
  llmKeyId: null,
};

/** The tasks job and what it holds of its children. */
interface Parent {
  job: Job;
  values: Record<string, SyncOutcome>;
  failures: Record<string, string>;
  wait: ReturnType<typeof vi.fn>;
}

/**
 * A tasks job with children values and failures it reads, and whether moving it to wait finds children pending.
 * @param pending - What `moveToWaitingChildren` answers.
 * @returns The job.
 */
function parent(pending = true): Parent {
  const p: Parent = { values: {}, failures: {}, wait: vi.fn(async () => pending), job: undefined as unknown as Job };
  p.job = {
    id: "job-1",
    attemptsMade: 0,
    queueQualifiedName: "bull:tasks",
    data: { taskId: "task-1", taskType: "image" },
    getChildrenValues: async () => p.values,
    getIgnoredChildrenFailures: async () => p.failures,
    moveToWaitingChildren: p.wait,
  } as unknown as Job;
  return p;
}

/** A fake provider-sync queue. */
interface Queue extends SyncQueue {
  jobs: Map<string, { state: string; remove: ReturnType<typeof vi.fn<() => Promise<void>>> }>;
  added: { data: ProviderSyncJobData; opts: Record<string, unknown> }[];
}

/**
 * A provider-sync queue holding the given jobs.
 * @param jobs - Each job id and its state.
 * @returns The queue.
 */
function queueOf(jobs: Record<string, string> = {}): Queue {
  const q: Queue = {
    jobs: new Map(Object.entries(jobs).map(([id, state]) => [id, { state, remove: vi.fn(async (): Promise<void> => undefined) }])),
    added: [],
    getJob: async (id) => {
      const job = q.jobs.get(id);
      return job === undefined ? undefined : { getState: async () => job.state, remove: job.remove };
    },
    add: async (_name, data, opts) => {
      q.added.push({ data, opts });
      return undefined;
    },
  };
  return q;
}

/**
 * The sync place over a tasks job and a queue.
 * @param p - The tasks job.
 * @param q - The queue.
 * @returns The place.
 */
const placeOf = (p: Parent, q: Queue): ((t: MediaTicket) => Promise<MediaAnswer>) => {
  const place = syncPlaceFor({ job: p.job, token: "lock-1" }, CHILD, () => q);
  return (t) => place(t, async () => { throw new Error("the send is not made here"); });
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a synchronous send with no child yet", () => {
  it("adds its child under the tasks job, sent once, and waits on it holding no place", async () => {
    const p = parent();
    const q = queueOf();

    await expect(placeOf(p, q)(TICKET)).rejects.toBeInstanceOf(WaitingChildrenError);

    expect(q.added).toHaveLength(1);
    expect(q.added[0]!.opts).toMatchObject({ jobId: CHILD_ID, parent: { id: "job-1", queue: "bull:tasks" }, ignoreDependencyOnFailure: true, attempts: 1 });
    expect(q.added[0]!.data).toMatchObject({ ...CHILD, version: 4, parentJobId: "job-1", task: { taskId: "task-1", taskType: "image" } });
    expect(p.wait).toHaveBeenCalledWith("lock-1");
  });

  it("names its child by the ticket version and the tasks job's attempt, so a retried attempt sends afresh", async () => {
    const p = parent();
    (p.job as { attemptsMade: number }).attemptsMade = 2;
    const q = queueOf();

    await expect(placeOf(p, q)(TICKET)).rejects.toBeInstanceOf(WaitingChildrenError);

    expect(q.added[0]!.opts.jobId).toBe("provider-sync-task-1-4-2");
  });

  it("reads the child's outcome at once when it ended before the tasks job could wait", async () => {
    const p = parent(false);
    const q = queueOf();
    const next: MediaAnswer = { state: "running", ticket: { version: 5, phase: "running" } as unknown as MediaTicket, askAgainAt: 1, clones: [], retiredClones: [], warnings: [] };
    p.wait.mockImplementation(async () => {
      p.values[CHILD_KEY] = { state: "answer", answer: next };
      return false;
    });

    await expect(placeOf(p, q)(TICKET)).resolves.toEqual(next);
  });

  it("adds no second child while the first is still on the queue", async () => {
    const p = parent();
    const q = queueOf({ [CHILD_ID]: "active" });

    await expect(placeOf(p, q)(TICKET)).rejects.toBeInstanceOf(WaitingChildrenError);

    expect(q.added).toHaveLength(0);
  });

  it("replaces a failed child the tasks job holds no record of", async () => {
    const p = parent();
    const q = queueOf({ [CHILD_ID]: "failed" });

    await expect(placeOf(p, q)(TICKET)).rejects.toBeInstanceOf(WaitingChildrenError);

    expect(q.jobs.get(CHILD_ID)!.remove).toHaveBeenCalledOnce();
    expect(q.added).toHaveLength(1);
  });
});

describe("a tasks job woken by its child", () => {
  /**
   * What the place throws once the child left an outcome.
   * @param outcome - The outcome.
   * @returns What was thrown.
   */
  const thrownBy = async (outcome: SyncOutcome): Promise<unknown> => {
    const p = parent();
    p.values[CHILD_KEY] = outcome;
    const q = queueOf();
    const error = await placeOf(p, q)(TICKET).then(() => undefined, (e: unknown) => e);
    expect(q.added).toHaveLength(0);
    expect(p.wait).not.toHaveBeenCalled();
    return error;
  };

  it("goes on from a continuation answer", async () => {
    const p = parent();
    const next = { state: "send", ticket: { version: 5, phase: "send" }, step: { kind: "generate", sync: true }, clones: [], retiredClones: [], warnings: [] } as unknown as Extract<MediaAnswer, { state: "send" }>;
    p.values[CHILD_KEY] = { state: "answer", answer: next };

    await expect(placeOf(p, queueOf())(TICKET)).resolves.toEqual(next);
  });

  it("comes straight back for the vendor-returned fact its child wrote", async () => {
    const error = await thrownBy({ state: "answered" });

    expect(error).toBeInstanceOf(StillRunning);
    expect((error as StillRunning).resumeAt).toBeLessThanOrEqual(Date.now());
  });

  it("fails the run with the message the child stored, and its costs", async () => {
    const error = await thrownBy({ state: "failed", message: "openrouter task failed: blocked", costs: [COST] });

    expect(error).toBeInstanceOf(MediaRunFailed);
    expect((error as MediaRunFailed).message).toBe("openrouter task failed: blocked");
    expect((error as MediaRunFailed).costs).toEqual([COST]);
  });

  it("fails a run the account's key failed with the same row a failure in place stores, naming whose key it was", async () => {
    const inPlace = new MediaRunFailed(new AccountKeyFailure("gpt-image-2.5", "account_key_failed", { upstream: "openrouter", reason: "no_balance" }), [], CHILD.displayName);
    const facts = accountKeyFailureIn(inPlace.reason)!;

    const error = await thrownBy({ state: "failed", message: inPlace.message, keyFailure: facts, costs: [] });

    expect((error as MediaRunFailed).message).toBe(inPlace.message);
    expect((error as MediaRunFailed).message).toBe(keyFailureStored(facts, { model: CHILD.displayName }));
    expect(accountKeyFailureIn((error as MediaRunFailed).reason)).toEqual(facts);
  });

  it("hands back a send the upstream did not take as provider's own, for the queue to retry the same ticket", async () => {
    const error = await thrownBy({ state: "not_accepted", upstream: "openrouter" });

    expect(error).toBeInstanceOf(SendNotAccepted);
    expect((error as SendNotAccepted).upstream).toBe("openrouter");
  });

  it("hands back a passed deadline as provider's own, carrying what the cut call cost", async () => {
    const error = await thrownBy({ state: "deadline", costs: [COST] });

    expect(error).toBeInstanceOf(ProviderDeadlinePassed);
    expect(costsOf(error)).toEqual([COST]);
  });

  it("hands back a send with no answer as an error carrying its costs and the key failure, its mark left for recovery", async () => {
    const facts = { kind: "upstream_unavailable" as const, upstream: "openrouter", lasting: false };
    const error = await thrownBy({ state: "unanswered", message: "socket hang up", keyFailure: facts, costs: [COST] });

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(MediaRunFailed);
    expect((error as Error).message).toBe("socket hang up");
    expect(costsOf(error)).toEqual([COST]);
    expect(accountKeyFailureIn(error)).toEqual(facts);
  });

  it("reads a child that failed past its stall limit as a send with no answer", async () => {
    const p = parent();
    p.failures[CHILD_KEY] = "job stalled more than allowable limit";

    const error = await placeOf(p, queueOf())(TICKET).then(() => undefined, (e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/stalled more than allowable limit/);
    expect(costsOf(error)).toEqual([]);
    expect(accountKeyFailureIn(error)).toBeUndefined();
  });

  it("reads the child's return value before a failure recorded under the same id", async () => {
    const p = parent();
    p.values[CHILD_KEY] = { state: "answered" };
    p.failures[CHILD_KEY] = "an earlier failure";

    await expect(placeOf(p, queueOf())(TICKET)).rejects.toBeInstanceOf(StillRunning);
  });
});
