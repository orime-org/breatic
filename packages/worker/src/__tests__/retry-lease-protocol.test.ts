// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Retry × terminal-attempt protocol.
 *
 * The worker settles a node's task row as failed ONLY on a TERMINAL failure.
 * Settling on a retryable one marks the row failed while the retry is still
 * to come, and the retry then finds nothing running to settle: the billed
 * result never lands on the node. `isTerminalAttempt` is the gate.
 *
 * BullMQ retries a job while `attemptsMade + 1 < opts.attempts`
 * (bullmq 5.81.3 job.js shouldRetryJob), and `attemptsMade` counts failed
 * attempts only: a job moved back to delayed and picked up again keeps it.
 * Terminal ⇔ a failure now leaves no retry.
 */

import { vi, describe, it, expect } from "vitest";

const mockPublishNodeEvent = vi.hoisted(() => vi.fn());

vi.mock("@breatic/core", () => ({
  publishNodeEvent: mockPublishNodeEvent,
  getStreamRedis: vi.fn(),
  getRedis: vi.fn(),
  env: { ENV: "test", CREDIT_MULTIPLIER: 1 },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  getStorageAdapter: vi.fn(),
  storageKey: vi.fn(),
}));
vi.mock("@breatic/domain", async () => ({
  // The real grading, so a failed run is logged and stored as it is.
  ...(await import("@domain/provider/grade-failure.js")),
  taskService: {},
  nodeHistoryService: {},
  buildToolSet: vi.fn(),
  extractPromptText: vi.fn(),
}));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  canvasSpaceDocName: (pid: string, sid: string) => `project-${pid}/canvas-${sid}`,
}));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tool: (c: Record<string, unknown>) => c,
  generateText: vi.fn(),
  streamText: vi.fn(),
  stepCountIs: vi.fn(),
}));

import { isTerminalAttempt, verifyJobLockOwnership } from "../handlers/dispatch.js";

describe("isTerminalAttempt (#1580 adversarial: retryable close self-fences the retry)", () => {
  it("attempt 1 of 3 is NOT terminal — no lease close may be emitted", () => {
    expect(
      isTerminalAttempt({ attemptsMade: 0, opts: { attempts: 3 } }),
    ).toBe(false);
  });

  it("attempt 2 of 3 is NOT terminal", () => {
    expect(
      isTerminalAttempt({ attemptsMade: 1, opts: { attempts: 3 } }),
    ).toBe(false);
  });

  it("attempt 3 of 3 IS terminal — the failure close is allowed", () => {
    expect(
      isTerminalAttempt({ attemptsMade: 2, opts: { attempts: 3 } }),
    ).toBe(true);
  });

  it("a job with no retry allowance (attempts absent = 1) is terminal on attempt 1", () => {
    expect(isTerminalAttempt({ attemptsMade: 0, opts: {} })).toBe(true);
  });

  // A container job is picked up again every few seconds without failing;
  // those pickups spend none of its retries.
  it("a job picked up many times without failing is NOT terminal", () => {
    const pickedUpTwelveTimes = { attemptsStarted: 12, attemptsMade: 0, opts: { attempts: 3 } };
    expect(isTerminalAttempt(pickedUpTwelveTimes)).toBe(false);
  });

  it("defensive: missing attemptsMade treats the attempt as terminal (never suppress the only close)", () => {
    // If BullMQ ever stops populating attemptsMade, suppressing the
    // close would strand nodes until the sweeper; emitting a possibly-early
    // close is the safer failure mode (the QueueEvents net + CAS dedup it).
    expect(isTerminalAttempt({ opts: { attempts: 3 } } as never)).toBe(true);
  });
});

describe("verifyJobLockOwnership (#1580 adversarial residual: zombie double-live)", () => {
  it("returns true when extendLock returns 1 (we still hold the job lock)", async () => {
    const job = {
      id: "j1",
      extendLock: vi.fn().mockResolvedValue(1),
    };
    await expect(
      verifyJobLockOwnership(job as never, "token-a", 600_000),
    ).resolves.toBe(true);
    expect(job.extendLock).toHaveBeenCalledExactlyOnceWith("token-a", 600_000);
  });

  it("returns false when extendLock returns 0 — the lock was reclaimed, we are a zombie", async () => {
    // A zombie (event-loop stall past lockDuration, then revived) must not
    // touch money: BullMQ already judged this execution dead (job re-queued
    // or terminally failed; the crash net may have reclaimed the node).
    const job = { id: "j1", extendLock: vi.fn().mockResolvedValue(0) };
    await expect(
      verifyJobLockOwnership(job as never, "token-a", 600_000),
    ).resolves.toBe(false);
  });

  it("skips the fence (true) when no token exists — non-Worker direct invocation only", async () => {
    // A real BullMQ Worker ALWAYS passes the token; token-less calls only
    // happen outside the queue (no stall judge exists there, so no zombie).
    const job = { id: "j1", extendLock: vi.fn() };
    await expect(
      verifyJobLockOwnership(job as never, undefined, 600_000),
    ).resolves.toBe(true);
    expect(job.extendLock).not.toHaveBeenCalled();
  });

  it("propagates an extendLock transport error (BullMQ retry chain owns it)", async () => {
    const job = {
      id: "j1",
      extendLock: vi.fn().mockRejectedValue(new Error("redis gone")),
    };
    await expect(
      verifyJobLockOwnership(job as never, "token-a", 600_000),
    ).rejects.toThrow(/redis gone/);
  });
});
