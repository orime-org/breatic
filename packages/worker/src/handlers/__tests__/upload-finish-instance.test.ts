// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The upload-finish job under breatic#1532 (design 4.4, 4.6, F9).
 *
 * The job asks the ingest Worker to create the up_ instance and goes to sleep
 * until its final check, holding no slot and no connection; the completion
 * message is registered by the pull loop, not by the job. Creating the
 * instance is idempotent (10405 counts as created); a 400 or 409 for parts or
 * receipts that do not match settles the grant under its reason, and a
 * creation that fails for any other reason (429, a transient error) voids it
 * at once, the transport having sent it three times. When the job wakes it ends at once if the grant is
 * already registered or voided; otherwise it reads the instance: complete is
 * settled from its `output`, running is checked again after `poll_interval`,
 * errored is restarted from `announce`, a missing instance before the
 * deadline is created again under the same id, and at the deadline the grant
 * is voided, with an error-level log when the instance is missing then. A
 * status read or a restart that fails voids the grant at once.
 */

import { createHash } from "node:crypto";
import { DelayedError, type Job } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as sharedModule from "@breatic/shared";

const KEY = "image/2026-11-19/1_00000000-0000-4000-8000-000000000001.png";
const BASE = "https://ingest.example";
const SECRET = "secret";
const TOKEN = "lock-token";
const NOW = 1_800_000_000_000;
const DEADLINE = NOW + 7_200_000;
const LEAD = 60_000;
const FINAL_CHECK = DEADLINE - LEAD;
const POLL = 3_000;

const h = vi.hoisted(() => ({
  settleMeasuredUpload: vi.fn(),
  findGrantByKey: vi.fn(),
  uploadDeadlineByKey: vi.fn(),
  startUploadFinishAtIngest: vi.fn(),
  readWorkflowInstanceAtIngest: vi.fn(),
  restartWorkflowInstanceAtIngest: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@breatic/core", () => ({
  logger: { info: h.info, warn: h.warn, error: h.error, debug: vi.fn() },
  env: { INGEST_BASE_URL: "https://ingest.example", INGEST_SHARED_SECRET: "secret" },
  getWorkerConfig: () => ({ poll_interval: 3_000, job_attempts: 3 }),
  getNodeTaskConfig: () => ({
    default_budget_ms: 7_200_000,
    final_check_lead_ms: 60_000,
    cost_wait_grace_ms: 120_000,
    cost_wait_delay_ms: 30_000,
    cost_wait_attempts: 6,
  }),
}));
vi.mock("@breatic/domain", async () => ({
  // The real wake-up time, driven by the config mock above.
  ...(await import("@domain/agent/completion-waits.js")),
  // The real mapping, so a message reaches registration as production reads it.
  measuredFromMessage: (await import("@domain/asset/measured-message.js")).measuredFromMessage,
  uploadFinishService: { settleMeasuredUpload: h.settleMeasuredUpload },
  settleMeasuredUpload: h.settleMeasuredUpload,
  uploadGrantRepo: { findGrantByKey: h.findGrantByKey },
  uploadDeadlineByKey: h.uploadDeadlineByKey,
  INGEST_SIDE_EFFECT_EVENTS: {},
}));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof sharedModule>()),
  startUploadFinishAtIngest: h.startUploadFinishAtIngest,
  readWorkflowInstanceAtIngest: h.readWorkflowInstanceAtIngest,
  restartWorkflowInstanceAtIngest: h.restartWorkflowInstanceAtIngest,
}));

const { runUploadFinish } = await import("@worker/handlers/upload-finish.js");
const { UploadHttpError } = await import("@breatic/shared");

const UP_ID = `up_${createHash("sha256").update(KEY, "utf8").digest("hex").slice(0, 40)}`;

const REPORT = {
  storageKey: KEY,
  sha256: "a".repeat(64),
  sizeBytes: 1_000,
  contentType: "image/png",
};

/** REPORT as the message schema reads it, which is what registration is handed: what it lacks reads as none. */
const PARSED_REPORT = { ...REPORT, width: null, height: null, durationSeconds: null, cover: null, upright: null };

/** What the instance is handed besides the request and the deadline. */
const RUN = {
  coverKey: KEY.replace(/\.png$/, "_cover.png"),
  limits: { uprightJpegQuality: 85, uprightMaxBytes: 2_147_483_648 },
  retentionMs: 3_600_000,
  deferMediaRead: false,
};

const DATA = {
  storageKey: KEY,
  uploadId: "upload-1",
  token: "session-token",
  parts: [{ partNumber: 1, etag: "etag-1" }],
  deadlineAt: DEADLINE,
  run: RUN,
};

