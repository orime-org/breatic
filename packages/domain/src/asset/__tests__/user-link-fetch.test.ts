// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent's save of a link, as domain starts and stops it (inner#2072 design 4.6
 * ft_, 4.8 "带密钥路由", 5.7 F6 "用户停止" and "截止"; acceptance 4).
 *
 * `startUserLinkFetch` opens the link's grant the way the in-request transfer
 * did (attributed to the agent, type taken from the source, a two-hour
 * deadline) and asks the ingest Worker, with the shared secret, to create the
 * ft_ instance carrying the turn's waiter. It holds no call open for the fetch.
 *
 * `abortUserLinkFetch` is what a stop does: first void the grant as aborted
 * (so any message that arrives later is refused by registration), then
 * terminate ft_ (`ft_` + the first 40 hex of SHA-256 over the storage key). A
 * failed terminate leaves the voided grant deciding the outcome, and rejects
 * with its error: the callers log it (`remote_work_stop_failed`,
 * `agent_save_abort_failed`), and a failure swallowed here never reaches them.
 */

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as sharedModule from "@breatic/shared";
import type * as coreModule from "@breatic/core";

const h = vi.hoisted(() => ({
  issueUploadGrant: vi.fn(),
  signUploadTicket: vi.fn(),
  startFetchAtIngest: vi.fn(),
  terminateWorkflowInstanceAtIngest: vi.fn(),
  applyIngestReport: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  env: { INGEST_SHARED_SECRET: "secret", INGEST_BASE_URL: "https://ingest.example" },
  withActorAdmission: async (_userId: string, run: () => Promise<unknown>) => run(),
  budgetDeadlineFrom: (startedAt: number) => startedAt + 7_200_000,
  getStorageConfig: () => ({
    ingest: { part_size_bytes: 8 * 1024 * 1024, ticket_expires_seconds: 900, upright_jpeg_quality: 85 },
    upload: { max_upload_bytes: 2 * 1024 * 1024 * 1024, client_max_attempts: 3, client_retry_base_delay_ms: 500, upload_idle_timeout_seconds: 45 },
  }),
}));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof sharedModule>()),
  signUploadTicket: h.signUploadTicket,
  startFetchAtIngest: h.startFetchAtIngest,
  terminateWorkflowInstanceAtIngest: h.terminateWorkflowInstanceAtIngest,
}));
vi.mock("@domain/asset/upload-grant.service.js", () => ({ issueUploadGrant: h.issueUploadGrant }));
vi.mock("@domain/asset/ingest-report.service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyIngestReport: h.applyIngestReport,
}));

const { startUserLinkFetch, abortUserLinkFetch } = await import("@domain/asset/backend-upload.service.js");

const KEY = "url/2026-11-19/1_uuid.jpg";
const LINK = "https://imgs.example/cat.jpg";
const WAITER = { inbox: "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f", key: "turn-1:save-1" };
const FT_ID = `ft_${createHash("sha256").update(KEY, "utf8").digest("hex").slice(0, 40)}`;

beforeEach(() => {
  vi.clearAllMocks();
  h.issueUploadGrant.mockResolvedValue({ key: KEY, studioId: "s1" });
  h.signUploadTicket.mockResolvedValue("signed-ticket");
  h.startFetchAtIngest.mockResolvedValue(undefined);
  h.terminateWorkflowInstanceAtIngest.mockResolvedValue(undefined);
  h.applyIngestReport.mockResolvedValue({ status: "voided" });
});

describe("startUserLinkFetch", () => {
  it("opens the agent's link grant with the type taken from the source and a two-hour deadline", async () => {
    const before = Date.now();

    const started = await startUserLinkFetch(LINK, { projectId: "p1", actingUserId: "u1", accountIdentity: { userId: "u1", accessVersion: 0 } }, WAITER);

    expect(h.issueUploadGrant).toHaveBeenCalledTimes(1);
    expect(h.issueUploadGrant.mock.calls[0]?.[0]).toMatchObject({
      projectId: "p1",
      actingUserId: "u1",
      taskType: "url",
      context: expect.objectContaining({ assetSource: "agent" }),
    });
    expect(started.storageKey).toBe(KEY);
    expect(started.deadlineAt).toBeGreaterThanOrEqual(before + 7_200_000);
    expect(started.deadlineAt).toBeLessThanOrEqual(Date.now() + 7_200_000);
  });

  it("creates ft_ through the keyed route with the link, the storage key and the turn's waiter", async () => {
    await startUserLinkFetch(LINK, { projectId: "p1", actingUserId: "u1", accountIdentity: { userId: "u1", accessVersion: 0 } }, WAITER);

    expect(h.startFetchAtIngest).toHaveBeenCalledTimes(1);
    const [base, secret, request] = h.startFetchAtIngest.mock.calls[0] as [string, string, Record<string, unknown>];
    expect(base).toBe("https://ingest.example");
    expect(secret).toBe("secret");
    expect(request).toMatchObject({ storageKey: KEY, url: LINK, waiter: WAITER });
  });
});

describe("abortUserLinkFetch", () => {
  it("voids the grant as aborted before terminating ft_ by its derived id", async () => {
    await abortUserLinkFetch(KEY);

    expect(h.applyIngestReport).toHaveBeenCalledWith(expect.objectContaining({ storageKey: KEY, outcome: "aborted" }));
    expect(h.terminateWorkflowInstanceAtIngest).toHaveBeenCalledWith("https://ingest.example", "secret", FT_ID);
    expect(h.applyIngestReport.mock.invocationCallOrder[0]).toBeLessThan(h.terminateWorkflowInstanceAtIngest.mock.invocationCallOrder[0] ?? 0);
  });

  it("rejects with the terminate's error when terminating ft_ fails, after voiding the grant, so its caller logs it", async () => {
    const failed = new Error("ingest answered 503");
    h.terminateWorkflowInstanceAtIngest.mockRejectedValue(failed);

    await expect(abortUserLinkFetch(KEY)).rejects.toBe(failed);

    expect(h.applyIngestReport).toHaveBeenCalledTimes(1);
  });

  it("leaves ft_ alone when the grant was already registered", async () => {
    h.applyIngestReport.mockResolvedValue({ status: "already_registered", assetId: "a1", fileUrl: "u", kind: "image", coverUrl: null, ownRow: true });

    await abortUserLinkFetch(KEY);

    expect(h.applyIngestReport).toHaveBeenCalledTimes(1);
    expect(h.terminateWorkflowInstanceAtIngest).not.toHaveBeenCalled();
  });
});
