// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

import { runGracefulShutdown } from "@core/infra/graceful-shutdown.js";

describe("runGracefulShutdown", () => {
  it("releases the listen socket before draining the rest", async () => {
    const order: string[] = [];
    await runGracefulShutdown({
      releaseListenSocket: () => order.push("release"),
      drains: [
        async () => {
          order.push("drain");
        },
      ],
      deadlineMs: 1000,
    });
    // The port must be freed first so a restart can rebind it immediately,
    // instead of waiting behind the (potentially slow) drains.
    expect(order[0]).toBe("release");
    expect(order).toContain("drain");
  });

  it("returns within the deadline even if a drain hangs forever", async () => {
    const start = Date.now();
    await runGracefulShutdown({
      releaseListenSocket: () => {},
      // A never-resolving teardown (e.g. a hung Redis quit) must not hold the
      // process past the window — the deadline wins.
      drains: [() => new Promise<void>(() => {})],
      deadlineMs: 50,
    });
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("a throwing drain does not abort the others or the shutdown", async () => {
    const done: string[] = [];
    await runGracefulShutdown({
      releaseListenSocket: () => {},
      drains: [
        () => {
          throw new Error("boom");
        },
        async () => {
          done.push("b");
        },
      ],
      deadlineMs: 1000,
    });
    expect(done).toContain("b");
  });
});

describe("runGracefulShutdown atDeadline (inner#2287 design 4.3)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("calls atDeadline exactly once when the deadline wins, and returns only after it settles", async () => {
    let finishHandover!: () => void;
    const atDeadline = vi.fn(() => new Promise<void>((resolve) => {
      finishHandover = resolve;
    }));
    let returned = false;
    const done = runGracefulShutdown({
      releaseListenSocket: () => {},
      drains: [() => new Promise<void>(() => {})],
      deadlineMs: 4000,
      atDeadline,
    }).then(() => {
      returned = true;
    });

    await vi.advanceTimersByTimeAsync(3999);
    expect(atDeadline).toHaveBeenCalledTimes(0);
    expect(returned).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(atDeadline).toHaveBeenCalledTimes(1);
    expect(returned).toBe(false);

    finishHandover();
    await done;
    expect(returned).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(atDeadline).toHaveBeenCalledTimes(1);
  });

  it("does not call atDeadline when every drain finishes before the deadline", async () => {
    const atDeadline = vi.fn(async () => {});
    await runGracefulShutdown({
      releaseListenSocket: () => {},
      drains: [async () => {}],
      deadlineMs: 4000,
      atDeadline,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(atDeadline).toHaveBeenCalledTimes(0);
  });

  it("without atDeadline still returns at the deadline and not before", async () => {
    let returned = false;
    const done = runGracefulShutdown({
      releaseListenSocket: () => {},
      drains: [() => new Promise<void>(() => {})],
      deadlineMs: 4000,
    }).then(() => {
      returned = true;
    });
    await vi.advanceTimersByTimeAsync(3999);
    expect(returned).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(returned).toBe(true);
  });
});
