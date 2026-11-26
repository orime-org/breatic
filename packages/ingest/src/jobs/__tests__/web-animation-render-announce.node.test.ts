// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The render job writes a completion message to the waiter its export named on each change the export's task has to
 * see (#1532 design 4.5, 4.8 three-job table, state table F2; acceptance 2): the render entering a phase, its progress moving by
 * a whole percent (at most 100 per export, as the container reports whole percents), and its end, whether the
 * container's final report, a cancel, the deadline or the container going away. A repeated report of the same phase
 * and percent writes nothing. A write the outbox refuses is tried again on a schedule.
 *
 * The `Container` base class needs a runtime with containers enabled, which neither test pool has, so it is replaced
 * by a stand-in that records the schedules the object asks for; the outbox is a stand-in that keeps one message per
 * dedupe key, as `CompletionOutbox.append` does. Runs on Node: no R2 and no `DigestStream` are on the path.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WebAnimationRenderJobRequest } from "@breatic/shared/web-animation-job";

const stand = vi.hoisted(() => {
  /** What the stand-in base recorded for the newest instance. */
  const recorded = { scheduled: [] as { callback: string }[] };

  /** Stand-in for `@cloudflare/containers`' `Container`. */
  class Container {
    ctx: unknown;
    env: unknown;

    /**
     * Keep the object state and bindings.
     * @param ctx - The object state.
     * @param env - The bindings.
     */
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }

    /**
     * Accept the outbound handlers.
     * @returns Nothing.
     */
    async setOutboundByHosts(): Promise<void> {}

    /**
     * Start nothing.
     * @returns Nothing.
     */
    async start(): Promise<void> {}

    /**
     * Accept the run.
     * @returns 202.
     */
    async containerFetch(): Promise<Response> {
      return new Response(null, { status: 202 });
    }

    /**
     * Record a schedule.
     * @param _when - When it fires.
     * @param callback - The method it calls.
     * @returns A schedule record.
     */
    async schedule(_when: unknown, callback: string): Promise<{ id: string }> {
      recorded.scheduled.push({ callback });
      return { id: `schedule-${recorded.scheduled.length}` };
    }

    /** Delete no schedule. */
    deleteSchedules(): void {}

    /**
     * Destroy nothing.
     * @returns Nothing.
     */
    async destroy(): Promise<void> {}
  }

  return { recorded, Container };
});

vi.mock("@cloudflare/containers", () => ({ Container: stand.Container }));
// The mini-tool module the render class imports its report host from loads the Workflows step helpers, which load
// the workerd-only `cloudflare:workflows`; nothing here reaches it.
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: class NonRetryableError extends Error {} }));

const { WebAnimationRenderContainer } = await import("@ingest/jobs/web-animation-render-container.js");

/** An export's own timeline job, named by its execution id. */
const WAITER = { queue: "timeline", jobId: "50000000-0000-4000-8000-000000000001" };

const REQUEST = {
  containerClass: "WebAnimationRenderContainer",
  jobId: "timeline:50000000-0000-4000-8000-000000000001",
  deadlineAt: Date.now() + 7_200_000,
  packageKey: "web-animation/p1/40000000-0000-4000-8000-000000000001/index.html",
  fontSetVersion: 1,
  width: 1080,
  height: 1920,
  fps: { num: 24, den: 1 },
  durationFrames: 144,
  quality: "standard",
  videoKey: "generated/2026/11/15/v.mp4",
  coverKey: "generated/2026/11/15/v_cover.png",
  waiter: WAITER,
} as unknown as WebAnimationRenderJobRequest;

/** One message the outbox holds. */
interface Held {
  outbox: string;
  body: Record<string, unknown>;
}

/**
 * A render job object with an outbox stand-in.
 * @returns The object, the messages its outbox holds in write order, and a switch that makes the outbox refuse writes.
 */
function renderJob() {
  const storage = new Map<string, unknown>();
  const ctx = {
    id: { toString: (): string => "render-object-1" },
    container: { running: true },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
    storage: {
      get: async (key: string): Promise<unknown> => structuredClone(storage.get(key)),
      put: async (key: string, value: unknown): Promise<void> => {
        storage.set(key, structuredClone(value));
      },
      delete: async (key: string | string[]): Promise<boolean> => {
        for (const one of Array.isArray(key) ? key : [key]) storage.delete(one);
        return true;
      },
    },
  };
  const byKey = new Map<string, Held>();
  const outbox = { refuse: false };
  const COMPLETIONS = {
    idFromName: (name: string) => ({ name }),
    get: (id: { name: string }) => ({
      append: async (dedupeKey: string, body: Record<string, unknown>): Promise<void> => {
        if (outbox.refuse) throw new Error("outbox unreachable");
        if (!byKey.has(dedupeKey)) byKey.set(dedupeKey, { outbox: id.name, body: structuredClone(body) });
      },
    }),
  };
  const job = new WebAnimationRenderContainer(ctx as never, { BUCKET: {}, COMPLETIONS } as never);
  return { job, messages: (): Held[] => [...byKey.values()], outbox };
}

/** A video and cover the runner measured. */
const MEASURED = { ok: true, failureReason: null, cpuUsec: 1_000, video: { width: 1080, height: 1920, durationSeconds: 6 }, cover: { width: 1080, height: 1920 } };