/** A queued finish with its own lock. */
interface FakeJob {
  data: typeof DATA;
  id: string;
  moveToDelayed: ReturnType<typeof vi.fn>;
}

/**
 * The job BullMQ hands the handler.
 * @returns The job.
 */
function job(): FakeJob {
  return { data: DATA, id: KEY, moveToDelayed: vi.fn(async () => undefined) };
}

/**
 * Run the handler at one moment.
 * @param at - The clock.
 * @param queued - The job.
 * @returns What the run settled to.
 */
async function runAt(at: number, queued: FakeJob): Promise<PromiseSettledResult<void>> {
  vi.setSystemTime(at);
  const [settled] = await Promise.allSettled([runUploadFinish(queued as unknown as Job<typeof DATA>, TOKEN)]);
  return settled;
}

/**
 * A grant row.
 * @param over - Fields to change.
 * @returns The grant.
 */
function grant(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { storageKey: KEY, consumedAt: null, voidedAt: null, assetSource: null, ...over };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  h.settleMeasuredUpload.mockReset().mockResolvedValue({ outcome: { status: "registered" } });
  h.findGrantByKey.mockReset().mockResolvedValue(grant());
  h.uploadDeadlineByKey.mockReset().mockResolvedValue(DEADLINE);
  h.startUploadFinishAtIngest.mockReset().mockResolvedValue(undefined);
  h.readWorkflowInstanceAtIngest.mockReset();
  h.restartWorkflowInstanceAtIngest.mockReset().mockResolvedValue(undefined);
  h.info.mockReset();
  h.warn.mockReset();
  h.error.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the first pickup", () => {
  it("asks the ingest Worker to create the up_ instance, then sleeps until the final check", async () => {
    const queued = job();

    const settled = await runAt(NOW, queued);

    expect(h.startUploadFinishAtIngest).toHaveBeenCalledOnce();
    const [base, request, secret] = h.startUploadFinishAtIngest.mock.calls[0]!;
    expect(base).toBe(BASE);
    expect(request).toEqual(expect.objectContaining({ uploadId: "upload-1", token: "session-token", parts: DATA.parts }));
    expect(secret).toBe(SECRET);
    expect(queued.moveToDelayed).toHaveBeenCalledExactlyOnceWith(FINAL_CHECK, TOKEN);
    expect(settled.status === "rejected" && settled.reason).toBeInstanceOf(DelayedError);
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
    expect(h.readWorkflowInstanceAtIngest).not.toHaveBeenCalled();
  });

  it.each([
    ["rate limited", () => new UploadHttpError(429, null)],
    ["a transient error", () => new TypeError("fetch failed")],
  ])("voids the grant at once when creating is %s, creating once", async (_label, make) => {
    h.startUploadFinishAtIngest.mockRejectedValue(make());
    const queued = job();

    const settled = await runAt(NOW, queued);

    expect(settled.status).toBe("fulfilled");
    expect(h.startUploadFinishAtIngest).toHaveBeenCalledOnce();
    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, status: "failed", reason: expect.any(String) });
    expect(queued.moveToDelayed).not.toHaveBeenCalled();
  });

  it.each([400, 409])("voids the grant when the Worker answers %i for parts or receipts that do not match", async (status) => {
    h.startUploadFinishAtIngest.mockRejectedValue(new UploadHttpError(status, "assemble_failed"));
    const queued = job();

    const settled = await runAt(NOW, queued);

    expect(settled.status).toBe("fulfilled");
    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({
      storageKey: KEY,
      status: "refused",
      reason: expect.any(String),
    });
    expect(queued.moveToDelayed).not.toHaveBeenCalled();
  });
});

