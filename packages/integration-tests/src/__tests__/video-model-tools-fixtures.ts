// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Shared fixtures for the remove-background, erase, expand and tracked mask runs (inner#2048, execution design §12.7
 * 后端集成). Every suite drives the real server app for admission and the real worker entry points
 * (`runMiniToolExecutionTask`, `runMiniToolAnalysisTask` with `runMiniToolContainerAnalysis`, `recoverPlannedRun`,
 * `sweepPlannedRuns`, `cleanupFailedJobNodes`) against real PostgreSQL and Redis. The controlled external IO is:
 * - WaveSpeed, as the provider's fake upstream (`packages/provider/src/media/__tests__/fake-upstream.ts`, execution design
 *   §11.7), the deployment's provider built with its `base_url` pointed there;
 * - the ingest Worker's `/jobs` boundary, answered at `fetch` (every job done at once unless a case scripts it);
 * - the ingest Worker's ft_ instances (`POST /workflows/ft`, `GET /workflows/{id}`), answered at `fetch`: a model step's
 *   returned link is handed to one (a removal's product under its grant, an intermediate into its derived key, inner#2048
 *   ingest completion design 4.15), and its `fetch_finished` message is delivered through the pull loop's own
 *   `routeCompletion` before each pickup (`deliverFetches`), done unless a case scripts it;
 * - the presentation snapshot at ingest (`videoPresentationAtIngest`): a source's selected version is read from it, and an
 *   output's presentation accept (`ensureVideoPresentation`) is recorded and refused, which registration tolerates.
 *
 * `vi.mock` must stay in each suite (it is hoisted per file); a suite hands its hoisted `Outside` to these helpers.
 */

import { randomBytes, randomUUID } from "node:crypto";
import type { Job } from "bullmq";
import type { Mock } from "vitest";
import * as core from "@breatic/core";
import { createProvider } from "@breatic/provider";
import { initProvider, readProviderConfig } from "@breatic/domain";
import { MINI_TOOL_ANALYSIS_JOB } from "@breatic/shared/mini-tools";
import { verifyUploadTicket, workflowInstanceId } from "@breatic/shared";
import { routeCompletion } from "@worker/completions/route-completion.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { seedDesignatedLot, seedStudioFixture, type StudioFixture } from "@server/__tests__/integration/studio-credit-fixtures.js";
import { presentedSource, type PresentedSource } from "@server/__tests__/integration/presentation-fixtures.js";
import { fakeUpstream, type FakeUpstream, type Reply, type Route } from "../../../provider/src/media/__tests__/fake-upstream.js";
import { INGEST_ENV } from "./ingest-jobs-fake.js";

/** The catalog models of the three tools and the tracking analysis (execution design §11.2, §12.1). */
export const MODEL = {
  removeBg: "bria-fibo-video-background-remover",
  sam3: "sam3-video-rle",
  eraser: "bria-video-eraser-mask",
  vace: "wan-2.1-14b-vace",
  seedance: "seedance-2.5-image-to-video",
} as const;

/** Each model's WaveSpeed submit path (its `model_id` in `config/provider/media/video.yaml`). */
export const SUBMIT_PATH: Record<keyof typeof MODEL, string> = {
  removeBg: "/bria/fibo/video-background-remover",
  sam3: "/wavespeed-ai/sam3-video-rle",
  eraser: "/bria/video-eraser/mask",
  vace: "/wavespeed-ai/wan-2.1-14b-vace",
  seedance: "/bytedance/seedance-2.5/image-to-video",
};

/** The deployment's own WaveSpeed key in these suites. */
export const DEPLOYMENT_KEY = "deployment-wavespeed-key";
/** The payer's own WaveSpeed key in these suites; it never reaches a stored row. */
export const PAYER_KEY = "ws-payer-key-never-stored";
const SECRET = randomBytes(32);
/** The key ring the payer's key is sealed with. */
export const RING = { current: "t1", keys: { t1: SECRET } };

/** The source every suite registers: 960x540, 1011 frames of 1/200 s (presentation-fixtures.ts). */
export const SOURCE = { width: 960, height: 540, duration: 5.055, fps: 200 };

