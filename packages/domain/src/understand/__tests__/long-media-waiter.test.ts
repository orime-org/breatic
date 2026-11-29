// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A long-media job is submitted with its waiter (inner#2072 design 4.2, 4.5, acceptance items 13 and 13b).
 *
 * The waiter, `{ queue, jobId }` for a canvas task or `{ inbox, key }` for an Agent turn, travels as its own field
 * beside the digested request: the request digest (`computeLongMediaJobRequestDigest`) covers the job itself and not
 * who waits on it, so a later round from another pickup submits the same job. The submit also carries
 * `completion_retention_ms` beside the request, so the job's messages expire in the outbox like every other source's
 * when nobody acknowledges them (design 4.1).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import type * as SharedModule from "@breatic/shared";

/** How long the ingest Worker keeps a completion message nobody acknowledged. */
const RETENTION = 604_800_000;

const h = vi.hoisted(() => ({ httpRequest: vi.fn(), getStorageAdapter: vi.fn() }));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  env: { INGEST_BASE_URL: "https://ingest.example", INGEST_SHARED_SECRET: "test-secret" },
  getStorageAdapter: h.getStorageAdapter,
  getWorkerConfig: () => ({ completion_retention_ms: RETENTION }),
}));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof SharedModule>()),
  httpRequest: h.httpRequest,
}));
vi.mock("@domain/asset/upload-grant.repo.js", () => ({ issueGrant: vi.fn(), voidGrant: vi.fn() }));
vi.mock("@domain/asset/asset.service.js", () => ({ resolveOwnerStudioId: vi.fn() }));
vi.mock("@domain/asset/ingest-report.service.js", () => ({ applyIngestReport: vi.fn() }));

import { computeLongMediaJobRequestDigest } from "@breatic/shared";

const { advanceLongMediaSegmentation } = await import("@domain/understand/long-media-segmentation.js");

const WAITER = { queue: "tasks", jobId: "job-1" };

beforeEach(() => {
  vi.clearAllMocks();
  h.getStorageAdapter.mockResolvedValue({ keyFromUrl: () => "audio/source.wav" });
  h.httpRequest.mockImplementation(async (_url: string, init: RequestInit) => {
    if (init.method === "POST") {
      return new Response(JSON.stringify({
        jobId: "understand_operation-1_0",
        operationId: "operation-1",
        sourceIndex: 0,
        phase: "probing",
        version: 1,
        deadlineAt: Date.now() + 60_000,
        terminalIntent: null,
      }), { status: 201 });
    }
    // The probe has not finished: the round ends pending.
    return new Response("{}", { status: 404 });
  });
});

describe("submitting a long-media job", () => {
  it("sends the waiter beside the request, outside its digest", async () => {
    const progress = await advanceLongMediaSegmentation({
      source: { key: "audio/source.wav", sha256: "a".repeat(64), sizeBytes: 30_000_000, mimeType: "audio/wav" },
      sourceUrl: "https://assets.example/audio/source.wav",
      actorUserId: "user-1",
      projectId: "project-1",
      operationId: "operation-1",
      deadlineAt: Date.now() + 60_000,
      maxSourceBytes: 20_000_000,
      waiter: WAITER,
    });

    expect(progress).toEqual({ kind: "pending" });
    const submit = h.httpRequest.mock.calls.find(([, init]) => (init as RequestInit).method === "POST")!;
    const body = JSON.parse((submit[1] as RequestInit).body as string) as Record<string, unknown>;
    expect(body.waiter).toEqual(WAITER);
    const { waiter: _waiter, retentionMs: _retentionMs, requestDigest, ...payload } = body;
    expect(requestDigest).toBe(await computeLongMediaJobRequestDigest(payload as never));
  });

  it("sends the completion retention beside the request, outside its digest", async () => {
    await advanceLongMediaSegmentation({
      source: { key: "audio/source.wav", sha256: "a".repeat(64), sizeBytes: 30_000_000, mimeType: "audio/wav" },
      sourceUrl: "https://assets.example/audio/source.wav",
      actorUserId: "user-1",
      projectId: "project-1",
      operationId: "operation-1",
      deadlineAt: Date.now() + 60_000,
      maxSourceBytes: 20_000_000,
      waiter: WAITER,
    });

    const submit = h.httpRequest.mock.calls.find(([, init]) => (init as RequestInit).method === "POST")!;
    const body = JSON.parse((submit[1] as RequestInit).body as string) as Record<string, unknown>;
    expect(body.retentionMs).toBe(RETENTION);
  });
});
