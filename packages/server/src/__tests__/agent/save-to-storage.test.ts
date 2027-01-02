// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The agent's save, as the server runs it (inner#1315): the gates the canvas
 * paste goes through, in its order, then the link's pull; every refusal handed
 * to the tool as the kind it tells the model about. How the pull is started
 * and waited for on the process inbox is `save-to-storage-inbox.test.ts`'s.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { INGEST_NO_ANSWER } from "@breatic/shared";
import type * as CoreModule from "@breatic/core";
import type * as DomainModule from "@breatic/domain";
import type { CompletionWaits } from "@breatic/domain";

const checkRateLimit = vi.fn();
const assertAccess = vi.fn();
const assertStorageAllowance = vi.fn();
const acceptUserLinkFetch = vi.fn();
const startAcceptedUserLinkFetch = vi.fn(async () => undefined);
const abortUserLinkFetch = vi.fn();
const settleMeasuredUpload = vi.fn();
const noteIngestSideEffects = vi.fn();
const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  checkRateLimit,
  getRedis: () => ({}),
  logger: log,
}));
vi.mock("@breatic/domain", async (importOriginal) => ({
  ...(await importOriginal<typeof DomainModule>()),
  backendUploadService: { acceptUserLinkFetch, startAcceptedUserLinkFetch, abortUserLinkFetch },
  settleMeasuredUpload,
}));
vi.mock("@server/config/rate-limits.js", () => ({ getRateLimit: () => ({ max: 30, windowSeconds: 60 }) }));
vi.mock("@server/modules/project/project.service.js", () => ({ assertAccess }));
vi.mock("@server/modules/asset/storageQuota.service.js", () => ({ assertStorageAllowance }));
vi.mock("@server/modules/asset/ingest-side-effects.js", () => ({ noteIngestSideEffects }));

const { AppError } = await import("@breatic/core");
const { SaveRefused } = await import("@breatic/domain");
const { saveToStorageFor } = await import("@server/agent/save-to-storage.js");

const LINK = "https://imgs.example/cat.jpg";
const KEY = "url/2026-10-08/k.jpg";
const STORED = {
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
  sizeBytes: 400,
};

/** What the next wait on the inbox answers: the pull's message, or a stop. */
let nextMessage: (waiter: unknown) => Promise<unknown>;

/**
 * The pull's message, as the ingest Worker writes it.
 * @param waiter - Who it is for.
 * @param status - How the pull ended.
 * @param reason - Why, when it did not land.
 * @returns The message.
 */
function fetched(waiter: unknown, status: "done" | "refused" | "failed", reason?: string): Record<string, unknown> {
  return {
    kind: "fetch_finished",
    waiter,
    objectId: KEY,
    source: "ft_0123456789abcdef0123456789abcdef01234567",
    status,
    ...(status === "done"
      ? { report: { storageKey: KEY, sha256: "a".repeat(64), sizeBytes: 400, contentType: "image/jpeg" } }
      : { reason }),
  };
}

/** The process inbox, whose waits answer with `nextMessage`. */
const waits: CompletionWaits = {
  register: (key) => {
    const waiter = { inbox: "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f", key };
    return { waiter, next: async () => nextMessage(waiter), close: () => undefined };
  },
};

/**
 * Have the pull's message say it did not land.
 * @param reason - Why.
 */
function pullFails(reason: string): void {
  nextMessage = async (waiter) => fetched(waiter, "failed", reason);
  settleMeasuredUpload.mockResolvedValue({ outcome: { status: "voided" }, refused: { reason } });
}

beforeEach(() => {
  vi.clearAllMocks();
  checkRateLimit.mockResolvedValue({ allowed: true });
  assertAccess.mockResolvedValue(undefined);
  assertStorageAllowance.mockResolvedValue(undefined);
  acceptUserLinkFetch.mockResolvedValue({ storageKey: KEY, deadlineAt: Date.now() + 7_200_000 });
  abortUserLinkFetch.mockResolvedValue(undefined);
  settleMeasuredUpload.mockResolvedValue({ outcome: STORED });
  nextMessage = async (waiter) => fetched(waiter, "done");
});

const save = saveToStorageFor({ projectId: "p1", userId: "u1", accountIdentity: { userId: "u1", accessVersion: 0 }, waits });

/**
 * The refusal a save ended with.
 * @param call - The pending save.
 * @returns The error.
 */
async function refusalOf(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => {
      throw new Error("expected a refusal");
    },
    (err: unknown) => err,
  );
}