/** What a suite's hoisted `vi.mock` factories read and record. */
export interface Outside {
  /** `videoPresentationAtIngest`: a source's snapshot on read; an output's accept recorded and refused. */
  ingest: Mock;
  snapshots: Map<string, unknown>;
  /** Every storage key a presentation accept (`ensureVideoPresentation`) was asked for. */
  accepted: string[];
}

/** One `/jobs` request as the worker submits it. */
export interface IngestJob {
  jobId: string;
  outputs: { outputIndex: number; storageKey: string; contentType: string; recipe?: { kind?: string; crop?: { rect: { width: number; height: number } } } }[];
  inputs?: { inputId: string; storageKey?: string; url?: string }[];
}

/** How the fake `/jobs` boundary answers a job: done (the default), still running, or failed with a container reason. */
export type JobAnswer = "done" | "running" | { failed: string };

/** One ft_ instance a model step's hand-over created: the ticket's key and type, the link and the request body. */
export interface FetchRequest {
  instanceId: string;
  storageKey: string;
  contentType: string;
  url: string;
  body: { waiter?: { queue: string; jobId: string }; stepOutput?: { kind: string; taskId: string; stepId: string } } & Record<string, unknown>;
  /** Whether its message was delivered; its output then reads complete at the status route. */
  delivered: boolean;
  output?: unknown;
}

/**
 * How an ft_ ends: stored (a size of its own when given), refused or failed with a reason, or held running, its message
 * not written yet.
 */
export type FetchAnswer = "done" | { sizeBytes: number } | { refused: string } | { failed: string } | "hold";

/** The fake ingest `/jobs` boundary's state. */
export interface IngestJobs {
  submitted: IngestJob[];
  /** Decides each job's answer; done by default. */
  answer: (job: IngestJob) => JobAnswer;
  /** The ft_ instances created, in order. */
  fetches?: FetchRequest[];
  /** Decides how each ft_ ends; done by default. */
  fetchAnswer?: (request: FetchRequest) => FetchAnswer;
}

/** The state the last installed `fetchStub` answers from, which `untilEnded` delivers the messages of. */
let active: IngestJobs | undefined;

/**
 * The ft_ instances a task's model steps handed over.
 * @param jobs - The ingest state.
 * @param taskId - The run or analysis.
 * @param kind - The landing, when only one kind is wanted.
 * @returns Them, in order.
 */
export function fetchesOf(jobs: IngestJobs, taskId: string, kind?: "derived" | "staged"): FetchRequest[] {
  return (jobs.fetches ?? []).filter((request) => request.body.stepOutput?.taskId === taskId && (kind === undefined || request.body.stepOutput.kind === kind));
}

/**
 * The fetch_finished message an ft_ writes.
 * @param request - The instance.
 * @param answer - How it ended.
 * @returns The message body.
 */
function finishedMessage(request: FetchRequest, answer: Exclude<FetchAnswer, "hold">): Record<string, unknown> {
  const about = { kind: "fetch_finished", objectId: request.storageKey, source: request.instanceId,
    ...(request.body.waiter !== undefined && { waiter: request.body.waiter }), ...(request.body.stepOutput !== undefined && { stepOutput: request.body.stepOutput }) };
  if (typeof answer === "object" && "refused" in answer) return { ...about, status: "refused", reason: answer.refused };
  if (typeof answer === "object" && "failed" in answer) return { ...about, status: "failed", reason: answer.failed };
  const visual = request.contentType.startsWith("video/");
  return { ...about, status: "done", report: { storageKey: request.storageKey, sha256: randomBytes(32).toString("hex"),
    sizeBytes: typeof answer === "object" ? answer.sizeBytes : visual ? 4096 : 2048, contentType: request.contentType,
    width: visual ? SOURCE.width : null, height: visual ? SOURCE.height : null, durationSeconds: visual ? SOURCE.duration : null, cover: null, upright: null } };
}

/**
 * Deliver the message of every ft_ not yet delivered and not held, through the pull loop's own routing, as the worker
 * service's pull loop does between pickups. A message the router does not acknowledge stays undelivered.
 * @param jobs - The ingest state; the last installed one by default.
 * @returns Nothing.
 */
