// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The people analysis from a real admission to its end (inner#2047, execution design §13.4 people identification and payer
 * rows; §9.1; §12.3; frames-split §5.5, §7.16, §7.17). It rewrites the people scenarios of the deleted
 * `analysis-task.integration.test.ts` on main's tracked mask suite (restore DD integration-tests row): the worker's analysis
 * entry (`runMiniToolAnalysisTask` with `runMiniToolContainerAnalysis`) is driven pickup by pickup, every container job
 * answered at the fake `/jobs` boundary.
 *
 * - The `people` job's display candidates (read back from its registered JSON) become run-scoped people
 *   `person:<run>:<detectionIndex>` in the container's order, each with its face box and one thumbnail: a `frame` job output
 *   of the anchor grid frame cropped to the candidate's pixel crop, registered and referenced with role `thumbnail`.
 * - An empty candidate list is a successful analysis with no people and opens no thumbnail job.
 * - People identification is platform funded (`PLATFORM_FUNDED` holds `people`): it holds no credits and is admitted for a
 *   Studio with none.
 * - The host node's task row carries the analysis under the lip-sync tool's label; a failed `people` job ends the analysis
 *   with the `tool_failed` row (§12.3 tracking code table).
 *
 * The candidates are served at the registered JSON's public address by a wrapper around the fixtures' fetch stub, measured in
 * the people recipe target's display size. Fixtures and external boundaries: `video-model-tools-fixtures.ts`.
 */

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import * as core from "@breatic/core";
import type * as SharedModule from "@breatic/shared";
import { readTaskFailure } from "@breatic/shared";
import { miniToolAnalysisService } from "@breatic/domain";
import { runMiniToolAnalysisTask } from "@worker/handlers/mini-tool/run-analysis-task.js";
import { runMiniToolContainerAnalysis } from "@worker/handlers/mini-tool/run-container-analysis.js";
import type { FakeUpstream } from "../../../provider/src/media/__tests__/fake-upstream.js";
import {
  ANALYSIS_JOB, SOURCE, configureCore, deployProvider, fetchStub, holdsOf, jobLike, nodeRows, post, queuedJob, recipeOf, resetOutside, seedSource,
  startWaveSpeed, untilEnded, type IngestJob, type IngestJobs, type SourceFixture,
} from "./video-model-tools-fixtures.js";

const outside = vi.hoisted(() => ({ ingest: vi.fn(), snapshots: new Map<string, unknown>(), accepted: [] as string[] }));
vi.mock("@breatic/shared", async (original) => ({ ...await original<typeof SharedModule>(), videoPresentationAtIngest: outside.ingest }));

/** The anchor: grid frame 250 of the 200 fps source, a keyframe of its presented version (presentation-fixtures.ts). */
const ANCHOR = 250;
/** Candidates in display shares, with noncontiguous detection indexes in the container's order. */
const FACES = [
  { detectionIndex: 5, faceBox: { x: 0.7, y: 0.5, width: 0.1, height: 0.2 } },
  { detectionIndex: 0, faceBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 } },
  { detectionIndex: 2, faceBox: { x: 0.5, y: 0.2, width: 0.1, height: 0.25 } },
];

const realFetch = globalThis.fetch;
let pg: ReturnType<typeof core.createPgClient>;
let app: { request: (path: string, init: RequestInit) => Response | Promise<Response> };
let upstream: FakeUpstream;
let jobs: IngestJobs;
let publicUrl: (key: string) => string;
/** The candidates the `people` job reports in this case. */
let candidates: typeof FACES = FACES;

