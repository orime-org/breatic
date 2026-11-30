// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Core from "@breatic/core";
import type * as Domain from "@breatic/domain";
import type * as Shared from "@breatic/shared";
import type { CompletionWait } from "@breatic/domain";

const h = vi.hoisted(() => ({ start: vi.fn(), create: vi.fn(), abort: vi.fn(), settle: vi.fn(), note: vi.fn(), read: vi.fn(), log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@breatic/core", async (original) => ({ ...(await original<typeof Core>()), checkRateLimit: async () => ({ allowed: true }), getRedis: () => ({}), logger: h.log, env: { INGEST_BASE_URL: "https://ingest.example.test", INGEST_SHARED_SECRET: "test-only-secret" },
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000, final_check_lead_ms: 30_000 }), getWorkerConfig: () => ({ poll_interval: 3_000 }) }));
vi.mock("@breatic/domain", async (original) => { const actual = await original<typeof Domain>(); return { ...actual, backendUploadService: { ...actual.backendUploadService, acceptUserLinkFetch: h.start, startAcceptedUserLinkFetch: h.create, abortUserLinkFetch: h.abort }, settleMeasuredUpload: h.settle }; });
vi.mock("@breatic/shared", async (original) => ({ ...(await original<typeof Shared>()), readWorkflowInstanceAtIngest: h.read }));
vi.mock("@server/config/rate-limits.js", () => ({ getRateLimit: () => ({ max: 30, windowSeconds: 60 }) }));
vi.mock("@server/modules/project/project.service.js", () => ({ assertAccess: async () => undefined }));
vi.mock("@server/modules/asset/storageQuota.service.js", () => ({ assertStorageAllowance: async () => undefined }));
vi.mock("@server/modules/asset/ingest-side-effects.js", () => ({ noteIngestSideEffects: h.note }));

import { createCompletionInbox } from "@server/modules/completion-inbox/completion-inbox.js";
import { ACCOUNT_FROZEN_STOP } from "@server/agent/account-run-access.js";
import { saveToStorageFor } from "@server/agent/save-to-storage.js";
import { pendingAfterReply, settleAfterReply } from "@server/utils/after-reply.js";

const KEY = "url/2026-11-30/accepted.png";
const LINK = "https://images.example.test/accepted.png";
const REGISTERED = { outcome: { status: "registered", fileUrl: "https://assets.example.test/accepted.png", mimeType: "image/png", width: 40, height: 30 } };

/** A gate released only by the current case. */
function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** The actual inbox and wait lifecycle, with only its remote transport replaced. */
function inbox(): { waits: ReturnType<typeof createCompletionInbox>; wait: () => CompletionWait; closed: ReturnType<typeof vi.fn>; entered: Promise<void>; deliver: () => Promise<void> } {
  let wait!: CompletionWait; const ready = gate(); const closed = vi.fn(); let body: unknown = null;
  const waits = createCompletionInbox({ settings: { batch_size: 10, visibility_timeout_ms: 60000, wait_ms: 0, error_backoff_ms: 1000 }, client: {
    pull: async () => ({ messages: body === null ? [] : [{ lease_id: "lease-one", id: "message-one", timestamp_ms: Date.now(), attempts: 1, body }] }), ack: async () => undefined,
  } });
  const register = waits.register.bind(waits);
  waits.register = (key): CompletionWait => {
    wait = register(key); const next = wait.next.bind(wait); const close = wait.close.bind(wait);
    wait.next = (...args): Promise<unknown> => { ready.resolve(); return next(...args); };
    wait.close = (): void => { closed(); close(); };
    return wait;
  };
  return { waits, wait: () => wait, closed, entered: ready.promise, deliver: async () => {
    body = { kind: "fetch_finished", waiter: wait.waiter, objectId: KEY, source: "ft_original", status: "done", report: { storageKey: KEY, sha256: "a".repeat(64), sizeBytes: 128, contentType: "image/png", cover: null, upright: null, width: 40, height: 30, durationSeconds: null } };
    await waits.pullOnce(); body = null;
  } };
}

beforeEach(() => {
  vi.clearAllMocks(); h.start.mockImplementation(async () => ({ storageKey: KEY, deadlineAt: Date.now() + 70_000 }));
  h.create.mockResolvedValue(undefined); h.abort.mockResolvedValue(undefined); h.settle.mockResolvedValue(REGISTERED); h.read.mockResolvedValue({ found: true, status: "running" });
});
afterEach(async () => { await settleAfterReply(); vi.useRealTimers(); });