export async function deliverFetches(jobs: IngestJobs | undefined = active): Promise<void> {
  for (const request of jobs?.fetches ?? []) {
    if (request.delivered) continue;
    const answer = jobs?.fetchAnswer?.(request) ?? "done";
    if (answer === "hold") continue;
    const body = finishedMessage(request, answer);
    const decision = await routeCompletion(body, { getJob: async () => undefined, enqueueSettlement: async () => undefined });
    if (decision.ack) { request.delivered = true; request.output = body; }
  }
}

/**
 * Initialise core with payments on, BYOK on and the ingest boundary these fixtures fake.
 * @param extra - Further variables.
 * @throws {Error} When the configuration is invalid.
 */
export function configureCore(extra: Record<string, string> = {}): void {
  core.initCore({
    ...process.env, PAYMENT_ENABLED: "true", CREDIT_MULTIPLIER: "1", STRIPE_SECRET_KEY: "sk_test_unused_video_tools",
    STRIPE_WEBHOOK_SECRET: "whsec_unused_video_tools", UPLOAD_BASE_URL: "https://assets.example.test",
    BYOK_ENABLED: "true", PROVIDER_KEY_SECRET_ID: "t1", PROVIDER_KEY_SECRETS: JSON.stringify({ t1: SECRET.toString("hex") }),
    ...INGEST_ENV, ...extra,
  });
}

/**
 * Build this process's provider on the shipped configuration with WaveSpeed answered by the fake upstream.
 * @param upstream - The fake.
 * @param deploymentHasKey - Whether the deployment configured its own WaveSpeed key.
 * @throws {ProviderConfigError} When the shipped configuration does not validate.
 */
export function deployProvider(upstream: FakeUpstream, deploymentHasKey = true): void {
  const config = readProviderConfig();
  const upstreams = { ...config.upstreams, wavespeed: { ...config.upstreams.wavespeed!, base_url: upstream.url } };
  initProvider(createProvider({
    config: { ...config, upstreams },
    keyOf: (name: string) => (name === "WAVESPEED_API_KEY" && deploymentHasKey ? DEPLOYMENT_KEY : undefined),
    llmMaxRetries: 0,
    cleanText: (text: string) => text,
  }));
}

/**
 * Start the WaveSpeed fake: every submit finishes at once with that model's default output, a result question answers
 * completed and a billing search answers a 0.10 dollar deduct, unless `script` answers a submit or the billing search itself.
 * @param script - A model's submit answer by its submit path and the 1-based count of submits to that path, or the
 *   billing search's answer under `/billings/search`.
 * @returns The fake.
 */
export async function startWaveSpeed(script: Partial<Record<string, (n: number, body: unknown) => Reply | undefined>> = {}): Promise<FakeUpstream> {
  const counts = new Map<string, number>();
  const outputs = new Map<string, unknown[]>();
  const route: Route = ({ method, path, body }) => {
    if (method === "POST" && path === "/billings/search") {
      return script[path]?.(0, body) ?? { status: 200, body: { code: 200, data: { items: [{ billing_type: "deduct", order: { price: 0.1 } }] } } };
    }
    const asked = /^\/predictions\/([^/]+)\/result$/.exec(path);
    if (method === "GET" && asked !== null) {
      const id = decodeURIComponent(asked[1]!);
      // acceptedRunning() ids stay processing; failedAsync(code) ids fail with their code.
      if (id.startsWith("running-")) return { status: 200, body: { code: 200, data: { id, status: "processing", outputs: [], error: "" } } };
      const failed = /^async-(\d+)-/.exec(id);
      if (failed !== null) return { status: 200, body: { code: 200, data: { id, status: "failed", outputs: [], error: "Invalid parameter value", code: Number(failed[1]) } } };
      return { status: 200, body: { code: 200, data: { id, status: "completed", outputs: outputs.get(id) ?? [], error: "" } } };
    }
    if (method !== "POST") return undefined;
    const n = (counts.get(path) ?? 0) + 1;
    counts.set(path, n);
    const scripted = script[path]?.(n, body);
    if (scripted !== undefined) return scripted;
    const id = `${path.split("/").at(-1)}-${n}-${randomUUID()}`;
    const produced = defaultOutputs(path, n);
    outputs.set(id, produced);
    return { status: 200, body: { code: 200, data: { id, status: "completed", outputs: produced } } };
  };
  return fakeUpstream(route);
}

/**
 * A model's default output links.
 * @param path - Its submit path.
 * @param n - Which submit to that path.
 * @returns The outputs WaveSpeed answers.
 */
