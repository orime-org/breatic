// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent's save of a link goes through an ft_ instance and the process
 * inbox (inner#2072 design 4.2 "直接登记类" and "server 收件箱", 4.6 ft_, 5.7 F6;
 * acceptance 4, 14).
 *
 * After the same gates as before, the save registers a wait on the process
 * inbox, opens the link grant and starts ft_ with the waiter `{inbox, key}`,
 * and holds no call open while the Worker fetches. The `fetch_finished`
 * message is registered in this process through the shared
 * `settleMeasuredUpload`, wrapped with the server's `noteIngestSideEffects`;
 * a refusal reaches the tool as the same `SaveRefused("link", reason)` as
 * before. A stop voids the grant (aborted) and then, best effort, ends ft_;
 * nothing that arrives later is registered.
 */

import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type * as CoreModule from "@breatic/core";
import type * as DomainModule from "@breatic/domain";

const h = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  assertAccess: vi.fn(),
  assertStorageAllowance: vi.fn(),
  noteIngestSideEffects: vi.fn(),
  acceptUserLinkFetch: vi.fn(),
  startAcceptedUserLinkFetch: vi.fn(async (_accepted: unknown, _url: string, _waiter: unknown) => undefined),
  abortUserLinkFetch: vi.fn(),
  settleMeasuredUpload: vi.fn(),
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  checkRateLimit: h.checkRateLimit,
  getRedis: () => ({}),
  logger: h.log,
}));
vi.mock("@breatic/domain", async (importOriginal) => {
  const actual = await importOriginal<typeof DomainModule>();
  return {
    ...actual,
    backendUploadService: {
      ...actual.backendUploadService,
      acceptUserLinkFetch: h.acceptUserLinkFetch,
      startAcceptedUserLinkFetch: h.startAcceptedUserLinkFetch,
      abortUserLinkFetch: h.abortUserLinkFetch,
    },
    settleMeasuredUpload: h.settleMeasuredUpload,
  };
});
vi.mock("@server/config/rate-limits.js", () => ({ getRateLimit: () => ({ max: 30, windowSeconds: 60 }) }));
vi.mock("@server/modules/project/project.service.js", () => ({ assertAccess: h.assertAccess }));
vi.mock("@server/modules/asset/storageQuota.service.js", () => ({ assertStorageAllowance: h.assertStorageAllowance }));
vi.mock("@server/modules/asset/ingest-side-effects.js", () => ({ noteIngestSideEffects: h.noteIngestSideEffects }));

const { SaveRefused } = await import("@breatic/domain");
const { saveToStorageFor } = await import("@server/agent/save-to-storage.js");

const INBOX = "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const LINK = "https://imgs.example/cat.jpg";
const KEY = "url/2026-11-19/k.jpg";

const REPORT = {
  storageKey: KEY,
  sha256: "a".repeat(64),
  sizeBytes: 2048,
  contentType: "image/jpeg",
  width: 500,
  height: 375,
  durationSeconds: null,
  cover: null,
  upright: null,
};

const REGISTERED = {
  outcome: {
    status: "registered",
    assetId: "a1",
    fileUrl: "https://resource.example/url/k.jpg",
    kind: "image",
    coverUrl: null,
    ownRow: true,
    width: 500,
    height: 375,
    durationSeconds: null,
    mimeType: "image/jpeg",
    sizeBytes: 2048,
  },
};

/** A fake wait on the process inbox. */
interface FakeWait {
  waiter: { inbox: string; key: string };
  next: Mock;
  close: Mock;
}

/**
 * Fake process waits whose waits answer with what `answer` builds.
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
 * A fetch-finished message for a wait.
 * @param wait - The wait.
 * @param status - The outcome.
 * @param reason - The refusal's reason.
 * @returns The message.
 */
