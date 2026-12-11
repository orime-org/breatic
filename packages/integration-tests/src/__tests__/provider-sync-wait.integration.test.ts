// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A tasks job waiting on its provider-sync child (inner#2160 design 4.1), on real BullMQ and Redis: the tasks job adds
 * its child and moves to wait for it holding no place, the child's completion moves it back to wait at once, and it
 * reads the child's outcome on its next pickup. BullMQ's `moveParentToWait` delays a woken parent by the `delay` its
 * job hash holds, so a tasks job that went back to the delayed queue earlier (a running-task gate, an upstream still
 * running) must still wake as soon as its child ends.
 *
 * A run asking for several results (inner#2037) adds one child per cell and waits on them all at once, waking when
 * the last one ends.
 *
 * Not here: the child's send and the vendor-returned step, which the worker unit tests drive with fakes.
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { DelayedError, WaitingChildrenError, type Job, type Worker } from "bullmq";
import { createQueue, createWorker, getQueueRedis, initCore } from "@breatic/core";
import type { MediaAnswer } from "@breatic/provider/media";

import { SyncChildAdded, syncPlaceFor, type ProviderSyncJobData, type SyncOutcome } from "@worker/handlers/provider-sync-wait.js";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}

const RUN = crypto.randomUUID().slice(0, 8);
const TASKS = `tasks-sync-test-${RUN}`;
const SYNC = `provider-sync-test-${RUN}`;
const tasks = createQueue(TASKS);
const sync = createQueue(SYNC);
const workers: Worker[] = [];

/** How long the tasks job went back to the delayed queue before it waited on its child. */
const EARLIER_DELAY_MS = 3_000;

const NEXT: Extract<MediaAnswer, { state: "running" }> = {
  state: "running",
  ticket: { version: 5, phase: "running" },
  askAgainAt: 0,
  clones: [],
  retiredClones: [],
  warnings: [],
};

const CHILD: Omit<ProviderSyncJobData, "version" | "parentJobId" | "task"> = {
  taskId: "task-1",
  model: "gpt-image-2.6",
  displayName: "GPT Image 2.6",
  deadlineAt: Date.now() + 3_600_000,
  lastAttempt: false,
  outputCount: 1,
  feature: "canvas_generation",
  studioId: null,
  cloneOwner: "deployment",
  keyId: null,
  llmKeyId: null,
};

/** When each job ended, by name. */
const ended = new Map<string, number>();

afterAll(async () => {
  await Promise.all(workers.map((w) => w.close()));
  await tasks.obliterate({ force: true });
  await sync.obliterate({ force: true });
  await tasks.close();
  await sync.close();
});

/**
 * Wait until a job has ended.
 * @param key - The job's name in `ended`.
 * @param withinMs - How long to wait.
 * @returns When it ended.
 */
async function endedAt(key: string, withinMs: number): Promise<number> {
  const until = Date.now() + withinMs;
  while (Date.now() < until) {
    const at = ended.get(key);
    if (at !== undefined) return at;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`${key} did not end within ${withinMs} ms`);
}

/** How many times each child was run, by task. */
const runs = new Map<string, number>();

// The child answers after a moment, so the tasks job is certainly waiting on it.
workers.push(createWorker<ProviderSyncJobData>(SYNC, async (job): Promise<SyncOutcome> => {
  runs.set(job.data.task.taskId, (runs.get(job.data.task.taskId) ?? 0) + 1);
  // A later cell answers later, so the tasks job is still waiting on it when the first one ends.
  await new Promise((resolve) => setTimeout(resolve, 200 + (job.data.cell?.index ?? 0) * 600));
  ended.set(job.data.cell === undefined ? `child:${job.data.task.taskId}` : `child:${job.data.task.taskId}:${job.data.cell.index}`, Date.now());
  return { state: "answer", answer: NEXT };
}));

/** How many pickups each tasks job had, by task. */
const pickups = new Map<string, number>();

workers.push(createWorker<{ taskId: string; delayFirst: boolean; delayed?: boolean; cells?: number }>(TASKS, async (job: Job, token?: string) => {
  const data = job.data as { taskId: string; delayFirst: boolean; delayed?: boolean; cells?: number };
  pickups.set(data.taskId, (pickups.get(data.taskId) ?? 0) + 1);
  if (data.cells !== undefined) {
    // As the cells run does: every cell's child is added, then the job waits once.
    const sends = await Promise.allSettled(Array.from({ length: data.cells }, (_, index) =>
      syncPlaceFor({ job, token: token! }, { ...CHILD, taskId: data.taskId, cell: { index, attempt: 0 } }, () => sync)({ version: 4, phase: "send", steps: [] })));
    if (sends.some((send) => send.status === "rejected" && send.reason instanceof SyncChildAdded)) {
      if (await job.moveToWaitingChildren(token!)) throw new WaitingChildrenError();
    }
    ended.set(`parent:${data.taskId}`, Date.now());
    return sends.map((send) => (send.status === "fulfilled" ? send.value : String(send.reason)));
  }
  if (data.delayFirst && data.delayed !== true) {
    // As dispatch answers a StillRunning: back to the delayed queue, no attempt spent.
    await job.updateData({ ...data, delayed: true });
    await job.moveToDelayed(Date.now() + EARLIER_DELAY_MS, token);
    throw new DelayedError();
  }
  const place = syncPlaceFor({ job, token: token! }, { ...CHILD, taskId: data.taskId }, () => sync);
  const answer = await place({ version: 4, phase: "send", steps: [] });
  ended.set(`parent:${data.taskId}`, Date.now());
  return answer;
}));