function defaultOutputs(path: string, n: number): unknown[] {
  if (path === SUBMIT_PATH.sam3) return [{ rle_url: `https://upstream.example.test/sam3/${n}.json`, video_url: `https://upstream.example.test/sam3/${n}.mp4` }];
  if (path === SUBMIT_PATH.removeBg) return [`https://upstream.example.test/remover/${n}.webm`];
  if (path === SUBMIT_PATH.eraser) return [`https://upstream.example.test/eraser/${n}.mp4`];
  if (path === SUBMIT_PATH.seedance) return [`https://upstream.example.test/seedance/${n}.mp4`];
  return [`https://upstream.example.test/vace/${n}.mp4`];
}

/** WaveSpeed refusing a submit as invalid input (execution design §11.3: 400 is `model_rejected`). */
export const REFUSED: Reply = { status: 400, body: { code: 400, message: "Invalid parameter value" } };
/** WaveSpeed refusing the key it was given. */
export const KEY_REFUSED: Reply = { status: 401, body: { code: 401, message: "Invalid API key" } };

/**
 * A submit WaveSpeed accepted and then failed asynchronously with a code (Bria's 1401, execution design §10.4).
 * @param code - The upstream's code.
 * @returns The submit answer; its result question then answers failed with that code.
 */
export function failedAsync(code: number): Reply {
  return { status: 200, body: { code: 200, data: { id: `async-${code}-${randomUUID()}`, status: "created", outputs: [] } } };
}

/** A submit WaveSpeed accepted and is still running: its result question answers processing. */
export function acceptedRunning(): Reply {
  return { status: 200, body: { code: 200, data: { id: `running-${randomUUID()}`, status: "created", outputs: [] } } };
}

/**
 * The paid submits the fake received to one model.
 * @param upstream - The fake.
 * @param model - The model.
 * @returns Their bodies and authorization headers, in order.
 */
export function submitsTo(upstream: FakeUpstream, model: keyof typeof MODEL): { body: Record<string, unknown>; authorization: string | undefined }[] {
  return upstream.seen.filter((seen) => seen.method === "POST" && seen.path === SUBMIT_PATH[model])
    .map((seen) => ({ body: seen.body as Record<string, unknown>, authorization: seen.authorization }));
}

/**
 * A done report for a job: every declared output written.
 * @param job - The job.
 * @param answer - How it ended.
 * @returns The report.
 */
function reportOf(job: IngestJob, answer: JobAnswer): Record<string, unknown> {
  const usage = { wallMs: 1000, cpuUsec: 2_000_000 };
  if (answer === "running") return { schemaVersion: 2, state: "running" };
  if (answer !== "done") return { schemaVersion: 2, state: "failed", reason: answer.failed, outputs: [], usage };
  return {
    schemaVersion: 2, state: "done", usage,
    outputs: job.outputs.map((output) => {
      const visual = output.contentType.startsWith("video/") || output.contentType.startsWith("image/");
      // A cropped frame is written at its crop rectangle's size, as the container writes it.
      const size = output.recipe?.kind === "frame" && output.recipe.crop !== undefined ? output.recipe.crop.rect : SOURCE;
      return {
        outputIndex: output.outputIndex, storageKey: output.storageKey, sha256: randomBytes(32).toString("hex"), sizeBytes: 2048,
        contentType: output.contentType, width: visual ? size.width : null, height: visual ? size.height : null,
        durationSeconds: output.contentType.startsWith("video/") ? 3 : null, cover: null, upright: null,
      };
    }),
  };
}

/**
 * Answer the ingest `/jobs` boundary at `fetch`, and pass the fake upstream's own traffic to the real `fetch`.
 * @param jobs - The `/jobs` state.
 * @param upstream - The WaveSpeed fake.
 * @param realFetch - The platform `fetch`, captured before any stub.
 * @returns The stub to install with `vi.stubGlobal("fetch", ...)`.
 */
