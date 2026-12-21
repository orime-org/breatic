// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An oversized segment is split while the long-media job runs (inner#2457).
 *
 * The ingest Worker accepts a split plan in `running`; the halves are planned
 * and the same round posts `/run`, which hands them to the running container.
 * A split the Worker still refuses, a failed segment and a job that ended
 * throw `LongMediaProcessingFailed`, which says which of these it was, so the
 * Agent turn and the canvas task can tell the user the media could not be
 * processed. Every video job freezes the segment length derived from the byte
 * limit. Both the Agent turn and the canvas task advance through
 * `advanceLongMediaSegmentation`.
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

const AUDIO = { inputKind: "source_file", mediaKind: "audio" } as const;
const VIDEO = { inputKind: "source_file", mediaKind: "video" } as const;
const WAITER = { inbox: "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f", key: "turn-1:understand" };

/** What the fake long-media object holds between rounds. */
interface FakeJob {
  phase: string;
  descriptor: typeof AUDIO | typeof VIDEO;
  endUs: string;
  segments: Record<string, unknown>[];
  planAnswer: { status: number; body: Record<string, unknown> };
}

/** Every request the round made, as "METHOD /suffix". */
let requests: string[];
/** Every request body the round sent, by "METHOD /suffix". */
let bodies: Map<string, unknown[]>;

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
    descriptor: AUDIO,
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
 * A job in `running` whose one segment came back oversize.
 * @param overrides - Fields to change.
 * @returns The fake job.
 */
function runningWithOversize(overrides: Partial<FakeJob> = {}): FakeJob {
  return {
    phase: "running",
    descriptor: AUDIO,
    endUs: "20000000",
    segments: [segment("parent", "oversize", "0", "20000000")],
    planAnswer: { status: 200, body: { kind: "accepted", revision: 2, complete: true } },
    ...overrides,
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
    const key = `${method} ${suffix}`;
    requests.push(key);
    if (typeof init.body === "string") bodies.set(key, [...(bodies.get(key) ?? []), JSON.parse(init.body) as unknown]);
    if (suffix === "/") {
      return Response.json({
        jobId: "understand_operation-1_0",
        operationId: "operation-1",
        sourceIndex: 0,
        phase: job.phase,
        version: 1,
        deadlineAt: Date.now() + 600_000,
        terminalIntent: null,
      }, { status: method === "POST" ? 201 : 200 });
    }
    if (suffix === "/probe") {
      return Response.json({
        version: 1,
        sourceFingerprint: "a".repeat(64),
        selectedVideoStreamIndex: job.descriptor.mediaKind === "video" ? 0 : null,
        streams: [{ index: 0, kind: job.descriptor.mediaKind, startUs: "0", endUs: job.endUs }],
        mediaInputs: [{ mediaInputId: "source-file-0", descriptor: job.descriptor, sourceRange: { startUs: "0", endUs: job.endUs } }],
      });
    }
    if (suffix === "/segments") return Response.json(job.segments);
    if (method === "PUT" && suffix === "/plan") {
      const plan = JSON.parse(init.body as string) as { parentId: string | null; intervals: { id: string; core: { startUs: string; endUs: string } }[] };
      if (job.planAnswer.status === 200) {
        const planned = plan.intervals.map((item) => segment(item.id, "planned", item.core.startUs, item.core.endUs));
        job.segments = plan.parentId === null
          ? planned
          : [...job.segments.map((item) => item.id === plan.parentId ? { ...item, status: "superseded" } : item), ...planned];
      }
      return Response.json(job.planAnswer.body, { status: job.planAnswer.status });
    }
    if (method === "POST" && suffix === "/run") return Response.json({ phase: "running" }, { status: 202 });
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
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requests = [];
  bodies = new Map();
  h.resolveOwnerStudioId.mockResolvedValue("studio-owner");
  h.storageKey.mockImplementation(({ taskType, ext }: { taskType: string; ext: string }) => `${taskType}/segment-${String(h.storageKey.mock.calls.length - 1)}${ext}`);
  h.issueGrant.mockImplementation(async ({ storageKey }: { storageKey: string }) => ({ id: `ledger:${storageKey}` }));
  h.voidGrant.mockResolvedValue(true);
  h.getStorageAdapter.mockResolvedValue({ keyFromUrl: () => "audio/source.wav" });
});

describe("advanceLongMediaSegmentation with an oversized segment", () => {
  it("submits the split while the job runs and posts /run in the same round", async () => {
    fakeIngest(runningWithOversize());

    const progress = await round();

    const putAt = requests.indexOf("PUT /plan");
    expect(putAt).toBeGreaterThanOrEqual(0);
    expect(requests.slice(putAt + 1)).toContain("POST /run");
    expect(progress).toEqual({ kind: "pending" });
  });

  it("inner#2457: a split the Worker refuses while its parent is still oversize throws LongMediaProcessingFailed with the answer, the phase and the revision", async () => {
    fakeIngest(runningWithOversize({ planAnswer: { status: 409, body: { kind: "stale" } } }));

    await expect(round()).rejects.toMatchObject({
      name: "LongMediaProcessingFailed",
      reason: "split_rejected",
      facts: { answer: "stale", phase: "running", revision: 1 },
    });
    expect(requests).not.toContain("POST /run");
  });
});