describe("saveToStorageFor", () => {
  it("passes the gates in order and answers with the stored picture", async () => {
    const stop = new AbortController();

    const saved = await save(LINK, stop.signal);

    expect(checkRateLimit).toHaveBeenCalledWith(expect.anything(), [{ key: "ingest-url:u1", max: 30, windowSeconds: 60 }]);
    expect(assertAccess).toHaveBeenCalledWith("p1", "u1", "editor");
    expect(assertStorageAllowance).toHaveBeenCalledWith("p1", "upload", "u1");
    expect(acceptUserLinkFetch).toHaveBeenCalledWith(LINK, { projectId: "p1", actingUserId: "u1", accountIdentity: { userId: "u1", accessVersion: 0 } });
    expect(noteIngestSideEffects).toHaveBeenCalledWith(KEY, STORED);
    expect(saved).toEqual({ url: STORED.fileUrl, mimeType: "image/jpeg", width: 500, height: 375 });
    const order = [checkRateLimit, assertAccess, assertStorageAllowance, acceptUserLinkFetch].map(
      (fn) => fn.mock.invocationCallOrder[0] ?? 0,
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("logs a gate failing on our side as an error, with the turn's project and user, and rethrows it", async () => {
    const down = new Error("db down");
    assertAccess.mockRejectedValue(down);

    expect(await refusalOf(save(LINK))).toBe(down);
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ err: down, projectId: "p1", userId: "u1" }), "agent_save_gate_failed");
  });

  it("refuses over the canvas paste's rate, logged as a hit", async () => {
    checkRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 60 });

    const err = await refusalOf(save(LINK));

    expect(err).toBeInstanceOf(SaveRefused);
    expect((err as InstanceType<typeof SaveRefused>).kind).toBe("rate_limited");
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ action: "ingest-url", key: "u1" }), "rate_limit_hit");
    expect(acceptUserLinkFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["an http address", "http://podcast.example/episode.mp3"],
    ["an address over the length we take", `https://podcast.example/${"a".repeat(2048)}.mp3`],
  ])("refuses %s before anything is asked of it", async (_what, url) => {
    expect(await refusalOf(save(url))).toMatchObject({ name: "SaveRefused", kind: "address" });
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(acceptUserLinkFetch).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1", userId: "u1", url }), "agent_save_failed");
  });

  it.each([403, 404])("refuses a user with no edit access (%s)", async (status) => {
    assertAccess.mockRejectedValue(new AppError(status, "no"));

    const err = await refusalOf(save(LINK));

    expect((err as InstanceType<typeof SaveRefused>).kind).toBe("no_access");
  });

  it("refuses when the studio has no storage left", async () => {
    assertStorageAllowance.mockRejectedValue(new AppError(507, "full"));

    const err = await refusalOf(save(LINK));

    expect((err as InstanceType<typeof SaveRefused>).kind).toBe("storage_full");
    expect(acceptUserLinkFetch).not.toHaveBeenCalled();
  });

  it("refuses a link that did not land, at warn for the user's own link", async () => {
    pullFails("source_unreachable");

    const err = await refusalOf(save(LINK));

    expect(err).toMatchObject({ kind: "link", detail: "source_unreachable" });
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1", userId: "u1", url: LINK }), "agent_save_failed");
    expect(log.error).not.toHaveBeenCalled();
  });

  // No answer from the Worker is the Worker or the line to it going away (inner#1367).
  it("lets no answer from the Worker through as a failure on our side", async () => {
    pullFails(INGEST_NO_ANSWER);

    const err = await refusalOf(save(LINK));

    expect(err).not.toBeInstanceOf(SaveRefused);
    expect(err).toBeInstanceOf(Error);
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ reason: INGEST_NO_ANSWER }), "agent_save_failed");
  });

  it("logs a failure on our side as an error and lets it through, never as a refusal of the link", async () => {
    pullFails("store_failed");

    const err = await refusalOf(save(LINK));

    expect(err).not.toBeInstanceOf(SaveRefused);
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ reason: "store_failed" }), "agent_save_failed");
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("logs a pull that could not be started as an error and rethrows it", async () => {
    const boom = new Error("db down");
    acceptUserLinkFetch.mockRejectedValue(boom);

    const err = await refusalOf(save(LINK));

    expect(err).toBe(boom);
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ err: boom }), "agent_save_failed");
  });

  it("rethrows a pull start the turn already stopped without logging it as a failure", async () => {
    const stop = new AbortController();
    const aborted = new DOMException("aborted", "AbortError");
    acceptUserLinkFetch.mockImplementation(async () => {
      stop.abort(aborted);
      throw aborted;
    });

    const err = await refusalOf(save(LINK, stop.signal));

    expect(err).toBe(aborted);
    expect(log.error).not.toHaveBeenCalled();
  });

  it("logs the type the Worker reported when it refused the link's type", async () => {
    settleMeasuredUpload.mockResolvedValue({
      outcome: { status: "voided" },
      refused: { reason: "unsupported_type", contentType: "video/mp4" },
    });

    await refusalOf(save(LINK));

    const logged = [...log.warn.mock.calls, ...log.error.mock.calls].find(([, msg]) => msg === "agent_save_failed");
    expect(logged?.[0]).toMatchObject({ reason: "unsupported_type", reported: "video/mp4" });
  });

  it("rethrows a stop without logging it as a failure", async () => {
    const stop = new AbortController();
    const aborted = new DOMException("aborted", "AbortError");
    nextMessage = async () => {
      stop.abort(aborted);
      throw aborted;
    };

    const err = await refusalOf(save(LINK, stop.signal));

    expect(err).toBe(aborted);
    expect(log.error).not.toHaveBeenCalled();
  });
});