export function fetchStub(jobs: IngestJobs, upstream: FakeUpstream, realFetch: typeof fetch): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  active = jobs;
  return async (input, init) => {
    const href = input instanceof Request ? input.url : String(input);
    if (href.startsWith(upstream.url)) return realFetch(input, init);
    const url = new URL(href);
    if (url.pathname === "/jobs" && init?.method === "POST") {
      const job = JSON.parse(String(init.body)) as IngestJob;
      jobs.submitted.push(job);
      return Response.json(reportOf(job, jobs.answer(job)));
    }
    if (url.pathname === "/workflows/ft" && init?.method === "POST") {
      const verified = await verifyUploadTicket(new Headers(init.headers).get("x-upload-ticket") ?? "", INGEST_ENV.INGEST_SHARED_SECRET, Date.now());
      if (!verified.ok) return new Response("Unauthorized", { status: 401 });
      const body = JSON.parse(String(init.body)) as FetchRequest["body"] & { url: string };
      const instanceId = await workflowInstanceId("ft", verified.payload.storageKey);
      const fetches = (jobs.fetches ??= []);
      // The id comes from the key: a create again meets the first instance (10405 counts as created).
      if (!fetches.some((request) => request.instanceId === instanceId)) {
        fetches.push({ instanceId, storageKey: verified.payload.storageKey, contentType: verified.payload.contentType, url: body.url, body, delivered: false });
      }
      return Response.json({ instanceId }, { status: 202 });
    }
    if (url.pathname.startsWith("/workflows/") && (init?.method ?? "GET") === "GET") {
      const id = decodeURIComponent(url.pathname.split("/")[2] ?? "");
      const request = jobs.fetches?.find((candidate) => candidate.instanceId === id);
      if (request === undefined) return new Response("missing", { status: 404 });
      return Response.json(request.delivered ? { status: "complete", output: request.output } : { status: "running" });
    }
    if (url.pathname.startsWith("/jobs/")) {
      const id = decodeURIComponent(url.pathname.split("/").at(-1)!);
      const job = jobs.submitted.find((candidate) => candidate.jobId === id);
      return job === undefined ? new Response("missing", { status: 404 }) : Response.json(reportOf(job, jobs.answer(job)));
    }
    return new Response(`unexpected ${href}`, { status: 500 });
  };
}

/**
 * The recipe kind of a job's first output.
 * @param job - The job.
 * @returns The kind, or an empty string.
 */
export function recipeOf(job: IngestJob): string {
  return job.outputs[0]?.recipe?.kind ?? "";
}

/**
 * Reset the suite's hoisted mocks to their defaults: the source snapshot is read, and an output's presentation accept is
 * recorded and refused.
 * @param outside - The suite's hoisted state.
 */
export function resetOutside(outside: Outside): void {
  outside.accepted.length = 0;
  outside.ingest.mockReset().mockImplementation(async (_url: string, _secret: string, input: { action: string; storageKey: string }): Promise<unknown> => {
    const snapshot = outside.snapshots.get(input.storageKey);
    if (input.action === "read" && snapshot !== undefined) return structuredClone(snapshot);
    outside.accepted.push(input.storageKey);
    throw new Error(`fixture presentation ${input.action} refused`);
  });
}

/** A seeded project with a registered source, credits and a session. */
export interface SourceFixture extends StudioFixture {
  cookie: string;
  sourceId: string;
  sourceKey: string;
  sourceHash: string;
  sourceURL: string;
  presented: PresentedSource;
}

/**
 * Seed a project whose Studio has credits, a registered 5.055 s source and its selected version at ingest.
 * @param pg - The fixture connection.
 * @param outside - The suite's hoisted state.
 * @param options - The credits and whether the source is transparent.
 * @param options.credits - The Studio's credits; 1000 by default, none when 0.
 * @param options.transparent - A source whose playback is alpha-packed.
 * @returns The fixture.
 * @throws {Error} On fixture SQL failure.
 */