/**
 * Note both outputs as stored, as the `r2.local` handler does after each write.
 * @param job - The job object.
 * @returns Nothing.
 */
async function bothStored(job: InstanceType<typeof WebAnimationRenderContainer>): Promise<void> {
  for (const key of [REQUEST.videoKey, REQUEST.coverKey]) {
    await job.noteWritten({ key, sha256: "a".repeat(64), sizeBytes: 10, contentType: key.endsWith(".mp4") ? "video/mp4" : "image/png" });
  }
}

beforeEach(() => {
  stand.recorded.scheduled.length = 0;
});

describe("a render job's completion messages", () => {
  it("writes a progress message to the export's waiter, in the shared outbox, when the render enters a phase", async () => {
    const { job, messages } = renderJob();
    await job.submit(REQUEST);
    const before = messages().length;

    await job.noteProgress("rendering", 0);

    expect(messages().slice(before)).toEqual([
      { outbox: "completions", body: expect.objectContaining({ waiter: WAITER, objectId: REQUEST.jobId, status: "progress" }) },
    ]);
  });

  it("writes one message for each whole percent the render moves, and none for a repeated report", async () => {
    const { job, messages } = renderJob();
    await job.submit(REQUEST);
    await job.noteProgress("rendering", 0.01);
    const before = messages().length;

    await job.noteProgress("rendering", 0.01);
    expect(messages().length).toBe(before);
    await job.noteProgress("rendering", 0.02);
    expect(messages().length).toBe(before + 1);
    await job.noteProgress("rendering", 0.03);
    expect(messages().length).toBe(before + 2);
  });

  it("writes at most 100 progress messages over a whole render reported a whole percent at a time", async () => {
    const { job, messages } = renderJob();
    await job.submit(REQUEST);
    const before = messages().length;

    for (let percent = 1; percent <= 100; percent += 1) {
      await job.noteProgress("rendering", percent / 100);
      await job.noteProgress("rendering", percent / 100);
    }

    const progress = messages().slice(before).filter((held) => held.body.status === "progress");
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.length).toBeLessThanOrEqual(100);
  });

  it("writes a message when the render moves from rendering to saving", async () => {
    const { job, messages } = renderJob();
    await job.submit(REQUEST);
    await job.noteProgress("rendering", 1);
    const before = messages().length;

    await job.noteProgress("saving", 1);

    expect(messages().slice(before)).toEqual([{ outbox: "completions", body: expect.objectContaining({ waiter: WAITER, status: "progress" }) }]);
  });

  it("writes a done message on the container's final report with both outputs stored", async () => {
    const { job, messages } = renderJob();
    await job.submit(REQUEST);
    await bothStored(job);

    await job.noteFinished(MEASURED);

    expect(messages().at(-1)).toEqual({ outbox: "completions", body: expect.objectContaining({ waiter: WAITER, objectId: REQUEST.jobId, status: "done" }) });
  });

  it("writes a failed message naming the reason on a failed final report", async () => {
    const { job, messages } = renderJob();
    await job.submit(REQUEST);

    await job.noteFinished({ ok: false, failureReason: "render_failed", cpuUsec: null, video: null, cover: null });

    expect(messages().at(-1)?.body).toEqual(expect.objectContaining({ waiter: WAITER, status: "failed", reason: "render_failed" }));
  });

  it("writes a cancelled message when the export is cancelled", async () => {
    const { job, messages } = renderJob();
    await job.submit(REQUEST);

    await job.cancel(REQUEST.deadlineAt);

    expect(messages().at(-1)?.body).toEqual(expect.objectContaining({ waiter: WAITER, status: "cancelled" }));
  });

  it("writes an expired message when the job's deadline stops it", async () => {
    const { job, messages } = renderJob();
    await job.submit(REQUEST);

    await job.expireJob();

    expect(messages().at(-1)?.body).toEqual(expect.objectContaining({ waiter: WAITER, status: "expired" }));
  });

  it("writes a failed message when the container goes away", async () => {
    const { job, messages } = renderJob();
    await job.submit(REQUEST);

    await job.onStop({} as never);

    expect(messages().at(-1)?.body).toEqual(expect.objectContaining({ waiter: WAITER, status: "failed", reason: "container_gone" }));
  });

  it("writes nothing more when a job that already ended is told it ended again", async () => {
    const { job, messages } = renderJob();
    await job.submit(REQUEST);
    await job.cancel(REQUEST.deadlineAt);
    const before = messages().length;

    await job.expireJob();
    await job.onStop({} as never);

    expect(messages().length).toBe(before);
  });

  it("tries a write the outbox refused again on a schedule, and the retry writes the message", async () => {
    const { job, messages, outbox } = renderJob();
    await job.submit(REQUEST);
    outbox.refuse = true;
    await job.cancel(REQUEST.deadlineAt);
    expect(messages().some((held) => held.body.status === "cancelled")).toBe(false);

    const retry = stand.recorded.scheduled.find(({ callback }) => callback !== "expireJob" && callback !== "expireMarker");
    expect(retry, "the object scheduled no retry of the refused write").toBeDefined();
    outbox.refuse = false;
    await (job as unknown as Record<string, () => Promise<void>>)[retry!.callback]!();

    expect(messages().at(-1)?.body).toEqual(expect.objectContaining({ waiter: WAITER, status: "cancelled" }));
  });
});
