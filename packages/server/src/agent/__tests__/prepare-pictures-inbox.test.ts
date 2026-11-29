// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Agent picture reads go through the process inbox (inner#2072 design 4.2, 4.5
 * MediaContainer table, 5.7 F6, 5.9 F8; acceptance 16).
 *
 * `readPicture` registers a wait on the process inbox, starts the read at the
 * ingest Worker's per-request route (request id plus waiter `{inbox, key}`),
 * holds no call open while the container starts cold, waits for the
 * `media_read` message, then reads the result by storage key and request id.
 * A stop calls the cancel route for that request. The turn sees the same
 * sentences and logs as before.
 */

import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type * as Shared from "@breatic/shared";
import type { AgentPicturePreparation, PrepareAgentPictures } from "@domain/agent/prepare-agent-pictures.js";

type BoundCallbacks = Pick<AgentPicturePreparation, "resolveSource" | "readPicture">;

const h = vi.hoisted(() => ({
  callbacks: undefined as BoundCallbacks | undefined,
  start: vi.fn(), result: vi.fn(), cancel: vi.fn(), syncRead: vi.fn(), error: vi.fn(),
}));

vi.mock("@breatic/core", () => ({
  getAgentConfig: () => ({ agent_picture_long_edge: 1024, agent_picture_quality: 85, agent_picture_concurrency: 4 }),
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000 }),
  getWorkerConfig: () => ({ poll_interval: 3_000, request_retention_ms: 3_600_000 }),
  budgetDeadlineFrom: (now: number): number => now + 7_200_000,
  env: { INGEST_BASE_URL: "https://ingest.example.test", INGEST_SHARED_SECRET: "unit-test-secret" },
  getStorageAdapter: async () => ({ keyFromUrl: () => null, publicUrl: (key: string): string => `https://media.example/${key}` }),
  logger: { error: h.error, warn: vi.fn(), info: vi.fn() },
}));
vi.mock("@breatic/domain", async () => {
  const { createAgentPicturePreparer } = await import("@domain/agent/prepare-agent-pictures.js");
  const { userUrlSchema } = await import("@domain/asset/source-url.js");
  return {
    // The real wake-up time, driven by the config mock above.
    ...(await import("@domain/agent/completion-waits.js")),
    assetRepo: { findLiveByKeyInStudio: vi.fn() },
    createAgentPicturePreparer: (callbacks: AgentPicturePreparation): PrepareAgentPictures => {
      h.callbacks = callbacks;
      return createAgentPicturePreparer(callbacks);
    },
    userUrlSchema,
    SaveRefused: class extends Error {},
  };
});
vi.mock("@breatic/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof Shared>();
  return {
    ...actual,
    readStoredMediaAtIngest: h.syncRead,
    startMediaReadAtIngest: h.start,
    readMediaReadAtIngest: h.result,
    cancelMediaReadAtIngest: h.cancel,
  };
});
vi.mock("@server/agent/save-to-storage.js", () => ({ saveToStorageFor: () => vi.fn() }));

import { picturePreparerFor } from "@server/agent/prepare-pictures.js";

const INBOX = "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const SPEC = { version: 1 as const, longEdge: 1024, quality: 85 };
const SOURCE = { storageKey: "canonical/winner.png", contentType: "image/png" };

/** A fake wait on the process inbox. */
interface FakeWait {
  waiter: { inbox: string; key: string };
  next: Mock;
  close: Mock;
}

/**
 * Fake process waits whose every wait answers with what `answer` builds.
 * @param answer - Builds the next message for a wait.
 * @returns The waits and the ones made.
 */
function fakeWaits(answer: (wait: FakeWait) => Promise<unknown>): { register: Mock; made: FakeWait[] } {
  const made: FakeWait[] = [];
  const register = vi.fn((key: string) => {
    const wait: FakeWait = { waiter: { inbox: INBOX, key }, next: vi.fn(), close: vi.fn() };
    wait.next.mockImplementation(async () => answer(wait));
    made.push(wait);
    return wait;
  });
  return { register, made };
}

/**
 * A media-read message for a wait.
 * @param wait - The wait.
 * @param status - The outcome.
 * @param reason - Why it failed, when it failed.
 * @returns The message.
 */
function mediaRead(wait: FakeWait, status: "done" | "failed", reason?: string): Record<string, unknown> {
  return { kind: "media_read", waiter: wait.waiter, objectId: "req", source: "do:media:req", status, ...(reason ? { reason } : {}) };
}

/**
 * Bind the turn's callbacks with the given waits.
 * @param waits - The process waits.
 * @returns The bound IO callbacks.
 */
