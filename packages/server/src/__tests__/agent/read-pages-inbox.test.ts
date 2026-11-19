// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `web_fetch` reads pages through the process inbox (#1532 design 4.2, 4.5
 * MediaContainer/WebReader table, 5.7 F6, 5.9 F8; acceptance 16).
 *
 * The turn registers a wait key on the process inbox before anything is sent,
 * starts the read at the ingest Worker under a request id with the waiter
 * `{inbox, key}`, and holds no long call while the container starts: it waits
 * for the `page_read` message, then reads the result by request id. A stop
 * calls the cancel route for that request. What the turn sees on failure is
 * what it saw before: the error is thrown and logged as `web_fetch_read_failed`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import type * as SharedModule from "@breatic/shared";
import type { ReadPagesAnswer, ReadPagesRequest } from "@breatic/shared";

const h = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  start: vi.fn(),
  result: vi.fn(),
  cancel: vi.fn(),
  oldRead: vi.fn(),
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  checkRateLimit: h.checkRateLimit,
  getRedis: () => ({}),
  logger: h.log,
  env: { INGEST_BASE_URL: "https://ingest.test", INGEST_SHARED_SECRET: "shared-secret" },
}));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof SharedModule>()),
  readPagesAtIngest: h.oldRead,
  startPageReadAtIngest: h.start,
  readPageReadResultAtIngest: h.result,
  cancelPageReadAtIngest: h.cancel,
}));
vi.mock("@server/config/rate-limits.js", () => ({ getRateLimit: () => ({ max: 10, windowSeconds: 60 }) }));

const { readPagesFor } = await import("@server/agent/read-pages.js");

const INBOX = "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f";

const REQUEST: ReadPagesRequest = {
  urls: ["https://a.example/one"],
  deadlineAt: Date.now() + 3_600_000,
  pageTimeoutMs: 30_000,
  settleMs: 8_000,
  concurrency: 6,
  maxBytes: 20_971_520,
};

const ANSWER: ReadPagesAnswer = {
  pages: [{ url: "https://a.example/one", status: "ok", httpStatus: 200, finalUrl: "https://a.example/one", title: "One", kind: "html", text: "Body" }],
  usage: { wallMs: 1_000, cpuUsec: 10_000 },
};

/** A fake wait on the process inbox, with a scripted message stream. */
interface FakeWait {
  waiter: { inbox: string; key: string };
  next: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
}

/**
 * Fake process waits that record each registration.
 * @returns The waits and what they registered.
 */
function fakeWaits(): { register: ReturnType<typeof vi.fn>; made: FakeWait[] } {
  const made: FakeWait[] = [];
  const register = vi.fn((key: string) => {
    const wait: FakeWait = { waiter: { inbox: INBOX, key }, next: vi.fn(), close: vi.fn() };
    made.push(wait);
    return wait;
  });
  return { register, made };
}

/**
 * A page-read message for a wait.
 * @param wait - The wait.
 * @param status - The outcome.
 * @returns The message.
 */
function pageRead(wait: FakeWait, status: "done" | "failed" | "cancelled", reason?: string): Record<string, unknown> {
  return { kind: "page_read", waiter: wait.waiter, objectId: "req", source: "do:reader:req", status, ...(reason ? { reason } : {}) };
}

/**
 * The request id the start call carried.
 * @returns The id.
 */
function startedRequestId(): string {
  const body = h.start.mock.calls[0]?.[2] as { requestId: string };
  return body.requestId;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.checkRateLimit.mockResolvedValue({ allowed: true });
  h.start.mockResolvedValue(undefined);
  h.result.mockResolvedValue(ANSWER);
  h.cancel.mockResolvedValue(undefined);
});