describe("an accepted link upload has a lifetime separate from frozen Agent output", () => {
  it("tracks the pending SQL admission until accepted work takes over even if freeze ends the turn first", async () => {
    const stop = new AbortController(); const source = inbox(); const accepting = gate(); const committed = gate();
    h.start.mockImplementation(async () => { accepting.resolve(); await committed.promise; return { storageKey: KEY, deadlineAt: Date.now() + 70_000 }; });
    const result = saveToStorageFor({ projectId: "project-one", userId: "actor-one", accountIdentity: { userId: "actor-one", accessVersion: 0 }, waits: source.waits })(LINK, stop.signal).catch((error: unknown) => error);
    await accepting.promise; stop.abort(ACCOUNT_FROZEN_STOP);
    let drained = false; const drain = settleAfterReply().then(() => { drained = true; });
    try {
      expect(pendingAfterReply()).toContainEqual(expect.objectContaining({ task: "agent_upload_admission", projectId: "project-one", userId: "actor-one" }));
      await Promise.resolve(); expect(drained).toBe(false);
    } finally { committed.resolve(); await result; await source.deliver(); await drain; await settleAfterReply(); }
    expect(await result).toBe(ACCOUNT_FROZEN_STOP); expect(h.settle).toHaveBeenCalledTimes(1); expect(source.closed).toHaveBeenCalledTimes(1);
    expect(pendingAfterReply()).toEqual([]);
  });

  it("keeps ordinary stop during a failed create as cancellation without a generation failure log", async () => {
    const stop = new AbortController(); const source = inbox(); const creating = gate(); const finish = gate();
    h.create.mockImplementation(async () => { creating.resolve(); await finish.promise; throw new Error("Create response unavailable"); });
    const result = saveToStorageFor({ projectId: "project-one", userId: "actor-one", accountIdentity: { userId: "actor-one", accessVersion: 0 }, waits: source.waits })(LINK, stop.signal).catch((error: unknown) => error);
    await creating.promise; stop.abort(new DOMException("User stopped", "AbortError")); finish.resolve(); await result; await settleAfterReply();
    expect(h.abort).toHaveBeenCalledExactlyOnceWith(KEY); expect(source.closed).toHaveBeenCalledTimes(1);
    expect(h.log.error.mock.calls.map((call) => call[1])).not.toContain("agent_save_failed");
  });

  it("ends the Agent wait promptly while retaining the original inbox wait through registration", async () => {
    const stop = new AbortController(); const source = inbox(); const onAccepted = vi.fn();
    const who = { projectId: "project-one", userId: "actor-one", accountIdentity: { userId: "actor-one", accessVersion: 0 }, waits: source.waits, onAccepted };
    const run = saveToStorageFor(who)(LINK, stop.signal); const result = run.catch((error: unknown) => error);
    await source.entered; stop.abort(ACCOUNT_FROZEN_STOP);
    expect(await result).toBe(ACCOUNT_FROZEN_STOP);
    try {
      expect(h.abort).not.toHaveBeenCalled(); expect(source.closed).not.toHaveBeenCalled();
      expect(onAccepted).toHaveBeenCalledExactlyOnceWith({ uploadId: KEY, deadlineAt: expect.any(Number) });
      expect(pendingAfterReply()).toContainEqual(expect.objectContaining({ task: "accepted_upload", uploadId: KEY }));
    } finally { await source.deliver(); await settleAfterReply(); }
    expect(h.settle).toHaveBeenCalledTimes(1); expect(h.note).toHaveBeenCalledExactlyOnceWith(KEY, REGISTERED.outcome);
    expect(source.closed).toHaveBeenCalledTimes(1); expect(h.abort).not.toHaveBeenCalled();
  });

  it("keeps ordinary stop first as cancellation and does not register its late completion", async () => {
    const stop = new AbortController(); const source = inbox(); const reason = new DOMException("User stopped", "AbortError");
    const result = saveToStorageFor({ projectId: "project-one", userId: "actor-one", accountIdentity: { userId: "actor-one", accessVersion: 0 }, waits: source.waits })(LINK, stop.signal).catch((error: unknown) => error);
    await source.entered; stop.abort(reason); stop.abort(ACCOUNT_FROZEN_STOP);
    expect(await result).toBe(reason); await source.deliver(); await settleAfterReply();
    expect(h.abort).toHaveBeenCalledExactlyOnceWith(KEY); expect(h.settle).not.toHaveBeenCalled(); expect(source.closed).toHaveBeenCalledTimes(1);
  });

  it("does not close an accepted wait when freeze arrives before its first inbox read", async () => {
    const stop = new AbortController(); const source = inbox();
    h.start.mockImplementation(async () => { stop.abort(ACCOUNT_FROZEN_STOP); return { storageKey: KEY, deadlineAt: Date.now() + 70_000 }; });
    const result = saveToStorageFor({ projectId: "project-one", userId: "actor-one", accountIdentity: { userId: "actor-one", accessVersion: 0 }, waits: source.waits })(LINK, stop.signal).catch((error: unknown) => error);
    expect(await result).toBe(ACCOUNT_FROZEN_STOP);
    try { expect(h.abort).not.toHaveBeenCalled(); expect(source.closed).not.toHaveBeenCalled(); }
    finally { await source.deliver(); await settleAfterReply(); }
    expect(h.settle).toHaveBeenCalledTimes(1); expect(source.closed).toHaveBeenCalledTimes(1);
  });

  it("detaches Agent waiting during an already started registration and closes only after that registration ends", async () => {
    const stop = new AbortController(); const source = inbox(); const registering = gate(); const finish = gate();
    h.settle.mockImplementation(async () => { registering.resolve(); await finish.promise; return REGISTERED; });
    let ended = false;
    const result = saveToStorageFor({ projectId: "project-one", userId: "actor-one", accountIdentity: { userId: "actor-one", accessVersion: 0 }, waits: source.waits })(LINK, stop.signal).then((value) => { ended = true; return value; }, (error: unknown) => { ended = true; return error; });
    await source.entered; await source.deliver(); await registering.promise; stop.abort(ACCOUNT_FROZEN_STOP);
    try { await vi.waitFor(() => expect(ended).toBe(true)); expect(source.closed).not.toHaveBeenCalled(); expect(h.abort).not.toHaveBeenCalled(); }
    finally { finish.resolve(); await settleAfterReply(); }
    expect(await result).toBe(ACCOUNT_FROZEN_STOP); expect(source.closed).toHaveBeenCalledTimes(1); expect(h.note).toHaveBeenCalledTimes(1);
  });

  it("reports a detached registration failure with the original key and raw cause", async () => {
    const stop = new AbortController(); const source = inbox(); const failure = new Error("Registration database unavailable");
    h.settle.mockRejectedValue(failure);
    const result = saveToStorageFor({ projectId: "project-one", userId: "actor-one", accountIdentity: { userId: "actor-one", accessVersion: 0 }, waits: source.waits })(LINK, stop.signal).catch((error: unknown) => error);
    await source.entered; stop.abort(ACCOUNT_FROZEN_STOP); expect(await result).toBe(ACCOUNT_FROZEN_STOP);
    await source.deliver(); await settleAfterReply();
    expect(h.log.error).toHaveBeenCalledWith(expect.objectContaining({ err: failure, storageKey: KEY }), "agent_save_failed");
    expect(source.closed).toHaveBeenCalledTimes(1); expect(h.abort).toHaveBeenCalledExactlyOnceWith(KEY);
  });

  it("uses the original final checks and deadline after Agent detachment", async () => {
    vi.useFakeTimers(); vi.setSystemTime(Date.parse("2026-11-30T00:00:00Z"));
    const stop = new AbortController(); const source = inbox();
    const result = saveToStorageFor({ projectId: "project-one", userId: "actor-one", accountIdentity: { userId: "actor-one", accessVersion: 0 }, waits: source.waits })(LINK, stop.signal).catch((error: unknown) => error);
    await source.entered; stop.abort(ACCOUNT_FROZEN_STOP); expect(await result).toBe(ACCOUNT_FROZEN_STOP);
    try { expect(h.abort).not.toHaveBeenCalled(); }
    finally { await vi.advanceTimersByTimeAsync(70_000); await settleAfterReply(); }
    expect(h.read).toHaveBeenCalled(); expect(h.abort).toHaveBeenCalledExactlyOnceWith(KEY); expect(source.closed).toHaveBeenCalledTimes(1);
    expect(h.log.error).toHaveBeenCalledWith(expect.objectContaining({ storageKey: KEY, err: expect.any(Error) }), "agent_save_failed");
  });

  it("preserves a completed result when freeze arrives after the call returned", async () => {
    const stop = new AbortController(); const source = inbox();
    const result = saveToStorageFor({ projectId: "project-one", userId: "actor-one", accountIdentity: { userId: "actor-one", accessVersion: 0 }, waits: source.waits })(LINK, stop.signal);
    await source.entered; await source.deliver();
    expect(await result).toEqual({ url: REGISTERED.outcome.fileUrl, mimeType: "image/png", width: 40, height: 30 });
    stop.abort(ACCOUNT_FROZEN_STOP); await source.deliver(); await settleAfterReply();
    expect(h.abort).not.toHaveBeenCalled(); expect(h.settle).toHaveBeenCalledTimes(1); expect(source.closed).toHaveBeenCalledTimes(1);
    expect(pendingAfterReply()).toEqual([]);
  });
});