describe("inner#2457: a split refused because the job is ending says why", () => {
  it.each([
    [{ phase: "stopping", terminalIntent: "expired" }, "job_expired"],
    [{ phase: "expired", terminalIntent: "expired" }, "job_expired"],
    [{ phase: "running", terminalIntent: null, pastDeadline: true }, "job_expired"],
    [{ phase: "stopping", terminalIntent: "cancelled" }, "job_failed"],
    [{ phase: "stopping", terminalIntent: "failed", failedSegment: true }, "segment_failed"],
    [{ phase: "running", terminalIntent: null }, "split_rejected"],
  ] as const)("job read back as %o after the refusal throws %s", async (jobNow, reason) => {
    const job = runningWithOversize({ planAnswer: { status: 409, body: { kind: "stale" } } });
    fakeIngest(job);
    const inner = h.httpRequest.getMockImplementation()!;
    h.httpRequest.mockImplementation(async (url: string, init: RequestInit) => {
      const suffix = url.replace(/^https:\/\/ingest\.example\/long-media\/jobs\/?[^/]*/, "") || "/";
      if ((init.method ?? "GET") === "GET" && suffix === "/" ) {
        requests.push("GET /");
        return Response.json({
          jobId: "understand_operation-1_0", operationId: "operation-1", sourceIndex: 0, version: 3,
          phase: jobNow.phase, terminalIntent: jobNow.terminalIntent,
          deadlineAt: "pastDeadline" in jobNow ? Date.now() - 1 : Date.now() + 600_000,
        });
      }
      if (suffix === "/segments" && "failedSegment" in jobNow && requests.includes("PUT /plan")) {
        requests.push("GET /segments");
        return Response.json([segment("parent", "oversize", "0", "20000000"), segment("other", "failed", "20000000", "30000000")]);
      }
      return inner(url, init);
    });

    await expect(round()).rejects.toMatchObject({ name: "LongMediaProcessingFailed", reason });
  });
});

describe("advanceLongMediaSegmentation when the media cannot be processed", () => {
  it("inner#2457: a split that would take the job past its segment budget throws too_long and sends no plan", async () => {
    // 512 five-minute audio segments, the job's whole budget; the last one came back oversize.
    const width = 300_000_000;
    const segments = Array.from({ length: 512 }, (_, index) =>
      segment(`s${String(index)}`, index === 511 ? "oversize" : "ready", String(index * width), String((index + 1) * width)));
    fakeIngest(runningWithOversize({ endUs: String(512 * width), segments }));

    await expect(round()).rejects.toMatchObject({ name: "LongMediaProcessingFailed", reason: "too_long" });
    expect(requests).not.toContain("PUT /plan");
  });

  it("inner#2457: a source needing more segments than a job may hold throws LongMediaProcessingFailed for its length", async () => {
    // 600 hours of video: far more 69-second segments than max_active_leaves.
    fakeIngest(runningWithOversize({ phase: "planning", descriptor: VIDEO, endUs: String(600 * 3600 * 1_000_000), segments: [] }));
    await expect(round()).rejects.toMatchObject({ name: "LongMediaProcessingFailed", reason: "too_long" });
  });

  it("inner#2457: a failed segment throws LongMediaProcessingFailed for the segment", async () => {
    fakeIngest(runningWithOversize({ segments: [segment("parent", "failed", "0", "20000000")] }));
    await expect(round()).rejects.toMatchObject({ name: "LongMediaProcessingFailed", reason: "segment_failed" });
  });

  it("inner#2457: a job that ended failed or cancelled throws LongMediaProcessingFailed for the job, and one that expired says so", async () => {
    fakeIngest(runningWithOversize({ phase: "failed" }));
    await expect(round()).rejects.toMatchObject({ name: "LongMediaProcessingFailed", reason: "job_failed" });
    fakeIngest(runningWithOversize({ phase: "cancelled" }));
    await expect(round()).rejects.toMatchObject({ name: "LongMediaProcessingFailed", reason: "job_failed" });
    fakeIngest(runningWithOversize({ phase: "expired" }));
    await expect(round()).rejects.toMatchObject({ name: "LongMediaProcessingFailed", reason: "job_expired" });
  });
});

describe("advanceLongMediaSegmentation sizing video segments", () => {
  it("inner#2457: freezes the video segment length derived from the byte limit and cuts the root plan by it", async () => {
    fakeIngest(runningWithOversize({ phase: "planning", descriptor: VIDEO, endUs: "200000000", segments: [] }));

    await round();

    const job = bodies.get("POST /")?.[0] as {
      encodingProfile: { videoMaxBitrate: number; videoBufferBits: number; videoAudioBitrate: number };
      limitsSnapshot: { videoCoreSeconds: number; maxSegmentBytes: number };
    };
    const { videoMaxBitrate, videoBufferBits, videoAudioBitrate } = job.encodingProfile;
    const seconds = job.limitsSnapshot.videoCoreSeconds;
    const worst = (length: number): number => ((videoMaxBitrate + videoAudioBitrate) * length + videoBufferBits) / 8;
    // The longest whole-second segment whose worst case fits the byte limit with the headroom left.
    expect(worst(seconds)).toBeLessThanOrEqual(job.limitsSnapshot.maxSegmentBytes * 0.95);
    expect(worst(seconds + 1)).toBeGreaterThan(job.limitsSnapshot.maxSegmentBytes * 0.95);
    const plan = bodies.get("PUT /plan")?.[0] as { intervals: { core: { startUs: string; endUs: string } }[] };
    expect(plan.intervals.map((item) => item.core.endUs)).toEqual([
      String(seconds * 1_000_000),
      String(2 * seconds * 1_000_000),
      "200000000",
    ]);
  });
});
