// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The instance drain controller (inner#2287 design 3.1, 4.2): `drain()` moves the instance from running to draining
 * once, stops the completion pull and pauses every worker; it becomes drained when the pause resolves and stays
 * draining when it rejects. `info()` is what `/healthz` reports as `info.drain`.
 */

import { describe, expect, it, vi } from "vitest";

import { createDrainController } from "@worker/drain.js";

const STARTED = new Date("2026-12-02T03:00:00.000Z");

/**
 * A controller over hand-settled dependencies.
 * @param active - What the running-job register answers.
 * @returns The controller, its dependencies and the pause's settlers.
 */
function setup(active: Record<string, string[]> = {}): {
  drain: ReturnType<typeof createDrainController>;
  pauseAll: ReturnType<typeof vi.fn>;
  stopPull: ReturnType<typeof vi.fn>;
  finishPause: () => void;
  failPause: (err: unknown) => void;
} {
  let finishPause!: () => void;
  let failPause!: (err: unknown) => void;
  const pauseAll = vi.fn(() => new Promise<void>((resolve, reject) => {
    finishPause = resolve;
    failPause = reject;
  }));
  const stopPull = vi.fn(async (): Promise<void> => {});
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const drain = createDrainController({
    pauseAll,
    stopPull,
    activeJobsByQueue: () => active,
    now: () => STARTED,
    log,
  });
  return { drain, pauseAll, stopPull, finishPause: () => finishPause(), failPause: (err) => failPause(err) };
}

/** Let pending promise callbacks run. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

describe("createDrainController", () => {
  it("reports running with nothing active before any drain", () => {
    const { drain, pauseAll, stopPull } = setup();

    expect(drain.info()).toEqual({ state: "running", since: null, active: {}, activeCount: 0 });
    expect(pauseAll).toHaveBeenCalledTimes(0);
    expect(stopPull).toHaveBeenCalledTimes(0);
  });

  it("drain() moves to draining with its start time, stops the pull and pauses every worker once", async () => {
    const { drain, pauseAll, stopPull } = setup();

    drain.drain();
    await settle();

    expect(drain.info()).toEqual({ state: "draining", since: "2026-12-02T03:00:00.000Z", active: {}, activeCount: 0 });
    expect(stopPull).toHaveBeenCalledTimes(1);
    expect(pauseAll).toHaveBeenCalledTimes(1);
  });

  it("becomes drained when the pause resolves, keeping its start time", async () => {
    const { drain, finishPause } = setup();

    drain.drain();
    await settle();
    finishPause();
    await settle();

    expect(drain.info()).toEqual({ state: "drained", since: "2026-12-02T03:00:00.000Z", active: {}, activeCount: 0 });
  });

  it("stays draining when the pause rejects", async () => {
    const { drain, failPause } = setup();

    drain.drain();
    await settle();
    failPause(new Error("redis gone"));
    await settle();

    expect(drain.info().state).toBe("draining");
    expect(drain.info().since).toBe("2026-12-02T03:00:00.000Z");
  });

  it("ignores a second drain() while draining and after drained", async () => {
    const { drain, pauseAll, stopPull, finishPause } = setup();

    drain.drain();
    await settle();
    drain.drain();
    await settle();
    expect(pauseAll).toHaveBeenCalledTimes(1);
    expect(stopPull).toHaveBeenCalledTimes(1);
    expect(drain.info().state).toBe("draining");

    finishPause();
    await settle();
    drain.drain();
    await settle();
    expect(pauseAll).toHaveBeenCalledTimes(1);
    expect(stopPull).toHaveBeenCalledTimes(1);
    expect(drain.info().state).toBe("drained");
  });

  it("lists only queues with running jobs and counts every job", async () => {
    const { drain } = setup({ tasks: ["job-1", "job-2"], "provider-sync": [], mail: ["job-3"] });

    expect(drain.info()).toEqual({
      state: "running",
      since: null,
      active: { tasks: ["job-1", "job-2"], mail: ["job-3"] },
      activeCount: 3,
    });

    drain.drain();
    await settle();
    expect(drain.info()).toEqual({
      state: "draining",
      since: "2026-12-02T03:00:00.000Z",
      active: { tasks: ["job-1", "job-2"], mail: ["job-3"] },
      activeCount: 3,
    });
  });
});