export async function seedSource(pg: ReturnType<typeof core.createPgClient>, outside: Outside, options: { credits?: number; transparent?: boolean } = {}): Promise<SourceFixture> {
  const target = await seedStudioFixture(pg, "video-model-tools");
  await pg`INSERT INTO project_members (project_id,user_id,role) VALUES (${target.projectId},${target.userId},'editor')`;
  const credits = options.credits ?? 1000;
  if (credits > 0) await seedDesignatedLot(pg, target, credits);
  const storage = await core.getStorageAdapter();
  const sourceId = randomUUID(); const sourceKey = `video/video-model-tools/${sourceId}.mp4`; const sourceHash = randomBytes(32).toString("hex");
  const sourceURL = storage.publicUrl(sourceKey);
  await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id,width,height,duration_seconds)
    VALUES (${sourceId},${target.studioId},${sourceHash},${sourceKey},${sourceURL},4096,'video/mp4','video','upload',${target.userId},${SOURCE.width},${SOURCE.height},${SOURCE.duration})`;
  const presented = await presentedSource(sourceHash, sourceKey, (key) => storage.publicUrl(key), { transparent: options.transparent });
  outside.snapshots.set(sourceKey, presented.snapshot);
  const token = randomBytes(24).toString("hex");
  await core.setSession(core.getRedis(), token, target.userId);
  return { ...target, cookie: `${core.sessionCookieName()}=${token}`, sourceId, sourceKey, sourceHash, sourceURL, presented };
}

/**
 * Give the payer a WaveSpeed key and point a model at WaveSpeed, as the settings route does (inner#1953).
 * @param userId - The payer.
 * @param models - The models to point.
 * @returns The key row's id.
 */
export async function givePayerKey(userId: string, models: readonly string[]): Promise<string> {
  const saved = await core.accountProviderKeysRepo.saveKey({ userId, upstream: "wavespeed", ciphertext: core.sealProviderKey(PAYER_KEY, RING), displayHint: "ws-…ored" });
  for (const model of models) await core.accountModelUpstreamsRepo.setModelUpstream(userId, model, "wavespeed");
  return saved.id;
}

/**
 * Retire the payer's WaveSpeed key row, as deleting it in the settings does.
 * @param pg - The fixture connection.
 * @param userId - The payer.
 */
export async function deletePayerKey(pg: ReturnType<typeof core.createPgClient>, userId: string): Promise<void> {
  await pg`UPDATE account_provider_keys SET deleted_at = now(), ciphertext = NULL WHERE user_id = ${userId} AND upstream = 'wavespeed'`;
}

/** The draft identity every request of one source shares. */
interface DraftSource { nodeId: string; canonicalURL: string; mediaInfo: { width: number; height: number; duration: number; mimeType: string } }

/**
 * The draft's source block.
 * @param fx - The seeded source.
 * @param nodeId - The host node.
 * @returns The block.
 */
function draftSource(fx: SourceFixture, nodeId: string): DraftSource {
  return { nodeId, canonicalURL: fx.sourceURL, mediaInfo: { width: SOURCE.width, height: SOURCE.height, duration: SOURCE.duration, mimeType: "video/mp4" } };
}

/** A planned request body (execution design §10.4, §10.5; frames-split §7.11). */
export type PlannedBody = Record<string, unknown> & { tool: string; run_id: string; space_id: string; draft: { draftId: string; source: DraftSource; params: Record<string, unknown> } & Record<string, unknown>; outputs: ({ nodeId: string } & Record<string, unknown>)[]; analysis_refs: unknown[] };

/**
 * A planned request over the whole source.
 * @param fx - The seeded source.
 * @param tool - The tool.
 * @param params - The draft's parameters.
 * @param recipe - The output's recipe kind.
 * @param ids - The host node, Space and draft when the request follows an analysis.
 * @param ids.nodeId - The host node.
 * @param ids.spaceId - The Space.
 * @param ids.draftId - The draft.
 * @returns The body.
 */
export function plannedBody(fx: SourceFixture, tool: string, params: Record<string, unknown>, recipe: string, ids: { nodeId?: string; spaceId?: string; draftId?: string } = {}): PlannedBody {
  return {
    tool, project_id: fx.projectId, space_id: ids.spaceId ?? randomUUID(), run_id: randomUUID(),
    draft: { version: 1, draftId: ids.draftId ?? randomUUID(), revision: randomUUID(), source: draftSource(fx, ids.nodeId ?? randomUUID()), inputs: [], params },
    analysis_refs: [], presentation_ref: fx.presented.presentationRef, outputs: [{ outputIndex: 0, nodeId: randomUUID(), recipe: { kind: recipe } }],
  };
}

/** A tracked mask analysis request (execution design §10.2, §10.3). */
export type TrackedRequest = Record<string, unknown> & { analysisRunId: string; spaceId: string; hostNodeId: string; draftId: string; params: Record<string, unknown> };

/**
 * A tracked mask request over a range of grid frames from an anchor.
 * @param fx - The seeded source.
 * @param range - The range, grid frames of the 200 fps source.
 * @param range.start - Its first frame.
 * @param range.end - The frame after its last.
 * @param anchorFrame - The anchor's grid frame.
 * @returns The request.
 */
export function trackedRequest(fx: SourceFixture, range: { start: number; end: number }, anchorFrame: number): TrackedRequest {
  const hostNodeId = randomUUID();
  return {
    analysisRunId: randomUUID(), projectId: fx.projectId, spaceId: randomUUID(), hostNodeId, draftId: randomUUID(), revision: randomUUID(),
    kind: "tracked_mask", source: draftSource(fx, hostNodeId),
    params: { range, anchor: { frameIndex: anchorFrame }, region: { box: { x: 0.3, y: 0.3, width: 0.2, height: 0.2 }, points: [] }, trackingPrompt: "" },
    presentationRef: fx.presented.presentationRef,
  };
}

/**
 * POST through the real app with the fixture's session.
 * @param app - The server app.
 * @param app.request - Its request function.
 * @param fx - Who.
 * @param path - The path under /api/v1.
 * @param body - The body.
 * @returns The response.
 */
export async function post(app: { request: (path: string, init: RequestInit) => Response | Promise<Response> }, fx: SourceFixture, path: string, body: unknown): Promise<Response> {
  return app.request(`/api/v1${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), Cookie: fx.cookie }, body: JSON.stringify(body),
  });
}