function fetched(wait: FakeWait, status: "done" | "refused", reason?: string): Record<string, unknown> {
  return {
    kind: "fetch_finished",
    waiter: wait.waiter,
    objectId: KEY,
    source: "ft_0123456789abcdef0123456789abcdef01234567",
    status,
    ...(status === "done" ? { report: REPORT } : { reason }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.checkRateLimit.mockResolvedValue({ allowed: true });
  h.assertAccess.mockResolvedValue(undefined);
  h.assertStorageAllowance.mockResolvedValue(undefined);
  h.acceptUserLinkFetch.mockResolvedValue({ storageKey: KEY, deadlineAt: Date.now() + 7_200_000 });
  h.abortUserLinkFetch.mockResolvedValue(undefined);
  h.settleMeasuredUpload.mockResolvedValue(REGISTERED);
});

describe("saveToStorageFor through ft_ and the process inbox", () => {
  it("registers a wait first and starts the link fetch with that waiter", async () => {
    const waits = fakeWaits(async (wait) => fetched(wait, "done"));
    h.acceptUserLinkFetch.mockImplementation(async () => {
      expect(waits.register).toHaveBeenCalledTimes(1);
      return { storageKey: KEY, deadlineAt: Date.now() + 7_200_000 };
    });

    await saveToStorageFor({ projectId: "p1", userId: "u1", accountIdentity: { userId: "u1", accessVersion: 0 }, waits })(LINK);

    expect(h.acceptUserLinkFetch).toHaveBeenCalledTimes(1);
    const [url, who] = h.acceptUserLinkFetch.mock.calls[0] as [string, unknown];
    const waiter = h.startAcceptedUserLinkFetch.mock.calls[0]?.[2];
    expect(url).toBe(LINK);
    expect(who).toEqual({ projectId: "p1", actingUserId: "u1", accountIdentity: { userId: "u1", accessVersion: 0 } });
    expect(waiter).toEqual(waits.made[0]?.waiter);
  });

  it("registers the fetch_finished message in this process and answers the registered asset", async () => {
    const waits = fakeWaits(async (wait) => fetched(wait, "done"));

    const saved = await saveToStorageFor({ projectId: "p1", userId: "u1", accountIdentity: { userId: "u1", accessVersion: 0 }, waits })(LINK);

    expect(h.settleMeasuredUpload).toHaveBeenCalledTimes(1);
    expect(h.settleMeasuredUpload).toHaveBeenCalledWith(expect.objectContaining({ storageKey: KEY, status: "done", report: REPORT }));
    expect(h.noteIngestSideEffects).toHaveBeenCalledWith(KEY, expect.anything());
    expect(saved).toEqual({ url: REGISTERED.outcome.fileUrl, mimeType: "image/jpeg", width: 500, height: 375 });
    expect(waits.made[0]?.close).toHaveBeenCalledTimes(1);
  });

  it("answers a refused link as SaveRefused('link', reason), as before, and logs agent_save_failed", async () => {
    const waits = fakeWaits(async (wait) => fetched(wait, "refused", "source_unreachable"));
    h.settleMeasuredUpload.mockResolvedValue({ outcome: { status: "voided" }, refused: { reason: "source_unreachable" } });

    const err = await saveToStorageFor({ projectId: "p1", userId: "u1", accountIdentity: { userId: "u1", accessVersion: 0 }, waits })(LINK).then(
      () => { throw new Error("expected a refusal"); },
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(SaveRefused);
    expect(err).toMatchObject({ kind: "link", detail: "source_unreachable" });
    expect(h.log.warn).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1", userId: "u1", url: LINK, reason: "source_unreachable" }), "agent_save_failed");
    expect(h.settleMeasuredUpload).toHaveBeenCalledWith(expect.objectContaining({ storageKey: KEY, status: "refused", reason: "source_unreachable" }));
  });

  it("voids the grant and ends ft_ when the turn stops while waiting, registering nothing", async () => {
    const stop = new AbortController();
    const waits = fakeWaits(async () => {
      stop.abort(new DOMException("stopped", "AbortError"));
      stop.signal.throwIfAborted();
      return null;
    });

    await expect(saveToStorageFor({ projectId: "p1", userId: "u1", accountIdentity: { userId: "u1", accessVersion: 0 }, waits })(LINK, stop.signal)).rejects.toMatchObject({ name: "AbortError" });

    expect(h.abortUserLinkFetch).toHaveBeenCalledTimes(1);
    expect(h.abortUserLinkFetch.mock.calls[0]?.[0]).toBe(KEY);
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
    expect(h.noteIngestSideEffects).not.toHaveBeenCalled();
    expect(waits.made[0]?.close).toHaveBeenCalledTimes(1);
  });
});
