// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The worker service's completion pull loop (breatic#1532 design 4.2, F5).
 *
 * One loop per worker process pulls the shared outbox (`completions`) with the
 * figures in `config/worker.yaml`, hands each body to the router and sends
 * back one acknowledgement request carrying the leases to acknowledge and the
 * leases to retry. A failed pull acknowledges nothing, is logged and backs off.
 * The loop does not start when no ingest Worker is configured. Stopping it
 * aborts a pull in flight, and lets a batch being processed finish and be
 * acknowledged first. `info()` reports the last successful pull and the last
 * error for `/healthz`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import type { RouteDecision } from "@worker/completions/pull-loop.js";

const h = vi.hoisted(() => ({
  env: { INGEST_BASE_URL: "https://ingest.example", INGEST_SHARED_SECRET: "secret" },
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

const PULL = {
  wait_ms: 20_000,
  batch_size: 10,
  visibility_timeout_ms: 60_000,
  wake_retry_delay_ms: 1_000,
  error_backoff_ms: 60,
};

vi.mock("@breatic/core", async () => ({
  logger: { info: h.info, warn: h.warn, error: h.error, debug: vi.fn() },
  env: h.env,
  getWorkerConfig: () => ({ poll_interval: 3_000, completion_pull: PULL }),
  // The real pause, so the backoff and the stop below are timed for real.
  pauseUntilStopped: (await vi.importActual<typeof CoreModule>("@breatic/core")).pauseUntilStopped,
}));

const { startCompletionPullLoop } = await import("@worker/completions/pull-loop.js");

/** A loop under test, stopped after each case. */
let running: { stop: () => Promise<void> } | undefined;

/**
 * Wait real time.
 * @param ms - How long.
 * @returns Once it has passed.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A pull that hangs as a long poll does, until its signal aborts it.
 * @param _request - The pull request.
 * @param signal - The loop's stop signal.
 * @returns Never resolves; rejects on abort.
 */
function hangUntilAborted(_request: unknown, signal?: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
}

/**
 * A message as the outbox hands it out.
 * @param lease - Its lease id.
 * @param body - Its body.
 * @returns The pulled message.
 */
function pulled(lease: string, body: unknown): Record<string, unknown> {
  return { lease_id: lease, id: `id-${lease}`, timestamp_ms: 1, attempts: 1, body };
}

beforeEach(() => {
  h.env.INGEST_BASE_URL = "https://ingest.example";
  h.info.mockReset();
  h.warn.mockReset();
  h.error.mockReset();
});

afterEach(async () => {
  await Promise.race([running?.stop(), sleep(1_000)]);
  running = undefined;
});

describe("startCompletionPullLoop", () => {
  it("does not pull when no ingest Worker is configured", async () => {
    h.env.INGEST_BASE_URL = "";
    const client = { pull: vi.fn(hangUntilAborted), ack: vi.fn(async () => undefined) };

    running = startCompletionPullLoop({ client, route: vi.fn() });
    await sleep(50);

    expect(client.pull).not.toHaveBeenCalled();
  });

  it("pulls the shared outbox with the configured figures and acknowledges the batch in one request", async () => {
    const client = {
      pull: vi
        .fn()
        .mockResolvedValueOnce({ messages: [pulled("l1", { n: 1 }), pulled("l2", { n: 2 })] })
        .mockImplementation(hangUntilAborted),
      ack: vi.fn(async () => undefined),
    };
    const route = vi
      .fn()
      .mockResolvedValueOnce({ ack: true })
      .mockResolvedValueOnce({ ack: false, delayMs: 1_000 });

    running = startCompletionPullLoop({ client, route });
    await vi.waitFor(() => expect(client.ack).toHaveBeenCalledOnce());

    expect(client.pull.mock.calls[0]![0]).toEqual({
      outbox: "completions",
      batch_size: PULL.batch_size,
      visibility_timeout_ms: PULL.visibility_timeout_ms,
      wait_ms: PULL.wait_ms,
    });
    expect(route.mock.calls.map((call) => call[0])).toEqual([{ n: 1 }, { n: 2 }]);
    expect(client.ack).toHaveBeenCalledWith({
      outbox: "completions",
      acks: [{ lease_id: "l1" }],
      retries: [{ lease_id: "l2", delay_ms: 1_000 }],
    });
  });

  it("acknowledges nothing for a failed pull, logs it and pulls again after the error backoff", async () => {
    const pullTimes: number[] = [];
    const client = {
      pull: vi.fn((request: unknown, signal?: AbortSignal) => {
        pullTimes.push(Date.now());
        if (pullTimes.length === 1) return Promise.reject(new Error("ingest 502"));
        return hangUntilAborted(request, signal);
      }),
      ack: vi.fn(async () => undefined),
    };

    running = startCompletionPullLoop({ client, route: vi.fn() });
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));

    expect(client.ack).not.toHaveBeenCalled();
    expect(h.warn.mock.calls.length + h.error.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(pullTimes[1]! - pullTimes[0]!).toBeGreaterThanOrEqual(PULL.error_backoff_ms - 5);
  });

  it("reports the last successful pull and the last error for the health probe", async () => {
    let fail = false;
    const client = {
      pull: vi.fn((request: unknown, signal?: AbortSignal) => {
        if (client.pull.mock.calls.length === 1) return Promise.resolve({ messages: [] });
        if (!fail) {
          fail = true;
          return Promise.reject(new Error("ingest 502"));
        }
        return hangUntilAborted(request, signal);
      }),
      ack: vi.fn(async () => undefined),
    };
    const before = Date.now();

    const loop = startCompletionPullLoop({ client, route: vi.fn() });
    running = loop;
    expect(loop.info()).toEqual({ last_success_at: null, last_error: null });
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(3));

    const reported = loop.info();
    expect(reported.last_success_at).toBeGreaterThanOrEqual(before);
    expect(reported.last_error).toContain("ingest 502");
  });

  it("finishes and acknowledges the batch in hand before stop resolves, then pulls no more", async () => {
    let release!: (decision: RouteDecision) => void;
    const client = {
      pull: vi
        .fn()
        .mockResolvedValueOnce({ messages: [pulled("l1", { n: 1 })] })
        .mockImplementation(hangUntilAborted),
      ack: vi.fn(async () => undefined),
    };
    const route = vi.fn(() => new Promise<RouteDecision>((resolve) => { release = resolve; }));

    const loop = startCompletionPullLoop({ client, route });
    await vi.waitFor(() => expect(route).toHaveBeenCalledOnce());

    let stopped = false;
    const stopping = loop.stop().then(() => { stopped = true; });
    await sleep(30);
    expect(stopped).toBe(false);

    release({ ack: true });
    await stopping;

    expect(client.ack).toHaveBeenCalledWith({ outbox: "completions", acks: [{ lease_id: "l1" }], retries: [] });
    const pulls = client.pull.mock.calls.length;
    await sleep(50);
    expect(client.pull.mock.calls.length).toBe(pulls);
  });

  it("aborts a long poll in flight when stopped", async () => {
    const client = { pull: vi.fn(hangUntilAborted), ack: vi.fn(async () => undefined) };

    const loop = startCompletionPullLoop({ client, route: vi.fn() });
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    const outcome = await Promise.race([loop.stop().then(() => "stopped"), sleep(500).then(() => "hung")]);

    expect(outcome).toBe("stopped");
    expect((client.pull.mock.calls[0]![1])?.aborted).toBe(true);
  });
});