beforeAll(async () => {
  configureCore(); core.loadLocales(); core.initLogger("people-analysis-run");
  pg = core.createPgClient(inject("DATABASE_URL"), { name: "people-analysis-run", max: 6 });
  upstream = await startWaveSpeed();
  app = (await import("@server/app.js")).createApp();
  const storage = await core.getStorageAdapter();
  publicUrl = storage.publicUrl.bind(storage);
});
beforeEach(async () => {
  configureCore();
  await upstream.close();
  upstream = await startWaveSpeed();
  deployProvider(upstream);
  resetOutside(outside);
  candidates = FACES;
  jobs = { submitted: [], answer: () => "done" };
  const stub = fetchStub(jobs, upstream, realFetch);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const href = input instanceof Request ? input.url : String(input);
    const job = jobs.submitted.find((candidate) => recipeOf(candidate) === "people" && candidate.outputs.some((output) => publicUrl(output.storageKey) === href));
    return job === undefined ? stub(input, init) : Response.json(displayPeople(job));
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => { await upstream.close(); await pg.end(); core.initCore(process.env); });

/**
 * The display people a `people` job writes: the candidates measured in its recipe target's size.
 * @param job - The job.
 * @returns The JSON.
 */
function displayPeople(job: IngestJob): Record<string, unknown> {
  const target = (job.outputs[0]?.recipe as { target?: { width: number; height: number } } | undefined)?.target ?? { width: SOURCE.width, height: SOURCE.height };
  return {
    schemaVersion: 1, kind: "people", coordinateSpace: "display", width: target.width, height: target.height,
    candidates: candidates.map((candidate) => ({ ...candidate, pixelCrop: pixelCropOf(candidate.faceBox, target) })),
  };
}

/**
 * A face box as whole display pixels.
 * @param box - The box in shares.
 * @param target - The display size.
 * @returns The pixel rectangle.
 */
function pixelCropOf(box: { x: number; y: number; width: number; height: number }, target: { width: number; height: number }): { x: number; y: number; width: number; height: number } {
  return { x: Math.round(box.x * target.width), y: Math.round(box.y * target.height), width: Math.max(1, Math.round(box.width * target.width)), height: Math.max(1, Math.round(box.height * target.height)) };
}

/** A people analysis request (restore DD analysis-request people row: it takes only its anchor). */
interface PeopleRequest { analysisRunId: string; hostNodeId: string; [field: string]: unknown }

/**
 * Admit a people analysis through the real app.
 * @param fx - Who.
 * @returns The request.
 */
async function admitPeople(fx: SourceFixture): Promise<PeopleRequest> {
  const hostNodeId = randomUUID();
  const request: PeopleRequest = {
    analysisRunId: randomUUID(), projectId: fx.projectId, spaceId: randomUUID(), hostNodeId, draftId: randomUUID(), revision: randomUUID(), kind: "people",
    source: { nodeId: hostNodeId, canonicalURL: fx.sourceURL, mediaInfo: { width: SOURCE.width, height: SOURCE.height, duration: SOURCE.duration, mimeType: "video/mp4" } },
    params: { anchor: { frameIndex: ANCHOR } }, presentationRef: fx.presented.presentationRef,
  };
  const response = await post(app, fx, "/mini-tools/analyses", request);
  expect(response.status, await response.clone().text()).toBe(201);
  return request;
}

/**
 * Run the analysis's pickups until it ends.
 * @param request - The analysis.
 * @returns Its final status.
 */
async function runToEnd(request: PeopleRequest): Promise<string> {
  return untilEnded(pg, request.analysisRunId, async () => {
    const { name, data } = await queuedJob(request.analysisRunId);
    expect(name).toBe(ANALYSIS_JOB);
    return runMiniToolAnalysisTask(jobLike(name, data), undefined, runMiniToolContainerAnalysis);
  });
}

/** A person as the analysis result holds one. */
interface Person { personId: string; faceBox: unknown; artifactRefs: { role: string; assetId: string; mimeType: string }[] }

/**
 * The people of a completed analysis.
 * @param fx - Who.
 * @param request - The analysis.
 * @returns Its people.
 */
async function peopleOf(fx: SourceFixture, request: PeopleRequest): Promise<Person[]> {
  const record = await miniToolAnalysisService.get(request.analysisRunId, fx.userId);
  expect(record.status).toBe("completed");
  return (record.result as unknown as { people: Person[] }).people;
}

/**
 * The host node's one task row of an analysis.
 * @param request - The analysis.
 * @returns Its status, label and stored cause.
 */
async function hostRow(request: PeopleRequest): Promise<{ status: string; label: string | null; reason: string | null }> {
  const rows = await nodeRows(pg, request.analysisRunId);
  expect(rows.map((row) => row.node_id)).toEqual([request.hostNodeId]);
  return { status: rows[0]!.status, label: rows[0]!.label, reason: readTaskFailure(rows[0]!.error_message).reason };
}

describe("people from the display candidates (§9.1, §13.4 people identification row)", () => {
  it("PA01 assembles run-scoped people in the container's order, each with its face box and one registered thumbnail", async () => {
    const fx = await seedSource(pg, outside);
    const request = await admitPeople(fx);
    expect(await runToEnd(request)).toBe("completed");
    const people = await peopleOf(fx, request);
    expect(people.map((person) => person.personId)).toEqual([5, 0, 2].map((index) => `person:${request.analysisRunId}:${index}`));
    expect(people.map((person) => person.faceBox)).toEqual(FACES.map((face) => face.faceBox));
    for (const person of people) {
      expect(person.artifactRefs.map((ref) => ref.role), person.personId).toEqual(["thumbnail"]);
      const [asset] = await pg<{ id: string }[]>`SELECT id FROM studio_assets WHERE id=${person.artifactRefs[0]!.assetId} AND deleted_at IS NULL`;
      expect(asset, person.personId).toBeDefined();
    }
    expect(await hostRow(request)).toEqual({ status: "done", label: "video.lip-sync", reason: null });
  });

  it("PA02 crops each thumbnail from the anchor grid frame to its candidate's pixel crop", async () => {
    const fx = await seedSource(pg, outside);
    const request = await admitPeople(fx);
    expect(await runToEnd(request)).toBe("completed");
    const [peopleJob] = jobs.submitted.filter((job) => recipeOf(job) === "people");
    expect(peopleJob).toBeDefined();
    const display = displayPeople(peopleJob!) as { candidates: { pixelCrop: unknown }[] };
    const frames = jobs.submitted.flatMap((job) => job.outputs)
      .map((output) => output.recipe as { kind?: string; frameIndex?: number; crop?: { rect: unknown } } | undefined)
      .filter((recipe) => recipe?.kind === "frame" && recipe.crop !== undefined);
    expect(frames).toHaveLength(FACES.length);
    expect(frames.every((recipe) => recipe!.frameIndex === ANCHOR)).toBe(true);
    expect(frames.map((recipe) => recipe!.crop!.rect)).toEqual(expect.arrayContaining(display.candidates.map((candidate) => candidate.pixelCrop)));
  });

  it("PA03 an empty candidate list is a successful analysis with no people and no thumbnail job", async () => {
    candidates = [];
    const fx = await seedSource(pg, outside);
    const request = await admitPeople(fx);
    expect(await runToEnd(request)).toBe("completed");
    expect(await peopleOf(fx, request)).toEqual([]);
    const frames = jobs.submitted.filter((job) => recipeOf(job) === "frame");
    expect(frames).toEqual([]);
    expect((await hostRow(request)).status).toBe("done");
  });
});

describe("people identification is platform funded (§13.4 people payer row; frames-split §5.5)", () => {
  it("PF01 is admitted for a Studio with no credits and holds nothing", async () => {
    const fx = await seedSource(pg, outside, { credits: 0 });
    const request = await admitPeople(fx);
    expect(await holdsOf(pg, request.analysisRunId)).toEqual([]);
    expect(await runToEnd(request)).toBe("completed");
    const [task] = await pg<{ billed: number | null }[]>`SELECT billed_credits::float8 AS billed FROM tasks WHERE id=${request.analysisRunId}`;
    expect(task!.billed ?? 0).toBe(0);
  });
});

describe("a failed people analysis (§12.3)", () => {
  it("PX01 a people job failing for good ends the analysis with the tool_failed row under the lip-sync label", async () => {
    jobs.answer = (job) => (recipeOf(job) === "people" ? { failed: "tool_failed" } : "done");
    const fx = await seedSource(pg, outside);
    const request = await admitPeople(fx);
    expect(await runToEnd(request)).toBe("failed");
    const record = await miniToolAnalysisService.get(request.analysisRunId, fx.userId);
    expect(record.error).toMatchObject({ message: "tool_failed" });
    expect(await hostRow(request)).toEqual({ status: "failed", label: "video.lip-sync", reason: "tool_failed" });
    expect(jobs.submitted.filter((job) => recipeOf(job) === "frame")).toEqual([]);
  });
});