/**
 * A job as the worker is handed it: the queued job's data under its name, on its last attempt, with no lock token.
 * @param name - The job name.
 * @param data - The queued data.
 * @returns The job.
 */
export function jobLike<T extends { taskId: string } = { taskId: string }>(name: string, data: { taskId: string }): Job<T> {
  return { id: data.taskId, name, data, attemptsMade: 0, opts: { attempts: 1 }, finishedOn: undefined,
    moveToDelayed: async () => undefined, extendLock: async () => 1 } as unknown as Job<T>;
}

/**
 * The queued job admission added for a run or an analysis.
 * @param taskId - Its id, which is its job id.
 * @returns The job's name and data.
 * @throws {Error} When admission queued none.
 */
export async function queuedJob(taskId: string): Promise<{ name: string; data: { taskId: string } & Record<string, unknown> }> {
  const job = await core.createQueue("tasks").getJob(taskId);
  if (job === undefined) throw new Error(`No queued job for ${taskId}`);
  return { name: job.name, data: job.data as { taskId: string } & Record<string, unknown> };
}

/** The analysis job name, for a job built by hand. */
export const ANALYSIS_JOB = MINI_TOOL_ANALYSIS_JOB;

/**
 * Run pickups until the task ends; a wait is a normal outcome of a pickup. Before each pickup the messages of the ft_
 * instances created so far are delivered (`deliverFetches`), as the pull loop delivers them while the task sleeps.
 * @param pg - The fixture connection.
 * @param taskId - The task.
 * @param pickUp - One pickup.
 * @param limit - The most pickups.
 * @returns The task's final status.
 * @throws {Error} When a pickup throws anything but a wait, or the task does not end in time.
 */
export async function untilEnded(pg: ReturnType<typeof core.createPgClient>, taskId: string, pickUp: () => Promise<unknown>, limit = 60): Promise<string> {
  for (let pickup = 0; pickup < limit; pickup += 1) {
    await deliverFetches();
    try { await pickUp(); } catch (error) { if (!(error instanceof StillRunning)) throw error; }
    const status = await taskStatus(pg, taskId);
    if (status === "completed" || status === "failed" || status === "cancelled") return status;
  }
  throw new Error(`Task ${taskId} did not end within ${limit} pickups`);
}

/**
 * A task's status.
 * @param pg - The fixture connection.
 * @param taskId - The task.
 * @returns Its status.
 * @throws {Error} When the task is missing.
 */
export async function taskStatus(pg: ReturnType<typeof core.createPgClient>, taskId: string): Promise<string> {
  const [row] = await pg<{ status: string }[]>`SELECT status FROM tasks WHERE id=${taskId}`;
  if (row === undefined) throw new Error(`Missing task ${taskId}`);
  return row.status;
}