function callbacks(waits: { register: Mock }): BoundCallbacks {
  picturePreparerFor({ projectId: "project-1", userId: "user-1", studioId: "studio-1", waits });
  if (h.callbacks === undefined) throw new Error("picture callback factory was not installed");
  return h.callbacks;
}

/**
 * The request id the start call carried.
 * @returns The id.
 */
function startedRequestId(): string {
  return (h.start.mock.calls[0]?.[2] as { requestId: string }).requestId;
}

beforeEach(() => {
  h.callbacks = undefined;
  h.start.mockReset().mockResolvedValue(undefined);
  h.result.mockReset().mockResolvedValue({ state: "done", failure: null, result: { width: 1024, height: 768, duration: null, agentPicture: { outcome: "generated", sizeBytes: 4567, mediaType: "image/jpeg" } } });
  h.cancel.mockReset().mockResolvedValue(undefined);
  h.syncRead.mockReset();
  h.error.mockReset();
});

describe("readPicture through the process inbox", () => {
  it("registers a wait, then starts the read under a request id carrying that waiter, never the synchronous /media read", async () => {
    const waits = fakeWaits(async (wait) => mediaRead(wait, "done"));
    h.start.mockImplementation(async () => {
      expect(waits.register).toHaveBeenCalledTimes(1);
    });

    await callbacks(waits).readPicture(SOURCE, SPEC);

    expect(h.start).toHaveBeenCalledTimes(1);
    const [base, secret, body] = h.start.mock.calls[0] as [string, string, Record<string, unknown>];
    expect(base).toBe("https://ingest.example.test");
    expect(secret).toBe("unit-test-secret");
    expect(body).toMatchObject({
      ...SOURCE,
      agentPicture: SPEC,
      deadlineAt: expect.any(Number),
      requestId: expect.any(String),
      waiter: waits.made[0]?.waiter,
    });
    expect(h.syncRead).not.toHaveBeenCalled();
  });

  it("reads the result by storage key and request id once the message says done, and answers the stored JPEG", async () => {
    const waits = fakeWaits(async (wait) => mediaRead(wait, "done"));

    const picture = await callbacks(waits).readPicture(SOURCE, SPEC);

    expect(h.result).toHaveBeenCalledTimes(1);
    expect(h.result.mock.calls[0]?.slice(0, 2)).toEqual(["https://ingest.example.test", "unit-test-secret"]);
    expect(h.result.mock.calls[0]?.[2]).toMatchObject({ storageKey: SOURCE.storageKey, requestId: startedRequestId() });
    expect(picture).toMatchObject({ sizeBytes: 4567, mediaType: "image/jpeg", url: expect.stringMatching(/^https:\/\/media\.example\//) });
    expect(waits.made[0]?.close).toHaveBeenCalledTimes(1);
  });

  it("keeps the unchanged unavailable sentence when the read produced no JPEG", async () => {
    const waits = fakeWaits(async (wait) => mediaRead(wait, "done"));
    h.result.mockResolvedValue({ state: "done", failure: null, result: { width: 1, height: 1, duration: null, agentPicture: { outcome: "failed" } } });

    await expect(callbacks(waits).readPicture(SOURCE, SPEC)).resolves.toEqual({
      status: "unavailable",
      reason: "A JPEG representation could not be prepared.",
    });
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it("logs agent_picture_prepare_failed and throws when the message says the read failed", async () => {
    const waits = fakeWaits(async (wait) => mediaRead(wait, "failed", "container_failed"));

    await expect(callbacks(waits).readPicture(SOURCE, SPEC)).rejects.toBeInstanceOf(Error);

    expect(h.start).toHaveBeenCalledTimes(1);
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ storageKey: SOURCE.storageKey }), "agent_picture_prepare_failed");
    expect(waits.made[0]?.close).toHaveBeenCalledTimes(1);
  });

  it("calls the cancel route for its request when the turn stops while waiting, without an error log", async () => {
    const stop = new AbortController();
    const waits = fakeWaits(async () => {
      stop.abort(new DOMException("stopped", "AbortError"));
      stop.signal.throwIfAborted();
      return null;
    });

    await expect(callbacks(waits).readPicture(SOURCE, SPEC, stop.signal)).rejects.toMatchObject({ name: "AbortError" });

    expect(h.cancel).toHaveBeenCalledTimes(1);
    expect(h.cancel.mock.calls[0]?.slice(0, 2)).toEqual(["https://ingest.example.test", "unit-test-secret"]);
    expect(h.cancel.mock.calls[0]?.[2]).toMatchObject({ storageKey: SOURCE.storageKey, requestId: startedRequestId() });
    expect(h.error).not.toHaveBeenCalled();
    expect(waits.made[0]?.close).toHaveBeenCalledTimes(1);
  });
});