describe("readPagesFor through the process inbox", () => {
  it("registers its wait before starting the read, and starts it under a request id with that waiter", async () => {
    const waits = fakeWaits();
    h.start.mockImplementation(async () => {
      expect(waits.register).toHaveBeenCalledTimes(1);
    });
    waits.register.mockImplementationOnce((key: string) => {
      const wait: FakeWait = { waiter: { inbox: INBOX, key }, next: vi.fn(), close: vi.fn() };
      wait.next.mockImplementation(async () => pageRead(wait, "done"));
      waits.made.push(wait);
      return wait;
    });

    await readPagesFor({ userId: "u1", waits })(REQUEST);

    expect(h.start).toHaveBeenCalledTimes(1);
    const [base, secret, body] = h.start.mock.calls[0] as [string, string, Record<string, unknown>];
    expect(base).toBe("https://ingest.test");
    expect(secret).toBe("shared-secret");
    expect(body).toMatchObject({ ...REQUEST, waiter: waits.made[0]?.waiter, requestId: expect.any(String) });
    expect(h.oldRead).not.toHaveBeenCalled();
  });

  it("reads the result by the same request id once the page_read message says done, and answers it", async () => {
    const waits = fakeWaits();
    waits.register.mockImplementationOnce((key: string) => {
      const wait: FakeWait = { waiter: { inbox: INBOX, key }, next: vi.fn(), close: vi.fn() };
      wait.next.mockImplementation(async () => pageRead(wait, "done"));
      waits.made.push(wait);
      return wait;
    });

    const answer = await readPagesFor({ userId: "u1", waits })(REQUEST);

    expect(answer).toEqual(ANSWER);
    expect(h.result).toHaveBeenCalledTimes(1);
    expect(h.result.mock.calls[0]?.slice(0, 2)).toEqual(["https://ingest.test", "shared-secret"]);
    expect(JSON.stringify(h.result.mock.calls[0]?.[2])).toContain(startedRequestId());
    expect(waits.made[0]?.close).toHaveBeenCalledTimes(1);
  });

  it("uses a fresh request id and wait key for every call", async () => {
    const waits = fakeWaits();
    waits.register.mockImplementation((key: string) => {
      const wait: FakeWait = { waiter: { inbox: INBOX, key }, next: vi.fn(), close: vi.fn() };
      wait.next.mockImplementation(async () => pageRead(wait, "done"));
      waits.made.push(wait);
      return wait;
    });
    const read = readPagesFor({ userId: "u1", waits });

    await read(REQUEST);
    await read(REQUEST);

    const ids = h.start.mock.calls.map((call) => (call[2] as { requestId: string }).requestId);
    expect(new Set(ids).size).toBe(2);
    expect(new Set(waits.made.map((w) => w.waiter.key)).size).toBe(2);
  });

  it("throws and logs web_fetch_read_failed when the message says the read failed", async () => {
    const waits = fakeWaits();
    waits.register.mockImplementationOnce((key: string) => {
      const wait: FakeWait = { waiter: { inbox: INBOX, key }, next: vi.fn(), close: vi.fn() };
      wait.next.mockImplementation(async () => pageRead(wait, "failed", "container_failed"));
      waits.made.push(wait);
      return wait;
    });

    await expect(readPagesFor({ userId: "u1", waits })(REQUEST)).rejects.toBeInstanceOf(Error);

    expect(h.start).toHaveBeenCalledTimes(1);
    expect(h.log.warn).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1" }), "web_fetch_read_failed");
    expect(waits.made[0]?.close).toHaveBeenCalledTimes(1);
  });

  it("calls the cancel route for its request when the turn stops while waiting, and logs no failure", async () => {
    const waits = fakeWaits();
    const stop = new AbortController();
    waits.register.mockImplementationOnce((key: string) => {
      const wait: FakeWait = { waiter: { inbox: INBOX, key }, next: vi.fn(), close: vi.fn() };
      wait.next.mockImplementation(async () => {
        stop.abort(new DOMException("stopped", "AbortError"));
        stop.signal.throwIfAborted();
        return null;
      });
      waits.made.push(wait);
      return wait;
    });

    await expect(readPagesFor({ userId: "u1", waits })(REQUEST, stop.signal)).rejects.toMatchObject({ name: "AbortError" });

    expect(h.cancel).toHaveBeenCalledTimes(1);
    expect(h.cancel.mock.calls[0]?.slice(0, 2)).toEqual(["https://ingest.test", "shared-secret"]);
    expect(JSON.stringify(h.cancel.mock.calls[0]?.[2])).toContain(startedRequestId());
    expect(h.log.warn).not.toHaveBeenCalledWith(expect.anything(), "web_fetch_read_failed");
    expect(waits.made[0]?.close).toHaveBeenCalledTimes(1);
  });
});
