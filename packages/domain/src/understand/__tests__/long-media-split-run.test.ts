// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * An oversized segment is split and the job runs again on the stopped
 * message (#1532 design 4.5 "长媒体超大分段", 5.12 F11; acceptance 13, 14).
 *
 * A split plan sent while the job is running moves the long-media object to
 * `planning` and stops its container; the container stopping writes a
 * `stopped` message to the job's waiter, and the round that message wakes
 * posts `/run`. So the round that submitted the plan does not post `/run`
 * while the plan answer says the container is still running
 * (`containerRunning: true`); when the answer says it is not running
 * (`needNode` had nothing to stop, so no `stopped` message will come), the
 * same round posts `/run` at once. Both the Agent turn and the canvas task
 * advance through `advanceLongMediaSegmentation`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import type * as SharedModule from "@breatic/shared";
import type * as AssetServiceModule from "@domain/asset/asset.service.js";
import type * as GrantRepoModule from "@domain/asset/upload-grant.repo.js";

const h = vi.hoisted(() => ({
  issueGrant: vi.fn(),
  voidGrant: vi.fn(),
  resolveOwnerStudioId: vi.fn(),
  storageKey: vi.fn(),
  getStorageAdapter: vi.fn(),
  httpRequest: vi.fn(),
  applyIngestReport: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof CoreModule>();
  return {
    ...actual,
    env: { INGEST_BASE_URL: "https://ingest.example", INGEST_SHARED_SECRET: "test-secret" },
    getStorageAdapter: h.getStorageAdapter,
    storageKey: h.storageKey,
  };
});
vi.mock("@breatic/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof SharedModule>();
  return { ...actual, httpRequest: h.httpRequest };
});
vi.mock("@domain/asset/upload-grant.repo.js", async (importOriginal) => ({
  ...await importOriginal<typeof GrantRepoModule>(),
  issueGrant: h.issueGrant,
  voidGrant: h.voidGrant,
}));
vi.mock("@domain/asset/asset.service.js", async (importOriginal) => ({
  ...await importOriginal<typeof AssetServiceModule>(),
  resolveOwnerStudioId: h.resolveOwnerStudioId,
}));
vi.mock("@domain/asset/ingest-report.service.js", () => ({ applyIngestReport: h.applyIngestReport }));

const { advanceLongMediaSegmentation } = await import("@domain/understand/long-media-segmentation.js");

const DESCRIPTOR = { inputKind: "source_file", mediaKind: "audio" } as const;
const WAITER = { inbox: "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f", key: "turn-1:understand" };

/** What the fake long-media object is doing between rounds. */
interface FakeJob {
  phase: "running" | "planning";
  split: boolean;
  containerRunningAfterPlan: boolean;
}

/** Every request the round made, as "METHOD /suffix". */
let requests: string[];

/**
 * A segment snapshot as the Worker reports it.
 * @param id - The segment id.
 * @param status - Its status.
 * @param startUs - Core start.
 * @param endUs - Core end.
 * @returns The snapshot.
 */
function segment(id: string, status: string, startUs: string, endUs: string): Record<string, unknown> {
  return {
    id,
    mediaInputId: "source-file-0",
    descriptor: DESCRIPTOR,
    core: { startUs, endUs },
    decode: { startUs, endUs },
    grantId: `grant-${id}`,
    storageKey: `audio/${id}.mp3`,
    measured: null,
    status,
    version: 1,
  };
}

/**
 * Answer the long-media routes from the fake job's state.
 * @param job - The fake job.
 */
function fakeIngest(job: FakeJob): void {
  h.httpRequest.mockImplementation(async (url: string, init: RequestInit) => {
    const suffix = url.replace(/^https:\/\/ingest\.example\/long-media\/jobs\/?[^/]*/, "") || "/";
    const method = init.method ?? "GET";
    requests.push(`${method} ${suffix}`);
    if (method === "POST" && suffix === "/") {
      return Response.json({
        jobId: "understand_operation-1_0",
        operationId: "operation-1",
        sourceIndex: 0,
        phase: job.phase,
        version: 1,
        deadlineAt: Date.now() + 600_000,
        terminalIntent: null,
      }, { status: 201 });
    }
    if (suffix === "/probe") {
      return Response.json({
        version: 1,
        sourceFingerprint: "a".repeat(64),
        selectedVideoStreamIndex: null,
        streams: [{ index: 0, kind: "audio", startUs: "0", endUs: "20000000" }],
        mediaInputs: [{ mediaInputId: "source-file-0", descriptor: DESCRIPTOR, sourceRange: { startUs: "0", endUs: "20000000" } }],
      });
    }
    if (suffix === "/segments") {
      return Response.json(job.split
        ? [
          segment("parent", "superseded", "0", "20000000"),
          segment("child-a", "planned", "0", "10000000"),
          segment("child-b", "planned", "10000000", "20000000"),
        ]
        : [segment("parent", "oversize", "0", "20000000")]);
    }
    if (method === "PUT" && suffix === "/plan") {
      job.split = true;
      job.phase = "planning";
      return Response.json({ kind: "accepted", version: 2, containerRunning: job.containerRunningAfterPlan });
    }
    if (method === "POST" && suffix === "/run") {
      job.phase = "running";
      return Response.json({ phase: "running" }, { status: 202 });
    }
    return new Response("not found", { status: 404 });
  });
}

/**
 * Run one round of the segmentation as the Agent turn does.
 * @returns Its progress.
 */
async function round(): Promise<unknown> {
  return advanceLongMediaSegmentation({
    source: { key: "audio/source.wav", sha256: "a".repeat(64), sizeBytes: 30_000_000, mimeType: "audio/wav" },
    sourceUrl: "https://assets.example/audio/source.wav",
    actorUserId: "user-1",
    projectId: "project-1",
    operationId: "operation-1",
    deadlineAt: Date.now() + 600_000,
    maxSourceBytes: 20_000_000,
    waiter: WAITER,
  } as Parameters<typeof advanceLongMediaSegmentation>[0]);
}

/**
 * How many `/run` posts were made.
 * @returns The count.
 */
function runPosts(): number {
  return requests.filter((request) => request === "POST /run").length;
}

beforeEach(() => {
  vi.clearAllMocks();
  requests = [];
  h.resolveOwnerStudioId.mockResolvedValue("studio-owner");
  h.storageKey.mockImplementation(({ taskType, ext }: { taskType: string; ext: string }) => `${taskType}/segment-${String(h.storageKey.mock.calls.length - 1)}${ext}`);
  h.issueGrant.mockImplementation(async ({ storageKey }: { storageKey: string }) => ({ id: `ledger:${storageKey}` }));
  h.voidGrant.mockResolvedValue(true);
  h.getStorageAdapter.mockResolvedValue({ keyFromUrl: () => "audio/source.wav" });
});

describe("advanceLongMediaSegmentation with an oversized segment", () => {
  it("submits the split plan and holds /run while the container stops, then posts /run on the round after the stopped message", async () => {
    const job: FakeJob = { phase: "running", split: false, containerRunningAfterPlan: true };
    fakeIngest(job);

    const submitting = await round();

    expect(requests).toContain("PUT /plan");
    expect(submitting).toEqual({ kind: "pending" });
    expect(runPosts()).toBe(0);

    // The container stopped and its `stopped` message woke the turn.
    requests = [];
    const woken = await round();

    expect(requests).not.toContain("PUT /plan");
    expect(runPosts()).toBe(1);
    expect(woken).toEqual({ kind: "pending" });
  });

  it("posts /run in the submitting round exactly when the plan answer says the container is not running", async () => {
    const stopped: FakeJob = { phase: "running", split: false, containerRunningAfterPlan: false };
    fakeIngest(stopped);
    await round();
    const putAt = requests.indexOf("PUT /plan");
    expect(putAt).toBeGreaterThanOrEqual(0);
    expect(requests.slice(putAt + 1)).toContain("POST /run");

    requests = [];
    const running: FakeJob = { phase: "running", split: false, containerRunningAfterPlan: true };
    fakeIngest(running);
    await round();
    expect(requests).toContain("PUT /plan");
    expect(runPosts()).toBe(0);
  });
});
