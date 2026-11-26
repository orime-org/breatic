// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The url-ingest job under breatic#1532 (design 4.4, 4.6, F9).
 *
 * The job has the ingest Worker create the ft_ instance that fetches the
 * address and sleeps until its final check instead of holding a long call;
 * the fetch-finished message is registered by the pull loop. A job that wakes
 * to a grant already registered or voided ends at once, and one that finds
 * the instance complete settles it from its `output`.
 */

import { createHash } from "node:crypto";
import { DelayedError, type Job } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as sharedModule from "@breatic/shared";

const KEY = "image/2026-11-19/1_00000000-0000-4000-8000-000000000001.png";
const URL_IN = "https://example.com/picture.png";
const TOKEN = "lock-token";
const NOW = 1_800_000_000_000;
const DEADLINE = NOW + 7_200_000;
const FINAL_CHECK = DEADLINE - 60_000;

const h = vi.hoisted(() => ({
  settleMeasuredUpload: vi.fn(),
  findGrantByKey: vi.fn(),
  startFetchAtIngest: vi.fn(),
  readWorkflowInstanceAtIngest: vi.fn(),
}));

vi.mock("@breatic/core", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  env: { INGEST_BASE_URL: "https://ingest.example", INGEST_SHARED_SECRET: "secret" },
  getWorkerConfig: () => ({ poll_interval: 3_000, job_attempts: 3 }),
  getNodeTaskConfig: () => ({
    default_budget_ms: 7_200_000,
    final_check_lead_ms: 60_000,
    cost_wait_delay_ms: 30_000,
    cost_wait_attempts: 6,
  }),
  getStorageConfig: () => ({
    upload: { max_upload_bytes: 2_147_483_648 },
    ingest: { ticket_expires_seconds: 7_200 },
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
  uploadDeadlineByKey: vi.fn(async () => DEADLINE),
  uploadTicketService: { signTicketFor: vi.fn(async () => ({ ticket: "signed-ticket", uploadId: "upload-1" })) },
  TYPE_UNKNOWN: "application/octet-stream",
  urlIngestFailureLevel: () => "info",
  INGEST_SIDE_EFFECT_EVENTS: {},
}));
vi.mock("@worker/handlers/abort-ingest.js", () => ({ abortIngest: vi.fn() }));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof sharedModule>()),
  startFetchAtIngest: h.startFetchAtIngest,
  readWorkflowInstanceAtIngest: h.readWorkflowInstanceAtIngest,
}));

const { runUrlIngest } = await import("@worker/handlers/url-ingest.js");

const FT_ID = `ft_${createHash("sha256").update(KEY, "utf8").digest("hex").slice(0, 40)}`;

/** What the instance is handed besides the request and the deadline. */
const RUN = {
  coverKey: KEY.replace(/\.png$/, "_cover.png"),
  limits: { uprightJpegQuality: 85, uprightMaxBytes: 2_147_483_648 },
  retentionMs: 3_600_000,
  budgetMs: 7_200_000,
};

const DATA = {
  storageKey: KEY,
  studioId: "studio-1",
  url: URL_IN,
  userId: "user-1",
  projectId: "project-1",
  spaceId: "space-1",
  nodeId: "node-1",
  run: RUN,
};

/**
 * The job BullMQ hands the handler.
 * @returns The job.
 */
function job(): { data: typeof DATA; id: string; moveToDelayed: ReturnType<typeof vi.fn> } {
  return { data: DATA, id: KEY, moveToDelayed: vi.fn(async () => undefined) };
}

/**
 * Run the handler at one moment.
 * @param at - The clock.
 * @param queued - The job.
 * @returns What the run settled to.
 */
async function runAt(at: number, queued: ReturnType<typeof job>): Promise<PromiseSettledResult<void>> {
  vi.setSystemTime(at);
  const [settled] = await Promise.allSettled([runUrlIngest(queued as unknown as Job<typeof DATA>, TOKEN)]);
  return settled;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  h.settleMeasuredUpload.mockReset().mockResolvedValue({ outcome: { status: "registered" } });
  h.findGrantByKey.mockReset().mockResolvedValue({ storageKey: KEY, consumedAt: null, voidedAt: null });
  h.startFetchAtIngest.mockReset().mockResolvedValue(undefined);
  h.readWorkflowInstanceAtIngest.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the url-ingest job", () => {
  it("has the ingest Worker create the ft_ instance and sleeps until the final check without a long call", async () => {
    const queued = job();

    const settled = await runAt(NOW, queued);

    expect(h.startFetchAtIngest).toHaveBeenCalledOnce();
    const [base, secret, request] = h.startFetchAtIngest.mock.calls[0]!;
    expect(base).toBe("https://ingest.example");
    expect(secret).toBe("secret");
    expect(request).toEqual(expect.objectContaining({ storageKey: KEY, url: URL_IN }));
    expect(queued.moveToDelayed).toHaveBeenCalledExactlyOnceWith(FINAL_CHECK, TOKEN);
    expect(settled.status === "rejected" && settled.reason).toBeInstanceOf(DelayedError);
  });

  it("ends at once when it wakes to a grant the pull loop already registered", async () => {
    h.findGrantByKey.mockResolvedValue({ storageKey: KEY, consumedAt: new Date(), voidedAt: null });
    const queued = job();

    const settled = await runAt(FINAL_CHECK, queued);

    expect(settled.status).toBe("fulfilled");
    expect(h.startFetchAtIngest).not.toHaveBeenCalled();
    expect(h.readWorkflowInstanceAtIngest).not.toHaveBeenCalled();
    expect(queued.moveToDelayed).not.toHaveBeenCalled();
  });

  it("settles a complete ft_ instance from its output at the final check", async () => {
    const report = { storageKey: KEY, sha256: "b".repeat(64), sizeBytes: 50, contentType: "image/png" };
    h.readWorkflowInstanceAtIngest.mockResolvedValue({
      found: true,
      status: "complete",
      output: { kind: "fetch_finished", objectId: KEY, source: FT_ID, status: "done", report },
    });

    const settled = await runAt(FINAL_CHECK, job());

    expect(h.readWorkflowInstanceAtIngest).toHaveBeenCalledWith("https://ingest.example", "secret", FT_ID);
    // Registration is handed the report as the message schema reads it: what it lacks reads as none.
    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({
      storageKey: KEY,
      status: "done",
      report: { ...report, width: null, height: null, durationSeconds: null, cover: null, upright: null },
      fromLink: true,
    });
    expect(settled.status).toBe("fulfilled");
  });

  it("voids an errored ft_ instance's grant at the final check, restarting nothing", async () => {
    h.readWorkflowInstanceAtIngest.mockResolvedValue({ found: true, status: "errored" });
    const queued = job();

    const settled = await runAt(FINAL_CHECK, queued);

    expect(settled.status).toBe("fulfilled");
    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, status: "failed", reason: expect.any(String) });
    expect(queued.moveToDelayed).not.toHaveBeenCalled();
  });
});