/**
 * A tasks job once BullMQ has stored it as completed: the processor marks its end before it returns, and the job is
 * moved to completed, with its return value, only after that.
 * @param id - The job's id.
 * @returns The completed job.
 */
async function completedJob(id: string): Promise<Job> {
  return vi.waitFor(async () => {
    const job = await tasks.getJob(id);
    if (job === undefined || !(await job.isCompleted())) throw new Error(`job ${id} is not completed yet`);
    return job;
  }, { timeout: 10_000, interval: 50 });
}

describe("a tasks job waiting on its provider-sync child", () => {
  it("adds its child, waits for it holding no place, and reads its outcome on the pickup the child's completion brings", async () => {
    const job = await tasks.add("run", { taskId: `fresh-${RUN}`, delayFirst: false });

    const childEnd = await endedAt(`child:fresh-${RUN}`, 10_000);
    const parentEnd = await endedAt(`parent:fresh-${RUN}`, 10_000);

    expect(parentEnd - childEnd).toBeLessThan(1_000);
    const done = await completedJob(job.id!);
    expect(done.returnvalue).toEqual(NEXT);
    // One child for the one ticket version and attempt.
    expect(Object.keys(await done.getChildrenValues())).toEqual([`bull:${SYNC}:provider-sync-fresh-${RUN}-4-0`]);
  });

  it("still wakes as soon as its child ends after it went back to the delayed queue earlier", async () => {
    const job = await tasks.add("run", { taskId: `delayed-${RUN}`, delayFirst: true });

    const childEnd = await endedAt(`child:delayed-${RUN}`, 15_000);
    const parentEnd = await endedAt(`parent:delayed-${RUN}`, 15_000);

    // A delay left on the job hash would hold the woken job back by EARLIER_DELAY_MS.
    expect(parentEnd - childEnd).toBeLessThan(1_000);
    const hash = await getQueueRedis().hget(`bull:${TASKS}:${job.id!}`, "delay");
    expect(Number(hash ?? 0)).toBe(0);
  });

  it("sends once when the same child is added again after it ended", async () => {
    const taskId = `again-${RUN}`;
    const added = await tasks.add("run", { taskId, delayFirst: false });
    await endedAt(`parent:${taskId}`, 10_000);

    // A pickup that read no outcome adds the child again, under the id it was given before.
    const parent = await completedJob(added.id!);
    const jobId = `provider-sync-${taskId}-4-0`;
    await sync.add(SYNC, { ...CHILD, taskId, version: 4, parentJobId: parent.id!, task: { taskId } }, { jobId });
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(runs.get(taskId)).toBe(1);
  });
});

describe("a run asking for several results, one provider-sync child per cell", () => {
  it("adds every cell's child, waits once, and wakes when the last one ends to read each cell's own outcome", async () => {
    const taskId = `cells-${RUN}`;
    const job = await tasks.add("run", { taskId, delayFirst: false, cells: 2 });

    const firstEnd = await endedAt(`child:${taskId}:0`, 10_000);
    const lastEnd = await endedAt(`child:${taskId}:1`, 10_000);
    const parentEnd = await endedAt(`parent:${taskId}`, 10_000);

    // Not woken by the first child: only once both ended, and then at once.
    expect(lastEnd - firstEnd).toBeGreaterThan(300);
    expect(parentEnd).toBeGreaterThanOrEqual(lastEnd);
    expect(parentEnd - lastEnd).toBeLessThan(1_000);
    expect(pickups.get(taskId)).toBe(2);
    const done = await completedJob(job.id!);
    expect(done.returnvalue).toEqual([NEXT, NEXT]);
    expect(Object.keys(await done.getChildrenValues()).sort()).toEqual([
      `bull:${SYNC}:provider-sync-${taskId}-c0-4-0`,
      `bull:${SYNC}:provider-sync-${taskId}-c1-4-0`,
    ]);
    expect(runs.get(taskId)).toBe(2);
  });
});