/** A model step's row as these suites read it (execution design §11.2). */
export interface ModelStepRow {
  id: string;
  endpoint: string;
  position: number;
  /** The step's recorded outcome, null while it has none. */
  outcome: string | null;
  /** Whether a provider ticket is stored on the row. */
  ticket: boolean;
  /** Whether the row carries a sending mark. */
  sending: boolean;
}

/**
 * Every model step of a task, in position order.
 * @param pg - The fixture connection.
 * @param taskId - The run or analysis.
 * @returns The rows.
 */
export async function modelSteps(pg: ReturnType<typeof core.createPgClient>, taskId: string): Promise<ModelStepRow[]> {
  const rows = await pg<{ id: string; endpoint: string; position: number; outcome: string | null; ticket: boolean; sending: boolean }[]>`
    SELECT id, endpoint, position, output#>>'{miniToolStep,result,outcome}' AS outcome,
      (output ? 'providerTicket') AS ticket, (output->>'providerSendingAt') IS NOT NULL AS sending
    FROM task_upstream_steps WHERE task_id=${taskId} AND kind='generate' ORDER BY position`;
  return rows.map((row) => ({ ...row }));
}

/**
 * The objects a holder's live pins hold.
 * @param pg - The fixture connection.
 * @param holderKind - `execution` or `analysis`.
 * @param holderId - The task.
 * @returns The keys, sorted.
 */
export async function pinnedKeys(pg: ReturnType<typeof core.createPgClient>, holderKind: "execution" | "analysis", holderId: string): Promise<string[]> {
  return (await pg<{ storage_key: string }[]>`SELECT o.storage_key FROM presentation_pin_objects o JOIN presentation_pins p ON p.id=o.pin_id
    WHERE p.holder_kind=${holderKind} AND p.holder_id=${holderId} AND p.deleted_at IS NULL`).map((row) => row.storage_key).sort();
}

/**
 * Which of these keys are queued for derived reclaim.
 * @param pg - The fixture connection.
 * @param keys - The keys.
 * @returns The queued ones, sorted.
 */
export async function reclaimQueued(pg: ReturnType<typeof core.createPgClient>, keys: readonly string[]): Promise<string[]> {
  return (await pg<{ storage_key: string }[]>`SELECT DISTINCT storage_key FROM storage_reclaim_queue WHERE storage_key=ANY(${[...keys]}) AND kind='derived'`)
    .map((row) => row.storage_key).sort();
}

/** An upload grant a run opened. */
export interface GrantRow { storage_key: string; asset_source: string | null; derived: boolean | null; consumed: boolean; voided: boolean; failure_reason: string | null }

/**
 * The upload grants a task opened.
 * @param pg - The fixture connection.
 * @param taskId - The task.
 * @returns Them, by key.
 */
export async function grantsOf(pg: ReturnType<typeof core.createPgClient>, taskId: string): Promise<GrantRow[]> {
  return [...await pg<GrantRow[]>`SELECT storage_key, asset_source, derived, consumed_at IS NOT NULL AS consumed, voided_at IS NOT NULL AS voided, failure_reason
    FROM upload_grants WHERE generation_task_id=${taskId} ORDER BY storage_key`];
}

/**
 * The node task rows a task opened.
 * @param pg - The fixture connection.
 * @param taskId - The task.
 * @returns Their node, status, label and stored message.
 */
export async function nodeRows(pg: ReturnType<typeof core.createPgClient>, taskId: string): Promise<{ node_id: string; status: string; label: string | null; error_message: string | null }[]> {
  return [...await pg<{ node_id: string; status: string; label: string | null; error_message: string | null }[]>`
    SELECT node_id, status, label, error_message FROM node_tasks WHERE task_id=${taskId} ORDER BY node_id`];
}

/**
 * A task's credit holds.
 * @param pg - The fixture connection.
 * @param taskId - The task.
 * @returns Their amounts and statuses.
 */
export async function holdsOf(pg: ReturnType<typeof core.createPgClient>, taskId: string): Promise<{ amount: number; status: string }[]> {
  return [...await pg<{ amount: number; status: string }[]>`SELECT amount::float8 AS amount, status FROM credit_holds WHERE reference_id=${taskId} ORDER BY created_at`];
}