describe("a pickup at the final check", () => {
  it.each([
    ["registered", { consumedAt: new Date() }],
    ["voided", { voidedAt: new Date() }],
  ])("ends at once for a grant already %s", async (_label, over) => {
    h.findGrantByKey.mockResolvedValue(grant(over));
    const queued = job();

    const settled = await runAt(FINAL_CHECK, queued);

    expect(settled.status).toBe("fulfilled");
    expect(h.startUploadFinishAtIngest).not.toHaveBeenCalled();
    expect(h.readWorkflowInstanceAtIngest).not.toHaveBeenCalled();
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
    expect(queued.moveToDelayed).not.toHaveBeenCalled();
  });

  it("settles a complete instance from its output", async () => {
    h.readWorkflowInstanceAtIngest.mockResolvedValue({
      found: true,
      status: "complete",
      output: { kind: "upload_finished", objectId: KEY, source: UP_ID, status: "done", report: REPORT },
    });
    const queued = job();

    const settled = await runAt(FINAL_CHECK, queued);

    expect(h.readWorkflowInstanceAtIngest).toHaveBeenCalledWith(BASE, SECRET, UP_ID);
    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, status: "done", report: PARSED_REPORT });
    expect(settled.status).toBe("fulfilled");
    expect(queued.moveToDelayed).not.toHaveBeenCalled();
  });

  it("voids the grant under the reason of a refused output", async () => {
    h.readWorkflowInstanceAtIngest.mockResolvedValue({
      found: true,
      status: "complete",
      output: { kind: "upload_finished", objectId: KEY, source: UP_ID, status: "refused", reason: "too_large" },
    });

    await runAt(FINAL_CHECK, job());

    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, status: "refused", reason: "too_large" });
  });

  it("checks again after poll_interval while the instance runs", async () => {
    h.readWorkflowInstanceAtIngest.mockResolvedValue({ found: true, status: "running" });
    const queued = job();

    const settled = await runAt(FINAL_CHECK, queued);

    expect(queued.moveToDelayed).toHaveBeenCalledExactlyOnceWith(FINAL_CHECK + POLL, TOKEN);
    expect(settled.status === "rejected" && settled.reason).toBeInstanceOf(DelayedError);
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
  });

  it("restarts an errored instance and keeps the grant open", async () => {
    h.readWorkflowInstanceAtIngest.mockResolvedValue({ found: true, status: "errored" });
    const queued = job();

    await runAt(FINAL_CHECK, queued);

    expect(h.restartWorkflowInstanceAtIngest).toHaveBeenCalledExactlyOnceWith(BASE, SECRET, UP_ID);
    expect(queued.moveToDelayed).toHaveBeenCalledExactlyOnceWith(FINAL_CHECK + POLL, TOKEN);
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
  });

  it("creates the instance again under the same id when it is missing before the deadline", async () => {
    h.readWorkflowInstanceAtIngest.mockResolvedValue({ found: false });
    const queued = job();

    await runAt(FINAL_CHECK, queued);

    expect(h.startUploadFinishAtIngest).toHaveBeenCalledOnce();
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
    expect(h.error).not.toHaveBeenCalled();
    expect(queued.moveToDelayed).toHaveBeenCalledOnce();
  });

  it("voids the grant at once when the status read fails, reading once", async () => {
    h.readWorkflowInstanceAtIngest.mockRejectedValue(new UploadHttpError(503, null));
    const queued = job();

    const settled = await runAt(FINAL_CHECK, queued);

    expect(settled.status).toBe("fulfilled");
    expect(h.readWorkflowInstanceAtIngest).toHaveBeenCalledOnce();
    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, status: "failed", reason: expect.any(String) });
    expect(queued.moveToDelayed).not.toHaveBeenCalled();
  });

  it("voids the grant at once when restarting an errored instance fails", async () => {
    h.readWorkflowInstanceAtIngest.mockResolvedValue({ found: true, status: "errored" });
    h.restartWorkflowInstanceAtIngest.mockRejectedValue(new UploadHttpError(503, null));
    const queued = job();

    const settled = await runAt(FINAL_CHECK, queued);

    expect(settled.status).toBe("fulfilled");
    expect(h.restartWorkflowInstanceAtIngest).toHaveBeenCalledOnce();
    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, status: "failed", reason: expect.any(String) });
    expect(queued.moveToDelayed).not.toHaveBeenCalled();
  });
});

describe("a pickup at the deadline", () => {
  it("voids the grant when the instance is still running", async () => {
    h.readWorkflowInstanceAtIngest.mockResolvedValue({ found: true, status: "running" });
    const queued = job();

    const settled = await runAt(DEADLINE, queued);

    expect(settled.status).toBe("fulfilled");
    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({
      storageKey: KEY,
      status: "failed",
      reason: expect.any(String),
    });
    expect(queued.moveToDelayed).not.toHaveBeenCalled();
  });

  it("voids the grant and logs an error when the instance is missing", async () => {
    h.readWorkflowInstanceAtIngest.mockResolvedValue({ found: false });
    const queued = job();

    await runAt(DEADLINE, queued);

    expect(h.startUploadFinishAtIngest).not.toHaveBeenCalled();
    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({
      storageKey: KEY,
      status: "failed",
      reason: expect.any(String),
    });
    expect(h.error).toHaveBeenCalledOnce();
  });
});
